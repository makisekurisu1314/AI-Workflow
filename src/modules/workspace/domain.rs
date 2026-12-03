use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::shared::types::id::{UserId, WorkspaceId};

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct Workspace {
    pub id: WorkspaceId,
    pub workspace_code: String,
    pub join_code_enabled: bool,
    pub name: String,
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub logo_style: Option<crate::shared::logo_style::LogoStyle>,
    pub owner_id: UserId,
    pub members: Vec<UserId>,
    pub deleted: bool,
    pub roles: std::collections::BTreeMap<String, String>,
    pub invitations: Vec<WorkspaceInvitation>,
    #[serde(deserialize_with = "crate::modules::workspace::domain::deserialize_roles")]
    pub role_definitions: Vec<WorkspaceRole>,
    pub membership_version: i64,
    #[serde(default)]
    pub test_delivery_targets: TestDeliveryTargets,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TestDeliveryTargets {
    pub email: Option<String>,
    pub discord_channel: Option<String>,
}

impl TestDeliveryTargets {
    pub fn normalized(self) -> Result<Self, &'static str> {
        fn nonempty(value: Option<String>) -> Option<String> {
            value
                .map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty())
        }
        let email = nonempty(self.email);
        let discord_channel = nonempty(self.discord_channel);
        if email
            .as_ref()
            .is_some_and(|value| value.len() > 254 || value.parse::<lettre::Address>().is_err())
        {
            return Err("Enter a valid test email address.");
        }
        if discord_channel.as_ref().is_some_and(|value| {
            value.len() > 20 || !value.bytes().all(|byte| byte.is_ascii_digit())
        }) {
            return Err("Enter a valid Discord channel ID.");
        }
        Ok(Self {
            email,
            discord_channel,
        })
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspacePermission {
    #[serde(rename = "workflows.execute")]
    ExecuteWorkflows,
    #[serde(rename = "tasks.manage")]
    ManageTasks,
    #[serde(rename = "tasks.work")]
    WorkTasks,
    #[serde(rename = "tasks.review")]
    ReviewTasks,
    #[serde(rename = "workflows.publish")]
    PublishWorkflows,
    #[serde(rename = "credentials.manage")]
    ManageCredentials,
    #[serde(rename = "credentials.use")]
    UseCredentials,
    #[serde(rename = "workspace.manage_join_code")]
    ManageJoinCode,
    #[serde(rename = "workflows.read")]
    ReadWorkflows,
    #[serde(rename = "workflows.create")]
    CreateWorkflows,
    #[serde(rename = "workflows.update")]
    UpdateWorkflows,
    #[serde(rename = "workflows.delete")]
    DeleteWorkflows,
    #[serde(rename = "workspace.update")]
    UpdateWorkspace,
    #[serde(rename = "members.remove")]
    RemoveMembers,
    #[serde(rename = "members.assign_role")]
    AssignMemberRole,
    #[serde(rename = "members.read")]
    ReadMembers,
    #[serde(rename = "members.invite")]
    InviteMembers,
    #[serde(rename = "node_types.manage")]
    ManageNodeTypes,
    #[serde(rename = "roles.manage")]
    ManageRoles,
}

impl WorkspacePermission {
    pub const ALL: [Self; 19] = [
        Self::ExecuteWorkflows,
        Self::ManageTasks,
        Self::WorkTasks,
        Self::ReviewTasks,
        Self::PublishWorkflows,
        Self::ManageCredentials,
        Self::UseCredentials,
        Self::ReadWorkflows,
        Self::CreateWorkflows,
        Self::UpdateWorkflows,
        Self::DeleteWorkflows,
        Self::ManageJoinCode,
        Self::UpdateWorkspace,
        Self::ReadMembers,
        Self::InviteMembers,
        Self::RemoveMembers,
        Self::AssignMemberRole,
        Self::ManageNodeTypes,
        Self::ManageRoles,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::ExecuteWorkflows => "workflows.execute",
            Self::ManageTasks => "tasks.manage",
            Self::WorkTasks => "tasks.work",
            Self::ReviewTasks => "tasks.review",
            Self::PublishWorkflows => "workflows.publish",
            Self::ManageCredentials => "credentials.manage",
            Self::UseCredentials => "credentials.use",
            Self::ReadWorkflows => "workflows.read",
            Self::CreateWorkflows => "workflows.create",
            Self::UpdateWorkflows => "workflows.update",
            Self::DeleteWorkflows => "workflows.delete",
            Self::ManageJoinCode => "workspace.manage_join_code",
            Self::UpdateWorkspace => "workspace.update",
            Self::RemoveMembers => "members.remove",
            Self::AssignMemberRole => "members.assign_role",
            Self::ReadMembers => "members.read",
            Self::InviteMembers => "members.invite",
            Self::ManageNodeTypes => "node_types.manage",
            Self::ManageRoles => "roles.manage",
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct WorkspaceRole {
    pub id: String,
    pub name: String,
    pub permissions: Vec<WorkspacePermission>,
    pub builtin: bool,
}

pub fn default_roles() -> Vec<WorkspaceRole> {
    use WorkspacePermission::*;
    [
        ("owner", WorkspacePermission::ALL.to_vec()),
        ("admin", WorkspacePermission::ALL.to_vec()),
        (
            "member",
            vec![
                ReadMembers,
                ReadWorkflows,
                CreateWorkflows,
                UpdateWorkflows,
                WorkTasks,
                ReviewTasks,
            ],
        ),
        ("viewer", vec![ReadMembers, ReadWorkflows]),
    ]
    .into_iter()
    .map(|(id, permissions)| WorkspaceRole {
        id: id.to_owned(),
        name: id.to_owned(),
        permissions,
        builtin: true,
    })
    .collect()
}

pub(crate) fn deserialize_roles<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<WorkspaceRole>, D::Error> {
    let mut roles = Vec::<WorkspaceRole>::deserialize(deserializer)?;
    let builtin = default_roles();
    roles.retain(|role| !builtin.iter().any(|item| item.id == role.id));
    for role in &mut roles {
        if role.permissions.iter().any(|permission| {
            matches!(
                permission,
                WorkspacePermission::ManageTasks
                    | WorkspacePermission::WorkTasks
                    | WorkspacePermission::ReviewTasks
            )
        }) && !role
            .permissions
            .contains(&WorkspacePermission::ReadWorkflows)
        {
            role.permissions.push(WorkspacePermission::ReadWorkflows);
        }
    }
    roles.splice(0..0, builtin);
    Ok(roles)
}

#[derive(Clone, Serialize, Deserialize)]
pub struct WorkspaceInvitation {
    pub email: String,
    pub token_hash: String,
    pub role_id: String,
    pub invited_by: UserId,
    pub status: InvitationStatus,
    pub created_at: i64,
    pub responded_at: Option<i64>,
    pub correlation_id: String,
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InvitationStatus {
    #[default]
    Pending,
    Accepted,
    Declined,
    Revoked,
}

impl WorkspaceInvitation {
    pub fn resolve(&mut self, status: InvitationStatus) {
        if self.status == InvitationStatus::Pending {
            self.status = status;
            self.responded_at = Some(Utc::now().timestamp());
            self.token_hash.clear();
        }
    }
}

#[derive(Deserialize)]
pub struct ReceivedInvitation {
    pub workspace_id: WorkspaceId,
    pub workspace_name: String,
    pub invitation: WorkspaceInvitation,
}

impl Workspace {
    pub fn can_manage_test_delivery(&self, user: UserId) -> bool {
        matches!(self.role_id(user), Some("owner" | "admin"))
    }

    pub fn role_id(&self, user: UserId) -> Option<&str> {
        if !self.members.contains(&user) {
            return None;
        }
        if user == self.owner_id {
            return Some("owner");
        }
        self.roles.get(&user.to_string()).map(String::as_str)
    }

    pub fn role(&self, user: UserId) -> Option<&WorkspaceRole> {
        self.role_id(user)
            .and_then(|id| self.role_definitions.iter().find(|role| role.id == id))
    }

    pub fn can_assign_role(&self, actor: UserId, role: &WorkspaceRole) -> bool {
        if role.id == "owner" {
            return false;
        }
        if actor == self.owner_id && self.members.contains(&actor) {
            return true;
        }
        if role.id == "admin" {
            return false;
        }
        self.role(actor).is_some_and(|own| {
            role.permissions
                .iter()
                .all(|permission| own.permissions.contains(permission))
        })
    }

    pub fn can_manage_member(&self, actor: UserId, member: UserId) -> bool {
        let Some(target) = self.role(member) else {
            return false;
        };
        if member == self.owner_id {
            return false;
        }
        if actor == self.owner_id && self.members.contains(&actor) {
            return true;
        }
        if actor == member || target.id == "admin" {
            return false;
        }
        self.role(actor).is_some_and(|own| {
            target
                .permissions
                .iter()
                .all(|permission| own.permissions.contains(permission))
                && own
                    .permissions
                    .iter()
                    .any(|permission| !target.permissions.contains(permission))
        })
    }

    pub fn can(&self, user: UserId, permission: WorkspacePermission) -> bool {
        self.role(user)
            .is_some_and(|role| role.permissions.contains(&permission))
    }
}

pub const MAX_MEMBERS: usize = 1000;
pub const MAX_INVITATIONS: usize = 100;
pub const MAX_ROLES: usize = 100;

pub const MAX_INVITATION_RECORDS: usize = 1000;
