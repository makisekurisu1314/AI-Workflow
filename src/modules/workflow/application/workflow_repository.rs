use async_trait::async_trait;

use crate::{
    modules::{
        audit::domain::AuditEvent,
        workflow::domain::{Workflow, entities::WorkflowFolder},
        workspace::domain::WorkspacePermission,
    },
    shared::types::id::{NodeId, UserId, WorkflowFolderId, WorkflowId, WorkspaceId},
};

#[derive(serde::Deserialize)]
pub struct CanvasPresence {
    pub actor: UserId,
    pub node_id: Option<NodeId>,
}

#[async_trait]
pub trait WorkflowRepository: Send + Sync {
    async fn list_folders(
        &self,
        workspace: WorkspaceId,
        after: Option<WorkflowFolderId>,
        limit: u32,
    ) -> Result<Vec<WorkflowFolder>, WorkflowRepositoryError>;
    async fn create_folder(
        &self,
        folder: &WorkflowFolder,
        actor: UserId,
        event: AuditEvent,
    ) -> Result<(), WorkflowRepositoryError>;
    async fn rename_folder(
        &self,
        folder: &WorkflowFolder,
        actor: UserId,
        event: AuditEvent,
    ) -> Result<(), WorkflowRepositoryError>;
    async fn delete_folder(
        &self,
        workspace: WorkspaceId,
        folder: WorkflowFolderId,
        actor: UserId,
        event: AuditEvent,
    ) -> Result<(), WorkflowRepositoryError>;
    async fn move_to_folder(
        &self,
        workflow: &Workflow,
        folder: Option<WorkflowFolderId>,
        actor: UserId,
        event: AuditEvent,
    ) -> Result<Workflow, WorkflowRepositoryError>;
    async fn publish(
        &self,
        workflow: WorkflowId,
        actor: UserId,
        revision: i64,
        note: Option<String>,
        event: AuditEvent,
    ) -> Result<crate::modules::workflow::domain::version::WorkflowVersion, WorkflowRepositoryError>;
    async fn versions(
        &self,
        workflow: WorkflowId,
        before: Option<u32>,
        limit: u32,
    ) -> Result<
        Vec<crate::modules::workflow::domain::version::WorkflowVersionSummary>,
        WorkflowRepositoryError,
    >;
    async fn version(
        &self,
        workflow: WorkflowId,
        version: u32,
    ) -> Result<
        Option<crate::modules::workflow::domain::version::WorkflowVersion>,
        WorkflowRepositoryError,
    >;

    async fn create(
        &self,
        workflow: &Workflow,
        actor: UserId,
        event: AuditEvent,
    ) -> Result<Workflow, WorkflowRepositoryError>;
    async fn find_by_id(&self, id: WorkflowId)
    -> Result<Option<Workflow>, WorkflowRepositoryError>;
    async fn list(
        &self,
        workspace: WorkspaceId,
        after: Option<WorkflowId>,
        limit: u32,
    ) -> Result<Vec<(Workflow, WorkflowTriggerStatus)>, WorkflowRepositoryError>;
    async fn update_canvas_presence(
        &self,
        workflow: WorkflowId,
        actor: UserId,
        node_id: Option<NodeId>,
    ) -> Result<Vec<CanvasPresence>, WorkflowRepositoryError>;
    async fn save(
        &self,
        workflow: &Workflow,
        actor: UserId,
        permission: WorkspacePermission,
        write: WorkflowWrite,
        event: AuditEvent,
    ) -> Result<Workflow, WorkflowRepositoryError>;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkflowTriggerStatus {
    Draft,
    ManualOnly,
    Enabled,
    Disabled,
    Unavailable,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum WorkflowWrite {
    Create,
    Metadata,
    Delete,
    Inputs,
    Canvas,
    Restore,
}

#[derive(Debug)]
pub enum WorkflowRepositoryError {
    AlreadyPublished,
    VersionNotFound,
    VersionCapacity,
    FolderNotFound,
    FolderNameTaken,
    Storage,
    NotFound,
    Forbidden,
    PermissionRequired(&'static str),
    CredentialPermissionRequired,
    CredentialUseRequired,
    Conflict,
    InvalidInput,
    InvalidGraph(&'static str),
    NodeNotFound,
    EdgeNotFound,
    NotDraft,
    DefinitionInvalid(&'static str),
    DefinitionNotFound,
    DefinitionState,
    NodeSettings(Vec<crate::modules::node_catalog::domain::node_type::NodeIssue>),
    TransactionsRequired,
}

impl std::fmt::Display for WorkflowRepositoryError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{self:?}")
    }
}

impl std::error::Error for WorkflowRepositoryError {}
