use crate::modules::{
    node_catalog::domain::node_type::NodeType,
    workflow::domain::{Edge, Node},
};
use crate::shared::types::id::{CredentialId, UserId, WorkflowId, WorkspaceId};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct WorkflowVersionSummary {
    pub workflow_id: WorkflowId,
    pub workspace_id: WorkspaceId,
    pub version: u32,
    pub source_revision: i64,
    pub published_revision: i64,
    pub published_by: UserId,
    pub published_at: DateTime<Utc>,
    pub version_note: Option<String>,
    pub name: String,
    pub description: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct WorkflowVersion {
    #[serde(flatten)]
    pub summary: WorkflowVersionSummary,
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
    pub variables: std::collections::HashMap<String, serde_json::Value>,
    #[serde(default)]
    pub inputs: super::input_contract::InputContract,

    pub node_definitions: Vec<NodeType>,
    pub credential_ids: Vec<CredentialId>,
}
