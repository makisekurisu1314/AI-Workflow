use crate::{
    modules::{
        audit::domain::AuditEvent,
        notification::domain::{Notification, NotificationQuery},
    },
    shared::types::id::{NotificationId, UserId, WorkspaceId},
};

#[derive(Debug)]
pub enum NotificationError {
    InvalidInput,
    NotFound,
    Conflict,
    Storage,
    TransactionsRequired,
}

#[async_trait::async_trait]
pub trait NotificationRepository: Send + Sync {
    async fn email_pending(
        &self,
        job: &crate::modules::notification::domain::NotificationEmailJob,
    ) -> Result<bool, NotificationError>;
    async fn preferences(
        &self,
        actor: UserId,
    ) -> Result<crate::modules::notification::domain::NotificationPreferences, NotificationError>;
    async fn set_preferences(
        &self,
        actor: UserId,
        preferences: crate::modules::notification::domain::NotificationPreferences,
        event: AuditEvent,
    ) -> Result<(), NotificationError>;
    async fn claim_email(
        &self,
        max_attempts: u64,
    ) -> Result<Option<crate::modules::notification::domain::NotificationEmailJob>, NotificationError>;
    async fn finish_email(
        &self,
        job: &crate::modules::notification::domain::NotificationEmailJob,
        outcome: &str,
        max_attempts: u64,
    ) -> Result<(), NotificationError>;
    async fn cleanup(
        &self,
        config: &crate::app::config::NotificationConfig,
    ) -> Result<u64, NotificationError>;

    async fn remind_due_tasks(
        &self,
        config: &crate::app::config::NotificationConfig,
    ) -> Result<u64, NotificationError>;
    async fn list(
        &self,
        actor: UserId,
        query: NotificationQuery,
    ) -> Result<(Vec<Notification>, Option<u64>), NotificationError>;
    async fn get(
        &self,
        actor: UserId,
        id: NotificationId,
    ) -> Result<Notification, NotificationError>;
    async fn unread_count(&self, actor: UserId) -> Result<u64, NotificationError>;
    async fn change(
        &self,
        actor: UserId,
        id: NotificationId,
        delete: bool,
        event: AuditEvent,
    ) -> Result<(), NotificationError>;
    async fn read_all(
        &self,
        actor: UserId,
        workspace: Option<WorkspaceId>,
        event: AuditEvent,
    ) -> Result<u64, NotificationError>;
}
