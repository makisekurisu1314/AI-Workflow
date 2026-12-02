use super::{
    bson_models::OAuthMetadataDocument,
    mongo_oauth_store::{MongoOAuthStore, storage},
};
use crate::{
    modules::{
        audit::{
            application::audit,
            domain::{ActorKind, AuditActor, AuditEvent, AuditOutcome, action},
        },
        credential::{
            application::oauth_store::{
                AccessClaim, CredentialExecutionGrant, OAuthError as Error,
            },
            domain::{
                Credential, EncryptedSecret,
                oauth::{OAuthMetadata, OAuthState},
            },
        },
    },
    shared::types::id::{CredentialId, UserId, WorkspaceId},
};
use mongodb::bson::{self, Document, doc};

fn expired_event(workspace: WorkspaceId, id: CredentialId, actor: UserId) -> AuditEvent {
    let mut event = audit::prepare(
        AuditEvent::new(action::OAUTH_REAUTH_REQUIRED, AuditOutcome::Success)
            .target("credential", id),
    );
    event.actor = AuditActor {
        kind: ActorKind::User,
        id: Some(actor.to_string()),
    };
    event.workspace_id = Some(workspace.to_string());
    event.reason_code = Some("refresh_unavailable".into());
    event
}

impl MongoOAuthStore {
    pub(super) async fn claim_access(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: CredentialId,
        force: Option<i64>,
        grant: Option<CredentialExecutionGrant<'_>>,
    ) -> Result<AccessClaim, Error> {
        let mut session = self.begin_tx().await?;
        self.authorize_execution_use(workspace, actor, id, force.is_some(), grant, &mut session)
            .await?;
        let current = self.load(workspace, id, &mut session).await?;
        if force.is_some_and(|revision| revision != current.revision) {
            return Err(Error::Conflict);
        }
        let metadata = current.oauth.as_ref().ok_or(Error::InvalidInput)?;
        if matches!(
            metadata.state,
            OAuthState::Disconnected | OAuthState::ReauthRequired
        ) {
            return Err(Error::ReauthRequired);
        }
        let now = chrono::Utc::now();
        if metadata.state == OAuthState::Refreshing {
            let active = self.database.collection::<Document>("credentials").find_one(doc! {"id":id.to_string(),"oauth_claim_until":{"$gt":bson::DateTime::from_chrono(now)}}).session(&mut session).await.map_err(storage)?.is_some();
            if active {
                Self::commit(&mut session).await?;
                return Ok(AccessClaim::Busy);
            }
        } else if force.is_none()
            && metadata
                .expires_at
                .is_none_or(|expiry| expiry > now + chrono::Duration::seconds(60))
        {
            Self::commit(&mut session).await?;
            return Ok(AccessClaim::Ready(current));
        } else if force.is_some() && !metadata.refreshable {
            return Err(Error::InvalidInput);
        }
        if metadata.state == OAuthState::Refreshing
            || !metadata.refreshable
            || metadata
                .refresh_expires_at
                .is_some_and(|expiry| expiry <= now)
        {
            self.update(
                workspace,
                id,
                current.revision,
                doc! {"oauth.state":"reauth_required","oauth.reason":"refresh_unavailable"},
                doc! {"encrypted_secret":"","oauth_claim_until":""},
                &expired_event(workspace, id, actor),
                &mut session,
            )
            .await?;
            Self::commit(&mut session).await?;
            return Err(Error::ReauthRequired);
        }
        let revision = current.revision.checked_add(1).ok_or(Error::Conflict)?;
        let changed = self.database.collection::<Document>("credentials").update_one(doc! {"id":id.to_string(),"revision":current.revision,"oauth.state":"connected","deleted":false},doc! {"$set":{"oauth.state":"refreshing","oauth_claim_until":bson::DateTime::from_chrono(now+chrono::Duration::seconds(120)),"updated_at":bson::DateTime::now()},"$inc":{"revision":1_i64}}).session(&mut session).await.map_err(storage)?;
        if changed.matched_count != 1 {
            return Err(Error::Conflict);
        }
        Self::commit(&mut session).await?;
        let mut current = current;
        current.revision = revision;
        current.oauth.as_mut().ok_or(Error::Storage)?.state = OAuthState::Refreshing;
        Ok(AccessClaim::Refresh(current))
    }
    pub(super) async fn save_refresh(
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
        let mut session = self.begin_tx().await?;
        self.authorize_execution_use(workspace, actor, id, false, grant, &mut session)
            .await?;
        let current = self.load(workspace, id, &mut session).await?;
        if current.revision != revision
            || current
                .oauth
                .as_ref()
                .is_none_or(|meta| meta.state != OAuthState::Refreshing)
        {
            return Err(Error::Conflict);
        }
        let result = self.update(workspace,id,revision,doc! {"encrypted_secret":bson::serialize_to_bson(&secret).map_err(|_| Error::Storage)?,"oauth":bson::serialize_to_bson(&OAuthMetadataDocument::from(metadata)).map_err(|_| Error::Storage)?},doc! {"oauth_claim_until":""},&event,&mut session).await?;
        Self::commit(&mut session).await?;
        Ok(result)
    }
    pub(super) async fn invalidate_token(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: CredentialId,
        revision: i64,
        reason: &str,
        event: AuditEvent,
        grant: Option<CredentialExecutionGrant<'_>>,
    ) -> Result<(), Error> {
        let mut session = self.begin_tx().await?;
        self.authorize_execution_use(workspace, actor, id, false, grant, &mut session)
            .await?;
        let current = self.load(workspace, id, &mut session).await?;
        if current.revision != revision {
            return Ok(());
        }
        if current.oauth.is_none() {
            return Err(Error::InvalidInput);
        }
        self.update(
            workspace,
            id,
            revision,
            doc! {"oauth.state":"reauth_required","oauth.reason":reason},
            doc! {"encrypted_secret":"","oauth_claim_until":""},
            &event,
            &mut session,
        )
        .await?;
        Self::commit(&mut session).await
    }
    pub(super) async fn disconnect_token(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: CredentialId,
        revision: i64,
        event: AuditEvent,
    ) -> Result<Credential, Error> {
        let mut session = self.begin_tx().await?;
        self.authorize(workspace, actor, true, &mut session).await?;
        let current = self.load(workspace, id, &mut session).await?;
        if current.revision != revision {
            return Err(Error::Conflict);
        }
        let metadata = current.oauth.as_ref().ok_or(Error::InvalidInput)?;
        if metadata.state == OAuthState::Refreshing && self.refresh_active(id, &mut session).await?
        {
            return Err(Error::Conflict);
        }
        let result = self.update(workspace,id,revision,doc! {"oauth.state":"disconnected","oauth.reason":bson::Bson::Null,"oauth.refreshable":false},doc! {"encrypted_secret":"","oauth_claim_until":""},&event,&mut session).await?;
        Self::commit(&mut session).await?;
        Ok(result)
    }
}
