use crate::modules::notification::infrastructure::bson_models::NotificationDocument;
use crate::{
    modules::{
        audit::domain::AuditEvent,
        notification::domain::{Notification, NotificationKind},
    },
    shared::types::id::{NotificationId, UserId, WorkspaceId},
};
use mongodb::{
    ClientSession, Database,
    bson::{self, Document, doc},
};

pub(crate) struct NotificationEvent {
    pub source_event_id: String,
    audit_event_id: String,
    pub actor_id: Option<UserId>,
    pub workspace_id: WorkspaceId,
    pub resource_type: String,
    pub resource_id: String,
    pub occurred_at: chrono::DateTime<chrono::Utc>,
}

impl NotificationEvent {
    pub fn new(
        event: &AuditEvent,
        workspace: WorkspaceId,
        resource: &str,
        id: impl ToString,
    ) -> Self {
        Self {
            source_event_id: event.id.clone(),
            audit_event_id: event.id.clone(),
            actor_id: event.actor.id.as_ref().and_then(|id| id.parse().ok()),
            workspace_id: workspace,
            resource_type: resource.to_owned(),
            resource_id: id.to_string(),
            occurred_at: event.occurred_at,
        }
    }

    pub async fn write(
        &self,
        database: &Database,
        session: &mut ClientSession,
        recipients: &[(UserId, NotificationKind)],
    ) -> mongodb::error::Result<()> {
        let mut seen = Vec::new();
        for &(recipient_id, kind) in recipients {
            if Some(recipient_id) == self.actor_id || seen.contains(&(recipient_id, kind)) {
                continue;
            }
            seen.push((recipient_id, kind));
            let preferences = database
                .collection::<Document>("notification_preferences")
                .find_one(doc! {"_id":recipient_id.to_string()})
                .session(&mut *session)
                .await?;
            let preferences: crate::modules::notification::domain::NotificationPreferences =
                match preferences.and_then(|mut value| value.remove("preferences")) {
                    Some(value) => {
                        bson::deserialize_from_bson(value).map_err(mongodb::error::Error::custom)?
                    }
                    None => Default::default(),
                };
            let enabled = !preferences.disabled_kinds.contains(&kind);
            let notification = Notification {
                id: NotificationId::new(),
                recipient_id,
                actor_id: self.actor_id,
                kind,
                workspace_id: self.workspace_id,
                resource_type: self.resource_type.clone(),
                resource_id: self.resource_id.clone(),
                source_event_id: self.source_event_id.clone(),
                deleted: false,
                created_at: self.occurred_at,
                read_at: None,
            };
            let mut document =
                bson::serialize_to_document(&NotificationDocument::from(&notification))
                    .map_err(mongodb::error::Error::custom)?;
            document.insert("audit_event_id", &self.audit_event_id);
            document.insert("in_app", enabled && preferences.in_app);
            document.insert(
                "email_status",
                if enabled && preferences.email {
                    "pending"
                } else {
                    "skipped"
                },
            );
            document.insert("email_attempts", 0_i64);
            document.insert("email_next_at", bson::DateTime::now());
            database.collection::<Document>("notifications").update_one(doc! {"source_event_id": &self.source_event_id, "recipient_id": recipient_id.to_string(), "kind": bson::serialize_to_bson(&kind).map_err(mongodb::error::Error::custom)?}, doc! {"$setOnInsert": document}).upsert(true).session(&mut *session).await?;
        }
        Ok(())
    }
}
