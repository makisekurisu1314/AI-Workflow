use async_trait::async_trait;

use crate::{
    modules::{
        node_catalog::domain::node_type::NodeType, workflow::domain::Workflow,
        workspace::domain::Workspace,
    },
    shared::types::id::{CredentialId, UserId},
};

use super::workflow_repository::WorkflowRepositoryError;

pub struct ValidatedSnapshot {
    pub node_definitions: Vec<NodeType>,
    pub credential_ids: Vec<CredentialId>,
}

#[async_trait]
pub trait WorkflowSnapshotValidator: Send + Sync {
    type Transaction: Send;

    async fn validate(
        &self,
        workflow: &Workflow,
        actor: UserId,
        workspace: &Workspace,
        transaction: &mut Self::Transaction,
    ) -> Result<ValidatedSnapshot, WorkflowRepositoryError>;
}
