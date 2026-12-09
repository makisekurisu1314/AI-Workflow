use crate::{
    modules::{
        audit::{
            application::audit,
            domain::{AuditEvent, AuditOutcome, action},
        },
        credential::{
            application::credential_repository::{CredentialChange, CredentialError as Error},
            domain::{Credential, CredentialKind, TrelloSecret},
        },
        workspace::domain::WorkspacePermission,
    },
    shared::types::id::{CredentialId, UserId, WorkspaceId},
};

pub struct CredentialService;

impl CredentialService {
    pub async fn authorize(
        s: &CredentialServiceDependencies,
        workspace: WorkspaceId,
        actor: UserId,
        managing: bool,
    ) -> Result<(), Error> {
        let workspace = s
            .workspace_repository
            .get(workspace, actor)
            .await
            .map_err(|_| Error::Storage)?
            .ok_or(Error::NotFound)?;
        if workspace.can(actor, WorkspacePermission::ManageCredentials)
            || (!managing && workspace.can(actor, WorkspacePermission::UseCredentials))
        {
            Ok(())
        } else {
            Err(Error::Forbidden)
        }
    }

    fn input(name: &str, secret: Option<&str>) -> Result<(), Error> {
        if name.trim().is_empty() || name.trim().chars().count() > 100 {
            return Err(Error::InvalidInput);
        }
        if secret.is_some_and(|value| {
            value.is_empty() || value.len() > 8192 || value.chars().any(char::is_control)
        }) {
            return Err(Error::InvalidInput);
        }
        Ok(())
    }

    fn event(
        action: &str,
        workspace: WorkspaceId,
        id: CredentialId,
        fields: Vec<&str>,
    ) -> AuditEvent {
        let mut event = AuditEvent::new(action, AuditOutcome::Success).target("credential", id);
        event.workspace_id = Some(workspace.to_string());
        event.metadata.changed_fields = fields.into_iter().map(str::to_owned).collect();
        audit::prepare(event)
    }

    pub async fn list(
        s: &CredentialServiceDependencies,
        workspace: WorkspaceId,
        actor: UserId,
        after: Option<CredentialId>,
        limit: u32,
        criteria: crate::modules::credential::domain::CredentialFilter,
    ) -> Result<Vec<Credential>, Error> {
        if criteria
            .provider
            .as_ref()
            .is_some_and(|value| value != "github" && value != "manual")
            || (criteria.provider.as_deref() == Some("manual") && criteria.state.is_some())
        {
            return Err(Error::InvalidInput);
        }
        let mut criteria = criteria;
        if let Some(search) = &mut criteria.search {
            *search = search.trim().to_owned();
            if search.is_empty()
                || search.chars().count() > 100
                || search.chars().any(char::is_control)
            {
                return Err(Error::InvalidInput);
            }
        }
        Self::authorize(s, workspace, actor, false).await?;
        Ok(s.credential_repository
            .list(workspace, after, limit, criteria)
            .await?)
    }

    pub async fn get(
        s: &CredentialServiceDependencies,
        workspace: WorkspaceId,
        actor: UserId,
        id: CredentialId,
    ) -> Result<Credential, Error> {
        Self::authorize(s, workspace, actor, false).await?;
        s.credential_repository
            .get(workspace, id)
            .await?
            .ok_or(Error::NotFound)
    }

    pub async fn create(
        s: &CredentialServiceDependencies,
        workspace: WorkspaceId,
        actor: UserId,
        name: String,
        kind: CredentialKind,
        secret: String,
    ) -> Result<Credential, Error> {
        Self::authorize(s, workspace, actor, true).await?;
        Self::input(&name, Some(&secret))?;
        if kind == CredentialKind::Trello && TrelloSecret::parse(&secret).is_none() {
            return Err(Error::InvalidInput);
        }
        let id = CredentialId::new();
        let encrypted = s
            .credential_cipher
            .seal(workspace, id, kind, &secret)
            .map_err(|_| Error::Storage)?;
        let now = chrono::Utc::now();
        let credential = Credential {
            id,
            workspace_id: workspace,
            name: name.trim().to_owned(),
            kind,
            oauth: None,
            revision: 1,
            created_by: actor,
            deleted: false,
            encrypted_secret: Some(encrypted),
            created_at: now,
            updated_at: now,
        };
        let event = Self::event(
            action::CREDENTIAL_CREATED,
            workspace,
            id,
            vec!["name", "kind", "secret"],
        );
        Ok(s.credential_repository
            .change(
                workspace,
                actor,
                CredentialChange::Create(credential),
                event,
            )
            .await?)
    }

    pub async fn update(
        s: &CredentialServiceDependencies,
        workspace: WorkspaceId,
        actor: UserId,
        id: CredentialId,
        revision: i64,
        name: String,
        secret: Option<String>,
    ) -> Result<Credential, Error> {
        Self::authorize(s, workspace, actor, true).await?;
        Self::input(&name, secret.as_deref())?;
        if revision < 1 {
            return Err(Error::InvalidInput);
        }
        let current = s
            .credential_repository
            .get(workspace, id)
            .await?
            .ok_or(Error::NotFound)?;
        if current.revision != revision {
            return Err(Error::Conflict);
        }
        let mut fields = vec!["name"];
        let encrypted = if let Some(secret) = secret {
            if current.kind == CredentialKind::Trello && TrelloSecret::parse(&secret).is_none() {
                return Err(Error::InvalidInput);
            }
            fields.push("secret");
            Some(
                s.credential_cipher
                    .seal(workspace, id, current.kind, &secret)
                    .map_err(|_| Error::Storage)?,
            )
        } else {
            None
        };
        let event = Self::event(action::CREDENTIAL_UPDATED, workspace, id, fields);
        Ok(s.credential_repository
            .change(
                workspace,
                actor,
                CredentialChange::Update {
                    id,
                    revision,
                    name: name.trim().to_owned(),
                    secret: encrypted,
                },
                event,
            )
            .await?)
    }

    pub async fn delete(
        s: &CredentialServiceDependencies,
        workspace: WorkspaceId,
        actor: UserId,
        id: CredentialId,
        revision: i64,
    ) -> Result<(), Error> {
        Self::authorize(s, workspace, actor, true).await?;
        if revision < 1 {
            return Err(Error::InvalidInput);
        }
        let event = Self::event(action::CREDENTIAL_DELETED, workspace, id, vec!["deleted"]);
        s.credential_repository
            .change(
                workspace,
                actor,
                CredentialChange::Delete { id, revision },
                event,
            )
            .await?;
        Ok(())
    }
}

#[derive(Clone)]
pub struct CredentialServiceDependencies {
    pub(crate) credential_cipher: std::sync::Arc<
        crate::modules::credential::infrastructure::credential_cipher::CredentialCipher,
    >,
    pub(crate) credential_repository: std::sync::Arc<
        dyn crate::modules::credential::application::credential_repository::CredentialRepository,
    >,
    pub(crate) workspace_repository: std::sync::Arc<
        dyn crate::modules::workspace::application::workspace_repository::WorkspaceRepository,
    >,
}
