use crate::modules::identity::domain::user::RefreshSession;

use serde::Serialize;

#[derive(Serialize)]
pub struct SessionResponse {
    pub session_id: String,
    pub user_agent: Option<String>,
    pub created_at: i64,
    pub last_used_at: i64,
    pub expires_at: i64,
    pub is_current: bool,
}

impl SessionResponse {
    pub fn new(session: RefreshSession, current_session_id: &str) -> Self {
        Self {
            is_current: session.session_id == current_session_id,
            session_id: session.session_id,
            user_agent: session.user_agent,
            created_at: session.created_at,
            last_used_at: session.last_used_at,
            expires_at: session.expires_at,
        }
    }
}
