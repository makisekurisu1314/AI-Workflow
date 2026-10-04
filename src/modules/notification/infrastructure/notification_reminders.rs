use crate::modules::task::infrastructure::bson_models::TaskDocument;
use crate::modules::workspace::infrastructure::bson_models::WorkspaceDocument;
use crate::{
    app::config::NotificationConfig,
    modules::{
        audit::domain::{ActorKind, AuditEvent, AuditOutcome, action},
        notification::{
            application::notification_repository::NotificationError as Error,
            domain::NotificationKind as Kind,
        },
    },
};
use crate::{
    modules::{
        audit::infrastructure::audit_outbox,
        notification::infrastructure::notification_writer::NotificationEvent,
    },
    platform::workspace_transaction::WorkspaceTransaction,
};
use mongodb::{
    Database,
    bson::{self, Document, doc},
};

fn storage(error: mongodb::error::Error) -> Error {
    if error.contains_label("TransientTransactionError")
        || matches!(*error.kind, mongodb::error::ErrorKind::Write(ref value) if matches!(value, mongodb::error::WriteFailure::WriteError(error) if error.code == 11000))
    {
        Error::Conflict
    } else {
        Error::Storage
    }
}

fn filter(overdue: bool, now: bson::DateTime, horizon: bson::DateTime) -> Document {
    let marker = if overdue {
        "_overdue_notification"
    } else {
        "_due_soon_notification"
    };
    let due = if overdue {
        doc! {"$type":"date","$lte":now}
    } else {
        doc! {"$gt":now,"$lte":horizon}
    };
    audit_outbox::bounded(doc! {
        "status":{"$in":["pending","in_progress","pending_review","changes_requested"]},
        "due_at":due,
        "$expr":{"$or":[
            {"$ne":[{"$ifNull":[format!("${marker}.due_at"),null]},"$due_at"]},
            {"$ne":[{"$ifNull":[format!("${marker}.assigned_to"),null]},"$assigned_to"]},
            {"$ne":[{"$ifNull":[format!("${marker}.reviewer_id"),null]},"$reviewer_id"]}
        ]}
    })
}

pub(super) async fn run(database: &Database, config: &NotificationConfig) -> Result<u64, Error> {
    let mut processed = 0;
    for overdue in [true, false] {
        let now = chrono::Utc::now();
        let horizon = now + chrono::Duration::seconds(config.due_soon_seconds as i64);
        let mut cursor = database
            .collection::<Document>("tasks")
            .find(filter(
                overdue,
                bson::DateTime::from_chrono(now),
                bson::DateTime::from_chrono(horizon),
            ))
            .projection(doc! {"id":1})
            .sort(doc! {"due_at":1,"id":1})
            .limit(config.batch_size as i64)
            .await
            .map_err(storage)?;
        while cursor.advance().await.map_err(storage)? {
            let document = cursor.deserialize_current().map_err(storage)?;
            let id = document.get_str("id").map_err(|_| Error::Storage)?;
            match deliver(database, config, id, overdue).await {
                Ok(true) => processed += 1,
                Ok(false) | Err(Error::Conflict) => {}
                Err(error) => return Err(error),
            }
        }
    }
    Ok(processed)
}

async fn deliver(
    database: &Database,
    config: &NotificationConfig,
    id: &str,
    overdue: bool,
) -> Result<bool, Error> {
    let mut session = WorkspaceTransaction::new(database.clone()).begin().await?;
    let now = chrono::Utc::now();
    let horizon = now + chrono::Duration::seconds(config.due_soon_seconds as i64);
    let mut candidate = filter(
        overdue,
        bson::DateTime::from_chrono(now),
        bson::DateTime::from_chrono(horizon),
    );
    candidate.insert("id", id);
    let Some(task) = database
        .collection::<TaskDocument>("tasks")
        .find_one(candidate.clone())
        .session(&mut session)
        .await
        .map(|record| record.map(TaskDocument::into_domain))
        .map_err(storage)?
    else {
        return Ok(false);
    };
    let scope = database
        .collection::<WorkspaceDocument>("workspaces")
        .find_one(doc! {"id":task.workspace_id.to_string(),"deleted":false})
        .session(&mut session)
        .await
        .map(|record| record.map(WorkspaceDocument::into_domain))
        .map_err(storage)?;
    let mut recipients = Vec::new();
    let kind = if overdue {
        Kind::TaskOverdue
    } else {
        Kind::TaskDueSoon
    };
    if let Some(scope) = scope {
        let changed = database.collection::<Document>("workspaces").update_one(doc! {"id":scope.id.to_string(),"deleted":false,"membership_version":scope.membership_version},doc! {"$inc":{"notification_write_version":1_i64}}).session(&mut session).await.map_err(storage)?;
        if changed.matched_count != 1 {
            return Err(Error::Conflict);
        }
        for user in [task.assigned_to, task.reviewer_id] {
            if task.visible(&scope, user) {
                recipients.push((user, kind));
            }
        }
    }
    let due = task.due_at.ok_or(Error::Conflict)?;
    let mut event = AuditEvent::new(action::TASK_DEADLINE_REMINDER, AuditOutcome::Success)
        .target("task", task.id);
    if recipients.is_empty() {
        event.outcome = AuditOutcome::Skipped;
    }
    event.actor.kind = ActorKind::System;
    event.workspace_id = Some(task.workspace_id.to_string());
    event.metadata.task_id = Some(task.id.to_string());
    event.metadata.operation = Some(if overdue { "overdue" } else { "due_soon" }.into());
    let mut notification = NotificationEvent::new(&event, task.workspace_id, "task", task.id);
    notification.source_event_id = format!("task:{}:deadline:{}", task.id, due.timestamp_millis());
    notification
        .write(database, &mut session, &recipients)
        .await
        .map_err(storage)?;
    let marker = if overdue {
        "_overdue_notification"
    } else {
        "_due_soon_notification"
    };
    let update = doc! {"$set":{marker:{"due_at":bson::DateTime::from_chrono(due),"assigned_to":task.assigned_to.to_string(),"reviewer_id":task.reviewer_id.to_string()}}};
    let update = audit_outbox::append(update, &event, false).map_err(storage)?;
    candidate.insert("revision", task.revision);
    let changed = database
        .collection::<Document>("tasks")
        .update_one(audit_outbox::bounded(candidate), update)
        .session(&mut session)
        .await
        .map_err(storage)?;
    if changed.matched_count != 1 {
        return Err(Error::Conflict);
    }
    WorkspaceTransaction::commit(&mut session).await?;
    Ok(true)
}
