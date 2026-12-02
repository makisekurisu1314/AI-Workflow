use super::domain::*;
use crate::{
    app::config::ai::{AiConfig, AiProviderConfig},
    shared::types::id::{AiConnectionId, UserId, WorkspaceId},
};
use std::sync::Arc;

#[async_trait::async_trait]
pub trait AiProvider: Send + Sync {
    async fn generate(
        &self,
        provider: &AiProviderConfig,
        model: &str,
        secret: Option<&str>,
        request: &AiRequest,
    ) -> Result<AiResponse, AiError>;
}

#[async_trait::async_trait]
pub trait AiStore: Send + Sync {
    async fn connections(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
    ) -> Result<Vec<AiConnection>, &'static str>;
    async fn save_connection(
        &self,
        config: &AiConfig,
        workspace: WorkspaceId,
        actor: UserId,
        id: Option<AiConnectionId>,
        input: ConnectionInput,
    ) -> Result<AiConnection, &'static str>;
    async fn defaults(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        change: Option<AiDefaults>,
    ) -> Result<AiDefaults, &'static str>;
    async fn reserve(
        &self,
        config: &AiConfig,
        context: &AiContext,
        request: &AiRequest,
    ) -> Result<ResolvedCall, &'static str>;
    async fn complete(
        &self,
        id: &str,
        response: Result<&AiResponse, &'static str>,
    ) -> Result<(), &'static str>;
    async fn usage(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        before: Option<String>,
        limit: u32,
    ) -> Result<serde_json::Value, &'static str>;
    async fn submit_feedback(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        input: AiFeedbackInput,
    ) -> Result<serde_json::Value, &'static str>;
    async fn feedback_summary(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        days: u32,
    ) -> Result<serde_json::Value, &'static str>;
}

pub trait AiSecrets: Send + Sync {
    fn open(
        &self,
        credential: &crate::modules::credential::domain::Credential,
    ) -> Result<String, &'static str>;
}

pub struct AiService {
    pub config: AiConfig,
    pub store: Arc<dyn AiStore>,
    provider: Arc<dyn AiProvider>,
    cipher: Arc<dyn AiSecrets>,
}

impl AiService {
    pub fn new(
        config: AiConfig,
        store: Arc<dyn AiStore>,
        provider: Arc<dyn AiProvider>,
        cipher: Arc<dyn AiSecrets>,
    ) -> Self {
        Self {
            config,
            store,
            provider,
            cipher,
        }
    }

    pub async fn validate_connection(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        input: ValidationInput,
    ) -> Result<AiResponse, AiError> {
        if !(16..=48).contains(&input.request_key.len())
            || !input
                .request_key
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
        {
            return Err("AI_INVALID_INPUT".into());
        }
        let schema = input.structured_output.then(|| serde_json::json!({"type":"object","properties":{"ok":{"type":"boolean"}},"required":["ok"],"additionalProperties":false}));
        self.generate(
            AiContext {
                workspace,
                actor,
                source: AiSource::Validation {
                    request_key: input.request_key,
                },
            },
            AiRequest {
                connection: input.connection_id,
                use_platform_default: false,
                model: None,
                schema,
                instruction: "Follow the requested format exactly.".into(),
                input: if input.structured_output {
                    "Return a JSON object with ok set to true."
                } else {
                    "Reply with exactly: AI_CONNECTION_OK"
                }
                .into(),
                max_output_tokens: self.config.max_output_tokens.min(1024),
            },
        )
        .await
    }

    pub async fn generate(
        &self,
        context: AiContext,
        request: AiRequest,
    ) -> Result<AiResponse, AiError> {
        if request.input.trim().is_empty()
            || request.input.len() + request.instruction.len()
                > if matches!(
                    context.source,
                    AiSource::WorkflowDraft { .. } | AiSource::WorkflowEdit { .. }
                ) {
                    32768
                } else {
                    8192
                }
            || request.max_output_tokens == 0
            || request.max_output_tokens > self.config.max_output_tokens
        {
            return Err("AI_INVALID_INPUT".into());
        }
        if let Some(schema) = &request.schema {
            crate::shared::structured_schema::validate(schema)?;
        }
        let call = self.store.reserve(&self.config, &context, &request).await?;
        let result: Result<AiResponse, AiError> = async {
            let provider = self
                .config
                .providers
                .iter()
                .find(|item| item.id == call.provider)
                .ok_or("AI_PROVIDER_UNAVAILABLE")?;
            let secret = if call.platform {
                self.config.default_api_key.clone()
            } else if let Some(credential) = call.credential {
                Some(self.cipher.open(&credential)?)
            } else {
                None
            };
            let mut response = tokio::time::timeout(
                std::time::Duration::from_secs(110),
                self.provider
                    .generate(provider, &call.model, secret.as_deref(), &request),
            )
            .await
            .map_err(|_| "AI_TIMEOUT")??;
            if let Some(schema) = &request.schema {
                let data: serde_json::Value = serde_json::from_str(&response.text).map_err(|_| "AI_INVALID_JSON")?;
                if !crate::shared::structured_schema::matches(schema, &data) { return Err("AI_SCHEMA_MISMATCH".into()); }
                response.data = Some(data);
            }
            if matches!(context.source, AiSource::Validation { .. }) {
                let valid = if request.schema.is_some() { response.data.as_ref().is_some_and(|data| data["ok"] == true) } else { response.text.trim() == "AI_CONNECTION_OK" };
                if !valid { return Err("AI_VALIDATION_FAILED".into()); }
            }
            let output = serde_json::json!({"result":response.data.clone().unwrap_or_else(|| serde_json::json!(response.text)),"model":response.model,"usage":response.usage});
            if serde_json::to_vec(&output).map_err(|_| "AI_INVALID_RESPONSE")?.len() > 32768 { return Err("AI_RESPONSE_TOO_LARGE".into()); }
            Ok(response)
        }
        .await;
        self.store
            .complete(&call.usage_id, result.as_ref().map_err(|error| error.code))
            .await?;
        result
    }
}
