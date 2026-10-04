use crate::{
    app::config::ExecutionConfig,
    modules::{
        execution::{
            application::execution_repository::{
                ExecutionClaim, ExecutionError, ExecutionJob, NodeResult,
            },
            domain::execution::NODE_TIMEOUT_SECONDS,
        },
        node_catalog::domain::node_type::ExecutionDefinition,
    },
};
use serde_json::{Map, Value, json};
use std::time::Duration;

pub fn start(
    state: ExecutionWorkerDependencies,
    config: ExecutionConfig,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        loop {
            match state.execution_repository.claim().await {
                Ok(ExecutionClaim::Job(job)) => {
                    let result = tokio::time::timeout(
                        Duration::from_secs(NODE_TIMEOUT_SECONDS),
                        execute(&state, &config, &job),
                    )
                    .await
                    .unwrap_or(NodeResult::Failed("NODE_TIMEOUT"));
                    for attempt in 0..3 {
                        match state
                            .execution_repository
                            .finish(&job, result.clone())
                            .await
                        {
                            Ok(()) => break,
                            Err(ExecutionError::Conflict) if attempt < 2 => {
                                tokio::time::sleep(Duration::from_millis(100)).await;
                            }
                            Err(ExecutionError::Conflict) => break,
                            Err(_) => {
                                eprintln!("execution completion persistence failed");
                                break;
                            }
                        }
                    }
                }
                Ok(ExecutionClaim::Advanced) => {}
                Ok(ExecutionClaim::Idle) | Err(ExecutionError::Conflict) => {
                    tokio::time::sleep(Duration::from_millis(config.poll_interval_ms)).await
                }
                Err(_) => {
                    eprintln!("execution worker storage unavailable");
                    tokio::time::sleep(Duration::from_secs(5)).await;
                }
            }
        }
    })
}

async fn execute(
    state: &ExecutionWorkerDependencies,
    config: &ExecutionConfig,
    job: &ExecutionJob,
) -> NodeResult {
    if job.definition.validate_definition(true).is_err() {
        return NodeResult::Failed("INVALID_EXECUTION_DEFINITION");
    }
    if job.execution.lease_until.is_none_or(|until| {
        chrono::Utc::now() + chrono::Duration::seconds(NODE_TIMEOUT_SECONDS as i64) > until
    }) {
        return NodeResult::Failed("EXECUTION_INTERRUPTED");
    }
    match &job.definition.execution {
        Some(ExecutionDefinition::Trigger { .. }) => NodeResult::Completed {
            outputs: Map::new(),
            ports: job
                .definition
                .outputs
                .iter()
                .map(|port| port.id.clone())
                .collect(),
        },
        Some(ExecutionDefinition::Condition) => {
            let Some(variable) = job.settings.get("variable").and_then(Value::as_str) else {
                return NodeResult::Failed("INVALID_CONDITION");
            };
            let Some(value) = job.variables.get(variable).and_then(Value::as_str) else {
                return NodeResult::Failed("CONDITION_VARIABLE_MISSING");
            };
            let Some(expected) = job.settings.get("value").and_then(Value::as_str) else {
                return NodeResult::Failed("INVALID_CONDITION");
            };
            let matched = match job.settings.get("operator").and_then(Value::as_str) {
                Some("equals") => value == expected,
                Some("not_equals") => value != expected,
                _ => return NodeResult::Failed("INVALID_CONDITION"),
            };
            NodeResult::Completed {
                outputs: Map::from_iter([("matched".into(), json!(matched))]),
                ports: vec![if matched { "true" } else { "false" }.into()],
            }
        }
        Some(ExecutionDefinition::Http { .. }) => {
            match state.http_executor.execute(config, job).await {
                Ok(outputs) => NodeResult::Completed {
                    outputs,
                    ports: job
                        .definition
                        .outputs
                        .iter()
                        .map(|port| port.id.clone())
                        .collect(),
                },
                Err(code) => NodeResult::Failed(code),
            }
        }
        Some(ExecutionDefinition::AiText | ExecutionDefinition::AiStructured) => {
            match &state.ai_executor {
                Some(executor) => match executor.execute(job).await {
                    Ok(outputs) => NodeResult::Completed {
                        outputs,
                        ports: job
                            .definition
                            .outputs
                            .iter()
                            .map(|p| p.id.clone())
                            .collect(),
                    },
                    Err(code) => NodeResult::Failed(code),
                },
                None => NodeResult::Failed("AI_UNAVAILABLE"),
            }
        }
        None => NodeResult::Failed("EXECUTOR_UNAVAILABLE"),
    }
}

#[derive(Clone)]
pub struct ExecutionWorkerDependencies {
    pub(crate) ai_executor: Option<std::sync::Arc<dyn super::ai_executor::AiNodeExecutor>>,
    pub(crate) http_executor: std::sync::Arc<dyn super::http_executor::HttpNodeExecutor>,
    pub(crate) execution_repository: std::sync::Arc<
        dyn crate::modules::execution::application::execution_repository::ExecutionRepository,
    >,
}
