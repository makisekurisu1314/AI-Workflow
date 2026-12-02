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
        Some(ExecutionDefinition::Condition) => execute_condition(job),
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
        Some(ExecutionDefinition::FormatText) => execute_format_text(job),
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

fn execute_condition(job: &ExecutionJob) -> NodeResult {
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

fn execute_format_text(job: &ExecutionJob) -> NodeResult {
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

#[derive(Clone)]
pub struct ExecutionWorkerDependencies {
    pub(crate) ai_executor: Option<std::sync::Arc<dyn super::ai_executor::AiNodeExecutor>>,
    pub(crate) http_executor: std::sync::Arc<dyn super::http_executor::HttpNodeExecutor>,
    pub(crate) mailer: std::sync::Arc<dyn crate::platform::mail::Mailer>,
    pub(crate) execution_repository: std::sync::Arc<
        dyn crate::modules::execution::application::execution_repository::ExecutionRepository,
    >,
}

#[cfg(test)]
mod input_contract_tests {
    use super::*;
    use crate::modules::{
        execution::domain::execution::{Execution, NodeStatus, valid_outputs},
        node_catalog::domain::node_type::{NodeType, apply_defaults, validate_nodes},
        workflow::{
            application::workflow_transfer::WorkflowPackage,
            domain::{
                Edge, Workflow,
                data_binding::DataBinding,
                input_contract,
                version::{WorkflowVersion, WorkflowVersionSummary},
            },
        },
    };
    use crate::shared::types::id::{EdgeId, UserId, WorkspaceId};

    fn invoice() -> (Workflow, Vec<NodeType>) {
        let package: WorkflowPackage = serde_json::from_str(include_str!(
            "../../../../docs/examples/sme-invoice-follow-up.workflow.json"
        ))
        .unwrap();
        let definitions = [
            include_str!("../../../../resources/node-types/manual_trigger.v1.json"),
            include_str!("../../../../resources/node-types/condition.v1.json"),
            include_str!("../../../../resources/node-types/format_text.v1.json"),
        ]
        .map(|file| {
            let raw: Value = serde_json::from_str(file).unwrap();
            let mut value = raw["definition"].as_object().unwrap().clone();
            value.extend(
                json!({
                    "node_type": raw["node_type"], "version": raw["version"],
                    "status": "published", "revision": 1, "builtin": true
                })
                .as_object()
                .unwrap()
                .clone(),
            );
            serde_json::from_value(Value::Object(value)).unwrap()
        });
        let mut workflow = Workflow::new(
            WorkspaceId::new(),
            UserId::new(),
            package.workflow.name,
            None,
        );
        workflow.nodes = package.workflow.nodes;
        workflow.edges = package.workflow.edges;
        workflow.inputs = package.workflow.inputs;
        apply_defaults(&mut workflow, &definitions);
        (workflow, definitions.to_vec())
    }

    fn invoice_snapshot(workflow: Workflow, definitions: Vec<NodeType>) -> WorkflowVersion {
        WorkflowVersion {
            summary: WorkflowVersionSummary {
                workflow_id: workflow.id,
                workspace_id: workflow.workspace_id,
                version: 1,
                source_revision: 1,
                published_revision: 2,
                published_by: workflow.created_by,
                published_at: chrono::Utc::now(),
                version_note: None,
                name: workflow.name,
                description: None,
            },
            nodes: workflow.nodes,
            edges: workflow.edges,
            inputs: workflow.inputs,
            variables: workflow.variables,
            node_definitions: definitions,
            credential_ids: Vec::new(),
        }
    }

    #[test]
    fn retry_reuses_successful_outputs_and_blocks_uncertain_delivery() {
        let (workflow, definitions) = invoice();
        let mut snapshot = invoice_snapshot(workflow, definitions);
        let entry = snapshot.nodes[0].id;
        let next = snapshot
            .edges
            .iter()
            .find(|edge| edge.source_node_id == entry)
            .unwrap();
        let port = next.source_port.clone();
        let delivery = snapshot
            .nodes
            .iter()
            .position(|node| node.id == next.target_node_id)
            .unwrap();
        snapshot.nodes[delivery].node_type = "discord_send_message".into();
        let now = chrono::Utc::now();
        let create = || {
            Execution::new(
                &snapshot,
                snapshot.summary.published_by,
                "test".into(),
                Map::new(),
                now,
            )
        };
        let mut original = create();
        original.nodes[0].status = NodeStatus::Completed;
        original.nodes[0].selected_ports = vec![port];
        original.nodes[0].outputs.insert("sent".into(), json!(true));

        let mut retry = create();
        assert!(retry.resume_from(&original, &snapshot));
        assert_eq!(retry.nodes[0].reused_from, Some(original.id));
        assert_eq!(retry.nodes[0].outputs["sent"], json!(true));
        assert_eq!(retry.schedule(&snapshot, now), Some(delivery));

        original.nodes[delivery].status = NodeStatus::Failed;
        original.nodes[delivery].started_at = Some(now);
        original.nodes[delivery].error_code = Some("HTTP_TRANSPORT_FAILED".into());
        assert!(!create().resume_from(&original, &snapshot));

        original.nodes[delivery].error_code = Some("HTTP_RESPONSE_STATUS_429".into());
        assert!(create().resume_from(&original, &snapshot));

        original.nodes[delivery].status = NodeStatus::Completed;
        original.nodes[delivery].error_code = None;
        let mut retry = create();
        assert!(retry.resume_from(&original, &snapshot));
        assert!(retry.nodes[delivery].status == NodeStatus::Completed);
        assert_ne!(retry.schedule(&snapshot, now), Some(delivery));
    }

    #[test]
    fn invoice_contract_and_scheduler_run_all_three_branches() {
        let (workflow, definitions) = invoice();
        assert!(input_contract::valid_contract(&workflow.inputs));
        assert!(validate_nodes(&workflow, &definitions, true).is_empty());
        assert!(input_contract::validate_input(&workflow.inputs, &Map::new()).is_err());
        let now = chrono::Utc::now();
        let snapshot = invoice_snapshot(workflow, definitions);
        for (status, expected) in [
            ("paid", "RECONCILE"),
            ("overdue", "FOLLOW UP"),
            ("open", "REVIEW"),
        ] {
            let input = json!({
                "payment_status": status, "invoice_no": "INV-1042",
                "amount_myr": 1250.25, "customer_name": "Example", "due_date": "2026-11-25"
            })
            .as_object()
            .unwrap()
            .clone();
            input_contract::validate_input(&snapshot.inputs, &input).unwrap();
            let estimate = crate::modules::execution::domain::canvas_estimate::CanvasEstimateRequest::from_snapshot(&snapshot, &input)
                .estimate(snapshot.summary.workspace_id, snapshot.summary.published_by, &snapshot.node_definitions, None);
            assert!(estimate.issues.is_empty(), "{:?}", estimate.issues);
            let mut invalid = input.clone();
            invalid.insert("payment_status".into(), json!("overdu"));
            assert!(input_contract::validate_input(&snapshot.inputs, &invalid).is_err());
            let mut execution = Execution::new(
                &snapshot,
                snapshot.summary.published_by,
                status.into(),
                input.clone(),
                now,
            );
            let mut result = Vec::new();
            while let Some(index) = execution.schedule(&snapshot, now) {
                let (definition, settings) = execution.settings(&snapshot, index).unwrap();
                let job = ExecutionJob {
                    execution: execution.clone(),
                    index,
                    definition,
                    settings,
                    variables: input.clone(),
                    credential: None,
                    lease_id: String::new(),
                    lease_until: now,
                };
                let node_result = match job.definition.execution {
                    Some(ExecutionDefinition::Trigger { .. }) => NodeResult::Completed {
                        outputs: Map::new(),
                        ports: vec!["next".into()],
                    },
                    Some(ExecutionDefinition::Condition) => execute_condition(&job),
                    Some(ExecutionDefinition::FormatText) => execute_format_text(&job),
                    _ => panic!("Unexpected invoice node"),
                };
                let NodeResult::Completed { outputs, ports } = node_result else {
                    panic!("Invoice node did not complete");
                };
                assert!(valid_outputs(&job.definition, &outputs));
                if let Some(text) = outputs.get("result").and_then(Value::as_str) {
                    result.push(text.to_owned());
                }
                execution.nodes[index].status = NodeStatus::Completed;
                execution.nodes[index].selected_ports = ports;
                execution.nodes[index].outputs = outputs;
            }
            assert_eq!(result.len(), 1, "{status}");
            assert!(result[0].starts_with(expected), "{status}: {}", result[0]);
            assert!(result[0].contains("INV-1042"));
        }
    }

    #[test]
    fn publication_rejects_a_reference_to_a_skipped_branch() {
        let (mut workflow, definitions) = invoice();
        let source = workflow.nodes[4].id;
        let target = workflow.nodes[5].id;
        workflow.edges.push(Edge {
            id: EdgeId::new(),
            source_node_id: source,
            target_node_id: target,
            source_port: "out".into(),
            target_port: "in".into(),
        });
        workflow.nodes[5].bindings.insert(
            "input".into(),
            DataBinding::NodeOutput {
                node_id: source,
                field: "result".into(),
                pointer: String::new(),
            },
        );
        assert!(
            validate_nodes(&workflow, &definitions, true)
                .iter()
                .any(|issue| issue.node_id == target.to_string()
                    && issue.code == "BRANCH_OUTPUT_UNAVAILABLE")
        );
    }
}
