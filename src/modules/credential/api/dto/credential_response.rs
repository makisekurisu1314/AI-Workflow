use crate::{
    modules::credential::domain::{Credential, CredentialKind},
    shared::types::id::{CredentialId, UserId, WorkspaceId},
};
use chrono::{DateTime, Utc};
use serde::Serialize;

#[derive(Serialize)]
pub struct CredentialResponse {
    pub id: CredentialId,
    pub workspace_id: WorkspaceId,
    pub name: String,
    pub kind: CredentialKind,
    pub oauth: Option<crate::modules::credential::domain::oauth::OAuthMetadata>,
    pub revision: i64,
    pub created_by: UserId,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl From<Credential> for CredentialResponse {
    fn from(value: Credential) -> Self {
        Self {
            id: value.id,
            workspace_id: value.workspace_id,
            name: value.name,
            kind: value.kind,
            oauth: value.oauth,
            revision: value.revision,
            created_by: value.created_by,
            created_at: value.created_at,
            updated_at: value.updated_at,
        }
    }
}
