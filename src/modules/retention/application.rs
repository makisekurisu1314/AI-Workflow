use std::sync::Arc;

use super::domain::{ArchiveCandidate, ArchiveReceipt, RetentionStatus};
use crate::app::config::retention::{RetentionConfig, RetentionMode};

#[async_trait::async_trait]
pub trait RetentionStore: Send + Sync {
    async fn candidates(
        &self,
        config: &RetentionConfig,
    ) -> Result<Vec<ArchiveCandidate>, &'static str>;
    async fn compact(
        &self,
        candidate: &ArchiveCandidate,
        receipt: &ArchiveReceipt,
    ) -> Result<bool, &'static str>;
}

#[async_trait::async_trait]
pub trait ArchiveSink: Send + Sync {
    async fn persist(&self, candidate: &ArchiveCandidate) -> Result<ArchiveReceipt, &'static str>;
}

pub struct RetentionService {
    pub config: RetentionConfig,
    store: Arc<dyn RetentionStore>,
    sink: Arc<dyn ArchiveSink>,
    status: std::sync::RwLock<RetentionStatus>,
}

impl RetentionService {
    pub fn new(
        config: RetentionConfig,
        store: Arc<dyn RetentionStore>,
        sink: Arc<dyn ArchiveSink>,
    ) -> Self {
        Self {
            config,
            store,
            sink,
            status: Default::default(),
        }
    }

    pub fn status(&self) -> RetentionStatus {
        self.status
            .read()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }

    async fn cycle(&self) {
        let mut status = RetentionStatus {
            last_started_at: Some(chrono::Utc::now()),
            ..Default::default()
        };
        let result = async {
            let candidates = self.store.candidates(&self.config).await?;
            status.candidates = candidates.len();
            if self.config.mode == RetentionMode::Archive {
                for candidate in candidates {
                    let receipt = self.sink.persist(&candidate).await?;
                    if self.store.compact(&candidate, &receipt).await? {
                        status.archived += 1;
                        status.archived_bytes += receipt.bytes;
                    } else {
                        status.conflicts += 1;
                    }
                }
            }
            Ok::<_, &'static str>(())
        }
        .await;
        status.error_code = result.err();
        status.last_finished_at = Some(chrono::Utc::now());
        if let Some(error) = status.error_code {
            eprintln!("retention_worker error={error}");
        } else {
            println!(
                "retention_worker candidates={} archived={} conflicts={}",
                status.candidates, status.archived, status.conflicts
            );
        }
        *self
            .status
            .write()
            .unwrap_or_else(|error| error.into_inner()) = status;
    }

    pub fn start(self: &Arc<Self>) -> Option<tokio::task::JoinHandle<()>> {
        if self.config.mode == RetentionMode::Off {
            return None;
        }
        let service = self.clone();
        Some(tokio::spawn(async move {
            loop {
                service.cycle().await;
                tokio::time::sleep(std::time::Duration::from_secs(
                    service.config.interval_seconds,
                ))
                .await;
            }
        }))
    }
}
