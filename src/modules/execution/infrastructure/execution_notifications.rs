use crate::modules::notification::infrastructure::notification_writer::NotificationEvent;
use crate::modules::task::infrastructure::bson_models::TaskDocument;
use crate::modules::workspace::infrastructure::bson_models::WorkspaceDocument;
use crate::modules::{
    audit::domain::AuditEvent,
    execution::domain::execution::{Execution, ExecutionStatus},
    notification::domain::NotificationKind as Kind,
    workspace::domain::WorkspacePermission,
};
use mongodb::{ClientSession, Database, bson::doc};

pub(super) async fn emit(
    database: &Database,
    session: &mut ClientSession,
    execution: &Execution,
    event: &AuditEvent,
) -> mongodb::error::Result<()> {
    if execution.mode == crate::modules::execution::domain::execution::ExecutionMode::Draft {
        return Ok(());
    }
    let kind = match execution.status {
        ExecutionStatus::Completed => Kind::ExecutionCompleted,
        ExecutionStatus::Failed => Kind::ExecutionFailed,
        ExecutionStatus::Cancelled => Kind::ExecutionCancelled,
        _ => return Ok(()),
    };
    let scope = database
        .collection::<WorkspaceDocument>("workspaces")
        .find_one(doc! {"id":execution.workspace_id.to_string(),"deleted":false})
        .session(&mut *session)
        .await
        .map(|record| record.map(WorkspaceDocument::into_domain))?;
    let Some(scope) = scope else {
        return Ok(());
    };
    let mut recipients = Vec::new();
    if let Some(task_id) = execution.task_id {
        if let Some(task) = database
            .collection::<TaskDocument>("tasks")
            .find_one(doc! {"id":task_id.to_string(),"workspace_id":scope.id.to_string()})
            .session(&mut *session)
            .await
            .map(|record| record.map(TaskDocument::into_domain))?
        {
            for user in [execution.started_by, task.assigned_to, task.reviewer_id] {
                if task.visible(&scope, user) {
                    recipients.push((user, kind));
                }
            }
        }
    } else if scope.can(execution.started_by, WorkspacePermission::ReadWorkflows) {
        recipients.push((execution.started_by, kind));
    }
    NotificationEvent::new(event, scope.id, "execution", execution.id)
        .write(database, session, &recipients)
        .await
}
