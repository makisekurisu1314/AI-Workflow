use std::collections::VecDeque;

use serde::{Deserialize, Serialize};

use crate::modules::execution::domain::prediction::{
    PredictionBasis, PredictionMetric, PredictionRange, SelectedPrediction,
};

#[derive(Clone, Serialize, Deserialize)]
pub struct QueueEstimate {
    pub model_version: u32,
    pub status: String,
    pub worker_count: usize,
    pub scanned_executions: usize,
    pub scan_limit_reached: bool,
    pub unknown_executions: usize,
    pub scheduling_overhead_ms: u64,
    pub poll_interval_ms: u64,
    pub estimated_delay_ms: Option<f64>,
    pub own_service_ms: Option<f64>,
    pub warnings: Vec<String>,
}

#[derive(Clone)]
pub struct QueueCost {
    pub minimum: f64,
    pub expected: Option<f64>,
    pub maximum: f64,
}

impl QueueCost {
    pub fn node(prediction: &SelectedPrediction, overhead: u64, conditional: bool) -> Self {
        Self {
            minimum: if conditional { 0.0 } else { prediction.min_ms },
            expected: (!conditional)
                .then_some(prediction.expected_ms)
                .flatten()
                .map(|duration| duration + overhead as f64),
            maximum: prediction.max_ms + overhead as f64 * 3.0,
        }
    }

    pub fn finalize(overhead: u64) -> Self {
        Self {
            minimum: 0.0,
            expected: Some(overhead as f64),
            maximum: overhead as f64 * 3.0,
        }
    }

    pub fn remaining(&mut self, elapsed: f64) {
        self.minimum = (self.minimum - elapsed).max(0.0);
        self.expected = self.expected.map(|value| (value - elapsed).max(0.0));
        if elapsed >= self.maximum {
            self.expected = None;
            self.maximum = (crate::modules::execution::domain::execution::NODE_TIMEOUT_SECONDS
                as f64
                * 1000.0
                - elapsed)
                .max(0.0);
        } else {
            self.maximum -= elapsed;
        }
    }
}

#[derive(Clone)]
pub struct QueuePlan {
    pub running: bool,
    pub history_used: bool,
    pub costs: Vec<QueueCost>,
}

fn simulate(plans: &[QueuePlan], target: &QueuePlan, workers: usize, scenario: u8) -> Option<f64> {
    let target_index = plans.len();
    let mut costs: Vec<VecDeque<f64>> = plans
        .iter()
        .chain(std::iter::once(target))
        .map(|plan| {
            plan.costs
                .iter()
                .map(|cost| match scenario {
                    0 => Some(cost.minimum),
                    1 => cost.expected,
                    _ => Some(cost.maximum),
                })
                .collect::<Option<VecDeque<_>>>()
        })
        .collect::<Option<_>>()?;
    let mut ready = VecDeque::new();
    let mut active = vec![None::<(usize, f64)>; workers];
    for (index, plan) in plans.iter().enumerate() {
        if plan.running {
            let slot = active.iter_mut().find(|slot| slot.is_none())?;
            *slot = Some((index, costs[index].pop_front()?));
        } else {
            ready.push_back(index);
        }
    }
    ready.push_back(target_index);
    let mut now = 0.0;
    loop {
        for slot in &mut active {
            if slot.is_none() {
                if let Some(index) = ready.pop_front() {
                    *slot = Some((index, now + costs[index].pop_front()?));
                }
            }
        }
        let (slot, (index, end)) = active
            .iter()
            .enumerate()
            .filter_map(|(slot, item)| item.map(|item| (slot, item)))
            .min_by(|(_, left), (_, right)| left.1.total_cmp(&right.1))?;
        now = end;
        active[slot] = None;
        if costs[index].is_empty() {
            if index == target_index {
                return Some(now);
            }
        } else {
            ready.push_back(index);
        }
    }
}

pub fn adjust(
    metadata: &mut QueueEstimate,
    plans: &[QueuePlan],
    target: &QueuePlan,
    node_prediction: &SelectedPrediction,
) -> Option<SelectedPrediction> {
    if metadata.scan_limit_reached || metadata.unknown_executions > 0 {
        metadata.status = "unavailable".into();
        return None;
    }
    if plans.iter().filter(|plan| plan.running).count() > metadata.worker_count {
        metadata.status = "unavailable".into();
        metadata.warnings.push("worker_count_mismatch".into());
        return None;
    }
    let idle_poll = if plans.iter().any(|plan| plan.running) {
        0.0
    } else {
        metadata.poll_interval_ms as f64
    };
    let minimum = simulate(plans, target, metadata.worker_count, 0)?;
    let maximum = simulate(plans, target, metadata.worker_count, 2)? + idle_poll;
    let expected =
        simulate(plans, target, metadata.worker_count, 1).map(|value| value + idle_poll / 2.0);
    let own_service: Option<f64> = target.costs.iter().map(|cost| cost.expected).sum();
    metadata.own_service_ms = own_service;
    metadata.estimated_delay_ms = expected
        .zip(own_service)
        .map(|(total, service)| (total - service).max(0.0));
    metadata.status = "adjusted".into();
    if expected.is_none() {
        metadata
            .warnings
            .push("queue_point_estimate_unavailable".into());
    }
    Some(SelectedPrediction {
        basis: if node_prediction.basis == PredictionBasis::Baseline
            && !plans.iter().any(|plan| plan.history_used)
        {
            PredictionBasis::Baseline
        } else {
            PredictionBasis::Mixed
        },
        metric: PredictionMetric::Turnaround,
        range_kind: PredictionRange::ComposedRange,
        min_ms: minimum.min(maximum).min(expected.unwrap_or(f64::MAX)),
        expected_ms: expected,
        max_ms: maximum.max(expected.unwrap_or(0.0)),
        samples: 0,
    })
}
