use crate::modules::notification::infrastructure::bson_models::NotificationDocument;
use crate::{
    modules::audit::infrastructure::audit_outbox,
    platform::workspace_transaction::{TransactionError, WorkspaceTransaction},
};
use crate::{
    modules::{
        audit::domain::AuditEvent,
        notification::{
            application::notification_repository::{
                NotificationError as Error, NotificationRepository,
            },
            domain::{Notification, NotificationQuery},
        },
    },
    shared::types::id::{NotificationId, UserId},
};
use mongodb::{
    Database, IndexModel,
    bson::{self, Document, doc},
    options::IndexOptions,
};

pub struct MongoNotificationRepository {
    pub(super) database: Database,
}
fn storage(error: mongodb::error::Error) -> Error {
    if error.contains_label("TransientTransactionError") {
        Error::Conflict
    } else {
        Error::Storage
    }
}
impl From<TransactionError> for Error {
    fn from(error: TransactionError) -> Self {
        match error {
            TransactionError::Conflict => Self::Conflict,
            TransactionError::TransactionsRequired => Self::TransactionsRequired,
            _ => Self::Storage,
        }
    }
}
impl MongoNotificationRepository {
    pub fn from_database(database: Database) -> Self {
        Self { database }
    }
    pub async fn ensure_indexes(&self) -> mongodb::error::Result<()> {
        for (keys, unique) in [
            (doc! {"id":1}, true),
            (doc! {"source_event_id":1,"recipient_id":1,"kind":1}, true),
            (doc! {"recipient_id":1,"deleted":1,"id":-1}, false),
            (doc! {"recipient_id":1,"deleted":1,"workspace_id":1,"id":-1}, false),
            (
                doc! {"recipient_id":1,"deleted":1,"read_at":1,"id":-1},
                false,
            ),
        ] {
            self.database
                .collection::<Document>("notifications")
                .create_index(
                    IndexModel::builder()
                        .keys(keys)
                        .options(IndexOptions::builder().unique(unique).build())
                        .build(),
                )
                .await?;
        }
        for keys in [
            doc! {"email_status":1,"email_next_at":1},
            doc! {"purged":1,"created_at":1},
            doc! {"purged":1,"deleted_at":1},
        ] {
            self.database
                .collection::<Document>("notifications")
                .create_index(IndexModel::builder().keys(keys).build())
                .await?;
        }
        self.database
            .collection::<Document>("tasks")
            .create_index(
                IndexModel::builder()
                    .keys(doc! {"status":1,"due_at":1,"id":1})
                    .build(),
            )
            .await?;
        Ok(())
    }
    fn filter(actor: UserId) -> Document {
        doc! {"recipient_id":actor.to_string(),"deleted":false,"in_app":{"$ne":false}}
    }
}
#[async_trait::async_trait]
impl NotificationRepository for MongoNotificationRepository {
    async fn email_pending(
        &self,
        job: &crate::modules::notification::domain::NotificationEmailJob,
    ) -> Result<bool, Error> {
        Ok(self.database.collection::<Document>("notifications").find_one(doc! {"id":job.notification.id.to_string(),"email_status":"sending","email_lease":&job.lease,"deleted":false,"email_next_at":{"$gt":bson::DateTime::now()}}).projection(doc! {"_id":1}).await.map_err(storage)?.is_some())
    }

    async fn preferences(
        &self,
        actor: UserId,
    ) -> Result<crate::modules::notification::domain::NotificationPreferences, Error> {
        self.load_preferences(actor).await
    }
    async fn set_preferences(
        &self,
        actor: UserId,
        preferences: crate::modules::notification::domain::NotificationPreferences,
        event: AuditEvent,
    ) -> Result<(), Error> {
        self.store_preferences(actor, preferences, event).await
    }
    async fn claim_email(
        &self,
        max_attempts: u64,
    ) -> Result<Option<crate::modules::notification::domain::NotificationEmailJob>, Error> {
        self.claim_delivery(max_attempts).await
    }
    async fn finish_email(
        &self,
        job: &crate::modules::notification::domain::NotificationEmailJob,
        outcome: &str,
        max_attempts: u64,
    ) -> Result<(), Error> {
        self.complete_delivery(job, outcome, max_attempts).await
    }
    async fn cleanup(&self, config: &crate::app::config::NotificationConfig) -> Result<u64, Error> {
        self.purge_history(config).await
    }

    async fn remind_due_tasks(
        &self,
        config: &crate::app::config::NotificationConfig,
    ) -> Result<u64, Error> {
        crate::modules::notification::infrastructure::notification_reminders::run(
            &self.database,
            config,
        )
        .await
    }

    async fn list(
        &self,
        actor: UserId,
        query: NotificationQuery,
    ) -> Result<(Vec<Notification>, Option<u64>), Error> {
        let mut filter = Self::filter(actor);
        if let Some(before) = query.before {
            filter.insert("id", doc! {"$lt":before.to_string()});
        }
        if query.unread_only == Some(true) || query.read == Some(false) {
            filter.insert("read_at", bson::Bson::Null);
        } else if query.read == Some(true) {
            filter.insert("read_at", doc! {"$type": "date"});
        }
        if let Some(kind) = query.kind {
            filter.insert(
                "kind",
                bson::serialize_to_bson(&kind).map_err(|_| Error::Storage)?,
            );
        }
        if let Some(workspace) = query.workspace_id {
            filter.insert("workspace_id", workspace.to_string());
        }
        if let Some(period) = query.period {
            use crate::modules::notification::domain::NotificationPeriod;
            let days = match period {
                NotificationPeriod::Day => 1,
                NotificationPeriod::Week => 7,
                NotificationPeriod::Month => 30,
            };
            let since = chrono::Utc::now() - chrono::Duration::days(days);
            filter.insert(
                "created_at",
                doc! {"$gte": bson::DateTime::from_chrono(since)},
            );
        }
        let collection = self
            .database
            .collection::<NotificationDocument>("notifications");
        let limit = query.limit.unwrap_or(20);
        let (offset, total) = if let Some(page) = query.page {
            let total = collection
                .count_documents(filter.clone())
                .await
                .map_err(storage)?;
            let offset = u64::from(page - 1) * u64::from(limit);
            if offset >= total {
                return Ok((vec![], Some(total)));
            }
            (offset, Some(total))
        } else {
            (0, None)
        };
        let mut cursor = collection
            .find(filter)
            .sort(doc! {"id":-1})
            .skip(offset)
            .limit(i64::from(limit))
            .await
            .map_err(storage)?;
        let mut items = Vec::new();
        while cursor.advance().await.map_err(storage)? {
            items.push(cursor.deserialize_current().map_err(storage)?.into());
        }
        Ok((items, total))
    }
    async fn get(&self, actor: UserId, id: NotificationId) -> Result<Notification, Error> {
        let mut filter = Self::filter(actor);
        filter.insert("id", id.to_string());
        self.database
            .collection::<NotificationDocument>("notifications")
            .find_one(filter)
            .await
            .map(|record| record.map(NotificationDocument::into_domain))
            .map_err(storage)?
            .ok_or(Error::NotFound)
    }
    async fn unread_count(&self, actor: UserId) -> Result<u64, Error> {
        let mut filter = Self::filter(actor);
        filter.insert("read_at", bson::Bson::Null);
        self.database
            .collection::<NotificationDocument>("notifications")
            .count_documents(filter)
            .await
            .map_err(storage)
    }
    async fn change(
        &self,
        actor: UserId,
        id: NotificationId,
        delete: bool,
        event: AuditEvent,
    ) -> Result<(), Error> {
        let mut filter = Self::filter(actor);
        filter.insert("id", id.to_string());
        if !delete {
            filter.insert("read_at", bson::Bson::Null);
        }
        let fields = if delete {
            doc! {"deleted":true,"deleted_at":bson::DateTime::now()}
        } else {
            doc! {"read_at":bson::DateTime::now()}
        };
        let update = audit_outbox::append(doc! {"$set":fields}, &event, false).map_err(storage)?;
        let result = self
            .database
            .collection::<NotificationDocument>("notifications")
            .update_one(audit_outbox::bounded(filter), update)
            .await
            .map_err(storage)?;
        if result.matched_count == 0 {
            let current = self.get(actor, id).await?;
            if delete || current.read_at.is_none() {
                return Err(Error::Conflict);
            }
        }
        Ok(())
    }
    async fn read_all(
        &self,
        actor: UserId,
        workspace: Option<crate::shared::types::id::WorkspaceId>,
        event: AuditEvent,
    ) -> Result<u64, Error> {
        let mut session = WorkspaceTransaction::new(self.database.clone())
            .begin()
            .await?;
        let mut filter = Self::filter(actor);
        filter.insert("read_at", bson::Bson::Null);
        if let Some(workspace) = workspace {
            filter.insert("workspace_id", workspace.to_string());
        }
        let result = self
            .database
            .collection::<NotificationDocument>("notifications")
            .update_many(filter, doc! {"$set":{"read_at":bson::DateTime::now()}})
            .session(&mut session)
            .await
            .map_err(storage)?;
        if result.modified_count > 0 {
            self.database.collection::<Document>("audit_outbox").insert_one(doc! {"id": &event.id,"_audit_outbox":[audit_outbox::entry(&event).map_err(storage)?]}).session(&mut session).await.map_err(storage)?;
        }
        WorkspaceTransaction::commit(&mut session).await?;
        Ok(result.modified_count)
    }
}
