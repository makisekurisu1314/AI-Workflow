use crate::{
    modules::{
        audit::domain::AuditEvent,
        credential::domain::{Credential, EncryptedSecret},
    },
    shared::types::id::{CredentialId, UserId, WorkspaceId},
};
use async_trait::async_trait;

#[derive(Debug)]
pub enum CredentialError {
    InvalidInput,
    NotFound,
    Forbidden,
    Conflict,
    InUse,
    Capacity,
    TransactionsRequired,
    Storage,
}

pub enum CredentialChange {
    Create(Credential),
    Update {
        id: CredentialId,
        revision: i64,
        name: String,
        secret: Option<EncryptedSecret>,
    },
    Delete {
        id: CredentialId,
        revision: i64,
    },
}

#[async_trait]
pub trait CredentialRepository: Send + Sync {
    async fn list(
        &self,
        workspace: WorkspaceId,
        after: Option<CredentialId>,
        limit: u32,
        criteria: crate::modules::credential::domain::CredentialFilter,
    ) -> Result<Vec<Credential>, CredentialError>;
    async fn get(
        &self,
        workspace: WorkspaceId,
        id: CredentialId,
    ) -> Result<Option<Credential>, CredentialError>;
    async fn change(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        change: CredentialChange,
        event: AuditEvent,
    ) -> Result<Credential, CredentialError>;
}
