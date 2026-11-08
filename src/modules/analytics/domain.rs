use crate::modules::execution::domain::execution::ExecutionMode;
use crate::shared::types::id::{WorkflowId, WorkspaceId};
use chrono::{DateTime, Datelike, Duration, TimeZone, Timelike, Utc};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AnalyticsPeriod {
    Day,
    Week,
    Month,
    Year,
}
impl AnalyticsPeriod {
    pub fn days(self) -> i64 {
        match self {
            Self::Day => 1,
            Self::Week => 7,
            Self::Month => 30,
            Self::Year => 365,
        }
    }
}
#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AnalyticsInterval {
    Hour,
    Day,
    Week,
    Month,
}
impl AnalyticsInterval {
    pub fn name(self) -> &'static str {
        match self {
            Self::Hour => "hour",
            Self::Day => "day",
            Self::Week => "week",
            Self::Month => "month",
        }
    }
    pub fn floor(self, time: DateTime<Utc>) -> DateTime<Utc> {
        let day = Utc
            .with_ymd_and_hms(time.year(), time.month(), time.day(), 0, 0, 0)
            .single()
            .unwrap();
        match self {
            Self::Hour => day + Duration::hours(i64::from(time.hour())),
            Self::Day => day,
            Self::Week => day - Duration::days(i64::from(time.weekday().num_days_from_monday())),
            Self::Month => Utc
                .with_ymd_and_hms(time.year(), time.month(), 1, 0, 0, 0)
                .single()
                .unwrap(),
        }
    }
    pub fn next(self, time: DateTime<Utc>) -> DateTime<Utc> {
        match self {
            Self::Hour => time + Duration::hours(1),
            Self::Day => time + Duration::days(1),
            Self::Week => time + Duration::weeks(1),
            Self::Month => time.checked_add_months(chrono::Months::new(1)).unwrap(),
        }
    }
}
#[derive(Clone)]
pub struct AnalyticsRange {
    pub mode: ExecutionMode,
    pub from: DateTime<Utc>,
    pub to: DateTime<Utc>,
    pub entry_node_id: Option<crate::shared::types::id::NodeId>,
    pub version: Option<u32>,
}
#[derive(Default, Serialize)]
pub struct ExecutionCounts {
    pub total_executions: i64,
    pub queued_executions: i64,
    pub running_executions: i64,
    pub completed_executions: i64,
    pub failed_executions: i64,
    pub cancelled_executions: i64,
}
impl ExecutionCounts {
    pub fn add(&mut self, status: &str, count: i64) {
        self.total_executions += count;
        match status {
            "queued" => self.queued_executions += count,
            "running" => self.running_executions += count,
            "completed" => self.completed_executions += count,
            "failed" => self.failed_executions += count,
            "cancelled" => self.cancelled_executions += count,
            _ => {}
        }
    }
}
pub struct AnalyticsRow {
    pub bucket: Option<DateTime<Utc>>,
    pub status: String,
    pub count: i64,
    pub duration_sum_ms: f64,
    pub duration_samples: i64,
}
pub struct AnalyticsAggregate {
    pub workspace_id: WorkspaceId,
    pub rows: Vec<AnalyticsRow>,
}
#[derive(Serialize)]
pub struct WorkflowStatistics {
    pub mode: ExecutionMode,
    pub workspace_id: WorkspaceId,
    pub workflow_id: WorkflowId,
    pub entry_node_id: Option<crate::shared::types::id::NodeId>,
    pub version: Option<u32>,
    pub from: DateTime<Utc>,
    pub to: DateTime<Utc>,
    #[serde(flatten)]
    pub counts: ExecutionCounts,
    pub success_rate: Option<f64>,
    pub average_turnaround_ms: Option<f64>,
    pub duration_samples: i64,
}
#[derive(Serialize)]
pub struct TrendPoint {
    pub bucket_start: DateTime<Utc>,
    #[serde(flatten)]
    pub counts: ExecutionCounts,
}
#[derive(Serialize)]
pub struct ExecutionTrend {
    pub mode: ExecutionMode,
    pub workspace_id: WorkspaceId,
    pub workflow_id: Option<WorkflowId>,
    pub entry_node_id: Option<crate::shared::types::id::NodeId>,
    pub version: Option<u32>,
    pub from: DateTime<Utc>,
    pub to: DateTime<Utc>,
    pub interval: AnalyticsInterval,
    pub points: Vec<TrendPoint>,
}

#[derive(Serialize, Deserialize)]
pub struct NodePerformance {
    pub source_revision: i64,
    pub node_id: crate::shared::types::id::NodeId,
    pub version: Option<u32>,
    pub node_name: Option<String>,
    pub node_type: Option<String>,
    pub node_type_version: Option<u32>,
    pub total_runs: i64,
    pub started_runs: i64,
    pub pending_runs: i64,
    pub running_runs: i64,
    pub completed_runs: i64,
    pub failed_runs: i64,
    pub skipped_runs: i64,
    pub cancelled_runs: i64,
    pub failure_rate: Option<f64>,
    pub duration_samples: i64,
    pub average_duration_ms: Option<f64>,
    pub min_duration_ms: Option<f64>,
    pub max_duration_ms: Option<f64>,
}
#[derive(Serialize)]
pub struct NodePerformanceReport {
    pub mode: ExecutionMode,
    pub workspace_id: WorkspaceId,
    pub workflow_id: WorkflowId,
    pub entry_node_id: Option<crate::shared::types::id::NodeId>,
    pub version: Option<u32>,
    pub from: DateTime<Utc>,
    pub to: DateTime<Utc>,
    pub nodes: Vec<NodePerformance>,
}

#[derive(Serialize)]
pub struct AnalyticsRecommendation {
    #[serde(rename = "type")]
    pub kind: String,
    pub node_id: Option<crate::shared::types::id::NodeId>,
    pub message: String,
    pub suggestion: String,
}

#[derive(Serialize)]
pub struct WorkflowAnalyticsReport {
    pub generated_at: DateTime<Utc>,
    pub statistics: WorkflowStatistics,
    pub trend: ExecutionTrend,
    pub nodes: NodePerformanceReport,
    pub recommendations: Vec<AnalyticsRecommendation>,
}
