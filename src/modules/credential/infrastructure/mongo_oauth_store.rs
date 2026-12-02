use crate::{
    modules::{
        audit::{domain::AuditEvent, infrastructure::audit_outbox},
        credential::{
            application::oauth_store::{
                AccessClaim, CredentialExecutionGrant, OAuthError as Error, OAuthStore,
            },
            domain::{
                Credential, EncryptedSecret,
                oauth::{AuthorizationSession, OAuthMetadata},
            },
            infrastructure::bson_models::CredentialDocument,
        },
        workspace::{domain::WorkspacePermission, infrastructure::bson_models::WorkspaceDocument},
    },
    platform::workspace_transaction::{TransactionError, WorkspaceTransaction},
    shared::types::id::{CredentialId, OAuthAuthorizationId, UserId, WorkspaceId},
};
use mongodb::{
    ClientSession, Database,
    bson::{self, Document, doc},
};

pub struct MongoOAuthStore {
    pub(super) database: Database,
}
pub(super) fn storage(error: mongodb::error::Error) -> Error {
    if error.contains_label("TransientTransactionError") {
        Error::Conflict
    } else {
        Error::Storage
    }
}
pub(super) fn transaction(error: TransactionError) -> Error {
    match error {
        TransactionError::Conflict => Error::Conflict,
        TransactionError::Forbidden => Error::Forbidden,
        TransactionError::NotFound => Error::NotFound,
        TransactionError::TransactionsRequired => Error::TransactionsRequired,
        TransactionError::Storage => Error::Storage,
    }
}

impl MongoOAuthStore {
    pub fn new(database: Database) -> Self {
        Self { database }
    }
    pub(super) async fn begin_tx(&self) -> Result<ClientSession, Error> {
        WorkspaceTransaction::new(self.database.clone())
            .begin()
            .await
            .map_err(transaction)
    }
    pub(super) async fn commit(session: &mut ClientSession) -> Result<(), Error> {
        WorkspaceTransaction::commit(session)
            .await
            .map_err(transaction)
    }
    pub(super) async fn authorize(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        managing: bool,
        session: &mut ClientSession,
    ) -> Result<(), Error> {
        let filter = doc! {"id":workspace.to_string(),"deleted":false,"members":actor.to_string()};
        let collection = self.database.collection::<WorkspaceDocument>("workspaces");
        let value = collection
            .find_one(filter.clone())
            .session(&mut *session)
            .await
            .map_err(storage)?
            .ok_or(Error::NotFound)?
            .into_domain();
        if !value.can(actor, WorkspacePermission::ManageCredentials)
            && (managing || !value.can(actor, WorkspacePermission::UseCredentials))
        {
            return Err(Error::Forbidden);
        }
        let changed = collection
            .update_one(filter, doc! {"$inc":{"credential_write_version":1_i64}})
            .session(session)
            .await
            .map_err(storage)?;
        if changed.matched_count != 1 {
            return Err(Error::Conflict);
        }
        Ok(())
    }
    pub(super) async fn authorize_execution_use(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: CredentialId,
        managing: bool,
        grant: Option<CredentialExecutionGrant<'_>>,
        session: &mut ClientSession,
    ) -> Result<(), Error> {
        let Some(grant) = grant else {
            return self.authorize(workspace, actor, managing, session).await;
        };
        if managing {
            return Err(Error::Forbidden);
        }
        WorkspaceTransaction::new(self.database.clone())
            .workspace(
                workspace,
                actor,
                WorkspacePermission::UpdateWorkflows,
                session,
            )
            .await
            .map_err(transaction)?;
        let active = self
            .database
            .collection::<Document>("executions")
            .find_one(doc! {
                "id": grant.execution_id.to_string(),
                "workspace_id": workspace.to_string(),
                "started_by": actor.to_string(),
                "mode": "draft",
                "status": "running",
                "nodes": { "$elemMatch": {
                    "node_id": grant.node_id.to_string(),
                    "status": "running",
                    "lease_id": grant.lease_id,
                    "lease_until": { "$gt": bson::DateTime::now() },
                }},
            })
            .projection(doc! {"_id": 1})
            .session(&mut *session)
            .await
            .map_err(storage)?
            .is_some();
        let mut node = doc! { "id": grant.node_id.to_string() };
        node.insert(
            format!("setting.{}", grant.credential_field),
            id.to_string(),
        );
        let authorized = active
            && self
                .database
                .collection::<Document>("execution_snapshots")
                .find_one(doc! {
                    "execution_id": grant.execution_id.to_string(),
                    "workspace_id": workspace.to_string(),
                    "delegated_draft_credentials": true,
                    "credential_ids": id.to_string(),
                    "nodes": { "$elemMatch": node },
                })
                .projection(doc! {"_id": 1})
                .session(&mut *session)
                .await
                .map_err(storage)?
                .is_some();
        if authorized {
            Ok(())
        } else {
            Err(Error::Forbidden)
        }
    }
    pub(super) async fn refresh_active(
        &self,
        id: CredentialId,
        session: &mut ClientSession,
    ) -> Result<bool, Error> {
        Ok(self.database.collection::<Document>("credentials").find_one(doc! {"id":id.to_string(),"oauth.state":"refreshing","oauth_claim_until":{"$gt":bson::DateTime::now()}}).session(session).await.map_err(storage)?.is_some())
    }
    pub(super) async fn load(
        &self,
        workspace: WorkspaceId,
        id: CredentialId,
        session: &mut ClientSession,
    ) -> Result<Credential, Error> {
        self.database
            .collection::<CredentialDocument>("credentials")
            .find_one(
                doc! {"id":id.to_string(),"workspace_id":workspace.to_string(),"deleted":false},
            )
            .session(session)
            .await
            .map_err(storage)?
            .map(Into::into)
            .ok_or(Error::NotFound)
    }
    pub(super) async fn update(
        &self,
        workspace: WorkspaceId,
        id: CredentialId,
        revision: i64,
        fields: Document,
        unset: Document,
        event: &AuditEvent,
        session: &mut ClientSession,
    ) -> Result<Credential, Error> {
        if revision < 1 || revision == i64::MAX {
            return Err(Error::Conflict);
        }
        let mut fields = fields;
        fields.insert("updated_at", bson::DateTime::now());
        let mut update = doc! {"$set":fields,"$inc":{"revision":1_i64}};
        if !unset.is_empty() {
            update.insert("$unset", unset);
        }
        let update = audit_outbox::append(update, event, false).map_err(storage)?;
        self.database.collection::<CredentialDocument>("credentials").find_one_and_update(audit_outbox::bounded(doc! {"id":id.to_string(),"workspace_id":workspace.to_string(),"deleted":false,"revision":revision}),update).return_document(mongodb::options::ReturnDocument::After).session(session).await.map_err(storage)?.map(Into::into).ok_or(Error::Conflict)
    }
}

#[async_trait::async_trait]
impl OAuthStore for MongoOAuthStore {
    async fn begin(&self, value: AuthorizationSession) -> Result<(), Error> {
        self.begin_authorization(value).await
    }
    async fn pending(&self, hash: &str) -> Result<AuthorizationSession, Error> {
        self.pending_authorization(hash).await
    }
    async fn callback(
        &self,
        id: OAuthAuthorizationId,
        hash: &str,
        code: Option<EncryptedSecret>,
    ) -> Result<(), Error> {
        self.save_callback(id, hash, code).await
    }
    async fn session(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: OAuthAuthorizationId,
        claim: bool,
    ) -> Result<AuthorizationSession, Error> {
        self.claim_authorization(workspace, actor, id, claim).await
    }
    async fn complete(
        &self,
        authorization: &AuthorizationSession,
        credential: Credential,
        event: AuditEvent,
    ) -> Result<Credential, Error> {
        self.complete_authorization(authorization, credential, event)
            .await
    }
    async fn fail(&self, id: OAuthAuthorizationId) -> Result<(), Error> {
        self.fail_authorization(id).await
    }
    async fn credential(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: CredentialId,
    ) -> Result<Credential, Error> {
        let mut session = self.begin_tx().await?;
        self.authorize(workspace, actor, true, &mut session).await?;
        let value = self.load(workspace, id, &mut session).await?;
        Self::commit(&mut session).await?;
        Ok(value)
    }
    async fn access(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: CredentialId,
        force: Option<i64>,
        grant: Option<CredentialExecutionGrant<'_>>,
    ) -> Result<AccessClaim, Error> {
        self.claim_access(workspace, actor, id, force, grant).await
    }
    async fn refreshed(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: CredentialId,
        revision: i64,
        secret: EncryptedSecret,
        metadata: OAuthMetadata,
        event: AuditEvent,
        grant: Option<CredentialExecutionGrant<'_>>,
    ) -> Result<Credential, Error> {
        self.save_refresh(
            workspace, actor, id, revision, secret, metadata, event, grant,
        )
        .await
    }
    async fn invalidate(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: CredentialId,
        revision: i64,
        reason: &str,
        event: AuditEvent,
        grant: Option<CredentialExecutionGrant<'_>>,
    ) -> Result<(), Error> {
        self.invalidate_token(workspace, actor, id, revision, reason, event, grant)
            .await
    }
    async fn disconnect(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: CredentialId,
        revision: i64,
        event: AuditEvent,
    ) -> Result<Credential, Error> {
        self.disconnect_token(workspace, actor, id, revision, event)
            .await
    }
}
