use async_trait::async_trait;
use mongodb::ClientSession;

use crate::{
    modules::{
        workflow::{
            application::{
                snapshot_validator::{ValidatedSnapshot, WorkflowSnapshotValidator},
                workflow_repository::WorkflowRepositoryError,
            },
            domain::Workflow,
        },
        workspace::domain::Workspace,
    },
    shared::types::id::UserId,
};

use super::mongo_workflow_repository::{MongoWorkflowRepository, SnapshotCredentialPolicy};

#[async_trait]
impl WorkflowSnapshotValidator for MongoWorkflowRepository {
    type Transaction = ClientSession;

    async fn validate(
        &self,
        workflow: &Workflow,
        actor: UserId,
        workspace: &Workspace,
        transaction: &mut ClientSession,
    ) -> Result<ValidatedSnapshot, WorkflowRepositoryError> {
        let (node_definitions, credentials) = self
            .validate_snapshot(
                workflow,
                actor,
                workspace,
                true,
                SnapshotCredentialPolicy::CheckAtExecution,
                transaction,
            )
            .await?;
        let credential_ids = credentials
            .iter()
            .map(|id| id.parse().map_err(|_| WorkflowRepositoryError::Storage))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(ValidatedSnapshot {
            node_definitions,
            credential_ids,
        })
    }
}
