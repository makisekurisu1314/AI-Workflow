use serde_with::serde_as;

#[serde_as]
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct AuditEventDocument {
    pub id: String,
    pub schema_version: u32,
    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    pub occurred_at: chrono::DateTime<chrono::Utc>,
    pub action: String,
    pub actor: crate::modules::audit::domain::AuditActor,
    pub target: Option<crate::modules::audit::domain::AuditTarget>,
    pub workspace_id: Option<String>,
    pub outcome: crate::modules::audit::domain::AuditOutcome,
    pub reason_code: Option<String>,
    pub context: crate::modules::audit::domain::AuditContext,
    pub metadata: crate::modules::audit::domain::AuditMetadata,
}

impl From<&crate::modules::audit::domain::AuditEvent> for AuditEventDocument {
    fn from(value: &crate::modules::audit::domain::AuditEvent) -> Self {
        Self {
            id: value.id.clone(),
            schema_version: value.schema_version,
            occurred_at: value.occurred_at,
            action: value.action.clone(),
            actor: value.actor.clone(),
            target: value.target.clone(),
            workspace_id: value.workspace_id.clone(),
            outcome: value.outcome.clone(),
            reason_code: value.reason_code.clone(),
            context: value.context.clone(),
            metadata: value.metadata.clone(),
        }
    }
}

impl From<AuditEventDocument> for crate::modules::audit::domain::AuditEvent {
    fn from(value: AuditEventDocument) -> Self {
        Self {
            id: value.id,
            schema_version: value.schema_version,
            occurred_at: value.occurred_at,
            action: value.action,
            actor: value.actor,
            target: value.target,
            workspace_id: value.workspace_id,
            outcome: value.outcome,
            reason_code: value.reason_code,
            context: value.context,
            metadata: value.metadata,
        }
    }
}
