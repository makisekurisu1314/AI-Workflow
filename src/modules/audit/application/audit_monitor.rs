use std::sync::{
    Mutex,
    atomic::{AtomicU64, Ordering},
};

use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::app::config::AuditConfig;

#[derive(Clone, Default, Serialize)]
pub struct QueueStats {
    pub spool_pending: u64,
    pub database_pending: Option<u64>,
    pub oldest_pending_seconds: Option<u64>,
    pub max_attempts: u64,
    pub max_document_pending: u64,
    pub corrupt_spool_files: u64,
    pub scan_ok: bool,
    pub scanned_at: Option<i64>,
}

#[derive(Serialize)]
pub struct AuditStatus {
    pub instance_id: String,
    pub healthy: bool,
    pub reasons: Vec<&'static str>,
    pub queue: QueueStats,
    pub delivered_total: u64,
    pub delivery_failures_total: u64,
    pub enqueue_failures_total: u64,
    pub worker_errors_total: u64,
    pub webhook_failures_total: u64,
    pub last_delivery_at: u64,
}

pub struct AuditMonitor {
    pub instance_id: String,
    pub delivered: AtomicU64,
    pub delivery_failures: AtomicU64,
    pub enqueue_failures: AtomicU64,
    pub worker_errors: AtomicU64,
    pub webhook_failures: AtomicU64,
    pub last_delivery_at: AtomicU64,
    pub last_enqueue_failure_at: AtomicU64,
    queue: Mutex<QueueStats>,
    config: AuditConfig,
}

impl AuditMonitor {
    pub fn new(config: AuditConfig) -> Self {
        Self {
            instance_id: ulid::Ulid::generate().to_string(),
            delivered: AtomicU64::new(0),
            delivery_failures: AtomicU64::new(0),
            enqueue_failures: AtomicU64::new(0),
            worker_errors: AtomicU64::new(0),
            webhook_failures: AtomicU64::new(0),
            last_delivery_at: AtomicU64::new(0),
            last_enqueue_failure_at: AtomicU64::new(0),
            queue: Mutex::new(QueueStats::default()),
            config,
        }
    }

    pub fn update(&self, stats: QueueStats) {
        *self.queue.lock().unwrap_or_else(|error| error.into_inner()) = stats;
    }

    pub fn authorized(&self, token: &str) -> bool {
        let Some(expected) = &self.config.monitor_token else {
            return false;
        };
        let actual = Sha256::digest(token.as_bytes());
        let expected = Sha256::digest(expected.as_bytes());
        actual
            .iter()
            .zip(expected.iter())
            .fold(0_u8, |result, (a, b)| result | (a ^ b))
            == 0
    }

    pub fn status(&self) -> AuditStatus {
        let queue = self
            .queue
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone();
        let now = chrono::Utc::now().timestamp();
        let mut reasons = Vec::new();
        let stale_after = (self.config.operation_timeout_ms * 8 / 1000
            + self.config.poll_interval_ms * 3 / 1000)
            .max(30);
        if queue
            .scanned_at
            .is_none_or(|at| now.saturating_sub(at) > stale_after as i64)
        {
            reasons.push("WORKER_STALE");
        }
        if !queue.scan_ok {
            reasons.push("SCAN_FAILED");
        }
        if queue
            .database_pending
            .unwrap_or(0)
            .saturating_add(queue.spool_pending)
            >= self.config.alert_pending_count
        {
            reasons.push("BACKLOG_HIGH");
        }
        if queue
            .oldest_pending_seconds
            .is_some_and(|age| age >= self.config.alert_oldest_seconds)
        {
            reasons.push("BACKLOG_OLD");
        }
        if queue.max_attempts > 0 {
            reasons.push("DELIVERY_RETRYING");
        }
        if queue.max_attempts >= self.config.alert_attempts {
            reasons.push("DELIVERY_RETRIES_HIGH");
        }
        if queue.max_document_pending >= 256 {
            reasons.push("RESOURCE_OUTBOX_FULL");
        }
        if queue.corrupt_spool_files > 0 {
            reasons.push("SPOOL_CORRUPT");
        }
        let failed_at = self.last_enqueue_failure_at.load(Ordering::Relaxed);
        if failed_at > 0
            && now.saturating_sub(failed_at as i64) < self.config.alert_oldest_seconds as i64
        {
            reasons.push("SPOOL_WRITE_FAILED");
        }
        AuditStatus {
            instance_id: self.instance_id.clone(),
            healthy: reasons.is_empty(),
            reasons,
            queue,
            delivered_total: self.delivered.load(Ordering::Relaxed),
            delivery_failures_total: self.delivery_failures.load(Ordering::Relaxed),
            enqueue_failures_total: self.enqueue_failures.load(Ordering::Relaxed),
            worker_errors_total: self.worker_errors.load(Ordering::Relaxed),
            webhook_failures_total: self.webhook_failures.load(Ordering::Relaxed),
            last_delivery_at: self.last_delivery_at.load(Ordering::Relaxed),
        }
    }
}
