use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;

use crate::modules::{
    execution::domain::execution::{Execution, ExecutionStatus, NodeStatus},
    workflow::domain::version::WorkflowVersion,
};
use crate::shared::types::id::{ExecutionId, NodeId, WorkflowId, WorkspaceId};

#[derive(Clone, Serialize, Deserialize)]
pub struct DurationEstimate {
    pub samples: usize,
    pub median_ms: f64,
    pub p10_ms: f64,
    pub p90_ms: f64,
}

impl DurationEstimate {
    pub fn from_samples(mut values: Vec<i64>, minimum: usize) -> Option<Self> {
        values.retain(|value| *value >= 0);
        if values.len() < minimum {
            return None;
        }
        values.sort_unstable();
        let percentile = |fraction: f64| {
            let index = (values.len() - 1) as f64 * fraction;
            let low = index.floor() as usize;
            let high = index.ceil() as usize;
            values[low] as f64 + (values[high] - values[low]) as f64 * (index - low as f64)
        };
        Some(Self {
            samples: values.len(),
            median_ms: percentile(0.5),
            p10_ms: percentile(0.1),
            p90_ms: percentile(0.9),
        })
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PredictionBasis {
    History,
    Baseline,
    Mixed,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PredictionMetric {
    Turnaround,
    NodeExecution,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PredictionRange {
    HistoricalPercentiles,
    DeclaredRange,
    ComposedRange,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct SelectedPrediction {
    pub basis: PredictionBasis,
    pub metric: PredictionMetric,
    pub range_kind: PredictionRange,
    pub min_ms: f64,
    pub expected_ms: Option<f64>,
    pub max_ms: f64,
    pub samples: usize,
}

impl SelectedPrediction {
    pub fn baseline(hint: &crate::modules::node_catalog::domain::node_type::DurationHint) -> Self {
        Self {
            basis: PredictionBasis::Baseline,
            metric: PredictionMetric::NodeExecution,
            range_kind: PredictionRange::DeclaredRange,
            min_ms: hint.min_ms as f64,
            expected_ms: Some(hint.default_ms as f64),
            max_ms: hint.max_ms as f64,
            samples: 0,
        }
    }
    pub fn historical(duration: &DurationEstimate, metric: PredictionMetric) -> Self {
        Self {
            basis: PredictionBasis::History,
            metric,
            range_kind: PredictionRange::HistoricalPercentiles,
            min_ms: duration.p10_ms,
            expected_ms: Some(duration.median_ms),
            max_ms: duration.p90_ms,
            samples: duration.samples,
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct NodeEstimate {
    pub history_basis: Option<String>,
    pub prediction: Option<SelectedPrediction>,
    pub node_id: NodeId,
    pub basis: String,
    pub successful_samples: usize,
    pub failed_samples: usize,
    pub timeout_samples: usize,
    pub duration: Option<DurationEstimate>,
    pub suggestions: Vec<String>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct WorkflowEstimate {
    pub entry_node_id: Option<NodeId>,
    pub history_scope: Option<String>,
    pub queue: Option<crate::modules::execution::domain::queue_prediction::QueueEstimate>,
    pub unadjusted_prediction: Option<SelectedPrediction>,
    pub history_basis: Option<String>,
    pub prediction: Option<SelectedPrediction>,
    pub workflow_id: WorkflowId,
    pub workspace_id: WorkspaceId,
    pub source_revision: i64,
    pub generated_at: DateTime<Utc>,
    pub lookback_days: u64,
    pub minimum_samples: usize,
    pub scanned_runs: usize,
    pub sample_limit_reached: bool,
    pub matching_successful_runs: usize,
    pub basis: String,
    pub turnaround: Option<DurationEstimate>,
    pub nodes: Vec<NodeEstimate>,
}

#[derive(Serialize)]
pub struct ExecutionProgress {
    pub execution_id: ExecutionId,
    pub revision: i64,
    pub status: ExecutionStatus,
    pub generated_at: DateTime<Utc>,
    pub observed_at: DateTime<Utc>,
    pub terminal: bool,
    pub elapsed_ms: i64,
    pub total_nodes: usize,
    pub completed_nodes: usize,
    pub skipped_nodes: usize,
    pub failed_nodes: usize,
    pub cancelled_nodes: usize,
    pub pending_nodes: usize,
    pub running_nodes: usize,
    pub active_node_id: Option<NodeId>,
    pub remaining_basis: &'static str,
    pub remaining_min_ms: Option<f64>,
    pub remaining_expected_ms: Option<f64>,
    pub remaining_max_ms: Option<f64>,
    pub expected_completion_at: Option<DateTime<Utc>>,
    pub prediction_overdue: bool,
    pub warnings: Vec<&'static str>,
}

impl ExecutionProgress {
    pub fn from_execution(execution: &Execution, now: DateTime<Utc>) -> Self {
        let terminal = execution.status.terminal();
        let elapsed = (execution.finished_at.filter(|_| terminal).unwrap_or(now)
            - execution.created_at)
            .num_milliseconds()
            .max(0);
        let count = |status| {
            execution
                .nodes
                .iter()
                .filter(|node| node.status == status)
                .count()
        };
        let mut result = Self {
            execution_id: execution.id,
            revision: execution.revision,
            status: execution.status,
            generated_at: now,
            observed_at: execution.updated_at,
            terminal,
            elapsed_ms: elapsed,
            total_nodes: execution.nodes.len(),
            completed_nodes: count(NodeStatus::Completed),
            skipped_nodes: count(NodeStatus::Skipped),
            failed_nodes: count(NodeStatus::Failed),
            cancelled_nodes: count(NodeStatus::Cancelled),
            pending_nodes: count(NodeStatus::Pending),
            running_nodes: count(NodeStatus::Running),
            active_node_id: execution.active_node_id,
            remaining_basis: "unavailable",
            remaining_min_ms: None,
            remaining_expected_ms: None,
            remaining_max_ms: None,
            expected_completion_at: None,
            prediction_overdue: false,
            warnings: Vec::new(),
        };
        if terminal {
            result.remaining_basis = "terminal";
            result.remaining_min_ms = Some(0.0);
            result.remaining_expected_ms = Some(0.0);
            result.remaining_max_ms = Some(0.0);
            return result;
        }
        if matches!(execution.status, ExecutionStatus::WaitingForApproval | ExecutionStatus::WaitingForInput) {
            result.remaining_basis = if execution.status == ExecutionStatus::WaitingForInput { "waiting_for_input" } else { "waiting_for_approval" };
            return result;
        }
        let Some(prediction) = execution
            .estimate
            .as_ref()
            .and_then(|estimate| estimate.prediction.as_ref())
        else {
            result.warnings.push("no_frozen_prediction");
            return result;
        };
        if prediction.metric != PredictionMetric::Turnaround {
            result
                .warnings
                .push("node_execution_is_not_wall_clock_time");
            return result;
        }
        result.remaining_basis = "frozen_turnaround_countdown";
        result.warnings.push("queue_and_node_costs_not_reestimated");
        result.warnings.push("completion_time_is_not_guaranteed");
        let elapsed = elapsed as f64;
        result.prediction_overdue = prediction.expected_ms.is_some_and(|value| elapsed >= value)
            || elapsed >= prediction.max_ms;
        result.remaining_min_ms = Some((prediction.min_ms - elapsed).max(0.0));
        result.remaining_expected_ms = prediction
            .expected_ms
            .filter(|value| *value > elapsed)
            .map(|value| value - elapsed);
        result.remaining_max_ms =
            (prediction.max_ms > elapsed).then_some(prediction.max_ms - elapsed);
        result.expected_completion_at = prediction
            .expected_ms
            .filter(|value| *value > elapsed)
            .and_then(|value| chrono::Duration::try_milliseconds(value.ceil() as i64))
            .and_then(|duration| execution.created_at.checked_add_signed(duration));
        if result.prediction_overdue {
            result.warnings.push("frozen_prediction_exceeded");
        }
        result
    }
}

#[derive(Serialize)]
pub struct ExecutionAnalysis {
    pub actual_node_execution_ms: Option<i64>,
    pub comparison_metric: Option<PredictionMetric>,
    pub comparison_basis: Option<PredictionBasis>,
    pub actual_compared_ms: Option<i64>,
    pub estimate: Option<WorkflowEstimate>,
    pub actual_turnaround_ms: Option<i64>,
    pub error_ms: Option<f64>,
    pub absolute_error_percent: Option<f64>,
    pub nodes: Vec<NodeObservation>,
}

#[derive(Serialize)]
pub struct NodeObservation {
    pub prediction: Option<SelectedPrediction>,
    pub error_ms: Option<f64>,
    pub node_id: NodeId,
    pub duration_ms: i64,
    pub measured_node_time_percent: Option<f64>,
    pub slowest: bool,
}

impl ExecutionAnalysis {
    pub fn from_execution(execution: &Execution) -> Self {
        let actual = execution
            .finished_at
            .filter(|_| execution.status.terminal())
            .map(|end| (end - execution.created_at).num_milliseconds())
            .filter(|value| *value >= 0);
        let measured: Vec<_> = execution
            .nodes
            .iter()
            .filter(|node| {
                matches!(
                    node.status,
                    NodeStatus::Completed | NodeStatus::Failed | NodeStatus::Cancelled
                )
            })
            .filter_map(|node| {
                node.started_at.zip(node.finished_at).map(|(start, end)| {
                    (node.node_id, node.status, (end - start).num_milliseconds())
                })
            })
            .filter(|(_, _, duration)| *duration >= 0)
            .collect();
        let total: i64 = measured.iter().map(|(_, _, duration)| duration).sum();
        let longest = measured.iter().map(|(_, _, duration)| *duration).max();
        let timings_complete = execution.nodes.iter().all(|node| {
            if node.reused_from.is_none()
                && (node.started_at.is_some() || node.status == NodeStatus::Completed)
            {
                measured.iter().any(|(id, _, _)| *id == node.node_id)
            } else {
                true
            }
        });
        let actual_nodes = (execution.status.terminal() && timings_complete).then_some(total);
        let prediction = execution
            .estimate
            .as_ref()
            .and_then(|estimate| estimate.prediction.as_ref());
        let compared = prediction.and_then(|prediction| match prediction.metric {
            PredictionMetric::Turnaround => actual,
            PredictionMetric::NodeExecution => actual_nodes,
        });
        let error = if execution.status == ExecutionStatus::Completed {
            compared
                .zip(prediction.and_then(|prediction| prediction.expected_ms))
                .map(|(actual, expected)| actual as f64 - expected)
        } else {
            None
        };
        Self {
            estimate: execution.estimate.clone(),
            actual_turnaround_ms: actual,
            actual_node_execution_ms: actual_nodes,
            comparison_metric: prediction.map(|prediction| prediction.metric),
            comparison_basis: prediction.map(|prediction| prediction.basis),
            actual_compared_ms: compared,
            error_ms: error,
            absolute_error_percent: error
                .zip(compared)
                .filter(|(_, actual)| *actual > 0)
                .map(|(error, actual)| error.abs() / actual as f64 * 100.0),
            nodes: measured
                .into_iter()
                .map(|(node_id, status, duration_ms)| {
                    let prediction = execution
                        .estimate
                        .as_ref()
                        .and_then(|estimate| {
                            estimate.nodes.iter().find(|node| node.node_id == node_id)
                        })
                        .and_then(|node| node.prediction.clone());
                    let error_ms = if status == NodeStatus::Completed {
                        prediction
                            .as_ref()
                            .and_then(|prediction| prediction.expected_ms)
                            .map(|expected| duration_ms as f64 - expected)
                    } else {
                        None
                    };
                    NodeObservation {
                        node_id,
                        duration_ms,
                        prediction,
                        error_ms,
                        measured_node_time_percent: (total > 0)
                            .then(|| duration_ms as f64 / total as f64 * 100.0),
                        slowest: longest == Some(duration_ms) && duration_ms > 0,
                    }
                })
                .collect(),
        }
    }
}

fn hash(value: Value) -> String {
    Sha256::digest(value.to_string().as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

pub fn fingerprints(
    snapshot: &WorkflowVersion,
    input: &Map<String, Value>,
) -> HashMap<NodeId, String> {
    let context = hash(json!({"variables":snapshot.variables,"input":input}));
    let mut result = HashMap::<NodeId, String>::new();
    loop {
        let before = result.len();
        for node in &snapshot.nodes {
            if result.contains_key(&node.id) {
                continue;
            }
            let edges: Vec<_> = snapshot
                .edges
                .iter()
                .filter(|edge| edge.target_node_id == node.id)
                .collect();
            if edges
                .iter()
                .any(|edge| !result.contains_key(&edge.source_node_id))
                || node.bindings.values().any(|binding| {
                    binding
                        .references()
                        .iter()
                        .any(|(id, _, _)| id.is_some_and(|id| !result.contains_key(&id)))
                })
            {
                continue;
            }
            let mut parents: Vec<_> = edges
                .iter()
                .map(|edge| {
                    (
                        edge.source_node_id.to_string(),
                        &edge.source_port,
                        &edge.target_port,
                        &result[&edge.source_node_id],
                    )
                })
                .collect();
            parents.sort();
            let bindings: std::collections::BTreeMap<_, _> = node
                .bindings
                .iter()
                .map(|(field, binding)| {
                    let sources: Vec<_> = binding
                        .references()
                        .iter()
                        .filter_map(|(id, _, _)| id.map(|id| (id, &result[&id])))
                        .collect();
                    (field, (sources, binding))
                })
                .collect();
            let fingerprint = hash(
                json!({"context":context,"id":node.id,"type":node.node_type,"version":node.node_type_version,"setting":node.setting,"bindings":bindings,"parents":parents}),
            );
            result.insert(node.id, fingerprint);
        }
        if result.len() == before {
            break;
        }
    }
    result
}
