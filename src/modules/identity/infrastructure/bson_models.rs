use serde_with::serde_as;

#[serde_as]
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct UserDocument {
    pub id: crate::shared::types::id::UserId,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
    pub email: String,
    pub password_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub google_sub: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credential_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_version: Option<String>,
    pub email_verified: bool,

    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    pub created_at: chrono::DateTime<chrono::Utc>,

    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    pub updated_at: chrono::DateTime<chrono::Utc>,
}

impl From<&crate::modules::identity::domain::user::entities::User> for UserDocument {
    fn from(value: &crate::modules::identity::domain::user::entities::User) -> Self {
        Self {
            id: value.id,
            name: value.name.clone(),
            avatar: value.avatar.clone(),
            email: value.email.clone(),
            password_hash: value.password_hash.clone(),
            google_sub: value.google_sub.clone(),
            credential_version: value.credential_version.clone(),
            session_version: value.session_version.clone(),
            email_verified: value.email_verified,
            created_at: value.created_at,
            updated_at: value.updated_at,
        }
    }
}

impl From<UserDocument> for crate::modules::identity::domain::user::entities::User {
    fn from(value: UserDocument) -> Self {
        Self {
            id: value.id,
            name: value.name,
            avatar: value.avatar,
            email: value.email,
            password_hash: value.password_hash,
            google_sub: value.google_sub,
            credential_version: value.credential_version,
            session_version: value.session_version,
            email_verified: value.email_verified,
            created_at: value.created_at,
            updated_at: value.updated_at,
        }
    }
}

impl UserDocument {
    pub(crate) fn into_domain(self) -> crate::modules::identity::domain::user::entities::User {
        self.into()
    }
}
