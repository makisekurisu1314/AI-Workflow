use super::super::{
    application::AiService,
    domain::{AiContext, AiRequest, AiSource},
};
use crate::modules::execution::application::{
    ai_executor::AiNodeExecutor, execution_repository::ExecutionJob,
};
use serde_json::{Map, Value, json};
use std::sync::Arc;

pub struct AiExecutionAdapter(pub Arc<AiService>);

#[async_trait::async_trait]
impl AiNodeExecutor for AiExecutionAdapter {
    async fn execute(&self, job: &ExecutionJob) -> Result<Map<String, Value>, &'static str> {
        let string = |key: &str| {
            job.settings
                .get(key)
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned()
        };
        let connection = string("connection");
        let model = string("model");
        let structured = matches!(
            job.definition.execution,
            Some(
                crate::modules::node_catalog::domain::node_type::ExecutionDefinition::AiStructured
            )
        );
        let request = AiRequest {
            use_platform_default: false,
            schema: if structured {
                Some(
                    job.settings
                        .get("schema")
                        .cloned()
                        .ok_or("AI_INVALID_SCHEMA")?,
                )
            } else {
                None
            },
            connection: if connection.is_empty() {
                None
            } else {
                Some(connection.parse().map_err(|_| "AI_INVALID_INPUT")?)
            },
            model: if model.is_empty() { None } else { Some(model) },
            instruction: string("instruction"),
            input: string("input"),
            max_output_tokens: job
                .settings
                .get("max_output_tokens")
                .and_then(Value::as_u64)
                .and_then(|v| u32::try_from(v).ok())
                .ok_or("AI_INVALID_INPUT")?,
        };
        let response = self
            .0
            .generate(
                AiContext {
                    workspace: job.execution.workspace_id,
                    actor: job.execution.started_by,
                    source: AiSource::Execution {
                        execution: job.execution.id,
                        node: job.execution.nodes[job.index].node_id,
                        revision: job.execution.revision,
                    },
                },
                request,
            )
            .await
            .map_err(|error| error.code)?;
        Ok(Map::from_iter([
            if structured {
                ("data".into(), response.data.ok_or("AI_INVALID_RESPONSE")?)
            } else {
                ("text".into(), json!(response.text))
            },
            ("model".into(), json!(response.model)),
            ("usage".into(), json!(response.usage)),
        ]))
    }
}
