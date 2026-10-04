use crate::{modules::identity::domain::user::RefreshSession, shared::types::id::UserId};
use async_trait::async_trait;

#[derive(Debug)]
pub enum RefreshSessionRepositoryError {
    Storage,
    Conflict,
}

#[async_trait]
pub trait RefreshSessionRepository: Send + Sync {
    async fn list_active(
        &self,
        user: UserId,
        credential_tag: &str,
        after: Option<&str>,
        limit: u32,
    ) -> Result<Vec<RefreshSession>, RefreshSessionRepositoryError>;

    async fn revoke_session(
        &self,
        user: UserId,
        session_id: &str,
    ) -> Result<bool, RefreshSessionRepositoryError>;

    async fn create(
        &self,
        session: &RefreshSession,
        auth_method: &str,
    ) -> Result<(), RefreshSessionRepositoryError>;

    async fn find_active(
        &self,
        token_hash: &str,
    ) -> Result<Option<RefreshSession>, RefreshSessionRepositoryError>;

    async fn rotate(
        &self,
        old_hash: &str,
        next_hash: &str,
    ) -> Result<Option<RefreshSession>, RefreshSessionRepositoryError>;

    async fn is_active(
        &self,
        session_id: &str,
        user: UserId,
    ) -> Result<bool, RefreshSessionRepositoryError>;

    async fn revoke_all(
        &self,
        user: UserId,
        credential_tag: Option<&str>,
    ) -> Result<(), RefreshSessionRepositoryError>;
}
