use crate::modules::audit::infrastructure::audit_outbox;
use crate::modules::credential::infrastructure::bson_models::CredentialDocument;
use crate::modules::workspace::infrastructure::bson_models::WorkspaceDocument;
use crate::{
    modules::{
        audit::domain::AuditEvent,
        credential::{
            application::credential_repository::{
                CredentialChange, CredentialError as Error, CredentialRepository,
            },
            domain::Credential,
        },
        workspace::domain::WorkspacePermission,
    },
    shared::types::id::{CredentialId, UserId, WorkspaceId},
};
use async_trait::async_trait;
use mongodb::{
    ClientSession, Collection, Database, IndexModel,
    bson::{self, doc},
    options::{Acknowledgment, IndexOptions, ReadConcern, ReturnDocument, WriteConcern},
};

pub struct MongoCredentialRepository {
    database: Database,
    collection: Collection<CredentialDocument>,
}

fn storage(error: mongodb::error::Error) -> Error {
    if error.contains_label("TransientTransactionError") {
        Error::Conflict
    } else {
        Error::Storage
    }
}

impl MongoCredentialRepository {
    pub fn from_database(database: Database) -> Self {
        Self {
            collection: database.collection("credentials"),
            database,
        }
    }

    pub async fn ensure_indexes(&self) -> mongodb::error::Result<()> {
        self.collection
            .create_indexes([
                IndexModel::builder()
                    .keys(doc! {"id": 1})
                    .options(IndexOptions::builder().unique(true).build())
                    .build(),
                IndexModel::builder()
                    .keys(doc! {"workspace_id": 1, "deleted": 1, "id": 1})
                    .build(),
            ])
            .await?;
        self.database
            .collection::<bson::Document>("workflows")
            .create_index(
                IndexModel::builder()
                    .keys(doc! {"workspace_id": 1, "deleted": 1, "credential_ids": 1})
                    .build(),
            )
            .await?;
        self.database
            .collection::<bson::Document>("workflows")
            .create_index(
                IndexModel::builder()
                    .keys(doc! {"workspace_id": 1, "deleted": 1, "published_credential_ids": 1})
                    .build(),
            )
            .await?;
        Ok(())
    }

    async fn write(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        change: CredentialChange,
        event: &AuditEvent,
        session: &mut ClientSession,
    ) -> Result<Credential, Error> {
        let workspaces = self.database.collection::<WorkspaceDocument>("workspaces");
        let filter =
            doc! {"id": workspace.to_string(), "deleted": false, "members": actor.to_string()};
        let current = workspaces
            .find_one(filter.clone())
            .session(&mut *session)
            .await
            .map(|record| record.map(WorkspaceDocument::into_domain))
            .map_err(storage)?
            .ok_or(Error::NotFound)?;
        if !current.can(actor, WorkspacePermission::ManageCredentials) {
            return Err(Error::Forbidden);
        }
        let locked = workspaces
            .update_one(filter, doc! {"$inc": {"credential_write_version": 1_i64}})
            .session(&mut *session)
            .await
            .map_err(storage)?;
        if locked.matched_count != 1 {
            return Err(Error::Conflict);
        }
        match change {
            CredentialChange::Create(credential) => {
                if credential.workspace_id != workspace {
                    return Err(Error::Forbidden);
                }
                if self
                    .collection
                    .count_documents(doc! {"workspace_id": workspace.to_string(), "deleted": false})
                    .session(&mut *session)
                    .await
                    .map_err(storage)?
                    >= 200
                {
                    return Err(Error::Capacity);
                }
                let mut document =
                    bson::serialize_to_document(&CredentialDocument::from(&credential))
                        .map_err(|_| Error::Storage)?;
                document.insert(
                    "_audit_outbox",
                    vec![audit_outbox::entry(event).map_err(storage)?],
                );
                self.collection
                    .clone_with_type::<bson::Document>()
                    .insert_one(document)
                    .session(&mut *session)
                    .await
                    .map_err(storage)?;
                Ok(credential)
            }
            change => {
                let (id, revision) = match &change {
                    CredentialChange::Update { id, revision, .. }
                    | CredentialChange::Delete { id, revision } => (*id, *revision),
                    _ => return Err(Error::InvalidInput),
                };
                let filter = doc! {"id": id.to_string(), "workspace_id": workspace.to_string(), "deleted": false};
                let stored = self
                    .collection
                    .find_one(filter.clone())
                    .projection(doc! {"encrypted_secret": 0})
                    .session(&mut *session)
                    .await
                    .map(|record| record.map(CredentialDocument::into_domain))
                    .map_err(storage)?
                    .ok_or(Error::NotFound)?;
                if stored.revision != revision || revision == i64::MAX {
                    return Err(Error::Conflict);
                }
                let mut filter = filter;
                filter.insert("revision", revision);
                let mut update = doc! {"$inc": {"revision": 1_i64}, "$set": {"updated_at": bson::DateTime::now()}};
                match change {
                    CredentialChange::Update { name, secret, .. } => {
                        if stored.oauth.is_some() && (secret.is_some() || stored.oauth.as_ref().is_some_and(|value| value.state == crate::modules::credential::domain::oauth::OAuthState::Refreshing)) { return Err(Error::Conflict); }
                        let set = update
                            .get_document_mut("$set")
                            .map_err(|_| Error::Storage)?;
                        set.insert("name", name);
                        if let Some(secret) = secret {
                            set.insert(
                                "encrypted_secret",
                                bson::serialize_to_bson(&secret).map_err(|_| Error::Storage)?,
                            );
                        }
                    }
                    CredentialChange::Delete { .. } => {
                        if self.database.collection::<bson::Document>("ai_connections").find_one(doc! {"workspace_id": workspace.to_string(), "credential_id": id.to_string(), "enabled": true}).session(&mut *session).await.map_err(storage)?.is_some() { return Err(Error::InUse); }
                        if stored.oauth.as_ref().is_some_and(|value| value.state != crate::modules::credential::domain::oauth::OAuthState::Disconnected) { return Err(Error::Conflict); }
                        if self.database.collection::<bson::Document>("workflows").find_one(doc! {"workspace_id": workspace.to_string(), "deleted": false, "$or": [{"credential_ids": id.to_string()}, {"published_credential_ids": id.to_string()}]}).projection(doc! {"_id": 1}).session(&mut *session).await.map_err(storage)?.is_some() {
                            return Err(Error::InUse);
                        }
                        update
                            .get_document_mut("$set")
                            .map_err(|_| Error::Storage)?
                            .insert("deleted", true);
                        update.insert("$unset", doc! {"encrypted_secret": ""});
                    }
                    _ => return Err(Error::InvalidInput),
                }
                let update = audit_outbox::append(update, event, false).map_err(storage)?;
                self.collection
                    .find_one_and_update(audit_outbox::bounded(filter), update)
                    .projection(doc! {"encrypted_secret": 0})
                    .return_document(ReturnDocument::After)
                    .session(&mut *session)
                    .await
                    .map(|record| record.map(CredentialDocument::into_domain))
                    .map_err(storage)?
                    .ok_or(Error::Conflict)
            }
        }
    }
}

#[async_trait]
impl CredentialRepository for MongoCredentialRepository {
    async fn list(
        &self,
        workspace: WorkspaceId,
        after: Option<CredentialId>,
        limit: u32,
        criteria: crate::modules::credential::domain::CredentialFilter,
    ) -> Result<Vec<Credential>, Error> {
        let mut filter = doc! {"workspace_id": workspace.to_string(), "deleted": false};
        if let Some(after) = after {
            filter.insert("id", doc! {"$gt": after.to_string()});
        }
        if let Some(kind) = criteria.kind {
            filter.insert(
                "kind",
                match kind {
                    crate::modules::credential::domain::CredentialKind::BearerToken => {
                        "bearer_token"
                    }
                    crate::modules::credential::domain::CredentialKind::ApiKey => "api_key",
                    crate::modules::credential::domain::CredentialKind::Trello => "trello",
                },
            );
        }
        if let Some(provider) = criteria.provider {
            if provider == "manual" {
                filter.insert("oauth", mongodb::bson::Bson::Null);
            } else {
                filter.insert("oauth.provider", provider);
            }
        }
        if let Some(state) = criteria.state {
            filter.insert(
                "oauth.state",
                mongodb::bson::serialize_to_bson(&state).map_err(|_| Error::Storage)?,
            );
        }
        if let Some(search) = criteria.search {
            let mut escaped = String::new();
            for character in search.chars() {
                if "\\.^$|?*+()[]{}".contains(character) {
                    escaped.push('\\');
                }
                escaped.push(character);
            }
            filter.insert("name", doc! {"$regex": escaped, "$options": "i"});
        }
        let mut cursor = self
            .collection
            .find(filter)
            .projection(doc! {"encrypted_secret": 0})
            .sort(doc! {"id": 1})
            .limit(i64::from(limit))
            .await
            .map_err(storage)?;
        let mut items = Vec::new();
        while cursor.advance().await.map_err(storage)? {
            items.push(cursor.deserialize_current().map_err(storage)?.into());
        }
        Ok(items)
    }

    async fn get(
        &self,
        workspace: WorkspaceId,
        id: CredentialId,
    ) -> Result<Option<Credential>, Error> {
        self.collection.find_one(doc! {"id": id.to_string(), "workspace_id": workspace.to_string(), "deleted": false}).projection(doc! {"encrypted_secret": 0}).await.map(|record| record.map(CredentialDocument::into_domain)).map_err(storage)
    }

    async fn change(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        change: CredentialChange,
        event: AuditEvent,
    ) -> Result<Credential, Error> {
        self.ensure_indexes().await.map_err(storage)?;
        let topology = self
            .database
            .run_command(doc! {"hello": 1})
            .await
            .map_err(storage)?;
        if topology.get_str("setName").is_err() && topology.get_str("msg").ok() != Some("isdbgrid")
        {
            return Err(Error::TransactionsRequired);
        }
        let mut session = self
            .database
            .client()
            .start_session()
            .await
            .map_err(storage)?;
        session
            .start_transaction()
            .read_concern(ReadConcern::snapshot())
            .write_concern(
                WriteConcern::builder()
                    .w(Acknowledgment::Majority)
                    .journal(true)
                    .build(),
            )
            .await
            .map_err(storage)?;
        let saved = match self
            .write(workspace, actor, change, &event, &mut session)
            .await
        {
            Ok(value) => value,
            Err(error) => {
                let _ = session.abort_transaction().await;
                return Err(error);
            }
        };
        for _ in 0..3 {
            match session.commit_transaction().await {
                Ok(()) => return Ok(saved),
                Err(error) if error.contains_label("UnknownTransactionCommitResult") => continue,
                Err(error) => return Err(storage(error)),
            }
        }
        Err(Error::Storage)
    }
}
