use super::{
    oauth_provider::OAuthProvider,
    oauth_store::{AccessClaim, OAuthError as Error, OAuthStore},
};
use crate::modules::credential::application::oauth_store::CredentialExecutionGrant;
use crate::{
    modules::{
        audit::{
            application::audit,
            domain::{ActorKind, AuditActor, AuditEvent, AuditOutcome, action},
        },
        credential::{
            domain::{
                Credential, CredentialKind,
                oauth::{
                    AuthorizationSession, AuthorizationStart, OAuthAccess, OAuthMetadata,
                    OAuthState, OAuthTokens,
                },
            },
            infrastructure::credential_cipher::CredentialCipher,
        },
    },
    shared::types::id::{CredentialId, OAuthAuthorizationId, UserId, WorkspaceId},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, sync::Arc};

pub struct OAuthService {
    store: Arc<dyn OAuthStore>,
    providers: HashMap<String, Arc<dyn OAuthProvider>>,
    cipher: Arc<CredentialCipher>,
}

fn random() -> Result<String, Error> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| Error::Storage)?;
    Ok(hex::encode(bytes))
}
fn event(action: &str, workspace: WorkspaceId, id: CredentialId, actor: UserId) -> AuditEvent {
    let mut event =
        audit::prepare(AuditEvent::new(action, AuditOutcome::Success).target("credential", id));
    event.workspace_id = Some(workspace.to_string());
    event.actor = AuditActor {
        kind: ActorKind::User,
        id: Some(actor.to_string()),
    };
    event
}

impl OAuthService {
    fn provider(&self, name: &str) -> Result<&dyn OAuthProvider, Error> {
        self.providers
            .get(name)
            .map(AsRef::as_ref)
            .ok_or(Error::Unavailable)
    }
    pub fn new(
        store: Arc<dyn OAuthStore>,
        providers: HashMap<String, Arc<dyn OAuthProvider>>,
        cipher: Arc<CredentialCipher>,
    ) -> Self {
        Self {
            store,
            providers,
            cipher,
        }
    }
    pub fn providers(&self) -> Vec<String> {
        let mut providers = self.providers.keys().cloned().collect::<Vec<_>>();
        providers.sort();
        providers
    }
    pub async fn begin(
        &self,
        provider: &str,
        workspace: WorkspaceId,
        actor: UserId,
        name: String,
        credential: Option<CredentialId>,
        revision: Option<i64>,
    ) -> Result<AuthorizationStart, Error> {
        let name = name.trim().to_owned();
        if name.is_empty()
            || name.chars().count() > 100
            || credential.is_some() != revision.is_some()
            || revision.is_some_and(|value| value < 1)
        {
            return Err(Error::InvalidInput);
        }
        let state = random()?;
        let verifier = random()?;
        let id = OAuthAuthorizationId::new();
        let credential_id = credential.unwrap_or_default();
        let expires_at = chrono::Utc::now() + chrono::Duration::minutes(10);
        let authorization_url = self.provider(provider)?.authorization_url(
            &state,
            &URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes())),
        );
        let encrypted = self
            .cipher
            .seal(
                workspace,
                credential_id,
                CredentialKind::BearerToken,
                &verifier,
            )
            .map_err(|_| Error::Storage)?;
        self.store
            .begin(AuthorizationSession {
                provider: provider.to_owned(),
                id,
                workspace_id: workspace,
                actor,
                credential_id,
                revision,
                name,
                state: "pending".into(),
                state_hash: Some(hex::encode(Sha256::digest(state.as_bytes()))),
                verifier: Some(encrypted),
                code: None,
                expires_at,
            })
            .await?;
        Ok(AuthorizationStart {
            id,
            authorization_url,
            expires_at,
        })
    }
    pub async fn callback(
        &self,
        provider: &str,
        state: String,
        code: Option<String>,
        denied: bool,
    ) -> Result<(OAuthAuthorizationId, &'static str), Error> {
        if state.len() != 64
            || !state.bytes().all(|ch| ch.is_ascii_hexdigit())
            || denied == code.is_some()
            || code.as_ref().is_some_and(|value| {
                value.is_empty() || value.len() > 4096 || value.chars().any(char::is_control)
            })
        {
            return Err(Error::InvalidInput);
        }
        let hash = hex::encode(Sha256::digest(state.as_bytes()));
        let session = self.store.pending(&hash).await?;
        if session.provider != provider || !self.providers.contains_key(provider) {
            return Err(Error::InvalidInput);
        }
        let encrypted = code
            .map(|code| {
                self.cipher
                    .seal(
                        session.workspace_id,
                        session.credential_id,
                        CredentialKind::BearerToken,
                        &code,
                    )
                    .map_err(|_| Error::Storage)
            })
            .transpose()?;
        self.store.callback(session.id, &hash, encrypted).await?;
        Ok((session.id, if denied { "denied" } else { "ready" }))
    }
    pub async fn status(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: OAuthAuthorizationId,
    ) -> Result<AuthorizationSession, Error> {
        self.store.session(workspace, actor, id, false).await
    }
    pub async fn complete(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: OAuthAuthorizationId,
    ) -> Result<Credential, Error> {
        let session = self.store.session(workspace, actor, id, true).await?;
        if session.state == "completed" {
            return self
                .store
                .credential(workspace, actor, session.credential_id)
                .await;
        }
        let result = self.exchange(&session).await;
        if result.is_err() {
            let _ = self.store.fail(id).await;
        }
        result
    }
    async fn exchange(&self, session: &AuthorizationSession) -> Result<Credential, Error> {
        let open = |value: &Option<crate::modules::credential::domain::EncryptedSecret>| {
            self.cipher
                .open(
                    session.workspace_id,
                    session.credential_id,
                    CredentialKind::BearerToken,
                    value.as_ref().ok_or(Error::Conflict)?,
                )
                .map_err(|_| Error::Storage)
        };
        let code = open(&session.code)?;
        let verifier = open(&session.verifier)?;
        let provider = self.provider(&session.provider)?;
        let grant = provider.exchange(&code, &verifier).await?;
        let (account_id, account_name) = provider.account(&grant.tokens.access_token).await?;
        let encrypted_secret = self
            .cipher
            .seal(
                session.workspace_id,
                session.credential_id,
                CredentialKind::BearerToken,
                &serde_json::to_string(&grant.tokens).map_err(|_| Error::Storage)?,
            )
            .map_err(|_| Error::Storage)?;
        let now = chrono::Utc::now();
        let credential = Credential {
            id: session.credential_id,
            workspace_id: session.workspace_id,
            name: session.name.clone(),
            kind: CredentialKind::BearerToken,
            oauth: Some(OAuthMetadata {
                provider: session.provider.clone(),
                state: OAuthState::Connected,
                account_id,
                account_name,
                scopes: grant.scopes,
                refreshable: grant.tokens.refresh_token.is_some(),
                expires_at: grant.expires_at,
                refresh_expires_at: grant.refresh_expires_at,
                reason: None,
            }),
            revision: 1,
            created_by: session.actor,
            deleted: false,
            encrypted_secret: Some(encrypted_secret),
            created_at: now,
            updated_at: now,
        };
        self.store
            .complete(
                session,
                credential,
                event(
                    action::OAUTH_CONNECTED,
                    session.workspace_id,
                    session.credential_id,
                    session.actor,
                ),
            )
            .await
    }
    fn tokens(&self, credential: &Credential) -> Result<OAuthTokens, Error> {
        let plaintext = self
            .cipher
            .open(
                credential.workspace_id,
                credential.id,
                credential.kind,
                credential
                    .encrypted_secret
                    .as_ref()
                    .ok_or(Error::ReauthRequired)?,
            )
            .map_err(|_| Error::Storage)?;
        serde_json::from_str(&plaintext).map_err(|_| Error::Storage)
    }
    pub async fn access(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: CredentialId,
        force: Option<i64>,
    ) -> Result<OAuthAccess, Error> {
        self.access_for_execution(workspace, actor, id, force, None)
            .await
    }

    pub(crate) async fn access_for_execution(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: CredentialId,
        force: Option<i64>,
        grant: Option<CredentialExecutionGrant<'_>>,
    ) -> Result<OAuthAccess, Error> {
        for _ in 0..120 {
            let claim = match self.store.access(workspace, actor, id, force, grant).await {
                Err(Error::Conflict) if force.is_none() => {
                    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                    continue;
                }
                result => result?,
            };
            match claim {
                AccessClaim::Ready(current) => {
                    return Ok(OAuthAccess {
                        secret: self.tokens(&current)?.access_token,
                        revision: current.revision,
                    });
                }
                AccessClaim::Busy => {
                    if force.is_some() {
                        return Err(Error::Conflict);
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                }
                AccessClaim::Refresh(current) => {
                    let result = self.refresh(&current, actor, grant).await;
                    if result.is_err() {
                        let _ = self
                            .reject_for_execution(
                                workspace,
                                actor,
                                id,
                                current.revision,
                                "refresh_failed",
                                grant,
                            )
                            .await;
                    }
                    return result;
                }
            }
        }
        Err(Error::Conflict)
    }
    async fn refresh(
        &self,
        current: &Credential,
        actor: UserId,
        execution_grant: Option<CredentialExecutionGrant<'_>>,
    ) -> Result<OAuthAccess, Error> {
        let old = self.tokens(current)?;
        let mut metadata = current.oauth.clone().ok_or(Error::InvalidInput)?;
        let provider = self.provider(&metadata.provider)?;
        let mut grant = provider
            .refresh(old.refresh_token.as_deref().ok_or(Error::ReauthRequired)?)
            .await?;
        let (account_id, account_name) = provider.account(&grant.tokens.access_token).await?;
        if account_id != metadata.account_id {
            return Err(Error::ReauthRequired);
        }
        if grant.tokens.refresh_token.is_none() {
            grant.tokens.refresh_token = old.refresh_token;
            grant.refresh_expires_at = metadata.refresh_expires_at;
        }
        metadata.account_name = account_name;
        metadata.scopes = grant.scopes;
        metadata.state = OAuthState::Connected;
        metadata.reason = None;
        metadata.expires_at = grant.expires_at;
        metadata.refresh_expires_at = grant.refresh_expires_at;
        metadata.refreshable = grant.tokens.refresh_token.is_some();
        let encrypted = self
            .cipher
            .seal(
                current.workspace_id,
                current.id,
                current.kind,
                &serde_json::to_string(&grant.tokens).map_err(|_| Error::Storage)?,
            )
            .map_err(|_| Error::Storage)?;
        let saved = self
            .store
            .refreshed(
                current.workspace_id,
                actor,
                current.id,
                current.revision,
                encrypted,
                metadata,
                event(
                    action::OAUTH_REFRESHED,
                    current.workspace_id,
                    current.id,
                    actor,
                ),
                execution_grant,
            )
            .await?;
        Ok(OAuthAccess {
            secret: grant.tokens.access_token,
            revision: saved.revision,
        })
    }
    pub(crate) async fn reject_for_execution(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: CredentialId,
        revision: i64,
        reason: &str,
        grant: Option<CredentialExecutionGrant<'_>>,
    ) -> Result<(), Error> {
        let mut audit = event(action::OAUTH_REAUTH_REQUIRED, workspace, id, actor);
        audit.reason_code = Some(reason.into());
        self.store
            .invalidate(workspace, actor, id, revision, reason, audit, grant)
            .await
    }
    pub async fn refresh_connection(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: CredentialId,
        revision: i64,
    ) -> Result<Credential, Error> {
        if revision < 1 {
            return Err(Error::InvalidInput);
        }
        self.access(workspace, actor, id, Some(revision)).await?;
        self.store.credential(workspace, actor, id).await
    }
    pub async fn disconnect(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        id: CredentialId,
        revision: i64,
    ) -> Result<Credential, Error> {
        if revision < 1 {
            return Err(Error::InvalidInput);
        }
        self.store
            .disconnect(
                workspace,
                actor,
                id,
                revision,
                event(action::OAUTH_DISCONNECTED, workspace, id, actor),
            )
            .await
    }
}
