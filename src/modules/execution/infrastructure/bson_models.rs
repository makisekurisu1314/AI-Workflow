use serde_with::serde_as;

#[serde_as]
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct NodeRunDocument {
    #[serde_as(as = "Option<mongodb::bson::serde_helpers::datetime::FromChrono04DateTime>")]
    pub started_at: Option<chrono::DateTime<chrono::Utc>>,
    #[serde_as(as = "Option<mongodb::bson::serde_helpers::datetime::FromChrono04DateTime>")]
    pub finished_at: Option<chrono::DateTime<chrono::Utc>>,
    pub node_id: crate::shared::types::id::NodeId,
    pub status: crate::modules::execution::domain::execution::NodeStatus,
    pub outputs: serde_json::Map<String, serde_json::Value>,
    pub selected_ports: Vec<String>,
    pub error_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reused_from: Option<crate::shared::types::id::ExecutionId>,
    #[serde(default)]
    pub lease_id: Option<String>,
    #[serde_as(as = "Option<mongodb::bson::serde_helpers::datetime::FromChrono04DateTime>")]
    #[serde(default)]
    pub lease_until: Option<chrono::DateTime<chrono::Utc>>,
}

impl From<&crate::modules::execution::domain::execution::NodeRun> for NodeRunDocument {
    fn from(value: &crate::modules::execution::domain::execution::NodeRun) -> Self {
        Self {
            started_at: value.started_at,
            finished_at: value.finished_at,
            node_id: value.node_id,
            status: value.status.clone(),
            outputs: value.outputs.clone(),
            selected_ports: value.selected_ports.clone(),
            error_code: value.error_code.clone(),
            reused_from: value.reused_from,
            lease_id: value.lease_id.clone(),
            lease_until: value.lease_until,
        }
    }
}

impl From<NodeRunDocument> for crate::modules::execution::domain::execution::NodeRun {
    fn from(value: NodeRunDocument) -> Self {
        Self {
            started_at: value.started_at,
            finished_at: value.finished_at,
            node_id: value.node_id,
            status: value.status,
            outputs: value.outputs,
            selected_ports: value.selected_ports,
            error_code: value.error_code,
            reused_from: value.reused_from,
            lease_id: value.lease_id,
            lease_until: value.lease_until,
        }
    }
}

#[serde_as]
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct ExecutionDocument {
    #[serde(default)]
    pub archived: bool,
    pub estimate: Option<crate::modules::execution::domain::prediction::WorkflowEstimate>,
    pub id: crate::shared::types::id::ExecutionId,
    pub retry_of: Option<crate::shared::types::id::ExecutionId>,
    pub trigger_revision: Option<i64>,
    pub webhook_body_hash: Option<String>,
    pub entry_node_id: Option<crate::shared::types::id::NodeId>,
    pub task_id: Option<crate::shared::types::id::TaskId>,
    pub workflow_id: crate::shared::types::id::WorkflowId,
    pub workspace_id: crate::shared::types::id::WorkspaceId,
    pub version: Option<u32>,
    pub mode: crate::modules::execution::domain::execution::ExecutionMode,
    #[serde(default)]
    pub preview: bool,
    pub source_revision: i64,
    pub started_by: crate::shared::types::id::UserId,
    pub request_key: String,
    pub input: serde_json::Map<String, serde_json::Value>,
    pub status: crate::modules::execution::domain::execution::ExecutionStatus,
    pub revision: i64,
    pub nodes: Vec<NodeRunDocument>,
    pub active_node_id: Option<crate::shared::types::id::NodeId>,
    #[serde_as(as = "Option<mongodb::bson::serde_helpers::datetime::FromChrono04DateTime>")]
    pub lease_until: Option<chrono::DateTime<chrono::Utc>>,
    pub error_code: Option<String>,
    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    pub created_at: chrono::DateTime<chrono::Utc>,
    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    pub updated_at: chrono::DateTime<chrono::Utc>,
    #[serde_as(as = "Option<mongodb::bson::serde_helpers::datetime::FromChrono04DateTime>")]
    pub finished_at: Option<chrono::DateTime<chrono::Utc>>,
}

impl From<&crate::modules::execution::domain::execution::Execution> for ExecutionDocument {
    fn from(value: &crate::modules::execution::domain::execution::Execution) -> Self {
        Self {
            estimate: value.estimate.clone(),
            archived: value.archived,
            id: value.id,
            retry_of: value.retry_of,
            trigger_revision: value.trigger_revision,
            webhook_body_hash: value.webhook_body_hash.clone(),
            entry_node_id: value.entry_node_id,
            task_id: value.task_id.clone(),
            workflow_id: value.workflow_id,
            workspace_id: value.workspace_id,
            version: value.version.clone(),
            mode: value.mode.clone(),
            preview: value.preview,
            source_revision: value.source_revision,
            started_by: value.started_by,
            request_key: value.request_key.clone(),
            input: value.input.clone(),
            status: value.status.clone(),
            revision: value.revision,
            nodes: value.nodes.iter().map(NodeRunDocument::from).collect(),
            active_node_id: value.active_node_id.clone(),
            lease_until: value.lease_until,
            error_code: value.error_code.clone(),
            created_at: value.created_at,
            updated_at: value.updated_at,
            finished_at: value.finished_at,
        }
    }
}

impl From<ExecutionDocument> for crate::modules::execution::domain::execution::Execution {
    fn from(value: ExecutionDocument) -> Self {
        Self {
            estimate: value.estimate,
            archived: value.archived,
            id: value.id,
            retry_of: value.retry_of,
            trigger_revision: value.trigger_revision,
            webhook_body_hash: value.webhook_body_hash,
            entry_node_id: value.entry_node_id,
            task_id: value.task_id,
            workflow_id: value.workflow_id,
            workspace_id: value.workspace_id,
            version: value.version,
            mode: value.mode,
            preview: value.preview,
            source_revision: value.source_revision,
            started_by: value.started_by,
            request_key: value.request_key,
            input: value.input,
            status: value.status,
            revision: value.revision,
            nodes: value.nodes.into_iter().map(Into::into).collect(),
            active_node_id: value.active_node_id,
            lease_until: value.lease_until,
            error_code: value.error_code,
            created_at: value.created_at,
            updated_at: value.updated_at,
            finished_at: value.finished_at,
        }
    }
}

#[serde_as]
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct ExecutionSummaryDocument {
    #[serde(default)]
    pub archived: bool,
    pub id: crate::shared::types::id::ExecutionId,
    pub retry_of: Option<crate::shared::types::id::ExecutionId>,
    pub trigger_revision: Option<i64>,
    pub entry_node_id: Option<crate::shared::types::id::NodeId>,
    pub task_id: Option<crate::shared::types::id::TaskId>,
    pub workflow_id: crate::shared::types::id::WorkflowId,
    pub workspace_id: crate::shared::types::id::WorkspaceId,
    pub version: Option<u32>,
    pub mode: crate::modules::execution::domain::execution::ExecutionMode,
    #[serde(default)]
    pub preview: bool,
    pub source_revision: i64,
    pub started_by: crate::shared::types::id::UserId,
    pub status: crate::modules::execution::domain::execution::ExecutionStatus,
    pub revision: i64,
    pub active_node_id: Option<crate::shared::types::id::NodeId>,
    pub error_code: Option<String>,
    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    pub created_at: chrono::DateTime<chrono::Utc>,
    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    pub updated_at: chrono::DateTime<chrono::Utc>,
    #[serde_as(as = "Option<mongodb::bson::serde_helpers::datetime::FromChrono04DateTime>")]
    pub finished_at: Option<chrono::DateTime<chrono::Utc>>,
}

impl From<&crate::modules::execution::domain::execution_summary::ExecutionSummary>
    for ExecutionSummaryDocument
{
    fn from(
        value: &crate::modules::execution::domain::execution_summary::ExecutionSummary,
    ) -> Self {
        Self {
            archived: value.archived,
            id: value.id,
            retry_of: value.retry_of,
            trigger_revision: value.trigger_revision,
            entry_node_id: value.entry_node_id,
            task_id: value.task_id.clone(),
            workflow_id: value.workflow_id,
            workspace_id: value.workspace_id,
            version: value.version.clone(),
            mode: value.mode.clone(),
            preview: value.preview,
            source_revision: value.source_revision,
            started_by: value.started_by,
            status: value.status.clone(),
            revision: value.revision,
            active_node_id: value.active_node_id.clone(),
            error_code: value.error_code.clone(),
            created_at: value.created_at,
            updated_at: value.updated_at,
            finished_at: value.finished_at,
        }
    }
}

impl From<ExecutionSummaryDocument>
    for crate::modules::execution::domain::execution_summary::ExecutionSummary
{
    fn from(value: ExecutionSummaryDocument) -> Self {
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
            error_code: value.error_code,
            created_at: value.created_at,
            updated_at: value.updated_at,
            finished_at: value.finished_at,
        }
    }
}

impl ExecutionDocument {
    pub(crate) fn into_domain(self) -> crate::modules::execution::domain::execution::Execution {
        self.into()
    }
}
