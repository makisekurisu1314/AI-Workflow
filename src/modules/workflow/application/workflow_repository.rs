use async_trait::async_trait;

use crate::{
    modules::{
        audit::domain::AuditEvent, workflow::domain::Workflow,
        workspace::domain::WorkspacePermission,
    },
    shared::types::id::{UserId, WorkflowId, WorkspaceId},
};

#[async_trait]
pub trait WorkflowRepository: Send + Sync {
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
    ) -> Result<Vec<Workflow>, WorkflowRepositoryError>;
    async fn save(
        &self,
        workflow: &Workflow,
        actor: UserId,
        permission: WorkspacePermission,
        event: AuditEvent,
    ) -> Result<Workflow, WorkflowRepositoryError>;
}

#[derive(Debug)]
pub enum WorkflowRepositoryError {
    AlreadyPublished,
    VersionNotFound,
    VersionCapacity,
    Storage,
    NotFound,
    Forbidden,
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
