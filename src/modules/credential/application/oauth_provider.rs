use super::oauth_store::OAuthError;
use crate::modules::credential::domain::oauth::OAuthGrant;

#[async_trait::async_trait]
pub trait OAuthProvider: Send + Sync {
    fn authorization_url(&self, state: &str, challenge: &str) -> String;
    async fn exchange(&self, code: &str, verifier: &str) -> Result<OAuthGrant, OAuthError>;
    async fn refresh(&self, token: &str) -> Result<OAuthGrant, OAuthError>;
    async fn account(&self, access_token: &str) -> Result<(String, String), OAuthError>;
}
