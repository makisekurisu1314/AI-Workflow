use crate::modules::notification::infrastructure::bson_models::NotificationDocument;
use crate::modules::{
    audit::infrastructure::audit_outbox,
    notification::infrastructure::mongo_notification_repository::MongoNotificationRepository,
};
use crate::{
    app::config::NotificationConfig,
    modules::{
        audit::domain::{ActorKind, AuditEvent, AuditOutcome, action},
        notification::{
            application::notification_repository::NotificationError as Error,
            domain::{Notification, NotificationEmailJob, NotificationPreferences},
        },
    },
    shared::types::id::UserId,
};
use mongodb::{
    bson::{self, Document, doc},
    options::ReturnDocument,
};
fn storage(_: mongodb::error::Error) -> Error {
    Error::Storage
}
impl MongoNotificationRepository {
    pub(super) async fn load_preferences(
        &self,
        actor: UserId,
    ) -> Result<NotificationPreferences, Error> {
        let document = self
            .database
            .collection::<Document>("notification_preferences")
            .find_one(doc! {"_id":actor.to_string()})
            .await
            .map_err(storage)?;
        match document.and_then(|mut value| value.remove("preferences")) {
            Some(value) => bson::deserialize_from_bson(value).map_err(|_| Error::Storage),
            None => Ok(Default::default()),
        }
    }
    pub(super) async fn store_preferences(
        &self,
        actor: UserId,
        preferences: NotificationPreferences,
        event: AuditEvent,
    ) -> Result<(), Error> {
        let preferences = bson::serialize_to_document(&preferences).map_err(|_| Error::Storage)?;
        let update = audit_outbox::append(doc! {"$set":{"preferences":preferences}}, &event, false)
            .map_err(storage)?;
        self.database.collection::<Document>("notification_preferences").update_one(audit_outbox::bounded(doc! {"_id":actor.to_string()}),update).upsert(true).await.map_err(|error| {
            if matches!(*error.kind,mongodb::error::ErrorKind::Write(ref value) if matches!(value,mongodb::error::WriteFailure::WriteError(error) if error.code == 11000)) { Error::Conflict } else { Error::Storage }
        })?;
        Ok(())
    }
    pub(super) async fn claim_delivery(
        &self,
        max_attempts: u64,
    ) -> Result<Option<NotificationEmailJob>, Error> {
        let now = bson::DateTime::now();
        let lease = ulid::Ulid::generate().to_string();
        let until =
            bson::DateTime::from_chrono(chrono::Utc::now() + chrono::Duration::seconds(120));
        let filter = audit_outbox::bounded(
            doc! {"purged":{"$ne":true},"email_status":{"$in":["pending","sending"]},"email_next_at":{"$lte":now}},
        );
        let document = self.database.collection::<Document>("notifications").find_one_and_update(filter,doc! {"$set":{"email_status":"sending","email_lease":&lease,"email_next_at":until},"$inc":{"email_attempts":1_i64}}).sort(doc! {"email_next_at":1}).return_document(ReturnDocument::After).await.map_err(storage)?;
        let Some(document) = document else {
            return Ok(None);
        };
        let attempts = document
            .get_i64("email_attempts")
            .map_err(|_| Error::Storage)?;
        let notification: Notification =
            bson::deserialize_from_document::<NotificationDocument>(document)
                .map(Into::into)
                .map_err(|_| Error::Storage)?;
        let job = NotificationEmailJob {
            notification,
            lease,
            attempts,
        };
        if attempts > max_attempts as i64 {
            self.complete_delivery(&job, "failed", max_attempts).await?;
            return Ok(None);
        }
        Ok(Some(job))
    }
    pub(super) async fn complete_delivery(
        &self,
        job: &NotificationEmailJob,
        outcome: &str,
        max_attempts: u64,
    ) -> Result<(), Error> {
        let state = if outcome == "failed" && job.attempts < max_attempts as i64 {
            "pending"
        } else {
            outcome
        };
        let delay = (30_i64 * 2_i64.pow(job.attempts.min(7) as u32)).min(3600);
        let next =
            bson::DateTime::from_chrono(chrono::Utc::now() + chrono::Duration::seconds(delay));
        let mut event = AuditEvent::new(
            action::NOTIFICATION_EMAIL_DELIVERY,
            if outcome == "sent" {
                AuditOutcome::Success
            } else if outcome == "skipped" {
                AuditOutcome::Skipped
            } else {
                AuditOutcome::Failure
            },
        )
        .target("notification", job.notification.id);
        event.actor.kind = ActorKind::System;
        event.workspace_id = Some(job.notification.workspace_id.to_string());
        event.metadata.operation = Some(state.into());
        let update = audit_outbox::append(
            doc! {"$set":{"email_status":state,"email_next_at":next},"$unset":{"email_lease":""}},
            &event,
            false,
        )
        .map_err(storage)?;
        let result = self.database.collection::<Document>("notifications").update_one(audit_outbox::bounded(doc! {"id":job.notification.id.to_string(),"email_status":"sending","email_lease":&job.lease}),update).await.map_err(storage)?;
        if result.matched_count == 0 {
            return Err(Error::Conflict);
        }
        Ok(())
    }
    pub(super) async fn purge_history(&self, config: &NotificationConfig) -> Result<u64, Error> {
        let now = chrono::Utc::now();
        let filter = doc! {"purged":{"$ne":true},"email_status":{"$nin":["pending","sending"]},"_audit_outbox.0":{"$exists":false},"$or":[{"created_at":{"$lt":bson::DateTime::from_chrono(now-chrono::Duration::days(config.retention_days as i64))}},{"deleted":true,"deleted_at":{"$lt":bson::DateTime::from_chrono(now-chrono::Duration::days(config.deleted_retention_days as i64))}}]};
        let mut cursor = self
            .database
            .collection::<Document>("notifications")
            .find(filter.clone())
            .projection(doc! {"id":1})
            .limit(config.batch_size as i64)
            .await
            .map_err(storage)?;
        let mut ids = Vec::new();
        while cursor.advance().await.map_err(storage)? {
            ids.push(
                cursor
                    .deserialize_current()
                    .map_err(storage)?
                    .get_str("id")
                    .map_err(|_| Error::Storage)?
                    .to_owned(),
            );
        }
        if ids.is_empty() {
            return Ok(0);
        }
        let mut filter = filter;
        filter.insert("id", doc! {"$in":ids});
        let result = self.database.collection::<Document>("notifications").update_many(filter,doc! {"$set":{"deleted":true,"purged":true,"in_app":false},"$unset":{"actor_id":"","workspace_id":"","resource_type":"","resource_id":"","audit_event_id":"","created_at":"","read_at":"","deleted_at":"","email_status":"","email_next_at":"","email_attempts":"","email_lease":"","_audit_outbox":""}}).await.map_err(storage)?;
        Ok(result.modified_count)
    }
}
