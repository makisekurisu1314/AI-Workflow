use crate::{
    modules::{
        audit::domain::AuditEvent,
        task::domain::{NewTask, NewTaskBatch, Task, TaskChange, TaskListQuery, TaskSummary},
    },
    shared::types::id::{AttachmentId, TaskId, UserId, WorkspaceId},
};

#[derive(Debug)]
pub enum TaskError {
    InvalidInput,
    InvalidForm(String),
    AttachmentTooLarge,
    AttachmentInUse,
    AttachmentCapacity,
    NotFound,
    Forbidden,
    Conflict,
    Storage,
    TransactionsRequired,
}

#[async_trait::async_trait]
pub trait TaskRepository: Send + Sync {
    async fn create(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        input: NewTask,
        event: AuditEvent,
    ) -> Result<Task, TaskError>;
    async fn create_from_workflow(
        &self,
        actor: UserId,
        input: super::super::domain::WorkflowTask,
        event: AuditEvent,
    ) -> Result<TaskId, TaskError>;
    async fn expire_task_wait(&self) -> Result<bool, TaskError>;
    async fn create_batch(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        input: NewTaskBatch,
        event: AuditEvent,
    ) -> Result<Vec<Task>, TaskError>;
    async fn download(
        &self,
        task: TaskId,
        attachment: AttachmentId,
        actor: UserId,
    ) -> Result<crate::modules::task::domain::attachment::AttachmentDownload, TaskError>;
    async fn get(&self, id: TaskId, actor: UserId) -> Result<Task, TaskError>;
    async fn list(
        &self,
        actor: UserId,
        personal: bool,
        query: TaskListQuery,
    ) -> Result<(Vec<TaskSummary>, Option<u64>), TaskError>;
    async fn change(
        &self,
        id: TaskId,
        actor: UserId,
        revision: i64,
        change: TaskChange,
        event: AuditEvent,
    ) -> Result<Task, TaskError>;
}
