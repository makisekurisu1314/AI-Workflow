use serde_with::serde_as;

#[serde_as]
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct NotificationDocument {
    pub id: crate::shared::types::id::NotificationId,
    pub recipient_id: crate::shared::types::id::UserId,
    pub actor_id: Option<crate::shared::types::id::UserId>,
    pub kind: crate::modules::notification::domain::NotificationKind,
    pub workspace_id: crate::shared::types::id::WorkspaceId,
    pub resource_type: String,
    pub resource_id: String,
    pub source_event_id: String,
    pub deleted: bool,
    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    pub created_at: chrono::DateTime<chrono::Utc>,
    #[serde_as(as = "Option<mongodb::bson::serde_helpers::datetime::FromChrono04DateTime>")]
    pub read_at: Option<chrono::DateTime<chrono::Utc>>,
}

impl From<&crate::modules::notification::domain::Notification> for NotificationDocument {
    fn from(value: &crate::modules::notification::domain::Notification) -> Self {
        Self {
            id: value.id,
            recipient_id: value.recipient_id,
            actor_id: value.actor_id.clone(),
            kind: value.kind.clone(),
            workspace_id: value.workspace_id,
            resource_type: value.resource_type.clone(),
            resource_id: value.resource_id.clone(),
            source_event_id: value.source_event_id.clone(),
            deleted: value.deleted,
            created_at: value.created_at,
            read_at: value.read_at,
        }
    }
}

impl From<NotificationDocument> for crate::modules::notification::domain::Notification {
    fn from(value: NotificationDocument) -> Self {
        Self {
            id: value.id,
            recipient_id: value.recipient_id,
            actor_id: value.actor_id,
            kind: value.kind,
            workspace_id: value.workspace_id,
            resource_type: value.resource_type,
            resource_id: value.resource_id,
            source_event_id: value.source_event_id,
            deleted: value.deleted,
            created_at: value.created_at,
            read_at: value.read_at,
        }
    }
}

impl NotificationDocument {
    pub(crate) fn into_domain(self) -> crate::modules::notification::domain::Notification {
        self.into()
    }
}
