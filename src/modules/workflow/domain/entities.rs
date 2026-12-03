use std::collections::HashMap;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::shared::types::id::{EdgeId, NodeId, UserId, WorkflowFolderId, WorkflowId, WorkspaceId};

#[derive(Debug, Serialize, Deserialize)]
pub struct WorkflowFolder {
    pub id: WorkflowFolderId,
    pub workspace_id: WorkspaceId,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Node {
    pub id: NodeId,
    pub node_type: String,
    pub node_type_version: u32,
    pub name: String,
    pub position: Position,
    pub setting: serde_json::Map<String, Value>,
    pub bindings: std::collections::BTreeMap<
        String,
        crate::modules::workflow::domain::data_binding::DataBinding,
    >,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Position {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Edge {
    pub id: EdgeId,
    pub source_node_id: NodeId,
    pub target_node_id: NodeId,
    pub source_port: String,
    pub target_port: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum WorkflowStatus {
    Draft,
    Active,
    Paused,
    Archived,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct Workflow {
    pub id: WorkflowId,
    pub workspace_id: WorkspaceId,
    pub created_by: UserId,
    pub name: String,
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub logo_style: Option<crate::shared::logo_style::LogoStyle>,
    pub status: WorkflowStatus,
    pub revision: i64,
    pub published_version: Option<u32>,
    pub folder_id: Option<WorkflowFolderId>,
    pub deleted: bool,
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
    pub variables: HashMap<String, Value>,
    #[serde(default)]
    pub inputs: super::input_contract::InputContract,

    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl Workflow {
    pub fn new(
        workspace_id: WorkspaceId,
        created_by: UserId,
        name: String,
        description: Option<String>,
    ) -> Self {
        let now = Utc::now();

        Self {
            id: WorkflowId::new(),
            workspace_id,
            created_by,
            name,
            description,
            logo_style: None,
            status: WorkflowStatus::Draft,
            revision: 1,
            published_version: None,
            folder_id: None,
            deleted: false,
            nodes: Vec::new(),
            edges: Vec::new(),
            variables: HashMap::new(),
            inputs: Default::default(),

            created_at: now,
            updated_at: now,
        }
    }
}
