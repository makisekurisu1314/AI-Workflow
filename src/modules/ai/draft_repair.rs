use super::{
    domain::{AiSource, TokenUsage},
    workflow_draft::DraftError,
};
use crate::modules::workflow::application::workflow_repository::WorkflowRepositoryError;
use serde::Serialize;
use serde_json::{Value, json};

#[derive(Serialize)]
pub struct Attempt {
    pub usage_id: String,
    pub usage: Option<TokenUsage>,
    pub error: Option<Value>,
}

pub(super) fn source(original: &AiSource, usage_id: &str, attempt: u8) -> (AiSource, String) {
    let mut source = original.clone();
    if attempt == 0 {
        return (source, usage_id.to_owned());
    }
    match &mut source {
        AiSource::WorkflowDraft { request_key } | AiSource::WorkflowEdit { request_key, .. } => {
            request_key.push_str(&format!(":repair:{attempt}"));
        }
        _ => unreachable!("only draft generation can request repairs"),
    }
    (source, format!("{usage_id}:repair:{attempt}"))
}

pub(super) fn feedback(error: &DraftError) -> Option<Value> {
    match error {
        DraftError::Ai(error)
            if matches!(error.code, "AI_INVALID_RESPONSE" | "AI_INVALID_JSON" | "AI_SCHEMA_MISMATCH") =>
        {
            Some(json!({"code":error.code}))
        }
        DraftError::Workflow(WorkflowRepositoryError::InvalidInput) => Some(
            json!({"code":"INVALID_DRAFT_METADATA","message":"Use a nonempty name up to 100 characters, description up to 500 characters, 1 to 20 nodes and at most 50 edges."}),
        ),
        DraftError::Workflow(WorkflowRepositoryError::InvalidGraph(message))
            if !message.contains("Credential") =>
        {
            Some(json!({"code":"INVALID_WORKFLOW_GRAPH","message":message}))
        }
        DraftError::Workflow(WorkflowRepositoryError::NodeSettings(issues))
            if issues
                .iter()
                .all(|issue| !matches!(issue.code, "UNKNOWN_NODE_TYPE" | "INVALID_CREDENTIAL")) =>
        {
            Some(
                json!({"code":"INVALID_NODE_SETTINGS","issues":issues.iter().take(32).collect::<Vec<_>>()}),
            )
        }
        _ => None,
    }
}
