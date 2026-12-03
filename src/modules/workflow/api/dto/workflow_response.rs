use crate::modules::workflow::application::workflow_repository::WorkflowTriggerStatus;
use crate::{
    api::allowed_actions::{ActionContext, AllowedActions, workflow_actions},
    app::state::AppState,
};
use serde::Serialize;

use crate::{
    modules::workflow::domain::{Workflow, WorkflowStatus},
    shared::types::id::{UserId, WorkflowFolderId, WorkflowId, WorkspaceId},
};

#[derive(Serialize)]
pub struct WorkflowResponse {
    allowed_actions: AllowedActions,
    id: WorkflowId,
    workspace_id: WorkspaceId,
    created_by: UserId,
    name: String,
    description: Option<String>,
    logo_style: Option<crate::shared::logo_style::LogoStyle>,
    status: WorkflowStatus,
    revision: i64,
    published_version: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) trigger_status: Option<WorkflowTriggerStatus>,
    folder_id: Option<WorkflowFolderId>,
    created_at: chrono::DateTime<chrono::Utc>,
    updated_at: chrono::DateTime<chrono::Utc>,
}

impl From<Workflow> for WorkflowResponse {
    fn from(workflow: Workflow) -> Self {
        Self {
            allowed_actions: vec![],
            id: workflow.id,
            workspace_id: workflow.workspace_id,
            created_by: workflow.created_by,
            name: workflow.name,
            description: workflow.description,
            logo_style: workflow.logo_style,
            status: workflow.status,
            revision: workflow.revision,
            published_version: workflow.published_version,
            trigger_status: None,
            folder_id: workflow.folder_id,
            created_at: workflow.created_at,
            updated_at: workflow.updated_at,
        }
    }
}

impl WorkflowResponse {
    pub(crate) async fn with_actions(
        mut self,
        context: &mut ActionContext<'_>,
        actor: UserId,
    ) -> Self {
        self.allowed_actions = workflow_actions(
            context.workspace(self.workspace_id).await,
            actor,
            self.published_version.is_some(),
        );
        self
    }

    pub(crate) async fn for_actor(workflow: Workflow, state: &AppState, actor: UserId) -> Self {
        Self::from(workflow)
            .with_actions(&mut ActionContext::new(state, actor), actor)
            .await
    }
}
