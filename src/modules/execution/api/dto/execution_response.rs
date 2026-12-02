use crate::{
    modules::execution::domain::{
        execution::{Execution, ExecutionStatus, NodeRun, NodeStatus},
        execution_summary::ExecutionSummary,
    },
    shared::types::id::{ExecutionId, NodeId, TaskId, UserId, WorkflowId, WorkspaceId},
};
use serde::Serialize;

#[derive(Serialize)]
pub struct ExecutionSummaryResponse {
    archived: bool,
    id: ExecutionId,
    retry_of: Option<ExecutionId>,
    trigger_revision: Option<i64>,
    entry_node_id: Option<NodeId>,
    task_id: Option<TaskId>,
    workflow_id: WorkflowId,
    workspace_id: WorkspaceId,
    version: Option<u32>,
    mode: crate::modules::execution::domain::execution::ExecutionMode,
    source_revision: i64,
    started_by: UserId,
    status: ExecutionStatus,
    revision: i64,
    active_node_id: Option<NodeId>,
    error_code: Option<String>,
    created_at: chrono::DateTime<chrono::Utc>,
    updated_at: chrono::DateTime<chrono::Utc>,
    finished_at: Option<chrono::DateTime<chrono::Utc>>,
}

impl From<ExecutionSummary> for ExecutionSummaryResponse {
    fn from(value: ExecutionSummary) -> Self {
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
            source_revision: value.source_revision,
            started_by: value.started_by,
            status: value.status,
            revision: value.revision,
            active_node_id: value.active_node_id,
            error_code: value.error_code,
            created_at: value.created_at,
            updated_at: value.updated_at,
            finished_at: value.finished_at,
        }
    }
}

#[derive(Serialize)]
pub struct ExecutionResponse {
    estimate: Option<crate::modules::execution::domain::prediction::WorkflowEstimate>,
    #[serde(flatten)]
    summary: ExecutionSummaryResponse,
    nodes: Vec<NodeRunResponse>,
}

impl From<Execution> for ExecutionResponse {
    fn from(value: Execution) -> Self {
        Self {
            summary: ExecutionSummary::from(&value).into(),
            estimate: value.estimate,
            nodes: value.nodes.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Serialize)]
pub struct NodeRunResponse {
    started_at: Option<chrono::DateTime<chrono::Utc>>,
    finished_at: Option<chrono::DateTime<chrono::Utc>>,
    node_id: NodeId,
    status: NodeStatus,
    output: serde_json::Map<String, serde_json::Value>,
    selected_ports: Vec<String>,
    error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reused_from: Option<ExecutionId>,
}

impl From<NodeRun> for NodeRunResponse {
    fn from(value: NodeRun) -> Self {
        Self {
            started_at: value.started_at,
            finished_at: value.finished_at,
            node_id: value.node_id,
            status: value.status,
            output: value.outputs,
            selected_ports: value.selected_ports,
            error_code: value.error_code,
            reused_from: value.reused_from,
        }
    }
}
