use super::EncryptedSecret;
use crate::shared::types::id::{CredentialId, OAuthAuthorizationId, UserId, WorkspaceId};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OAuthState {
    Connected,
    Refreshing,
    ReauthRequired,
    Disconnected,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct OAuthMetadata {
    pub provider: String,
    pub state: OAuthState,
    pub account_id: String,
    pub account_name: String,
    pub scopes: Vec<String>,
    pub refreshable: bool,
    pub expires_at: Option<DateTime<Utc>>,
    pub refresh_expires_at: Option<DateTime<Utc>>,
    pub reason: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub struct OAuthTokens {
    pub access_token: String,
    pub refresh_token: Option<String>,
}

pub struct OAuthGrant {
    pub tokens: OAuthTokens,
    pub scopes: Vec<String>,
    pub expires_at: Option<DateTime<Utc>>,
    pub refresh_expires_at: Option<DateTime<Utc>>,
}

#[derive(Clone)]
pub struct AuthorizationSession {
    pub provider: String,
    pub id: OAuthAuthorizationId,
    pub workspace_id: WorkspaceId,
    pub actor: UserId,
    pub credential_id: CredentialId,
    pub revision: Option<i64>,
    pub name: String,
    pub state: String,
    pub state_hash: Option<String>,
    pub verifier: Option<EncryptedSecret>,
    pub code: Option<EncryptedSecret>,
    pub expires_at: DateTime<Utc>,
}

#[derive(Serialize)]
pub struct AuthorizationStart {
    pub id: OAuthAuthorizationId,
    pub authorization_url: String,
    pub expires_at: DateTime<Utc>,
}

pub struct OAuthAccess {
    pub secret: String,
    pub revision: i64,
}
