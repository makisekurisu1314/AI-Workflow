use crate::shared::types::id::{NotificationId, UserId, WorkspaceId};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NotificationKind {
    WorkspaceInvited,
    WorkspaceInvitationRevoked,
    WorkspaceInvitationDeclined,
    WorkspaceMemberJoined,
    WorkspaceMemberLeft,
    WorkspaceMemberRemoved,
    WorkspaceRoleChanged,
    WorkspaceOwnershipTransferred,
    ExecutionCompleted,
    ExecutionFailed,
    ExecutionCancelled,
    TaskDueSoon,
    TaskOverdue,
    TaskAssigned,
    TaskUnassigned,
    TaskReviewAssigned,
    TaskReviewUnassigned,
    TaskSubmitted,
    TaskApproved,
    TaskChangesRequested,
    TaskCancelled,
    TaskUpdated,
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct Notification {
    pub id: NotificationId,
    pub recipient_id: UserId,
    pub actor_id: Option<UserId>,
    pub kind: NotificationKind,
    pub workspace_id: WorkspaceId,
    pub resource_type: String,
    pub resource_id: String,
    pub source_event_id: String,
    pub deleted: bool,
    pub created_at: DateTime<Utc>,
    pub read_at: Option<DateTime<Utc>>,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NotificationQuery {
    pub before: Option<NotificationId>,
    pub limit: Option<u32>,
    pub unread_only: Option<bool>,
    pub kind: Option<NotificationKind>,
    pub workspace_id: Option<WorkspaceId>,
    pub read: Option<bool>,
    pub period: Option<NotificationPeriod>,
    pub page: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NotificationPeriod {
    Day,
    Week,
    Month,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NotificationPreferences {
    pub in_app: bool,
    pub email: bool,
    pub disabled_kinds: Vec<NotificationKind>,
}
impl Default for NotificationPreferences {
    fn default() -> Self {
        Self {
            in_app: true,
            email: false,
            disabled_kinds: Vec::new(),
        }
    }
}

pub struct NotificationEmailJob {
    pub notification: Notification,
    pub lease: String,
    pub attempts: i64,
}
