use async_trait::async_trait;

use crate::{
    modules::identity::domain::{auth::TokenPurpose, user::User},
    shared::types::id::UserId,
};

pub struct ConsumedUserToken {
    pub user: User,
    pub correlation_id: Option<String>,
}

#[async_trait]
pub trait UserRepository: Send + Sync {
    async fn find_by_ids(&self, ids: &[UserId]) -> Result<Vec<User>, UserRepositoryError>;
    async fn invalidate_sessions(
        &self,
        user: &User,
        version: &str,
    ) -> Result<bool, UserRepositoryError>;

    async fn find_by_google_sub(&self, sub: &str) -> Result<Option<User>, UserRepositoryError>;

    async fn change_password(
        &self,
        user: &User,
        password_hash: &str,
        credential_version: &str,
    ) -> Result<bool, UserRepositoryError>;

    async fn link_google(
        &self,
        user: &User,
        sub: &str,
        credential_version: &str,
    ) -> Result<bool, UserRepositoryError>;

    async fn request_email_change(
        &self,
        user: &User,
        email: &str,
        token_hash: &str,
        expires_at: i64,
        correlation_id: &str,
    ) -> Result<bool, UserRepositoryError>;

    async fn confirm_email_change(
        &self,
        token_hash: &str,
        credential_version: &str,
    ) -> Result<Option<ConsumedUserToken>, UserRepositoryError>;

    async fn update_profile(
        &self,
        user_id: UserId,
        name: &str,
        avatar: Option<&str>,
    ) -> Result<Option<User>, UserRepositoryError>;

    async fn set_token(
        &self,
        user: &User,
        purpose: TokenPurpose,
        token_hash: &str,
        expires_at: i64,
        correlation_id: &str,
    ) -> Result<bool, UserRepositoryError>;

    async fn consume_token(
        &self,
        purpose: TokenPurpose,
        token_hash: &str,
        password_hash: Option<&str>,
    ) -> Result<Option<ConsumedUserToken>, UserRepositoryError>;

    async fn create(&self, user: &User) -> Result<User, UserRepositoryError>;

    async fn find_by_email(&self, email: &str) -> Result<Option<User>, UserRepositoryError>;

    async fn find_by_id(&self, user_id: UserId) -> Result<Option<User>, UserRepositoryError>;
}

#[derive(Debug)]
pub enum UserRepositoryError {
    DuplicateEmail,
    Storage(String),
}

impl std::fmt::Display for UserRepositoryError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::DuplicateEmail => {
                write!(formatter, "email already registered")
            }
            Self::Storage(message) => {
                write!(formatter, "storage error: {message}")
            }
        }
    }
}

impl std::error::Error for UserRepositoryError {}
