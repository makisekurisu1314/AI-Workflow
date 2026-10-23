use crate::shared::types::id::{
    AiConnectionId, CredentialId, ExecutionId, NodeId, UserId, WorkspaceId,
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
pub struct AiConnection {
    pub id: AiConnectionId,
    pub workspace_id: WorkspaceId,
    pub name: String,
    pub provider: String,
    pub model: String,
    pub credential_id: Option<CredentialId>,
    pub enabled: bool,
    pub revision: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConnectionInput {
    pub name: String,
    pub provider: String,
    pub model: String,
    pub credential_id: Option<CredentialId>,
    pub enabled: bool,
    pub revision: Option<i64>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AiDefaults {
    pub connection_id: Option<AiConnectionId>,
    pub platform_enabled: bool,
    pub revision: i64,
}

pub struct AiContext {
    pub workspace: WorkspaceId,
    pub actor: UserId,
    pub source: AiSource,
}

#[derive(Clone)]
pub enum AiSource {
    WorkflowEdit {
        workflow: crate::shared::types::id::WorkflowId,
        revision: i64,
        request_key: String,
    },
    WorkflowDraft {
        request_key: String,
    },
    Execution {
        execution: ExecutionId,
        node: NodeId,
        revision: i64,
    },
    Validation {
        request_key: String,
    },
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelCapabilities {
    #[serde(default)]
    pub structured_output: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ValidationInput {
    pub request_key: String,
    pub connection_id: Option<AiConnectionId>,
    #[serde(default)]
    pub structured_output: bool,
}

#[derive(Clone)]
pub struct AiRequest {
    pub schema: Option<serde_json::Value>,
    pub connection: Option<AiConnectionId>,
    pub use_platform_default: bool,
    pub model: Option<String>,
    pub instruction: String,
    pub input: String,
    pub max_output_tokens: u32,
}

pub struct ResolvedCall {
    pub usage_id: String,
    pub provider: String,
    pub model: String,
    pub platform: bool,
    pub credential: Option<crate::modules::credential::domain::Credential>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct TokenUsage {
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub total_tokens: Option<u64>,
}

pub struct AiResponse {
    pub data: Option<serde_json::Value>,
    pub text: String,
    pub model: String,
    pub usage: TokenUsage,
}
