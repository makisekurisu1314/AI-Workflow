use serde_with::serde_as;

#[serde_as]
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct WorkspaceDocument {
    pub id: crate::shared::types::id::WorkspaceId,
    pub workspace_code: String,
    pub join_code_enabled: bool,
    pub name: String,
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub logo_style: Option<crate::shared::logo_style::LogoStyle>,
    pub owner_id: crate::shared::types::id::UserId,
    pub members: Vec<crate::shared::types::id::UserId>,
    pub deleted: bool,
    pub roles: std::collections::BTreeMap<String, String>,
    pub invitations: Vec<crate::modules::workspace::domain::WorkspaceInvitation>,
    #[serde(deserialize_with = "crate::modules::workspace::domain::deserialize_roles")]
    pub role_definitions: Vec<crate::modules::workspace::domain::WorkspaceRole>,
    pub membership_version: i64,
    #[serde(default)]
    pub test_delivery_targets: crate::modules::workspace::domain::TestDeliveryTargets,
    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    pub created_at: chrono::DateTime<chrono::Utc>,
    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    pub updated_at: chrono::DateTime<chrono::Utc>,
}

impl From<&crate::modules::workspace::domain::Workspace> for WorkspaceDocument {
    fn from(value: &crate::modules::workspace::domain::Workspace) -> Self {
        Self {
            id: value.id,
            workspace_code: value.workspace_code.clone(),
            join_code_enabled: value.join_code_enabled,
            name: value.name.clone(),
            description: value.description.clone(),
            logo_style: value.logo_style.clone(),
            owner_id: value.owner_id,
            members: value.members.clone(),
            deleted: value.deleted,
            roles: value.roles.clone(),
            invitations: value.invitations.clone(),
            role_definitions: value.role_definitions.clone(),
            membership_version: value.membership_version,
            test_delivery_targets: value.test_delivery_targets.clone(),
            created_at: value.created_at,
            updated_at: value.updated_at,
        }
    }
}

impl From<WorkspaceDocument> for crate::modules::workspace::domain::Workspace {
    fn from(value: WorkspaceDocument) -> Self {
        Self {
            id: value.id,
            workspace_code: value.workspace_code,
            join_code_enabled: value.join_code_enabled,
            name: value.name,
            description: value.description,
            logo_style: value.logo_style,
            owner_id: value.owner_id,
            members: value.members,
            deleted: value.deleted,
            roles: value.roles,
            invitations: value.invitations,
            role_definitions: value.role_definitions,
            membership_version: value.membership_version,
            test_delivery_targets: value.test_delivery_targets,
            created_at: value.created_at,
            updated_at: value.updated_at,
        }
    }
}

impl WorkspaceDocument {
    pub(crate) fn into_domain(self) -> crate::modules::workspace::domain::Workspace {
        self.into()
    }
}
