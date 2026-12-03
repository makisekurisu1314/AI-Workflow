use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct AuditEvent {
    pub id: String,
    pub schema_version: u32,
    pub occurred_at: DateTime<Utc>,
    pub action: String,
    pub actor: AuditActor,
    pub target: Option<AuditTarget>,
    pub workspace_id: Option<String>,
    pub outcome: AuditOutcome,
    pub reason_code: Option<String>,
    pub context: AuditContext,
    pub metadata: AuditMetadata,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct AuditActor {
    pub kind: ActorKind,
    pub id: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActorKind {
    Anonymous,
    User,
    System,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct AuditTarget {
    pub resource_type: String,
    pub id: String,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuditOutcome {
    Success,
    Denied,
    Failure,
    Skipped,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct AuditContext {
    pub correlation_id: Option<String>,
    pub request_id: Option<String>,
    pub method: Option<String>,
    pub route: Option<String>,
    pub peer_ip: Option<String>,
    pub user_agent: Option<String>,
    pub session_id: Option<String>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct AuditMetadata {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resource_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_of: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entry_node_id: Option<String>,
    pub workflow_id: Option<String>,
    pub workflow_version: Option<u32>,
    pub source_revision: Option<i64>,
    pub operation: Option<String>,
    pub role: Option<String>,
    pub previous_role: Option<String>,
    pub permissions: Vec<String>,
    pub previous_permissions: Vec<String>,
    pub http_status: Option<u16>,
    pub initiator: Option<AuditActor>,
    pub changed_fields: Vec<String>,
    pub auth_method: Option<String>,
    pub email_purpose: Option<String>,
    pub job_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub execution_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attachment_id: Option<String>,
}

impl AuditEvent {
    pub fn new(action: &str, outcome: AuditOutcome) -> Self {
        Self {
            id: ulid::Ulid::generate().to_string(),
            schema_version: 1,
            occurred_at: Utc::now(),
            action: action.to_owned(),
            actor: AuditActor {
                kind: ActorKind::Anonymous,
                id: None,
            },
            target: None,
            workspace_id: None,
            outcome,
            reason_code: None,
            context: AuditContext::default(),
            metadata: AuditMetadata::default(),
        }
    }

    pub fn target(mut self, resource_type: &str, id: impl ToString) -> Self {
        self.target = Some(AuditTarget {
            resource_type: resource_type.to_owned(),
            id: id.to_string(),
        });
        self
    }

    pub fn reason(mut self, code: &str) -> Self {
        self.reason_code = Some(code.to_owned());
        self
    }
}

pub mod action {
    pub const OAUTH_CONNECTED: &str = "credential.oauth_connected";
    pub const OAUTH_REFRESHED: &str = "credential.oauth_refreshed";
    pub const OAUTH_REAUTH_REQUIRED: &str = "credential.oauth_reauth_required";
    pub const OAUTH_DISCONNECTED: &str = "credential.oauth_disconnected";
    pub const WORKFLOW_TRIGGERS_CONFIGURED: &str = "workflow.triggers_configured";
    pub const EXECUTION_TEST_STARTED: &str = "execution.test_started";
    pub const ANALYTICS_ACCESS: &str = "analytics.access";
    pub const NOTIFICATION_PREFERENCES_UPDATED: &str = "notification.preferences_updated";
    pub const NOTIFICATION_EMAIL_DELIVERY: &str = "notification.email_delivery";
    pub const TASK_DEADLINE_REMINDER: &str = "task.deadline_reminder";
    pub const NOTIFICATION_READ: &str = "notification.read";
    pub const NOTIFICATION_DELETED: &str = "notification.deleted";
    pub const NOTIFICATIONS_READ_ALL: &str = "notification.read_all";
    pub const TASK_ATTACHMENT_ADDED: &str = "task.attachment_added";
    pub const TASK_ATTACHMENT_DELETED: &str = "task.attachment_deleted";
    pub const TASK_ATTACHMENT_ACCESS: &str = "task.attachment_access";
    pub const TASK_UPDATED: &str = "task.updated";
    pub const TASK_INPUT_SUBMITTED: &str = "task.input_submitted";
    pub const TASK_INPUT_TIMED_OUT: &str = "task.input_timed_out";
    pub const TASK_APPROVAL_DECIDED: &str = "task.approval_decided";
    pub const TASK_APPROVAL_TIMED_OUT: &str = "task.approval_timed_out";
    pub const TASK_COMPLETED: &str = "task.completed";
    pub const TASK_BATCH_CREATED: &str = "task.batch_created";
    pub const TASK_CREATED: &str = "task.created";
    pub const TASK_ASSIGNED: &str = "task.assigned";
    pub const TASK_SUBMITTED: &str = "task.submitted";
    pub const TASK_REVIEW: &str = "task.review";
    pub const TASK_APPROVED: &str = "task.approved";
    pub const TASK_CHANGES_REQUESTED: &str = "task.changes_requested";
    pub const TASK_CANCELLED: &str = "task.cancelled";
    pub const TASK_ACCESS: &str = "task.access";
    pub const EXECUTION_STARTED: &str = "execution.started";
    pub const EXECUTION_ACCESS: &str = "execution.access";
    pub const EXECUTION_CANCELLED: &str = "execution.cancelled";
    pub const EXECUTION_COMPLETED: &str = "execution.completed";
    pub const EXECUTION_FAILED: &str = "execution.failed";
    pub const CREDENTIAL_EXECUTION_AUTHORIZED: &str = "credential.execution_authorized";
    pub const WORKFLOW_VERSION_RESTORED: &str = "workflow.version_restored";
    pub const WORKFLOW_PUBLISHED: &str = "workflow.published";
    pub const CREDENTIAL_CREATED: &str = "credential.created";
    pub const CREDENTIAL_UPDATED: &str = "credential.updated";
    pub const CREDENTIAL_DELETED: &str = "credential.deleted";
    pub const CREDENTIAL_ACCESS: &str = "credential.access";
    pub const WORKSPACE_INVITATION_DECLINED: &str = "workspace.invitation_declined";
    pub const WORKSPACE_INVITATION_REVOKED: &str = "workspace.invitation_revoked";
    pub const WORKSPACE_JOIN_CODE_CHANGED: &str = "workspace.join_code_changed";
    pub const WORKSPACE_MEMBER_LEFT: &str = "workspace.member_left";
    pub const WORKSPACE_ROLE_CREATED: &str = "workspace.role_created";
    pub const WORKSPACE_ROLE_UPDATED: &str = "workspace.role_updated";
    pub const WORKSPACE_ROLE_DELETED: &str = "workspace.role_deleted";
    pub const WORKSPACE_INVITED: &str = "workspace.invitation_created";
    pub const WORKSPACE_JOINED: &str = "workspace.member_joined";
    pub const WORKSPACE_MEMBER_REMOVED: &str = "workspace.member_removed";
    pub const WORKSPACE_OWNERSHIP_TRANSFERRED: &str = "workspace.ownership_transferred";
    pub const WORKSPACE_ROLE_CHANGED: &str = "workspace.member_role_changed";

    pub const WORKSPACE_CREATED: &str = "workspace.created";
    pub const WORKSPACE_UPDATED: &str = "workspace.updated";
    pub const WORKSPACE_DELETED: &str = "workspace.deleted";
    pub const WORKSPACE_ACCESS: &str = "workspace.access";
    pub const AUTH_REFRESH_ROTATED: &str = "auth.refresh_rotated";
    pub const USER_TOKEN_ISSUED: &str = "user.token_issued";
    pub const API_REQUEST: &str = "api.request";
    pub const AUTH_LOGIN: &str = "auth.login";
    pub const AUTH_TOKEN_REFRESHED: &str = "auth.token_refreshed";
    pub const AUTH_SESSION_REVOKED: &str = "auth.session_revoked";
    pub const AUTH_SESSIONS_REVOKED: &str = "auth.sessions_revoked";
    pub const AUTH_REAUTHENTICATED: &str = "auth.reauthenticated";
    pub const AUTH_ACCESS: &str = "auth.access";
    pub const USER_REGISTERED: &str = "user.registered";
    pub const USER_PROFILE_UPDATED: &str = "user.profile_updated";
    pub const USER_EMAIL_VERIFIED: &str = "user.email_verified";
    pub const USER_PASSWORD_RESET: &str = "user.password_reset";
    pub const USER_PASSWORD_CHANGED: &str = "user.password_changed";
    pub const USER_GOOGLE_LINKED: &str = "user.google_linked";
    pub const USER_EMAIL_CHANGE_REQUESTED: &str = "user.email_change_requested";
    pub const USER_EMAIL_CHANGED: &str = "user.email_changed";
    pub const EMAIL_QUEUED: &str = "email.queued";
    pub const EMAIL_DELIVERY: &str = "email.delivery";
    pub const WORKFLOW_CANVAS_UPDATED: &str = "workflow.canvas_updated";
    pub const WORKFLOW_UPDATED: &str = "workflow.updated";
    pub const WORKFLOW_FOLDER_CREATED: &str = "workspace.folder_created";
    pub const WORKFLOW_FOLDER_RENAMED: &str = "workspace.folder_renamed";
    pub const WORKFLOW_FOLDER_DELETED: &str = "workspace.folder_deleted";
    pub const WORKFLOW_FOLDER_CHANGED: &str = "workflow.folder_changed";
    pub const WORKFLOW_DELETED: &str = "workflow.deleted";
    pub const WORKFLOW_ACCESS: &str = "workflow.access";
    pub const NODE_TYPE_CREATED: &str = "node_type.created";
    pub const NODE_TYPE_UPDATED: &str = "node_type.updated";
    pub const NODE_TYPE_PUBLISHED: &str = "node_type.published";
    pub const NODE_TYPE_DISABLED: &str = "node_type.disabled";
    pub const WORKFLOW_CREATED: &str = "workflow.created";
}
