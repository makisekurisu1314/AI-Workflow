use super::{
    bson_models::{CredentialDocument, OAuthMetadataDocument},
    mongo_oauth_store::{MongoOAuthStore, storage},
};
use crate::{
    modules::{
        audit::{domain::AuditEvent, infrastructure::audit_outbox},
        credential::{
            application::oauth_store::OAuthError as Error,
            domain::{
                Credential, EncryptedSecret,
                oauth::{AuthorizationSession, OAuthState},
            },
        },
    },
    shared::types::id::{CredentialId, OAuthAuthorizationId, UserId, WorkspaceId},
};
use mongodb::{
    IndexModel,
    bson::{self, Document, doc},
    options::IndexOptions,
};
use serde_with::serde_as;

#[serde_as]
#[derive(serde::Serialize, serde::Deserialize)]
struct AuthorizationDocument {
    #[serde(default = "default_provider")]
    provider: String,
    id: OAuthAuthorizationId,
    workspace_id: WorkspaceId,
    actor: UserId,
    credential_id: CredentialId,
    revision: Option<i64>,
    name: String,
    state: String,
    state_hash: Option<String>,
    verifier: Option<EncryptedSecret>,
    code: Option<EncryptedSecret>,
    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    expires_at: chrono::DateTime<chrono::Utc>,
}
fn default_provider() -> String {
    "github".to_owned()
}
impl From<AuthorizationSession> for AuthorizationDocument {
    fn from(value: AuthorizationSession) -> Self {
        Self {
            provider: value.provider,
            id: value.id,
            workspace_id: value.workspace_id,
            actor: value.actor,
            credential_id: value.credential_id,
            revision: value.revision,
            name: value.name,
            state: value.state,
            state_hash: value.state_hash,
            verifier: value.verifier,
            code: value.code,
            expires_at: value.expires_at,
        }
    }
}
impl From<AuthorizationDocument> for AuthorizationSession {
    fn from(value: AuthorizationDocument) -> Self {
        Self {
            provider: value.provider,
            id: value.id,
            workspace_id: value.workspace_id,
            actor: value.actor,
            credential_id: value.credential_id,
            revision: value.revision,
            name: value.name,
            state: value.state,
            state_hash: value.state_hash,
            verifier: value.verifier,
            code: value.code,
            expires_at: value.expires_at,
        }
    }
}

impl MongoOAuthStore {
    pub async fn ensure_indexes(&self) -> mongodb::error::Result<()> {
        self.database
            .collection::<Document>("oauth_authorizations")
            .create_indexes([
                IndexModel::builder()
                    .keys(doc! {"id":1})
                    .options(IndexOptions::builder().unique(true).build())
                    .build(),
                IndexModel::builder().keys(doc! {"state_hash":1}).build(),
                IndexModel::builder()
                    .keys(doc! {"workspace_id":1,"actor":1,"expires_at":1})
                    .build(),
                IndexModel::builder()
                    .keys(doc! {"expires_at":1})
                    .options(
                        IndexOptions::builder()
                            .expire_after(std::time::Duration::ZERO)
                            .build(),
                    )
                    .build(),
            ])
            .await?;
        Ok(())
    }
    pub(super) async fn begin_authorization(
        &self,
        value: AuthorizationSession,
    ) -> Result<(), Error> {
        let mut session = self.begin_tx().await?;
        self.authorize(value.workspace_id, value.actor, true, &mut session)
            .await?;
        if let Some(revision) = value.revision {
            let current = self
                .load(value.workspace_id, value.credential_id, &mut session)
                .await?;
            let metadata = current.oauth.ok_or(Error::InvalidInput)?;
            if current.revision != revision
                || (metadata.state == OAuthState::Refreshing
                    && self
                        .refresh_active(value.credential_id, &mut session)
                        .await?)
            {
                return Err(Error::Conflict);
            }
        }
        let collection = self
            .database
            .collection::<AuthorizationDocument>("oauth_authorizations");
        if collection.count_documents(doc! {"workspace_id":value.workspace_id.to_string(),"actor":value.actor.to_string(),"expires_at":{"$gt":bson::DateTime::now()}}).session(&mut session).await.map_err(storage)? >= 10 { return Err(Error::Capacity); }
        collection
            .insert_one(AuthorizationDocument::from(value))
            .session(&mut session)
            .await
            .map_err(storage)?;
        Self::commit(&mut session).await
    }
    pub(super) async fn pending_authorization(
        &self,
        hash: &str,
    ) -> Result<AuthorizationSession, Error> {
        self.database.collection::<AuthorizationDocument>("oauth_authorizations").find_one(doc! {"state_hash":hash,"state":"pending","expires_at":{"$gt":bson::DateTime::now()}}).await.map_err(storage)?.map(Into::into).ok_or(Error::InvalidInput)
    }
    pub(super) async fn save_callback(
        &self,
        id: OAuthAuthorizationId,
        hash: &str,
        code: Option<EncryptedSecret>,
    ) -> Result<(), Error> {
        let state = if code.is_some() { "ready" } else { "denied" };
        let mut update = doc! {"$set":{"state":state,"code":bson::serialize_to_bson(&code).map_err(|_| Error::Storage)?},"$unset":{"state_hash":""}};
        if code.is_none() {
            update
                .get_document_mut("$unset")
                .map_err(|_| Error::Storage)?
                .insert("verifier", "");
        }
        let changed = self.database.collection::<Document>("oauth_authorizations").update_one(doc! {"id":id.to_string(),"state_hash":hash,"state":"pending","expires_at":{"$gt":bson::DateTime::now()}},update).await.map_err(storage)?;
        if changed.matched_count != 1 {
            return Err(Error::Conflict);
        }
        Ok(())
    }
    pub(super) async fn claim_authorization(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: OAuthAuthorizationId,
        claim: bool,
    ) -> Result<AuthorizationSession, Error> {
        let mut session = self.begin_tx().await?;
        self.authorize(workspace, actor, true, &mut session).await?;
        let collection = self
            .database
            .collection::<AuthorizationDocument>("oauth_authorizations");
        let filter = doc! {"id":id.to_string(),"workspace_id":workspace.to_string(),"actor":actor.to_string(),"expires_at":{"$gt":bson::DateTime::now()}};
        let value: AuthorizationSession = collection
            .find_one(filter.clone())
            .session(&mut session)
            .await
            .map_err(storage)?
            .ok_or(Error::NotFound)?
            .into();
        if claim && value.state != "completed" {
            if value.state != "ready" {
                return Err(Error::Conflict);
            }
            if let Some(revision) = value.revision {
                let current = self
                    .load(workspace, value.credential_id, &mut session)
                    .await?;
                if current.revision != revision
                    || (current.oauth.is_none()
                        || self
                            .refresh_active(value.credential_id, &mut session)
                            .await?)
                {
                    return Err(Error::Conflict);
                }
            }
            let mut filter = filter;
            filter.insert("state", "ready");
            if collection
                .update_one(filter, doc! {"$set":{"state":"exchanging"}})
                .session(&mut session)
                .await
                .map_err(storage)?
                .matched_count
                != 1
            {
                return Err(Error::Conflict);
            }
        }
        Self::commit(&mut session).await?;
        Ok(value)
    }
    pub(super) async fn complete_authorization(
        &self,
        authorization: &AuthorizationSession,
        credential: Credential,
        event: AuditEvent,
    ) -> Result<Credential, Error> {
        let mut session = self.begin_tx().await?;
        self.authorize(
            authorization.workspace_id,
            authorization.actor,
            true,
            &mut session,
        )
        .await?;
        let current = self.database.collection::<AuthorizationDocument>("oauth_authorizations").update_one(doc! {"id":authorization.id.to_string(),"state":"exchanging","expires_at":{"$gt":bson::DateTime::now()}},doc! {"$set":{"state":"completed"},"$unset":{"verifier":"","code":"","state_hash":""}}).session(&mut session).await.map_err(storage)?;
        if current.matched_count != 1 {
            return Err(Error::Conflict);
        }
        let result = if let Some(revision) = authorization.revision {
            let original = self
                .load(
                    authorization.workspace_id,
                    authorization.credential_id,
                    &mut session,
                )
                .await?;
            if original.oauth.as_ref().map(|value| &value.account_id)
                != credential.oauth.as_ref().map(|value| &value.account_id)
            {
                return Err(Error::Conflict);
            }
            let metadata = credential.oauth.clone().map(OAuthMetadataDocument::from);
            self.update(authorization.workspace_id,authorization.credential_id,revision,doc! {"name":&credential.name,"encrypted_secret":bson::serialize_to_bson(&credential.encrypted_secret).map_err(|_| Error::Storage)?,"oauth":bson::serialize_to_bson(&metadata).map_err(|_| Error::Storage)?},doc! {"oauth_claim_until":""},&event,&mut session).await?
        } else {
            let collection = self.database.collection::<Document>("credentials");
            if collection
                .count_documents(
                    doc! {"workspace_id":authorization.workspace_id.to_string(),"deleted":false},
                )
                .session(&mut session)
                .await
                .map_err(storage)?
                >= 200
            {
                return Err(Error::Capacity);
            }
            let mut document = bson::serialize_to_document(&CredentialDocument::from(&credential))
                .map_err(|_| Error::Storage)?;
            document.insert(
                "_audit_outbox",
                vec![audit_outbox::entry(&event).map_err(storage)?],
            );
            collection
                .insert_one(document)
                .session(&mut session)
                .await
                .map_err(storage)?;
            credential
        };
        Self::commit(&mut session).await?;
        Ok(result)
    }
    pub(super) async fn fail_authorization(&self, id: OAuthAuthorizationId) -> Result<(), Error> {
        self.database
            .collection::<Document>("oauth_authorizations")
            .update_one(
                doc! {"id":id.to_string(),"state":"exchanging"},
                doc! {"$set":{"state":"failed"},"$unset":{"verifier":"","code":""}},
            )
            .await
            .map_err(storage)?;
        Ok(())
    }
}
