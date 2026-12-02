use chrono::{DateTime, Utc};

use crate::modules::execution::domain::execution::{Execution, ExecutionStatus};
use crate::shared::types::id::{ExecutionId, NodeId, TaskId, UserId, WorkflowId, WorkspaceId};

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct ExecutionSummary {
    #[serde(default)]
    pub archived: bool,
    pub id: ExecutionId,
    pub retry_of: Option<ExecutionId>,
    pub trigger_revision: Option<i64>,
    pub entry_node_id: Option<crate::shared::types::id::NodeId>,
    pub task_id: Option<TaskId>,
    pub workflow_id: WorkflowId,
    pub workspace_id: WorkspaceId,
    pub version: Option<u32>,
    pub mode: crate::modules::execution::domain::execution::ExecutionMode,
    #[serde(default)]
    pub preview: bool,
    pub source_revision: i64,
    pub started_by: UserId,
    pub status: ExecutionStatus,
    pub revision: i64,
    pub active_node_id: Option<NodeId>,
    pub error_code: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub finished_at: Option<DateTime<Utc>>,
}

impl From<&Execution> for ExecutionSummary {
    fn from(value: &Execution) -> Self {
        Self {
            archived: value.archived,
            id: value.id,
            retry_of: value.retry_of,
            trigger_revision: value.trigger_revision,
            entry_node_id: value.entry_node_id,
            task_id: value.task_id,
            workflow_id: value.workflow_id,
            workspace_id: value.workspace_id,
            version: value.version,
            mode: value.mode,
            preview: value.preview,
            source_revision: value.source_revision,
            started_by: value.started_by,
            status: value.status,
            revision: value.revision,
            active_node_id: value.active_node_id,
            error_code: value.error_code.clone(),
            created_at: value.created_at,
            updated_at: value.updated_at,
            finished_at: value.finished_at,
        }
    }
}
