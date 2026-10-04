use crate::{
    modules::{
        audit::domain::AuditEvent,
        credential::domain::{
            Credential, EncryptedSecret,
            oauth::{AuthorizationSession, OAuthMetadata},
        },
    },
    shared::types::id::{CredentialId, OAuthAuthorizationId, UserId, WorkspaceId},
};

#[derive(Debug)]
pub enum OAuthError {
    InvalidInput,
    NotFound,
    Forbidden,
    Conflict,
    Capacity,
    Storage,
    TransactionsRequired,
    Unavailable,
    Provider,
    ReauthRequired,
}

pub enum AccessClaim {
    Ready(Credential),
    Refresh(Credential),
    Busy,
}

#[async_trait::async_trait]
pub trait OAuthStore: Send + Sync {
    async fn begin(&self, session: AuthorizationSession) -> Result<(), OAuthError>;
    async fn pending(&self, state_hash: &str) -> Result<AuthorizationSession, OAuthError>;
    async fn callback(
        &self,
        id: OAuthAuthorizationId,
        state_hash: &str,
        code: Option<EncryptedSecret>,
    ) -> Result<(), OAuthError>;
    async fn session(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: OAuthAuthorizationId,
        claim: bool,
    ) -> Result<AuthorizationSession, OAuthError>;
    async fn complete(
        &self,
        session: &AuthorizationSession,
        credential: Credential,
        event: AuditEvent,
    ) -> Result<Credential, OAuthError>;
    async fn fail(&self, id: OAuthAuthorizationId) -> Result<(), OAuthError>;
    async fn credential(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: CredentialId,
    ) -> Result<Credential, OAuthError>;
    async fn access(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: CredentialId,
        force: Option<i64>,
    ) -> Result<AccessClaim, OAuthError>;
    async fn refreshed(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: CredentialId,
        revision: i64,
        secret: EncryptedSecret,
        metadata: OAuthMetadata,
        event: AuditEvent,
    ) -> Result<Credential, OAuthError>;
    async fn invalidate(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: CredentialId,
        revision: i64,
        reason: &str,
        event: AuditEvent,
    ) -> Result<(), OAuthError>;
    async fn disconnect(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: CredentialId,
        revision: i64,
        event: AuditEvent,
    ) -> Result<Credential, OAuthError>;
}
