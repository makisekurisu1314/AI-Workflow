use crate::{
    modules::identity::{
        application::refresh_session_repository::{
            RefreshSessionRepository, RefreshSessionRepositoryError,
        },
        domain::user::RefreshSession,
    },
    shared::types::id::UserId,
};

use crate::modules::audit::domain::action;
use crate::modules::audit::infrastructure::audit_outbox;
use async_trait::async_trait;
use mongodb::{
    Collection, Database, IndexModel,
    bson::{self, Bson, Document, doc},
    options::IndexOptions,
};

pub struct MongoRefreshSessionRepository {
    collection: Collection<RefreshSession>,
}

impl MongoRefreshSessionRepository {
    pub fn from_database(database: Database) -> Self {
        Self {
            collection: database.collection("refresh_sessions"),
        }
    }

    pub async fn ensure_indexes(&self) -> mongodb::error::Result<()> {
        for field in ["token_hash", "session_id"] {
            self.collection
                .create_index(
                    IndexModel::builder()
                        .keys(doc! { field: 1 })
                        .options(IndexOptions::builder().unique(true).build())
                        .build(),
                )
                .await?;
        }

        self.collection
            .create_index(IndexModel::builder().keys(doc! { "user_id": 1 }).build())
            .await?;

        self.collection
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "user_id": 1, "session_id": 1 })
                    .build(),
            )
            .await?;

        self.collection
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "purge_at": 1 })
                    .options(
                        IndexOptions::builder()
                            .expire_after(std::time::Duration::ZERO)
                            .build(),
                    )
                    .build(),
            )
            .await?;

        Ok(())
    }

    fn active_token_filter(token_hash: &str) -> Document {
        doc! {
            "token_hash": token_hash,
            "revoked_at": null,
            "expires_at": {
                "$gt": chrono::Utc::now().timestamp()
            }
        }
    }

    fn user_id_bson(user_id: UserId) -> Result<bson::Bson, RefreshSessionRepositoryError> {
        bson::serialize_to_bson(&user_id).map_err(|_| RefreshSessionRepositoryError::Storage)
    }
    async fn audit_revoke(
        &self,
        mut filter: Document,
    ) -> Result<bool, RefreshSessionRepositoryError> {
        let Some(session) = self
            .collection
            .find_one(filter.clone())
            .await
            .map_err(|_| RefreshSessionRepositoryError::Storage)?
        else {
            return Ok(false);
        };
        if session.revoked_at.is_some() {
            return Ok(true);
        }
        filter.insert("revoked_at", Bson::Null);
        let mut event =
            audit_outbox::event(action::AUTH_SESSION_REVOKED, "session", &session.session_id);
        if matches!(
            event.actor.kind,
            crate::modules::audit::domain::ActorKind::Anonymous
        ) {
            event.actor = crate::modules::audit::domain::AuditActor {
                kind: crate::modules::audit::domain::ActorKind::User,
                id: Some(session.user_id.to_string()),
            };
            event.context.session_id = Some(session.session_id);
        }
        let update = audit_outbox::append(
            doc! { "$set": { "revoked_at": chrono::Utc::now().timestamp() } },
            &event,
            true,
        )
        .map_err(|_| RefreshSessionRepositoryError::Storage)?;
        let result = self
            .collection
            .update_one(audit_outbox::bounded(filter.clone()), update)
            .await
            .map_err(|_| RefreshSessionRepositoryError::Storage)?;
        self.check_capacity(&filter, result.matched_count == 1)
            .await?;
        Ok(true)
    }

    async fn check_capacity(
        &self,
        filter: &Document,
        matched: bool,
    ) -> Result<(), RefreshSessionRepositoryError> {
        if !matched
            && self
                .collection
                .find_one(filter.clone())
                .await
                .map_err(|_| RefreshSessionRepositoryError::Storage)?
                .is_some()
        {
            return Err(RefreshSessionRepositoryError::Storage);
        }
        Ok(())
    }
}

#[async_trait]
impl RefreshSessionRepository for MongoRefreshSessionRepository {
    async fn list_active(
        &self,
        user: UserId,
        credential_tag: &str,
        after: Option<&str>,
        limit: u32,
    ) -> Result<Vec<RefreshSession>, RefreshSessionRepositoryError> {
        let user_id = Self::user_id_bson(user)?;

        let mut filter = doc! {
            "user_id": user_id,
            "credential_tag": credential_tag,
            "revoked_at": null,
            "expires_at": { "$gt": chrono::Utc::now().timestamp() }
        };

        if let Some(after) = after {
            filter.insert("session_id", doc! { "$gt": after });
        }

        let mut cursor = self
            .collection
            .find(filter)
            .sort(doc! { "session_id": 1 })
            .limit(i64::from(limit))
            .await
            .map_err(|_| RefreshSessionRepositoryError::Storage)?;

        let mut sessions = Vec::new();

        while cursor
            .advance()
            .await
            .map_err(|_| RefreshSessionRepositoryError::Storage)?
        {
            sessions.push(
                cursor
                    .deserialize_current()
                    .map_err(|_| RefreshSessionRepositoryError::Storage)?,
            );
        }

        Ok(sessions)
    }

    async fn revoke_session(
        &self,
        user: UserId,
        session_id: &str,
    ) -> Result<bool, RefreshSessionRepositoryError> {
        self.audit_revoke(doc! { "user_id": Self::user_id_bson(user)?, "session_id": session_id })
            .await
    }

    async fn create(
        &self,
        session: &RefreshSession,
        auth_method: &str,
    ) -> Result<(), RefreshSessionRepositoryError> {
        self.ensure_indexes()
            .await
            .map_err(|_| RefreshSessionRepositoryError::Storage)?;
        let mut document = bson::serialize_to_document(session)
            .map_err(|_| RefreshSessionRepositoryError::Storage)?;
        let mut event = audit_outbox::event(action::AUTH_LOGIN, "session", &session.session_id);
        event.context.session_id = Some(session.session_id.clone());
        event.metadata.auth_method = Some(auth_method.to_owned());
        document.insert(
            "_audit_outbox",
            vec![audit_outbox::entry(&event).map_err(|_| RefreshSessionRepositoryError::Storage)?],
        );
        self.collection
            .clone_with_type::<Document>()
            .insert_one(document)
            .await
            .map(|_| ())
            .map_err(|_| RefreshSessionRepositoryError::Storage)
    }

    async fn find_active(
        &self,
        token_hash: &str,
    ) -> Result<Option<RefreshSession>, RefreshSessionRepositoryError> {
        self.collection
            .find_one(Self::active_token_filter(token_hash))
            .await
            .map_err(|_| RefreshSessionRepositoryError::Storage)
    }

    async fn rotate(
        &self,
        old_hash: &str,
        next_hash: &str,
    ) -> Result<Option<RefreshSession>, RefreshSessionRepositoryError> {
        let filter = Self::active_token_filter(old_hash);
        let Some(session) = self
            .collection
            .find_one(filter.clone())
            .await
            .map_err(|_| RefreshSessionRepositoryError::Storage)?
        else {
            return Ok(None);
        };
        let mut event =
            audit_outbox::event(action::AUTH_REFRESH_ROTATED, "session", &session.session_id);
        event.actor = crate::modules::audit::domain::AuditActor {
            kind: crate::modules::audit::domain::ActorKind::User,
            id: Some(session.user_id.to_string()),
        };
        event.context.session_id = Some(session.session_id);
        let update = audit_outbox::append(doc! { "$set": { "token_hash": next_hash, "last_used_at": chrono::Utc::now().timestamp() } }, &event, true)
            .map_err(|_| RefreshSessionRepositoryError::Storage)?;
        let result = self
            .collection
            .find_one_and_update(audit_outbox::bounded(filter.clone()), update)
            .await
            .map_err(|_| RefreshSessionRepositoryError::Storage)?;
        self.check_capacity(&filter, result.is_some()).await?;
        Ok(result)
    }

    async fn is_active(
        &self,
        session_id: &str,
        user_id: UserId,
    ) -> Result<bool, RefreshSessionRepositoryError> {
        let user_id = Self::user_id_bson(user_id)?;

        self.collection
            .find_one(doc! {
                "session_id": session_id,
                "user_id": user_id,
                "revoked_at": null,
                "expires_at": {
                    "$gt": chrono::Utc::now().timestamp()
                }
            })
            .await
            .map(|session| session.is_some())
            .map_err(|_| RefreshSessionRepositoryError::Storage)
    }

    async fn revoke_all(
        &self,
        user_id: UserId,
        credential_tag: Option<&str>,
    ) -> Result<(), RefreshSessionRepositoryError> {
        let mut filter = doc! { "user_id": Self::user_id_bson(user_id)?, "revoked_at": null };
        if let Some(tag) = credential_tag {
            filter.insert("credential_tag", tag);
        }
        let mut event = audit_outbox::event(action::AUTH_SESSION_REVOKED, "user", user_id);
        event.metadata.operation = Some(action::AUTH_SESSIONS_REVOKED.to_owned());
        let batch_id = event.id.clone();
        let mut entry =
            audit_outbox::entry(&event).map_err(|_| RefreshSessionRepositoryError::Storage)?;
        let serialized = entry
            .remove("event")
            .ok_or(RefreshSessionRepositoryError::Storage)?;
        entry.insert(
            "event",
            doc! { "$mergeObjects": [
                { "$literal": serialized },
                { "id": { "$concat": [batch_id, "-", "$session_id"] },
                  "target": { "resource_type": "session", "id": "$session_id" } }
            ] },
        );
        self.collection.update_many(audit_outbox::bounded(filter.clone()), vec![
            doc! { "$set": {
                "revoked_at": chrono::Utc::now().timestamp(),
                "_audit_outbox": { "$concatArrays": [{ "$ifNull": ["$_audit_outbox", []] }, [entry]] }
            } },
            doc! { "$unset": "purge_at" }
        ]).await.map_err(|_| RefreshSessionRepositoryError::Storage)?;
        if self
            .collection
            .find_one(filter)
            .await
            .map_err(|_| RefreshSessionRepositoryError::Storage)?
            .is_some()
        {
            return Err(RefreshSessionRepositoryError::Storage);
        }
        Ok(())
    }
}
