use crate::modules::workflow::api::dto::workflow_response::WorkflowResponse;
use crate::modules::workflow::domain::{Edge, Node, Workflow};
use crate::{api::allowed_actions::ActionContext, app::state::AppState, shared::types::id::UserId};
use serde::Serialize;

#[derive(Serialize)]
pub struct CanvasResponse {
    workflow: WorkflowResponse,
    nodes: Vec<Node>,
    edges: Vec<Edge>,
    inputs: crate::modules::workflow::domain::input_contract::InputContract,
}

impl From<Workflow> for CanvasResponse {
    fn from(mut workflow: Workflow) -> Self {
        let nodes = std::mem::take(&mut workflow.nodes);
        let edges = std::mem::take(&mut workflow.edges);
        let inputs = std::mem::take(&mut workflow.inputs);
        Self {
            workflow: WorkflowResponse::from(workflow),
            nodes,
            edges,
            inputs,
        }
    }
}

impl CanvasResponse {
    pub(crate) async fn for_actor(workflow: Workflow, state: &AppState, actor: UserId) -> Self {
        let mut response = Self::from(workflow);
        response.workflow = response
            .workflow
            .with_actions(&mut ActionContext::new(state, actor), actor)
            .await;
        response
    }
}
