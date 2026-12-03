use crate::modules::identity::infrastructure::bson_models::UserDocument;
use crate::{
    modules::identity::{
        application::user_repository::{ConsumedUserToken, UserRepository, UserRepositoryError},
        domain::{auth::TokenPurpose, user::User},
    },
    shared::types::id::UserId,
};

use crate::modules::audit::domain::{ActorKind, AuditActor, AuditEvent, action};
use crate::modules::audit::infrastructure::audit_outbox;
use async_trait::async_trait;
use mongodb::{
    Collection, Database, IndexModel,
    bson::{self, Bson, DateTime, Document, doc},
    options::IndexOptions,
};

pub struct MongoUserRepository {
    collection: Collection<UserDocument>,
}

impl MongoUserRepository {
    pub async fn connect(uri: &str, database: &str) -> mongodb::error::Result<Self> {
        let client = mongodb::Client::with_uri_str(uri).await?;
        let repository = Self::from_database(client.database(database));

        repository.ensure_indexes().await?;

        Ok(repository)
    }

    pub fn from_database(database: Database) -> Self {
        Self {
            collection: database.collection("users"),
        }
    }

    pub async fn ensure_indexes(&self) -> mongodb::error::Result<()> {
        self.collection
            .create_index(
                IndexModel::builder()
                    .keys(doc! {
                        "email": 1
                    })
                    .options(IndexOptions::builder().unique(true).build())
                    .build(),
            )
            .await?;

        self.collection
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "google_sub": 1 })
                    .options(
                        IndexOptions::builder()
                            .unique(true)
                            .partial_filter_expression(doc! { "google_sub": { "$type": "string" } })
                            .build(),
                    )
                    .build(),
            )
            .await?;

        self.collection
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "email_change.hash": 1 })
                    .options(IndexOptions::builder().sparse(true).build())
                    .build(),
            )
            .await?;

        Ok(())
    }

    fn user_id_bson(user_id: UserId) -> Result<Bson, UserRepositoryError> {
        bson::serialize_to_bson(&user_id).map_err(|e| UserRepositoryError::Storage(e.to_string()))
    }

    fn credential_filter(user: &User) -> Result<Document, UserRepositoryError> {
        Ok(doc! {
            "id": Self::user_id_bson(user.id)?,
            "email": &user.email,
            "password_hash": user.password_hash.as_deref(),
            "google_sub": user.google_sub.as_deref(),
            "credential_version": user.credential_version.as_deref()
        })
    }
    async fn audit_update(
        &self,
        filter: Document,
        update: Document,
        event: AuditEvent,
    ) -> Result<bool, UserRepositoryError> {
        let update = audit_outbox::append(update, &event, false).map_err(storage)?;
        let result = self
            .collection
            .update_one(audit_outbox::bounded(filter.clone()), update)
            .await
            .map_err(storage)?;
        self.check_capacity(&filter, result.matched_count == 1)
            .await?;
        Ok(result.matched_count == 1)
    }

    async fn check_capacity(
        &self,
        filter: &Document,
        matched: bool,
    ) -> Result<(), UserRepositoryError> {
        if !matched
            && self
                .collection
                .find_one(filter.clone())
                .await
                .map(|record| record.map(UserDocument::into_domain))
                .map_err(storage)?
                .is_some()
        {
            return Err(UserRepositoryError::Storage(
                "Audit outbox capacity exhausted".to_owned(),
            ));
        }
        Ok(())
    }
}

fn storage(error: mongodb::error::Error) -> UserRepositoryError {
    if let mongodb::error::ErrorKind::Command(ref command_error) = *error.kind {
        if command_error.code == 11000 {
            return UserRepositoryError::DuplicateEmail;
        }
    }

    if let mongodb::error::ErrorKind::Write(mongodb::error::WriteFailure::WriteError(
        ref write_error,
    )) = *error.kind
    {
        if write_error.code == 11000 {
            return UserRepositoryError::DuplicateEmail;
        }
    }

    UserRepositoryError::Storage(error.to_string())
}

#[async_trait]
impl UserRepository for MongoUserRepository {
    async fn find_by_ids(&self, ids: &[UserId]) -> Result<Vec<User>, UserRepositoryError> {
        let ids = ids
            .iter()
            .map(|id| Self::user_id_bson(*id))
            .collect::<Result<Vec<_>, _>>()?;
        let mut cursor = self
            .collection
            .find(doc! { "id": { "$in": ids } })
            .await
            .map_err(storage)?;
        let mut users = Vec::new();
        while cursor.advance().await.map_err(storage)? {
            users.push(cursor.deserialize_current().map_err(storage)?.into());
        }
        Ok(users)
    }

    async fn invalidate_sessions(
        &self,
        user: &User,
        version: &str,
    ) -> Result<bool, UserRepositoryError> {
        let mut filter = Self::credential_filter(user)?;
        filter.insert("session_version", user.session_version.as_deref());
        self.audit_update(
            filter,
            doc! {
                "$set": { "session_version": version, "updated_at": DateTime::now() }
            },
            audit_outbox::event(action::AUTH_SESSIONS_REVOKED, "user", user.id),
        )
        .await
    }

    async fn change_password(
        &self,
        user: &User,
        password_hash: &str,
        credential_version: &str,
    ) -> Result<bool, UserRepositoryError> {
        self.audit_update(Self::credential_filter(user)?, doc! {
            "$set": { "password_hash": password_hash, "credential_version": credential_version, "updated_at": DateTime::now() },
            "$unset": { "reset": "", "email_change": "" }
        }, audit_outbox::event(action::USER_PASSWORD_CHANGED, "user", user.id)).await
    }

    async fn link_google(
        &self,
        user: &User,
        sub: &str,
        credential_version: &str,
    ) -> Result<bool, UserRepositoryError> {
        self.ensure_indexes()
            .await
            .map_err(|error| UserRepositoryError::Storage(error.to_string()))?;
        let mut filter = Self::credential_filter(user)?;
        filter.insert("google_sub", Bson::Null);
        self.audit_update(filter, doc! {
            "$set": { "google_sub": sub, "credential_version": credential_version, "updated_at": DateTime::now() },
            "$unset": { "reset": "", "email_change": "" }
        }, audit_outbox::event(action::USER_GOOGLE_LINKED, "user", user.id)).await
    }

    async fn request_email_change(
        &self,
        user: &User,
        email: &str,
        token_hash: &str,
        expires_at: i64,
        correlation_id: &str,
    ) -> Result<bool, UserRepositoryError> {
        let mut event = audit_outbox::event(action::USER_EMAIL_CHANGE_REQUESTED, "user", user.id);
        event.context.correlation_id = Some(correlation_id.to_owned());
        self.audit_update(Self::credential_filter(user)?, doc! {
            "$set": { "email_change": {
                "hash": token_hash, "correlation_id": correlation_id, "expires": expires_at,
                "email": email, "old_email": &user.email, "credential_version": user.credential_version.as_deref()
            } }
        }, event).await
    }

    async fn confirm_email_change(
        &self,
        token_hash: &str,
        credential_version: &str,
    ) -> Result<Option<ConsumedUserToken>, UserRepositoryError> {
        self.ensure_indexes()
            .await
            .map_err(|error| UserRepositoryError::Storage(error.to_string()))?;
        let filter = doc! {
            "email_change.hash": token_hash,
            "email_change.expires": { "$gt": chrono::Utc::now().timestamp() },
            "$expr": { "$and": [
                { "$eq": ["$email", "$email_change.old_email"] },
                { "$eq": [{ "$ifNull": ["$credential_version", null] }, "$email_change.credential_version"] }
            ] }
        };
        let collection = self.collection.clone_with_type::<Document>();
        let Some(before) = collection.find_one(filter.clone()).await.map_err(storage)? else {
            return Ok(None);
        };
        let consumed = consumed_token(before, "email_change")?;
        let mut event = audit_outbox::event(action::USER_EMAIL_CHANGED, "user", consumed.user.id);
        event.actor = AuditActor {
            kind: ActorKind::User,
            id: Some(consumed.user.id.to_string()),
        };
        event.context.correlation_id = consumed.correlation_id;
        let updates = audit_outbox::append_pipeline(vec![
            doc! { "$set": { "email": "$email_change.email", "email_verified": true,
                "credential_version": { "$literal": credential_version }, "updated_at": DateTime::now() } },
            doc! { "$unset": ["email_change", "reset", "verification"] }
        ], &event).map_err(storage)?;
        let result = collection
            .find_one_and_update(audit_outbox::bounded(filter.clone()), updates)
            .return_document(mongodb::options::ReturnDocument::Before)
            .await
            .map_err(storage)?;
        self.check_capacity(&filter, result.is_some()).await?;
        result
            .map(|document| consumed_token(document, "email_change"))
            .transpose()
    }

    async fn find_by_google_sub(&self, sub: &str) -> Result<Option<User>, UserRepositoryError> {
        self.collection
            .find_one(doc! { "google_sub": sub })
            .await
            .map(|record| record.map(UserDocument::into_domain))
            .map_err(storage)
    }

    async fn update_profile(
        &self,
        user_id: UserId,
        name: &str,
        avatar: Option<&str>,
    ) -> Result<Option<User>, UserRepositoryError> {
        let filter = doc! { "id": Self::user_id_bson(user_id)? };
        let mut event = audit_outbox::event(action::USER_PROFILE_UPDATED, "user", user_id);
        event.metadata.changed_fields = vec!["name".to_owned()];
        let mut fields = doc! { "name": name, "updated_at": DateTime::now() };
        if let Some(avatar) = avatar {
            fields.insert(
                "avatar",
                if avatar.is_empty() {
                    bson::Bson::Null
                } else {
                    bson::Bson::String(avatar.to_owned())
                },
            );
            event.metadata.changed_fields.push("avatar".to_owned());
        }
        let update =
            audit_outbox::append(doc! { "$set": fields }, &event, false).map_err(storage)?;
        let result = self
            .collection
            .find_one_and_update(audit_outbox::bounded(filter.clone()), update)
            .return_document(mongodb::options::ReturnDocument::After)
            .await
            .map(|record| record.map(UserDocument::into_domain))
            .map_err(storage)?;
        self.check_capacity(&filter, result.is_some()).await?;
        Ok(result)
    }

    async fn create(&self, user: &User) -> Result<User, UserRepositoryError> {
        self.ensure_indexes()
            .await
            .map_err(|error| UserRepositoryError::Storage(error.to_string()))?;

        let mut event = audit_outbox::event(action::USER_REGISTERED, "user", user.id);
        event.metadata.auth_method = Some(
            if user.google_sub.is_some() {
                "google"
            } else {
                "password"
            }
            .to_owned(),
        );
        let mut document = bson::serialize_to_document(&UserDocument::from(user))
            .map_err(|error| UserRepositoryError::Storage(error.to_string()))?;
        document.insert(
            "_audit_outbox",
            vec![audit_outbox::entry(&event).map_err(storage)?],
        );
        self.collection
            .clone_with_type::<Document>()
            .insert_one(document)
            .await
            .map_err(storage)?;
        Ok(user.clone())
    }

    async fn find_by_email(&self, email: &str) -> Result<Option<User>, UserRepositoryError> {
        self.collection
            .find_one(doc! {
                "email": email
            })
            .await
            .map(|record| record.map(UserDocument::into_domain))
            .map_err(storage)
    }

    async fn find_by_id(&self, user_id: UserId) -> Result<Option<User>, UserRepositoryError> {
        let user_id = Self::user_id_bson(user_id)?;

        self.collection
            .find_one(doc! {
                "id": user_id
            })
            .await
            .map(|record| record.map(UserDocument::into_domain))
            .map_err(storage)
    }

    async fn set_token(
        &self,
        user: &User,
        purpose: TokenPurpose,
        token_hash: &str,
        expires_at: i64,
        correlation_id: &str,
    ) -> Result<bool, UserRepositoryError> {
        let mut event = audit_outbox::event(action::USER_TOKEN_ISSUED, "user", user.id);
        event.metadata.email_purpose = Some(purpose.as_str().to_owned());
        event.context.correlation_id = Some(correlation_id.to_owned());
        self.audit_update(Self::credential_filter(user)?, doc! {
            "$set": { purpose.as_str(): { "hash": token_hash, "correlation_id": correlation_id, "expires": expires_at } }
        }, event).await
    }

    async fn consume_token(
        &self,
        purpose: TokenPurpose,
        token_hash: &str,
        password_hash: Option<&str>,
    ) -> Result<Option<ConsumedUserToken>, UserRepositoryError> {
        let purpose = purpose.as_str();
        let filter = doc! { format!("{purpose}.hash"): token_hash, format!("{purpose}.expires"): { "$gt": chrono::Utc::now().timestamp() } };
        let collection = self.collection.clone_with_type::<Document>();
        let Some(before) = collection.find_one(filter.clone()).await.map_err(storage)? else {
            return Ok(None);
        };
        let consumed = consumed_token(before, purpose)?;
        let mut event = audit_outbox::event(
            if password_hash.is_some() {
                action::USER_PASSWORD_RESET
            } else {
                action::USER_EMAIL_VERIFIED
            },
            "user",
            consumed.user.id,
        );
        event.actor = AuditActor {
            kind: ActorKind::User,
            id: Some(consumed.user.id.to_string()),
        };
        event.context.correlation_id = consumed.correlation_id;
        let mut updates = doc! { "updated_at": DateTime::now() };
        let mut removals = doc! { purpose: "" };
        if let Some(password_hash) = password_hash {
            updates.insert("password_hash", password_hash);
            removals.insert("email_change", "");
        } else {
            updates.insert("email_verified", true);
        }
        let update =
            audit_outbox::append(doc! { "$set": updates, "$unset": removals }, &event, false)
                .map_err(storage)?;
        let result = collection
            .find_one_and_update(audit_outbox::bounded(filter.clone()), update)
            .return_document(mongodb::options::ReturnDocument::Before)
            .await
            .map_err(storage)?;
        self.check_capacity(&filter, result.is_some()).await?;
        result
            .map(|document| consumed_token(document, purpose))
            .transpose()
    }
}

fn consumed_token(
    document: Document,
    purpose: &str,
) -> Result<ConsumedUserToken, UserRepositoryError> {
    let correlation_id = document
        .get_document(purpose)
        .and_then(|token| token.get_str("correlation_id"))
        .map(str::to_owned)
        .map_err(|error| UserRepositoryError::Storage(error.to_string()))?;
    let user = bson::deserialize_from_document::<UserDocument>(document)
        .map(Into::into)
        .map_err(|error| UserRepositoryError::Storage(error.to_string()))?;
    Ok(ConsumedUserToken {
        user,
        correlation_id: Some(correlation_id),
    })
}
