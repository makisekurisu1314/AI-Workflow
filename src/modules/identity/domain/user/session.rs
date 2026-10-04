use crate::shared::types::id::UserId;
use serde::{Deserialize, Serialize};
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RefreshSession {
    pub token_hash: String,
    pub user_id: UserId,
    pub session_id: String,
    pub credential_tag: String,
    pub expires_at: i64,
    pub revoked_at: Option<i64>,
    pub user_agent: Option<String>,
    pub created_at: i64,
    pub last_used_at: i64,
}
