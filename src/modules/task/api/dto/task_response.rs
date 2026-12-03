use crate::{
    api::allowed_actions::{ActionContext, AllowedActions, task_actions},
    app::state::AppState,
};
use crate::{
    modules::task::domain::{
        Task, TaskPriority, TaskStatus, TaskSubmission, TaskSummary, TaskType,
    },
    shared::types::id::{AttachmentId, ExecutionId, TaskId, UserId, WorkflowId, WorkspaceId},
};
use chrono::{DateTime, Utc};
use serde::Serialize;

#[derive(Serialize)]
pub struct TaskResponse {
    task_type: TaskType,
    allowed_actions: AllowedActions,
    id: TaskId,
    workspace_id: WorkspaceId,
    workflow_id: WorkflowId,
    workflow_version: u32,
    title: String,
    priority: TaskPriority,
    due_at: Option<DateTime<Utc>>,
    overdue: bool,
    description: String,
    completion_comment: Option<String>,
    decision_approved: Option<bool>,
    assigned_to: UserId,
    reviewer_id: UserId,
    source_execution_id: Option<crate::shared::types::id::ExecutionId>,
    approval: Option<crate::modules::task::domain::Approval>,
    #[serde(skip_serializing_if = "Option::is_none")]
    input_request: Option<crate::modules::task::domain::InputRequest>,
    created_by: UserId,
    status: TaskStatus,
    revision: i64,
    active_execution_count: i64,
    current_execution_id: Option<ExecutionId>,
    submissions: Vec<TaskSubmissionResponse>,
    attachments: Vec<TaskAttachmentResponse>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    finished_at: Option<DateTime<Utc>>,
}

impl From<Task> for TaskResponse {
    fn from(value: Task) -> Self {
        Self {
            task_type: value.task_type,
            allowed_actions: vec![],
            id: value.id,
            workspace_id: value.workspace_id,
            workflow_id: value.workflow_id,
            workflow_version: value.workflow_version,
            title: value.title,
            priority: value.priority,
            due_at: value.due_at,
            overdue: crate::modules::task::domain::overdue(value.status, value.due_at, Utc::now()),
            description: value.description,
            completion_comment: value.completion_comment,
            decision_approved: value.decision_approved,
            assigned_to: value.assigned_to,
            reviewer_id: value.reviewer_id,
            source_execution_id: value.source_execution_id,
            approval: value.approval,
            input_request: value.input_request,
            created_by: value.created_by,
            status: value.status,
            revision: value.revision,
            active_execution_count: value.active_execution_count,
            current_execution_id: value.current_execution_id,
            submissions: value.submissions.into_iter().map(Into::into).collect(),
            attachments: value.attachments.into_iter().map(Into::into).collect(),
            created_at: value.created_at,
            updated_at: value.updated_at,
            finished_at: value.finished_at,
        }
    }
}

#[derive(Serialize)]
pub struct TaskSubmissionResponse {
    attachment_ids: Vec<AttachmentId>,
    execution_id: ExecutionId,
    submitted_by: UserId,
    result: String,
    submitted_at: DateTime<Utc>,
    reviewed_by: Option<UserId>,
    approved: Option<bool>,
    feedback: Option<String>,
    reviewed_at: Option<DateTime<Utc>>,
}

impl From<TaskSubmission> for TaskSubmissionResponse {
    fn from(value: TaskSubmission) -> Self {
        Self {
            attachment_ids: value.attachment_ids,
            execution_id: value.execution_id,
            submitted_by: value.submitted_by,
            result: value.result,
            submitted_at: value.submitted_at,
            reviewed_by: value.reviewed_by,
            approved: value.approved,
            feedback: value.feedback,
            reviewed_at: value.reviewed_at,
        }
    }
}

#[derive(Serialize)]
pub struct TaskSummaryResponse {
    task_type: TaskType,
    allowed_actions: AllowedActions,
    id: TaskId,
    workspace_id: WorkspaceId,
    workflow_id: WorkflowId,
    workflow_version: u32,
    title: String,
    priority: TaskPriority,
    due_at: Option<DateTime<Utc>>,
    overdue: bool,
    assigned_to: UserId,
    reviewer_id: UserId,
    source_execution_id: Option<crate::shared::types::id::ExecutionId>,
    approval: Option<crate::modules::task::domain::Approval>,
    input_requested: bool,
    created_by: UserId,
    status: TaskStatus,
    revision: i64,
    active_execution_count: i64,
    current_execution_id: Option<ExecutionId>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    finished_at: Option<DateTime<Utc>>,
}

impl From<TaskSummary> for TaskSummaryResponse {
    fn from(value: TaskSummary) -> Self {
        Self {
            task_type: value.task_type,
            allowed_actions: vec![],
            id: value.id,
            workspace_id: value.workspace_id,
            workflow_id: value.workflow_id,
            workflow_version: value.workflow_version,
            title: value.title,
            priority: value.priority,
            due_at: value.due_at,
            overdue: crate::modules::task::domain::overdue(value.status, value.due_at, Utc::now()),
            assigned_to: value.assigned_to,
            reviewer_id: value.reviewer_id,
            source_execution_id: value.source_execution_id,
            approval: value.approval,
            input_requested: value.input_request.is_some(),
            created_by: value.created_by,
            status: value.status,
            revision: value.revision,
            active_execution_count: value.active_execution_count,
            current_execution_id: value.current_execution_id,
            created_at: value.created_at,
            updated_at: value.updated_at,
            finished_at: value.finished_at,
        }
    }
}

#[derive(Serialize)]
pub struct TaskAttachmentResponse {
    allowed_actions: AllowedActions,
    id: AttachmentId,
    filename: String,
    size: u64,
    sha256: String,
    uploaded_by: UserId,
    uploaded_at: DateTime<Utc>,
}

impl From<crate::modules::task::domain::attachment::TaskAttachment> for TaskAttachmentResponse {
    fn from(value: crate::modules::task::domain::attachment::TaskAttachment) -> Self {
        Self {
            id: value.id,
            allowed_actions: vec![],
            filename: value.filename,
            size: value.size,
            sha256: value.sha256,
            uploaded_by: value.uploaded_by,
            uploaded_at: value.uploaded_at,
        }
    }
}

impl TaskResponse {
    pub(crate) async fn with_actions(
        mut self,
        context: &mut ActionContext<'_>,
        actor: UserId,
    ) -> Self {
        self.allowed_actions = task_actions(
            context.workspace(self.workspace_id).await,
            actor,
            self.assigned_to,
            self.reviewer_id,
            self.task_type,
            self.status,
            self.active_execution_count,
            self.current_execution_id.is_some(),
        );
        if self.source_execution_id.is_some() {
            standalone_actions(&mut self.allowed_actions, actor == self.assigned_to, self.status, self.approval.is_some(), self.input_request.is_some());
        }
        if self.allowed_actions.contains(&"attach") {
            let manage = context
                .workspace(self.workspace_id)
                .await
                .is_some_and(|scope| {
                    scope.can(
                        actor,
                        crate::modules::workspace::domain::WorkspacePermission::ManageTasks,
                    )
                });
            for file in &mut self.attachments {
                if (manage || file.uploaded_by == actor)
                    && !self
                        .submissions
                        .iter()
                        .any(|entry| entry.attachment_ids.contains(&file.id))
                {
                    file.allowed_actions.push("delete");
                }
            }
        }
        self
    }
}

impl TaskSummaryResponse {
    pub(crate) async fn with_actions(
        mut self,
        context: &mut ActionContext<'_>,
        actor: UserId,
    ) -> Self {
        self.allowed_actions = task_actions(
            context.workspace(self.workspace_id).await,
            actor,
            self.assigned_to,
            self.reviewer_id,
            self.task_type,
            self.status,
            self.active_execution_count,
            self.current_execution_id.is_some(),
        );
        if self.source_execution_id.is_some() {
            standalone_actions(&mut self.allowed_actions, actor == self.assigned_to, self.status, self.approval.is_some(), self.input_requested);
        }
        self
    }
}

fn standalone_actions(actions: &mut AllowedActions, is_assignee: bool, status: TaskStatus, approval: bool, input_requested: bool) {
    let can_complete = actions.contains(&"execute") && is_assignee && status.runnable();
    actions.retain(|action| !matches!(*action, "open_workflow" | "execute" | "submit" | "review" | "decide" | "review_result"));
    if input_requested || approval {
        actions.clear();
        if can_complete && status == TaskStatus::Pending {
            if input_requested { actions.push("submit_input"); }
            else { actions.extend(["approve", "reject"]); }
        }
    } else if can_complete && !actions.contains(&"complete") {
        actions.push("complete");
    }
}

impl TaskResponse {
    pub(crate) async fn for_actor(task: Task, state: &AppState, actor: UserId) -> Self {
        Self::from(task)
            .with_actions(&mut ActionContext::new(state, actor), actor)
            .await
    }
}
