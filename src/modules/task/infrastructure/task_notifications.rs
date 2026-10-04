use crate::modules::notification::infrastructure::notification_writer::NotificationEvent;
use crate::{
    modules::{
        audit::domain::{AuditEvent, action},
        notification::domain::NotificationKind as Kind,
        task::domain::Task,
        workspace::domain::Workspace,
    },
    shared::types::id::UserId,
};
use mongodb::{ClientSession, Database};

pub(super) async fn emit(
    database: &Database,
    session: &mut ClientSession,
    task: &Task,
    previous: Option<&Task>,
    actor: UserId,
    scope: &Workspace,
    event: &AuditEvent,
) -> mongodb::error::Result<()> {
    let mut recipients = Vec::new();
    match event.action.as_str() {
        action::TASK_CREATED => {
            recipients.push((task.assigned_to, Kind::TaskAssigned));
            recipients.push((task.reviewer_id, Kind::TaskReviewAssigned));
        }
        action::TASK_ASSIGNED => {
            if let Some(old) = previous {
                if old.assigned_to != task.assigned_to {
                    recipients.push((old.assigned_to, Kind::TaskUnassigned));
                    recipients.push((task.assigned_to, Kind::TaskAssigned));
                }
                if old.reviewer_id != task.reviewer_id {
                    recipients.push((old.reviewer_id, Kind::TaskReviewUnassigned));
                    recipients.push((task.reviewer_id, Kind::TaskReviewAssigned));
                }
            }
        }
        action::TASK_SUBMITTED => recipients.push((task.reviewer_id, Kind::TaskSubmitted)),
        action::TASK_APPROVED => recipients.push((task.assigned_to, Kind::TaskApproved)),
        action::TASK_CHANGES_REQUESTED => {
            recipients.push((task.assigned_to, Kind::TaskChangesRequested))
        }
        action::TASK_CANCELLED => {
            recipients.push((task.assigned_to, Kind::TaskCancelled));
            recipients.push((task.reviewer_id, Kind::TaskCancelled));
        }
        action::TASK_UPDATED => {
            recipients.push((task.assigned_to, Kind::TaskUpdated));
            recipients.push((task.reviewer_id, Kind::TaskUpdated));
        }
        _ => {}
    }
    recipients.retain(|(recipient, _)| scope.members.contains(recipient));
    let mut notification = NotificationEvent::new(event, task.workspace_id, "task", task.id);
    notification.actor_id = Some(actor);
    notification.write(database, session, &recipients).await
}
