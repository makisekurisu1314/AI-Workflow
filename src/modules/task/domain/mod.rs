pub mod attachment;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::shared::types::id::{
    AttachmentId, ExecutionId, TaskId, UserId, WorkflowId, WorkspaceId,
};

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskStatus {
    Pending,
    InProgress,
    PendingReview,
    ChangesRequested,
    Completed,
    Cancelled,
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskType {
    #[default]
    GeneralTask,
    InputRequired,
    FileUpload,
    Approval,
    Review,
}

impl TaskStatus {
    pub fn terminal(self) -> bool {
        matches!(self, Self::Completed | Self::Cancelled)
    }

    pub fn runnable(self) -> bool {
        matches!(
            self,
            Self::Pending | Self::InProgress | Self::ChangesRequested
        )
    }
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct TaskSubmission {
    pub attachment_ids: Vec<AttachmentId>,
    pub execution_id: ExecutionId,
    pub submitted_by: UserId,
    pub result: String,
    pub submitted_at: DateTime<Utc>,
    pub reviewed_by: Option<UserId>,
    pub approved: Option<bool>,
    pub feedback: Option<String>,
    pub reviewed_at: Option<DateTime<Utc>>,
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct Task {
    #[serde(default)]
    pub task_type: TaskType,
    pub priority: TaskPriority,
    pub due_at: Option<DateTime<Utc>>,
    pub id: TaskId,
    pub workspace_id: WorkspaceId,
    pub workflow_id: WorkflowId,
    pub workflow_version: u32,
    #[serde(default)]
    pub source_execution_id: Option<ExecutionId>,
    #[serde(default)]
    pub approval: Option<Approval>,
    #[serde(default)]
    pub input_request: Option<InputRequest>,
    pub title: String,
    pub description: String,
    #[serde(default)]
    pub completion_comment: Option<String>,
    #[serde(default)]
    pub decision_approved: Option<bool>,
    pub assigned_to: UserId,
    pub reviewer_id: UserId,
    pub created_by: UserId,
    pub status: TaskStatus,
    pub revision: i64,
    pub active_execution_count: i64,
    pub current_execution_id: Option<ExecutionId>,
    pub submissions: Vec<TaskSubmission>,
    pub attachments: Vec<attachment::TaskAttachment>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub finished_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewTask {
    #[serde(default)]
    pub task_type: TaskType,
    #[serde(default)]
    pub priority: TaskPriority,
    pub due_at: Option<DateTime<Utc>>,
    pub workflow_id: WorkflowId,
    pub workflow_version: u32,
    pub title: String,
    pub description: String,
    pub assigned_to: UserId,
    pub reviewer_id: UserId,
}

#[derive(Clone)]
pub struct WorkflowTask {
    pub workspace_id: WorkspaceId,
    pub workflow_id: WorkflowId,
    pub workflow_version: u32,
    pub execution_id: ExecutionId,
    pub node_id: crate::shared::types::id::NodeId,
    pub lease_id: String,
    pub wait_timeout_minutes: Option<u32>,
    pub form_fields: Option<crate::modules::workflow::domain::input_contract::InputContract>,
    pub assigned_to: UserId,
    pub title: String,
    pub description: String,
}

#[derive(Clone, Copy, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalDecision {
    Approved,
    Rejected,
    TimedOut,
}

impl ApprovalDecision {
    pub fn port(self) -> &'static str {
        match self {
            Self::Approved => "approved",
            Self::Rejected => "rejected",
            Self::TimedOut => "timed_out",
        }
    }
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct Approval {
    pub decision: Option<ApprovalDecision>,
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct InputRequest {
    pub fields: crate::modules::workflow::domain::input_contract::InputContract,
    pub values: Option<serde_json::Map<String, serde_json::Value>>,
}

pub enum TaskChange {
    Attach {
        filename: String,
        bytes: Vec<u8>,
    },
    DeleteAttachment {
        attachment_id: AttachmentId,
    },
    Details {
        title: String,
        description: String,
        priority: TaskPriority,
        due_at: Option<DateTime<Utc>>,
    },
    Complete {
        comment: String,
    },
    Decide {
        approved: bool,
        comment: String,
    },
    ReviewResult {
        message: String,
    },
    Assign {
        assigned_to: UserId,
        reviewer_id: UserId,
    },
    Submit {
        execution_id: ExecutionId,
        result: String,
        attachment_ids: Vec<AttachmentId>,
    },
    Review {
        approved: bool,
        feedback: String,
    },
    DecideApproval { approved: bool },
    SubmitInput { values: serde_json::Map<String, serde_json::Value> },
    Cancel,
}

pub(crate) fn can_work(
    workspace: &crate::modules::workspace::domain::Workspace,
    actor: UserId,
    assignee: UserId,
) -> bool {
    use crate::modules::workspace::domain::WorkspacePermission;
    actor == assignee && workspace.can(actor, WorkspacePermission::WorkTasks)
}

pub(crate) fn can_manage_execution(
    workspace: &crate::modules::workspace::domain::Workspace,
    actor: UserId,
    assignee: UserId,
) -> bool {
    use crate::modules::workspace::domain::WorkspacePermission;
    workspace.can(actor, WorkspacePermission::ManageTasks) || can_work(workspace, actor, assignee)
}

impl Task {
    pub fn visible(
        &self,
        workspace: &crate::modules::workspace::domain::Workspace,
        actor: UserId,
    ) -> bool {
        use crate::modules::workspace::domain::WorkspacePermission as Permission;
        workspace.can(actor, Permission::ReadWorkflows)
            && (workspace.can(actor, Permission::ManageTasks)
                || (self.assigned_to == actor && workspace.can(actor, Permission::WorkTasks))
                || (self.source_execution_id.is_none() && self.reviewer_id == actor && workspace.can(actor, Permission::ReviewTasks)))
    }
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct TaskSummary {
    pub source_execution_id: Option<ExecutionId>,
    #[serde(default)]
    pub approval: Option<Approval>,
    #[serde(default)]
    pub input_request: Option<InputRequest>,
    #[serde(default)]
    pub task_type: TaskType,
    pub priority: TaskPriority,
    pub due_at: Option<DateTime<Utc>>,
    pub id: TaskId,
    pub workspace_id: WorkspaceId,
    pub workflow_id: WorkflowId,
    pub workflow_version: u32,
    pub title: String,
    pub assigned_to: UserId,
    pub reviewer_id: UserId,
    pub created_by: UserId,
    pub status: TaskStatus,
    pub revision: i64,
    pub active_execution_count: i64,
    pub current_execution_id: Option<ExecutionId>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub finished_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskRole {
    Assigned,
    Reviewer,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TaskListQuery {
    pub needs_handoff: Option<bool>,
    pub priority: Option<TaskPriority>,
    pub overdue: Option<bool>,
    pub due_before: Option<DateTime<Utc>>,
    pub due_after: Option<DateTime<Utc>>,
    pub workspace_id: Option<WorkspaceId>,
    pub workflow_id: Option<WorkflowId>,
    pub status: Option<TaskStatus>,
    pub assigned_to: Option<UserId>,
    pub reviewer_id: Option<UserId>,
    pub role: Option<TaskRole>,
    pub q: Option<String>,
    pub before: Option<TaskId>,
    pub limit: Option<u32>,
    pub page: Option<u32>,
    pub sort: Option<TaskSort>,
    pub active_only: Option<bool>,
}

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskSort {
    #[default]
    Created,
    Due,
    Priority,
    Title,
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskPriority {
    Low,
    #[default]
    Medium,
    High,
    Urgent,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewTaskBatch {
    pub request_key: String,
    pub workflow_id: WorkflowId,
    pub workflow_version: u32,
    pub title: String,
    pub description: String,
    #[serde(default)]
    pub task_type: TaskType,
    #[serde(default)]
    pub priority: TaskPriority,
    pub due_at: Option<DateTime<Utc>>,
    pub assignee_ids: Vec<UserId>,
    pub reviewer_id: UserId,
}

impl NewTaskBatch {
    pub fn for_assignee(&self, assigned_to: UserId) -> NewTask {
        NewTask {
            task_type: self.task_type,
            workflow_id: self.workflow_id,
            workflow_version: self.workflow_version,
            title: self.title.clone(),
            description: self.description.clone(),
            priority: self.priority,
            due_at: self.due_at,
            assigned_to,
            reviewer_id: self.reviewer_id,
        }
    }
}

pub fn overdue(status: TaskStatus, due_at: Option<DateTime<Utc>>, now: DateTime<Utc>) -> bool {
    !status.terminal() && due_at.is_some_and(|due| due < now)
}
