use serde_with::serde_as;

#[serde_as]
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct CredentialDocument {
    pub id: crate::shared::types::id::CredentialId,
    pub workspace_id: crate::shared::types::id::WorkspaceId,
    pub name: String,
    pub kind: crate::modules::credential::domain::CredentialKind,
    pub oauth: Option<OAuthMetadataDocument>,
    pub revision: i64,
    pub created_by: crate::shared::types::id::UserId,
    pub deleted: bool,
    pub encrypted_secret: Option<crate::modules::credential::domain::EncryptedSecret>,
    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    pub created_at: chrono::DateTime<chrono::Utc>,
    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    pub updated_at: chrono::DateTime<chrono::Utc>,
}

impl From<&crate::modules::credential::domain::Credential> for CredentialDocument {
    fn from(value: &crate::modules::credential::domain::Credential) -> Self {
        Self {
            id: value.id,
            workspace_id: value.workspace_id,
            name: value.name.clone(),
            kind: value.kind.clone(),
            oauth: value.oauth.clone().map(Into::into),
            revision: value.revision,
            created_by: value.created_by,
            deleted: value.deleted,
            encrypted_secret: value.encrypted_secret.clone(),
            created_at: value.created_at,
            updated_at: value.updated_at,
        }
    }
}

impl From<CredentialDocument> for crate::modules::credential::domain::Credential {
    fn from(value: CredentialDocument) -> Self {
        Self {
            id: value.id,
            workspace_id: value.workspace_id,
            name: value.name,
            kind: value.kind,
            oauth: value.oauth.map(Into::into),
            revision: value.revision,
            created_by: value.created_by,
            deleted: value.deleted,
            encrypted_secret: value.encrypted_secret,
            created_at: value.created_at,
            updated_at: value.updated_at,
        }
    }
}

impl CredentialDocument {
    pub(crate) fn into_domain(self) -> crate::modules::credential::domain::Credential {
        self.into()
    }
}

#[serde_as]
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct OAuthMetadataDocument {
    pub provider: String,
    pub state: crate::modules::credential::domain::oauth::OAuthState,
    pub account_id: String,
    pub account_name: String,
    pub scopes: Vec<String>,
    pub refreshable: bool,
    #[serde_as(as = "Option<mongodb::bson::serde_helpers::datetime::FromChrono04DateTime>")]
    pub expires_at: Option<chrono::DateTime<chrono::Utc>>,
    #[serde_as(as = "Option<mongodb::bson::serde_helpers::datetime::FromChrono04DateTime>")]
    pub refresh_expires_at: Option<chrono::DateTime<chrono::Utc>>,
    pub reason: Option<String>,
}

impl From<crate::modules::credential::domain::oauth::OAuthMetadata> for OAuthMetadataDocument {
    fn from(value: crate::modules::credential::domain::oauth::OAuthMetadata) -> Self {
        Self {
            provider: value.provider,
            state: value.state,
            account_id: value.account_id,
            account_name: value.account_name,
            scopes: value.scopes,
            refreshable: value.refreshable,
            expires_at: value.expires_at,
            refresh_expires_at: value.refresh_expires_at,
            reason: value.reason,
        }
    }
}

impl From<OAuthMetadataDocument> for crate::modules::credential::domain::oauth::OAuthMetadata {
    fn from(value: OAuthMetadataDocument) -> Self {
        Self {
            provider: value.provider,
            state: value.state,
            account_id: value.account_id,
            account_name: value.account_name,
            scopes: value.scopes,
            refreshable: value.refreshable,
            expires_at: value.expires_at,
            refresh_expires_at: value.refresh_expires_at,
            reason: value.reason,
        }
    }
}
