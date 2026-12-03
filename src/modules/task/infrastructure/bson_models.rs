use serde_with::serde_as;

#[serde_as]
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct TaskAttachmentDocument {
    pub id: crate::shared::types::id::AttachmentId,
    pub filename: String,
    pub size: u64,
    pub sha256: String,
    pub uploaded_by: crate::shared::types::id::UserId,
    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    pub uploaded_at: chrono::DateTime<chrono::Utc>,
}

impl From<&crate::modules::task::domain::attachment::TaskAttachment> for TaskAttachmentDocument {
    fn from(value: &crate::modules::task::domain::attachment::TaskAttachment) -> Self {
        Self {
            id: value.id,
            filename: value.filename.clone(),
            size: value.size,
            sha256: value.sha256.clone(),
            uploaded_by: value.uploaded_by,
            uploaded_at: value.uploaded_at,
        }
    }
}

impl From<TaskAttachmentDocument> for crate::modules::task::domain::attachment::TaskAttachment {
    fn from(value: TaskAttachmentDocument) -> Self {
        Self {
            id: value.id,
            filename: value.filename,
            size: value.size,
            sha256: value.sha256,
            uploaded_by: value.uploaded_by,
            uploaded_at: value.uploaded_at,
        }
    }
}

#[serde_as]
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct TaskSubmissionDocument {
    pub attachment_ids: Vec<crate::shared::types::id::AttachmentId>,
    pub execution_id: crate::shared::types::id::ExecutionId,
    pub submitted_by: crate::shared::types::id::UserId,
    pub result: String,
    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    pub submitted_at: chrono::DateTime<chrono::Utc>,
    pub reviewed_by: Option<crate::shared::types::id::UserId>,
    pub approved: Option<bool>,
    pub feedback: Option<String>,
    #[serde_as(as = "Option<mongodb::bson::serde_helpers::datetime::FromChrono04DateTime>")]
    pub reviewed_at: Option<chrono::DateTime<chrono::Utc>>,
}

impl From<&crate::modules::task::domain::TaskSubmission> for TaskSubmissionDocument {
    fn from(value: &crate::modules::task::domain::TaskSubmission) -> Self {
        Self {
            attachment_ids: value.attachment_ids.clone(),
            execution_id: value.execution_id,
            submitted_by: value.submitted_by,
            result: value.result.clone(),
            submitted_at: value.submitted_at,
            reviewed_by: value.reviewed_by.clone(),
            approved: value.approved.clone(),
            feedback: value.feedback.clone(),
            reviewed_at: value.reviewed_at,
        }
    }
}

impl From<TaskSubmissionDocument> for crate::modules::task::domain::TaskSubmission {
    fn from(value: TaskSubmissionDocument) -> Self {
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

#[serde_as]
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct TaskDocument {
    #[serde(default)]
    pub task_type: crate::modules::task::domain::TaskType,
    pub priority: crate::modules::task::domain::TaskPriority,
    #[serde_as(as = "Option<mongodb::bson::serde_helpers::datetime::FromChrono04DateTime>")]
    pub due_at: Option<chrono::DateTime<chrono::Utc>>,
    pub id: crate::shared::types::id::TaskId,
    pub workspace_id: crate::shared::types::id::WorkspaceId,
    pub workflow_id: crate::shared::types::id::WorkflowId,
    pub workflow_version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_execution_id: Option<crate::shared::types::id::ExecutionId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approval: Option<crate::modules::task::domain::Approval>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_request: Option<crate::modules::task::domain::InputRequest>,
    pub title: String,
    pub description: String,
    #[serde(default)]
    pub completion_comment: Option<String>,
    #[serde(default)]
    pub decision_approved: Option<bool>,
    pub assigned_to: crate::shared::types::id::UserId,
    pub reviewer_id: crate::shared::types::id::UserId,
    pub created_by: crate::shared::types::id::UserId,
    pub status: crate::modules::task::domain::TaskStatus,
    pub revision: i64,
    pub active_execution_count: i64,
    pub current_execution_id: Option<crate::shared::types::id::ExecutionId>,
    pub submissions: Vec<TaskSubmissionDocument>,
    pub attachments: Vec<TaskAttachmentDocument>,
    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    pub created_at: chrono::DateTime<chrono::Utc>,
    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    pub updated_at: chrono::DateTime<chrono::Utc>,
    #[serde_as(as = "Option<mongodb::bson::serde_helpers::datetime::FromChrono04DateTime>")]
    pub finished_at: Option<chrono::DateTime<chrono::Utc>>,
}

impl From<&crate::modules::task::domain::Task> for TaskDocument {
    fn from(value: &crate::modules::task::domain::Task) -> Self {
        Self {
            task_type: value.task_type,
            priority: value.priority.clone(),
            due_at: value.due_at,
            id: value.id,
            workspace_id: value.workspace_id,
            workflow_id: value.workflow_id,
            workflow_version: value.workflow_version,
            source_execution_id: value.source_execution_id,
            approval: value.approval.clone(),
            input_request: value.input_request.clone(),
            title: value.title.clone(),
            description: value.description.clone(),
            completion_comment: value.completion_comment.clone(),
            decision_approved: value.decision_approved,
            assigned_to: value.assigned_to,
            reviewer_id: value.reviewer_id,
            created_by: value.created_by,
            status: value.status.clone(),
            revision: value.revision,
            active_execution_count: value.active_execution_count,
            current_execution_id: value.current_execution_id.clone(),
            submissions: value
                .submissions
                .iter()
                .map(TaskSubmissionDocument::from)
                .collect(),
            attachments: value
                .attachments
                .iter()
                .map(TaskAttachmentDocument::from)
                .collect(),
            created_at: value.created_at,
            updated_at: value.updated_at,
            finished_at: value.finished_at,
        }
    }
}

impl From<TaskDocument> for crate::modules::task::domain::Task {
    fn from(value: TaskDocument) -> Self {
        Self {
            task_type: value.task_type,
            priority: value.priority,
            due_at: value.due_at,
            id: value.id,
            workspace_id: value.workspace_id,
            workflow_id: value.workflow_id,
            workflow_version: value.workflow_version,
            source_execution_id: value.source_execution_id,
            approval: value.approval.clone(),
            input_request: value.input_request.clone(),
            title: value.title,
            description: value.description,
            completion_comment: value.completion_comment,
            decision_approved: value.decision_approved,
            assigned_to: value.assigned_to,
            reviewer_id: value.reviewer_id,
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

#[serde_as]
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct TaskSummaryDocument {
    #[serde(default)]
    pub task_type: crate::modules::task::domain::TaskType,
    pub priority: crate::modules::task::domain::TaskPriority,
    #[serde_as(as = "Option<mongodb::bson::serde_helpers::datetime::FromChrono04DateTime>")]
    pub due_at: Option<chrono::DateTime<chrono::Utc>>,
    pub id: crate::shared::types::id::TaskId,
    pub workspace_id: crate::shared::types::id::WorkspaceId,
    pub workflow_id: crate::shared::types::id::WorkflowId,
    pub workflow_version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_execution_id: Option<crate::shared::types::id::ExecutionId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approval: Option<crate::modules::task::domain::Approval>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_request: Option<crate::modules::task::domain::InputRequest>,
    pub title: String,
    pub assigned_to: crate::shared::types::id::UserId,
    pub reviewer_id: crate::shared::types::id::UserId,
    pub created_by: crate::shared::types::id::UserId,
    pub status: crate::modules::task::domain::TaskStatus,
    pub revision: i64,
    pub active_execution_count: i64,
    pub current_execution_id: Option<crate::shared::types::id::ExecutionId>,
    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    pub created_at: chrono::DateTime<chrono::Utc>,
    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    pub updated_at: chrono::DateTime<chrono::Utc>,
    #[serde_as(as = "Option<mongodb::bson::serde_helpers::datetime::FromChrono04DateTime>")]
    pub finished_at: Option<chrono::DateTime<chrono::Utc>>,
}

impl From<&crate::modules::task::domain::TaskSummary> for TaskSummaryDocument {
    fn from(value: &crate::modules::task::domain::TaskSummary) -> Self {
        Self {
            task_type: value.task_type,
            priority: value.priority.clone(),
            due_at: value.due_at,
            id: value.id,
            workspace_id: value.workspace_id,
            workflow_id: value.workflow_id,
            workflow_version: value.workflow_version,
            source_execution_id: value.source_execution_id,
            approval: value.approval.clone(),
            input_request: value.input_request.clone(),
            title: value.title.clone(),
            assigned_to: value.assigned_to,
            reviewer_id: value.reviewer_id,
            created_by: value.created_by,
            status: value.status.clone(),
            revision: value.revision,
            active_execution_count: value.active_execution_count,
            current_execution_id: value.current_execution_id.clone(),
            created_at: value.created_at,
            updated_at: value.updated_at,
            finished_at: value.finished_at,
        }
    }
}

impl From<TaskSummaryDocument> for crate::modules::task::domain::TaskSummary {
    fn from(value: TaskSummaryDocument) -> Self {
        Self {
            task_type: value.task_type,
            priority: value.priority,
            due_at: value.due_at,
            id: value.id,
            workspace_id: value.workspace_id,
            workflow_id: value.workflow_id,
            workflow_version: value.workflow_version,
            source_execution_id: value.source_execution_id,
            approval: value.approval.clone(),
            input_request: value.input_request.clone(),
            title: value.title,
            assigned_to: value.assigned_to,
            reviewer_id: value.reviewer_id,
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

#[derive(serde::Serialize, serde::Deserialize)]
pub struct TaskAttachmentBlob {
    pub id: crate::shared::types::id::AttachmentId,
    pub task_id: crate::shared::types::id::TaskId,
    pub data: mongodb::bson::Binary,
}

impl TaskDocument {
    pub(crate) fn into_domain(self) -> crate::modules::task::domain::Task {
        self.into()
    }
}
