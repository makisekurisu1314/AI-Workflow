use crate::{
    modules::{
        audit::{
            application::audit,
            domain::{AuditEvent, AuditOutcome, action},
        },
        notification::{
            application::notification_repository::{
                NotificationError as Error, NotificationRepository,
            },
            domain::{Notification, NotificationQuery},
        },
    },
    shared::types::id::{NotificationId, UserId, WorkspaceId},
};

pub struct NotificationService<'a> {
    pub repository: &'a dyn NotificationRepository,
}
impl NotificationService<'_> {
    pub async fn list(
        &self,
        actor: UserId,
        query: NotificationQuery,
    ) -> Result<(Vec<Notification>, Option<u64>), Error> {
        if !(1..=100).contains(&query.limit.unwrap_or(20))
            || query
                .page
                .is_some_and(|page| page == 0 || query.before.is_some())
            || (query.unread_only == Some(true) && query.read == Some(true))
        {
            return Err(Error::InvalidInput);
        }
        self.repository.list(actor, query).await
    }
    pub async fn change(
        &self,
        actor: UserId,
        id: NotificationId,
        delete: bool,
    ) -> Result<(), Error> {
        let action = if delete {
            action::NOTIFICATION_DELETED
        } else {
            action::NOTIFICATION_READ
        };
        let event = audit::prepare(
            AuditEvent::new(action, AuditOutcome::Success).target("notification", id),
        );
        self.repository.change(actor, id, delete, event).await
    }
    pub async fn read_all(
        &self,
        actor: UserId,
        workspace: Option<WorkspaceId>,
    ) -> Result<u64, Error> {
        let mut event = audit::prepare(
            AuditEvent::new(action::NOTIFICATIONS_READ_ALL, AuditOutcome::Success)
                .target("notification_inbox", actor),
        );
        event.workspace_id = workspace.map(|id| id.to_string());
        self.repository.read_all(actor, workspace, event).await
    }
}
