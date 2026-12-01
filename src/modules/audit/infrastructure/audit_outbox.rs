use crate::modules::audit::infrastructure::bson_models::AuditEventDocument;
use mongodb::bson::{self, DateTime, Document, doc};

use crate::modules::audit::{
    application::audit,
    domain::{AuditEvent, AuditOutcome},
};

pub const SOURCES: [&str; 15] = [
    "ai_connections",
    "ai_usage",
    "notifications",
    "notification_preferences",
    "tasks",
    "executions",
    "users",
    "refresh_sessions",
    "workflows",
    "workflow_folders",
    "workflow_triggers",
    "node_types",
    "credentials",
    "workspaces",
    "audit_outbox",
];
pub const MAX_PENDING_PER_DOCUMENT: usize = 256;

pub fn event(action: &str, resource: &str, id: impl ToString) -> AuditEvent {
    audit::prepare(AuditEvent::new(action, AuditOutcome::Success).target(resource, id))
}

pub fn entry(event: &AuditEvent) -> mongodb::error::Result<Document> {
    Ok(doc! {
        "event": bson::serialize_to_document(&AuditEventDocument::from(event)).map_err(mongodb::error::Error::custom)?,
        "created_at": DateTime::from_chrono(event.occurred_at),
        "next_attempt_at": DateTime::now(),
        "attempts": 0_i64
    })
}

pub fn bounded(mut filter: Document) -> Document {
    filter.insert(
        format!("_audit_outbox.{}", MAX_PENDING_PER_DOCUMENT - 1),
        doc! { "$exists": false },
    );
    filter
}

pub fn append(
    mut update: Document,
    event: &AuditEvent,
    session: bool,
) -> mongodb::error::Result<Document> {
    update.insert("$push", doc! { "_audit_outbox": entry(event)? });
    if session {
        let mut unset = update.get_document("$unset").cloned().unwrap_or_default();
        unset.insert("purge_at", "");
        update.insert("$unset", unset);
    }
    Ok(update)
}

pub fn append_pipeline(
    mut updates: Vec<Document>,
    event: &AuditEvent,
) -> mongodb::error::Result<Vec<Document>> {
    updates.push(doc! {
        "$set": {
            "_audit_outbox": {
                "$concatArrays": [
                    { "$ifNull": ["$_audit_outbox", []] },
                    { "$literal": [entry(event)?] }
                ]
            }
        }
    });
    Ok(updates)
}
