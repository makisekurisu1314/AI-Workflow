use crate::modules::node_catalog::api::dto::node_type_response::NodeTypeResponse;
use crate::{
    api::allowed_actions::{ActionContext, AllowedActions, workflow_actions},
    app::state::AppState,
};
use crate::{
    modules::workflow::domain::{
        Edge, Node,
        version::{WorkflowVersion, WorkflowVersionSummary},
    },
    shared::types::id::{CredentialId, UserId, WorkflowId, WorkspaceId},
};
use serde::Serialize;

#[derive(Serialize)]
pub struct VersionSummaryResponse {
    workflow_id: WorkflowId,
    workspace_id: WorkspaceId,
    version: u32,
    source_revision: i64,
    published_revision: i64,
    published_by: UserId,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) published_by_name: Option<String>,
    published_at: chrono::DateTime<chrono::Utc>,
    version_note: Option<String>,
    name: String,
    description: Option<String>,
}

impl From<WorkflowVersionSummary> for VersionSummaryResponse {
    fn from(value: WorkflowVersionSummary) -> Self {
        Self {
            workflow_id: value.workflow_id,
            workspace_id: value.workspace_id,
            version: value.version,
            source_revision: value.source_revision,
            published_revision: value.published_revision,
            published_by: value.published_by,
            published_by_name: None,
            published_at: value.published_at,
            version_note: value.version_note,
            name: value.name,
            description: value.description,
        }
    }
}

#[derive(Serialize)]
pub struct VersionResponse {
    allowed_actions: AllowedActions,
    #[serde(flatten)]
    summary: VersionSummaryResponse,
    nodes: Vec<Node>,
    edges: Vec<Edge>,
    variables: std::collections::HashMap<String, serde_json::Value>,
    inputs: crate::modules::workflow::domain::input_contract::InputContract,

    node_definitions: Vec<NodeTypeResponse>,
    credential_ids: Vec<CredentialId>,
}

impl From<WorkflowVersion> for VersionResponse {
    fn from(value: WorkflowVersion) -> Self {
        Self {
            allowed_actions: vec![],
            summary: value.summary.into(),
            nodes: value.nodes,
            edges: value.edges,
            variables: value.variables,
            inputs: value.inputs,

            node_definitions: value.node_definitions.into_iter().map(Into::into).collect(),
            credential_ids: value.credential_ids,
        }
    }
}

#[derive(serde::Serialize)]
pub struct RestoredDraftResponse {
    #[serde(flatten)]
    canvas: super::canvas_response::CanvasResponse,
    variables: std::collections::HashMap<String, serde_json::Value>,
}

impl VersionResponse {
    pub(crate) async fn for_actor(
        version: WorkflowVersion,
        state: &AppState,
        actor: UserId,
    ) -> Self {
        let mut context = ActionContext::new(state, actor);
        let mut response = Self::from(version);
        response.allowed_actions = workflow_actions(
            context.workspace(response.summary.workspace_id).await,
            actor,
            true,
        );
        response
    }
}

impl RestoredDraftResponse {
    pub(crate) async fn for_actor(
        workflow: crate::modules::workflow::domain::Workflow,
        state: &AppState,
        actor: UserId,
    ) -> Self {
        let variables = workflow.variables.clone();
        Self {
            canvas: super::canvas_response::CanvasResponse::for_actor(workflow, state, actor).await,
            variables,
        }
    }
}
