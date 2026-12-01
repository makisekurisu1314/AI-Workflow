use serde::Serialize;

use crate::{
    modules::workflow::domain::{Workflow, WorkflowStatus},
    shared::types::id::{UserId, WorkflowFolderId, WorkflowId, WorkspaceId},
};

#[derive(Serialize)]
pub struct WorkflowResponse {
    id: WorkflowId,
    workspace_id: WorkspaceId,
    created_by: UserId,
    name: String,
    description: Option<String>,
    status: WorkflowStatus,
    revision: i64,
    published_version: Option<u32>,
    folder_id: Option<WorkflowFolderId>,
    created_at: chrono::DateTime<chrono::Utc>,
    updated_at: chrono::DateTime<chrono::Utc>,
}

impl From<Workflow> for WorkflowResponse {
    fn from(workflow: Workflow) -> Self {
        Self {
            id: workflow.id,
            workspace_id: workflow.workspace_id,
            created_by: workflow.created_by,
            name: workflow.name,
            description: workflow.description,
            status: workflow.status,
            revision: workflow.revision,
            published_version: workflow.published_version,
            folder_id: workflow.folder_id,
            created_at: workflow.created_at,
            updated_at: workflow.updated_at,
        }
    }
}
