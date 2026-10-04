use crate::{
    modules::notification::domain::{Notification, NotificationKind},
    shared::types::id::{NotificationId, UserId, WorkspaceId},
};
use chrono::{DateTime, Utc};
use serde::Serialize;

#[derive(Serialize)]
pub struct NotificationResponse {
    pub id: NotificationId,
    pub actor_id: Option<UserId>,
    pub kind: NotificationKind,
    pub workspace_id: WorkspaceId,
    pub resource_type: String,
    pub resource_id: String,
    pub created_at: DateTime<Utc>,
    pub read_at: Option<DateTime<Utc>>,
}
impl From<Notification> for NotificationResponse {
    fn from(value: Notification) -> Self {
        Self {
            id: value.id,
            actor_id: value.actor_id,
            kind: value.kind,
            workspace_id: value.workspace_id,
            resource_type: value.resource_type,
            resource_id: value.resource_id,
            created_at: value.created_at,
            read_at: value.read_at,
        }
    }
}
