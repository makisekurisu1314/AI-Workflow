use serde_with::serde_as;

#[serde_as]
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct WorkflowDocument {
    pub id: crate::shared::types::id::WorkflowId,
    pub workspace_id: crate::shared::types::id::WorkspaceId,
    pub created_by: crate::shared::types::id::UserId,
    pub name: String,
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub logo_style: Option<crate::shared::logo_style::LogoStyle>,
    pub status: crate::modules::workflow::domain::entities::WorkflowStatus,
    pub revision: i64,
    pub published_version: Option<u32>,
    pub folder_id: Option<crate::shared::types::id::WorkflowFolderId>,
    pub deleted: bool,
    pub nodes: Vec<crate::modules::workflow::domain::entities::Node>,
    pub edges: Vec<crate::modules::workflow::domain::entities::Edge>,
    pub variables: std::collections::HashMap<String, serde_json::Value>,
    #[serde(default)]
    pub inputs: crate::modules::workflow::domain::input_contract::InputContract,

    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    pub created_at: chrono::DateTime<chrono::Utc>,
    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    pub updated_at: chrono::DateTime<chrono::Utc>,
}

impl From<&crate::modules::workflow::domain::entities::Workflow> for WorkflowDocument {
    fn from(value: &crate::modules::workflow::domain::entities::Workflow) -> Self {
        Self {
            id: value.id,
            workspace_id: value.workspace_id,
            created_by: value.created_by,
            name: value.name.clone(),
            description: value.description.clone(),
            logo_style: value.logo_style.clone(),
            status: value.status.clone(),
            revision: value.revision,
            published_version: value.published_version.clone(),
            folder_id: value.folder_id,
            deleted: value.deleted,
            nodes: value.nodes.clone(),
            edges: value.edges.clone(),
            variables: value.variables.clone(),
            inputs: value.inputs.clone(),

            created_at: value.created_at,
            updated_at: value.updated_at,
        }
    }
}

impl From<WorkflowDocument> for crate::modules::workflow::domain::entities::Workflow {
    fn from(value: WorkflowDocument) -> Self {
        Self {
            id: value.id,
            workspace_id: value.workspace_id,
            created_by: value.created_by,
            name: value.name,
            description: value.description,
            logo_style: value.logo_style,
            status: value.status,
            revision: value.revision,
            published_version: value.published_version,
            folder_id: value.folder_id,
            deleted: value.deleted,
            nodes: value.nodes,
            edges: value.edges,
            variables: value.variables,
            inputs: value.inputs,

            created_at: value.created_at,
            updated_at: value.updated_at,
        }
    }
}

#[serde_as]
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct WorkflowVersionSummaryDocument {
    pub workflow_id: crate::shared::types::id::WorkflowId,
    pub workspace_id: crate::shared::types::id::WorkspaceId,
    pub version: u32,
    pub source_revision: i64,
    pub published_revision: i64,
    pub published_by: crate::shared::types::id::UserId,
    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    pub published_at: chrono::DateTime<chrono::Utc>,
    pub version_note: Option<String>,
    pub name: String,
    pub description: Option<String>,
}

impl From<&crate::modules::workflow::domain::version::WorkflowVersionSummary>
    for WorkflowVersionSummaryDocument
{
    fn from(value: &crate::modules::workflow::domain::version::WorkflowVersionSummary) -> Self {
        Self {
            workflow_id: value.workflow_id,
            workspace_id: value.workspace_id,
            version: value.version,
            source_revision: value.source_revision,
            published_revision: value.published_revision,
            published_by: value.published_by,
            published_at: value.published_at,
            version_note: value.version_note.clone(),
            name: value.name.clone(),
            description: value.description.clone(),
        }
    }
}

impl From<WorkflowVersionSummaryDocument>
    for crate::modules::workflow::domain::version::WorkflowVersionSummary
{
    fn from(value: WorkflowVersionSummaryDocument) -> Self {
        Self {
            workflow_id: value.workflow_id,
            workspace_id: value.workspace_id,
            version: value.version,
            source_revision: value.source_revision,
            published_revision: value.published_revision,
            published_by: value.published_by,
            published_at: value.published_at,
            version_note: value.version_note,
            name: value.name,
            description: value.description,
        }
    }
}

#[serde_as]
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct WorkflowVersionDocument {
    #[serde(flatten)]
    pub summary: WorkflowVersionSummaryDocument,
    pub nodes: Vec<crate::modules::workflow::domain::Node>,
    pub edges: Vec<crate::modules::workflow::domain::Edge>,
    pub variables: std::collections::HashMap<String, serde_json::Value>,
    #[serde(default)]
    pub inputs: crate::modules::workflow::domain::input_contract::InputContract,

    pub node_definitions: Vec<crate::modules::node_catalog::domain::node_type::NodeType>,
    pub credential_ids: Vec<crate::shared::types::id::CredentialId>,
}

impl From<&crate::modules::workflow::domain::version::WorkflowVersion> for WorkflowVersionDocument {
    fn from(value: &crate::modules::workflow::domain::version::WorkflowVersion) -> Self {
        Self {
            summary: WorkflowVersionSummaryDocument::from(&value.summary),
            nodes: value.nodes.clone(),
            edges: value.edges.clone(),
            variables: value.variables.clone(),
            inputs: value.inputs.clone(),

            node_definitions: value.node_definitions.clone(),
            credential_ids: value.credential_ids.clone(),
        }
    }
}

impl From<WorkflowVersionDocument> for crate::modules::workflow::domain::version::WorkflowVersion {
    fn from(value: WorkflowVersionDocument) -> Self {
        Self {
            summary: value.summary.into(),
            nodes: value.nodes,
            edges: value.edges,
            variables: value.variables,
            inputs: value.inputs,

            node_definitions: value.node_definitions,
            credential_ids: value.credential_ids,
        }
    }
}

impl WorkflowDocument {
    pub(crate) fn into_domain(self) -> crate::modules::workflow::domain::entities::Workflow {
        self.into()
    }
}

impl WorkflowVersionDocument {
    pub(crate) fn into_domain(self) -> crate::modules::workflow::domain::version::WorkflowVersion {
        self.into()
    }
}
