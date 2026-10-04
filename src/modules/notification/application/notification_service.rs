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
    shared::types::id::{NotificationId, UserId},
};

pub struct NotificationService<'a> {
    pub repository: &'a dyn NotificationRepository,
}
impl NotificationService<'_> {
    pub async fn list(
        &self,
        actor: UserId,
        query: NotificationQuery,
    ) -> Result<Vec<Notification>, Error> {
        if !(1..=100).contains(&query.limit.unwrap_or(20)) {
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
    pub async fn read_all(&self, actor: UserId) -> Result<u64, Error> {
        let event = audit::prepare(
            AuditEvent::new(action::NOTIFICATIONS_READ_ALL, AuditOutcome::Success)
                .target("notification_inbox", actor),
        );
        self.repository.read_all(actor, event).await
    }
}
