use crate::modules::{
    node_catalog::domain::node_type::NodeType,
    workflow::application::workflow_repository::WorkflowRepositoryError,
};
use async_trait::async_trait;

#[async_trait]
pub trait NodeTypeRepository: Send + Sync {
    async fn list(
        &self,
        workspace: crate::shared::types::id::WorkspaceId,
        all: bool,
    ) -> Result<Vec<NodeType>, WorkflowRepositoryError>;
    async fn get(
        &self,
        workspace: crate::shared::types::id::WorkspaceId,
        name: &str,
        version: u32,
    ) -> Result<Option<NodeType>, WorkflowRepositoryError>;
    async fn save(
        &self,
        definition: &NodeType,
        actor: crate::shared::types::id::UserId,
        previous_revision: Option<i64>,
        event: crate::modules::audit::domain::AuditEvent,
    ) -> Result<NodeType, WorkflowRepositoryError>;
}
