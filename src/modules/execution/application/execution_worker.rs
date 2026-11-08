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
        let workers = (0..config.max_parallel_nodes)
            .map(|_| tokio::spawn(run_worker(state.clone(), config.clone())))
            .collect::<Vec<_>>();
        futures_util::future::join_all(workers).await;
    })
}

async fn run_worker(state: ExecutionWorkerDependencies, config: ExecutionConfig) {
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
}

async fn execute(
    state: &ExecutionWorkerDependencies,
    config: &ExecutionConfig,
    job: &ExecutionJob,
) -> NodeResult {
    if job.definition.validate_definition(true).is_err() {
        return NodeResult::Failed("INVALID_EXECUTION_DEFINITION");
    }
    if chrono::Utc::now() + chrono::Duration::seconds(NODE_TIMEOUT_SECONDS as i64) > job.lease_until
    {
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
        Some(ExecutionDefinition::FilterList) => {
            let Some(items) = job.settings.get("items").and_then(Value::as_array) else {
                return NodeResult::Failed("FILTER_LIST_INPUT_INVALID");
            };
            let Some(column_index) = job
                .settings
                .get("column_index")
                .and_then(Value::as_u64)
                .and_then(|value| usize::try_from(value).ok())
            else {
                return NodeResult::Failed("FILTER_LIST_COLUMN_INVALID");
            };
            let Some(expected) = job.settings.get("value").and_then(Value::as_str) else {
                return NodeResult::Failed("FILTER_LIST_VALUE_INVALID");
            };
            let Some(operator) = job.settings.get("operator").and_then(Value::as_str) else {
                return NodeResult::Failed("FILTER_LIST_OPERATOR_INVALID");
            };
            if items.len() > 10000 || !matches!(operator, "equals" | "contains") {
                return NodeResult::Failed("FILTER_LIST_OPTIONS_INVALID");
            }
            let mut rows = Vec::new();
            for item in items {
                let Some(row) = item.as_array() else {
                    return NodeResult::Failed("FILTER_LIST_ROW_INVALID");
                };
                let Some(value) = row.get(column_index) else {
                    continue;
                };
                let text = match value {
                    Value::String(text) => text.clone(),
                    Value::Null => String::new(),
                    Value::Bool(_) | Value::Number(_) => value.to_string(),
                    _ => return NodeResult::Failed("FILTER_LIST_CELL_INVALID"),
                };
                let matched = match operator {
                    "equals" => text == expected,
                    "contains" => text.contains(expected),
                    _ => false,
                };
                if matched {
                    rows.push(item.clone());
                }
            }
            let count = rows.len();
            NodeResult::Completed {
                outputs: Map::from_iter([
                    ("rows".into(), Value::Array(rows)),
                    ("count".into(), json!(count)),
                ]),
                ports: job
                    .definition
                    .outputs
                    .iter()
                    .map(|port| port.id.clone())
                    .collect(),
            }
        }
        Some(ExecutionDefinition::FormatText) => {
            let Some(input) = job.settings.get("input").and_then(Value::as_str) else {
                return NodeResult::Failed("FORMAT_TEXT_INPUT_INVALID");
            };
            let result = match job.settings.get("operation").and_then(Value::as_str) {
                Some("trim") => input.trim().to_owned(),
                Some("uppercase") => input.to_uppercase(),
                Some("lowercase") => input.to_lowercase(),
                Some("replace") => {
                    let search = job
                        .settings
                        .get("search")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let replacement = job
                        .settings
                        .get("replacement")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if search.is_empty() {
                        return NodeResult::Failed("FORMAT_TEXT_SEARCH_EMPTY");
                    }
                    input.replace(search, replacement)
                }
                _ => return NodeResult::Failed("FORMAT_TEXT_OPERATION_INVALID"),
            };
            if result.len() > 8192 {
                return NodeResult::Failed("FORMAT_TEXT_OUTPUT_TOO_LARGE");
            }
            NodeResult::Completed {
                outputs: Map::from_iter([("result".into(), Value::String(result))]),
                ports: job
                    .definition
                    .outputs
                    .iter()
                    .map(|port| port.id.clone())
                    .collect(),
            }
        }
        Some(ExecutionDefinition::Email) => {
            let (Some(to), Some(subject), Some(body)) = (
                job.settings.get("to").and_then(Value::as_str),
                job.settings.get("subject").and_then(Value::as_str),
                job.settings.get("body").and_then(Value::as_str),
            ) else {
                return NodeResult::Failed("EMAIL_SETTINGS_INVALID");
            };
            match state.mailer.send_workflow_email(to, subject, body).await {
                Ok(()) => NodeResult::Completed {
                    outputs: Map::from_iter([("sent".into(), json!(true))]),
                    ports: job
                        .definition
                        .outputs
                        .iter()
                        .map(|port| port.id.clone())
                        .collect(),
                },
                Err(error) => {
                    eprintln!(
                        "workflow email delivery failed execution={} node={} error={error}",
                        job.execution.id, job.execution.nodes[job.index].node_id
                    );
                    NodeResult::Failed("EMAIL_DELIVERY_FAILED")
                }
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
    pub(crate) mailer: std::sync::Arc<dyn crate::platform::mail::Mailer>,
    pub(crate) execution_repository: std::sync::Arc<
        dyn crate::modules::execution::application::execution_repository::ExecutionRepository,
    >,
}
