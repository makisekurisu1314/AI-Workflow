use crate::{
    modules::{
        audit::{
            application::audit,
            domain::{AuditEvent, AuditOutcome, action},
        },
        task::{
            application::task_repository::TaskError as Error,
            domain::{NewTask, NewTaskBatch, Task, TaskChange, TaskListQuery, TaskSummary},
        },
    },
    shared::types::id::{AttachmentId, TaskId, UserId, WorkspaceId},
};

pub struct TaskService;

impl TaskService {
    fn event(name: &str, id: impl ToString) -> AuditEvent {
        audit::prepare(AuditEvent::new(name, AuditOutcome::Success).target("task", id))
    }

    pub async fn create(
        s: &TaskServiceDependencies,
        workspace: WorkspaceId,
        actor: UserId,
        mut input: NewTask,
    ) -> Result<Task, Error> {
        Self::validate_new(&mut input)?;
        s.task_repository
            .create(
                workspace,
                actor,
                input,
                Self::event(action::TASK_CREATED, workspace),
            )
            .await
    }

    pub async fn create_from_workflow(
        s: &TaskServiceDependencies,
        actor: UserId,
        mut input: crate::modules::task::domain::WorkflowTask,
    ) -> Result<TaskId, Error> {
        input.title = input.title.trim().to_owned();
        input.description = input.description.trim().to_owned();
        if input.title.is_empty() || input.title.chars().count() > 200
            || input.description.len() > 8192 || input.workflow_version == 0
        {
            return Err(Error::InvalidInput);
        }
        let event = Self::event(action::TASK_CREATED, input.workspace_id);
        s.task_repository.create_from_workflow(actor, input, event).await
    }

    fn validate_new(input: &mut NewTask) -> Result<(), Error> {
        input.title = input.title.trim().to_owned();
        input.description = input.description.trim().to_owned();
        if input.title.is_empty()
            || input.title.chars().count() > 200
            || input.description.len() > 8192
            || input.workflow_version == 0
            || input.assigned_to == input.reviewer_id
        {
            return Err(Error::InvalidInput);
        }
        Ok(())
    }

    pub async fn create_batch(
        s: &TaskServiceDependencies,
        workspace: WorkspaceId,
        actor: UserId,
        mut input: NewTaskBatch,
    ) -> Result<Vec<Task>, Error> {
        input.title = input.title.trim().to_owned();
        input.description = input.description.trim().to_owned();
        if input.assignee_ids.is_empty()
            || input.assignee_ids.len() > 25
            || input
                .assignee_ids
                .iter()
                .collect::<std::collections::HashSet<_>>()
                .len()
                != input.assignee_ids.len()
            || input.request_key.is_empty()
            || input.request_key.len() > 100
            || !input
                .request_key
                .bytes()
                .all(|ch| ch.is_ascii_alphanumeric() || b"_-".contains(&ch))
        {
            return Err(Error::InvalidInput);
        }
        for assignee in &input.assignee_ids {
            Self::validate_new(&mut input.for_assignee(*assignee))?;
        }
        s.task_repository
            .create_batch(
                workspace,
                actor,
                input,
                Self::event(action::TASK_CREATED, workspace),
            )
            .await
    }

    pub async fn download(
        s: &TaskServiceDependencies,
        task: TaskId,
        attachment: AttachmentId,
        actor: UserId,
    ) -> Result<crate::modules::task::domain::attachment::AttachmentDownload, Error> {
        let file = s.task_repository.download(task, attachment, actor).await?;
        let mut event = Self::event(action::TASK_ATTACHMENT_ACCESS, task);
        event.workspace_id = Some(file.workspace_id.to_string());
        event.metadata.task_id = Some(task.to_string());
        event.metadata.attachment_id = Some(attachment.to_string());
        audit::record(&s.audit, event).await;
        Ok(file)
    }

    pub async fn get(
        s: &TaskServiceDependencies,
        id: TaskId,
        actor: UserId,
    ) -> Result<Task, Error> {
        s.task_repository.get(id, actor).await
    }

    pub async fn list(
        s: &TaskServiceDependencies,
        workspace: Option<WorkspaceId>,
        actor: UserId,
        mut query: TaskListQuery,
    ) -> Result<(Vec<TaskSummary>, Option<u64>), Error> {
        if !(1..=100).contains(&query.limit.unwrap_or(20))
            || workspace.is_some_and(|id| query.workspace_id.is_some_and(|filter| filter != id))
        {
            return Err(Error::InvalidInput);
        }
        if query
            .due_after
            .zip(query.due_before)
            .is_some_and(|(after, before)| after > before)
        {
            return Err(Error::InvalidInput);
        }
        query.workspace_id = workspace.or(query.workspace_id);
        if query.page.is_some_and(|page| {
            page == 0
                || query.workspace_id.is_none()
                || query.before.is_some()
                || query.needs_handoff.is_some()
        }) || (query.sort.is_some() && query.page.is_none())
        {
            return Err(Error::InvalidInput);
        }
        if let Some(value) = &mut query.q {
            *value = value.trim().to_owned();
            if value.chars().count() > 100 || value.chars().any(char::is_control) {
                return Err(Error::InvalidInput);
            }
            if value.is_empty() {
                query.q = None;
            }
        }
        s.task_repository
            .list(actor, workspace.is_none(), query)
            .await
    }

    pub async fn change(
        s: &TaskServiceDependencies,
        id: TaskId,
        actor: UserId,
        revision: i64,
        change: TaskChange,
    ) -> Result<Task, Error> {
        if revision < 1 {
            return Err(Error::InvalidInput);
        }
        let name = match &change {
            TaskChange::Attach { filename, bytes } => {
                if bytes.len() > s.task_config.attachment_max_bytes {
                    return Err(Error::AttachmentTooLarge);
                }
                if bytes.is_empty()
                    || filename.trim().is_empty()
                    || filename == "."
                    || filename == ".."
                    || filename.len() > 255
                    || filename
                        .chars()
                        .any(|ch| ch.is_control() || matches!(ch, '/' | '\\'))
                {
                    return Err(Error::InvalidInput);
                }
                action::TASK_ATTACHMENT_ADDED
            }
            TaskChange::DeleteAttachment { .. } => action::TASK_ATTACHMENT_DELETED,
            TaskChange::Details {
                title, description, ..
            } => {
                if title.trim().is_empty()
                    || title.chars().count() > 200
                    || description.len() > 8192
                {
                    return Err(Error::InvalidInput);
                }
                action::TASK_UPDATED
            }
            TaskChange::Assign {
                assigned_to,
                reviewer_id,
            } => {
                if assigned_to == reviewer_id {
                    return Err(Error::InvalidInput);
                }
                action::TASK_ASSIGNED
            }
            TaskChange::Submit {
                result,
                attachment_ids,
                ..
            } => {
                if result.trim().is_empty()
                    || result.len() > 8192
                    || attachment_ids.len()
                        > crate::modules::task::domain::attachment::MAX_ATTACHMENTS
                    || attachment_ids
                        .iter()
                        .collect::<std::collections::HashSet<_>>()
                        .len()
                        != attachment_ids.len()
                {
                    return Err(Error::InvalidInput);
                }
                action::TASK_SUBMITTED
            }
            TaskChange::Review { approved, feedback } => {
                if feedback.len() > 8192 || (!approved && feedback.trim().is_empty()) {
                    return Err(Error::InvalidInput);
                }
                if *approved {
                    action::TASK_APPROVED
                } else {
                    action::TASK_CHANGES_REQUESTED
                }
            }
            TaskChange::Complete { comment } => {
                if comment.len() > 8192 {
                    return Err(Error::InvalidInput);
                }
                action::TASK_COMPLETED
            }
            TaskChange::Decide { approved, comment } => {
                if comment.len() > 8192 || (!approved && comment.trim().is_empty()) {
                    return Err(Error::InvalidInput);
                }
                action::TASK_REVIEW
            }
            TaskChange::ReviewResult { message } => {
                if message.trim().is_empty() || message.len() > 8192 {
                    return Err(Error::InvalidInput);
                }
                action::TASK_REVIEW
            }
            TaskChange::DecideApproval { .. } => action::TASK_APPROVAL_DECIDED,
            TaskChange::SubmitInput { .. } => action::TASK_INPUT_SUBMITTED,
            TaskChange::Cancel => action::TASK_CANCELLED,
        };
        s.task_repository
            .change(id, actor, revision, change, Self::event(name, id))
            .await
    }
}

#[derive(Clone)]
pub struct TaskServiceDependencies {
    pub(crate) audit: std::sync::Arc<dyn crate::modules::audit::application::audit::AuditLog>,
    pub(crate) task_config: crate::app::config::TaskConfig,
    pub(crate) task_repository:
        std::sync::Arc<dyn crate::modules::task::application::task_repository::TaskRepository>,
}
