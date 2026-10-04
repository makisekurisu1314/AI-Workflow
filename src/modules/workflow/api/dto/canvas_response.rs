use crate::modules::workflow::api::dto::workflow_response::WorkflowResponse;
use crate::modules::workflow::domain::{Edge, Node, Workflow};
use serde::Serialize;

#[derive(Serialize)]
pub struct CanvasResponse {
    workflow: WorkflowResponse,
    nodes: Vec<Node>,
    edges: Vec<Edge>,
}

impl From<Workflow> for CanvasResponse {
    fn from(mut workflow: Workflow) -> Self {
        let nodes = std::mem::take(&mut workflow.nodes);
        let edges = std::mem::take(&mut workflow.edges);
        Self {
            workflow: WorkflowResponse::from(workflow),
            nodes,
            edges,
        }
    }
}
