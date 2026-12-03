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
        let approvals = state.tasks.task_repository.clone();
        let mut workers = Vec::with_capacity(config.max_parallel_nodes as usize + 1);
        workers.push(tokio::spawn(async move {
            loop {
                match approvals.expire_task_wait().await {
                    Ok(true) => {}
                    Ok(false) => tokio::time::sleep(Duration::from_secs(1)).await,
                    Err(_) => tokio::time::sleep(Duration::from_secs(5)).await,
                }
            }
        }));
        workers.extend((0..config.max_parallel_nodes)
            .map(|_| tokio::spawn(run_worker(state.clone(), config.clone())))
        );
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
                if matches!(result, NodeResult::ParkedForTask) { continue; }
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
    if job.execution.preview {
        if let Some(result) = preview_external_step(job) {
            return result;
        }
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
        Some(ExecutionDefinition::CreateTask) => execute_create_task(state, job, false).await,
        Some(ExecutionDefinition::WaitForApproval | ExecutionDefinition::WaitForInput) => execute_create_task(state, job, true).await,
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

async fn execute_create_task(state: &ExecutionWorkerDependencies, job: &ExecutionJob, wait: bool) -> NodeResult {
    use crate::modules::task::{
        application::{task_repository::TaskError, task_service::TaskService},
        domain::WorkflowTask,
    };
    let Some(title) = job.settings.get("title").and_then(Value::as_str) else {
        return NodeResult::Failed("TASK_INPUT_INVALID");
    };
    let Some(assigned_to) = job.settings.get("assignee").and_then(Value::as_str)
        .and_then(|value| value.parse().ok()) else {
        return NodeResult::Failed("TASK_INPUT_INVALID");
    };
    let description = job.settings.get("description").and_then(Value::as_str).unwrap_or_default();
    let result = |task_id: String| NodeResult::Completed {
        outputs: Map::from_iter([("task_id".into(), json!(task_id))]),
        ports: job.definition.outputs.iter().map(|port| port.id.clone()).collect(),
    };
    if title.trim().is_empty() || title.trim().chars().count() > 200 || description.trim().len() > 8192 {
        return NodeResult::Failed("TASK_INPUT_INVALID");
    }
    use crate::modules::workflow::domain::input_contract::{InputContract, InputKind, valid_task_form};
    let form_fields = if matches!(job.definition.execution, Some(ExecutionDefinition::WaitForInput)) {
        let Some(fields) = job.settings.get("form_fields").cloned()
            .and_then(|value| serde_json::from_value::<InputContract>(value).ok())
            .filter(valid_task_form) else { return NodeResult::Failed("INVALID_TASK_FORM"); };
        Some(fields)
    } else { None };
    let timeout = if wait {
        let Some(minutes) = job.settings.get("timeout_minutes").and_then(Value::as_u64)
            .filter(|minutes| (1..=43_200).contains(minutes)) else {
            return NodeResult::Failed("TASK_INPUT_INVALID");
        };
        Some(minutes as u32)
    } else { None };
    if job.execution.mode == crate::modules::execution::domain::execution::ExecutionMode::Draft {
        if let Some(fields) = form_fields {
            let data: Map<String, Value> = fields.into_iter().map(|(name, field)| {
                let value = field.default.unwrap_or_else(|| match field.kind {
                    InputKind::String => json!(field.choices.first().map(String::as_str).unwrap_or("Sample input")),
                    InputKind::Date => json!("2026-01-01"),
                    InputKind::Integer | InputKind::Number => json!(1),
                    InputKind::Boolean => json!(true),
                    InputKind::Object => json!({}),
                    InputKind::Array => json!([]),
                });
                (name, value)
            }).collect();
            return NodeResult::Completed {
                outputs: Map::from_iter([("task_id".into(), json!("preview-task")), ("data".into(), Value::Object(data))]),
                ports: vec!["submitted".into()],
            };
        }
        if wait {
            return NodeResult::Completed {
                outputs: Map::from_iter([("task_id".into(), json!("preview-task")), ("decision".into(), json!("approved"))]),
                ports: vec!["approved".into()],
            };
        }
        return result("preview-task".into());
    }
    let Some(workflow_version) = job.execution.version else {
        return NodeResult::Failed("TASK_INPUT_INVALID");
    };
    let input = WorkflowTask {
        workspace_id: job.execution.workspace_id,
        workflow_id: job.execution.workflow_id,
        workflow_version,
        execution_id: job.execution.id,
        node_id: job.execution.nodes[job.index].node_id,
        lease_id: job.lease_id.clone(),
        wait_timeout_minutes: timeout,
        form_fields,
        assigned_to,
        title: title.to_owned(),
        description: description.to_owned(),
    };
    for attempt in 0..3 {
        match TaskService::create_from_workflow(&state.tasks, job.execution.started_by, input.clone()).await {
            Ok(_) if wait => return NodeResult::ParkedForTask,
            Ok(id) => return result(id.to_string()),
            Err(TaskError::Conflict) if attempt < 2 => tokio::time::sleep(Duration::from_millis(50)).await,
            Err(TaskError::Forbidden) => return NodeResult::Failed("TASK_ASSIGNMENT_FORBIDDEN"),
            Err(TaskError::InvalidInput) => return NodeResult::Failed("TASK_INPUT_INVALID"),
            Err(_) => return NodeResult::Failed("TASK_CREATE_FAILED"),
        }
    }
    NodeResult::Failed("TASK_CREATE_FAILED")
}

fn preview_external_step(job: &ExecutionJob) -> Option<NodeResult> {
    let outputs = match &job.definition.execution {
        Some(ExecutionDefinition::AiText) => Map::from_iter([
            ("text".into(), json!("Sample AI response")),
            ("model".into(), json!("preview")),
            (
                "usage".into(),
                json!({"input_tokens": 0, "output_tokens": 0, "total_tokens": 0}),
            ),
        ]),
        Some(ExecutionDefinition::Email) => Map::from_iter([("sent".into(), json!(true))]),
        Some(ExecutionDefinition::Http { .. })
            if job.definition.builtin
                && job.definition.version == 1
                && job.definition.node_type == "microsoft_365_send_email" =>
        {
            Map::from_iter([("accepted_status".into(), json!(202))])
        }
        Some(ExecutionDefinition::Http { .. })
            if job.definition.builtin
                && job.definition.version == 1
                && job.definition.node_type == "discord_send_message" =>
        {
            Map::from_iter([
                ("message_id".into(), json!("preview-message")),
                ("channel_id".into(), json!("preview-channel")),
            ])
        }
        Some(ExecutionDefinition::Http { .. } | ExecutionDefinition::AiStructured) => {
            return Some(NodeResult::Failed("PREVIEW_STEP_UNSUPPORTED"));
        }
        _ => return None,
    };
    Some(NodeResult::Completed {
        outputs,
        ports: job
            .definition
            .outputs
            .iter()
            .map(|port| port.id.clone())
            .collect(),
    })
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
    pub(crate) tasks: crate::modules::task::application::task_service::TaskServiceDependencies,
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

    #[test]
    fn basic_test_supplies_ai_text_without_a_connection() {
        let (workflow, definitions) = invoice();
        let snapshot = invoice_snapshot(workflow, definitions);
        let now = chrono::Utc::now();
        let mut execution = Execution::new(
            &snapshot,
            snapshot.summary.published_by,
            "preview".into(),
            Map::new(),
            now,
        );
        execution.preview = true;
        let mut definition = snapshot.node_definitions[0].clone();
        definition.execution = Some(ExecutionDefinition::AiText);
        let job = ExecutionJob {
            execution,
            index: 0,
            definition,
            settings: Map::new(),
            variables: Map::new(),
            credential: None,
            delegated_credential: false,
            lease_id: String::new(),
            lease_until: now,
        };
        let Some(NodeResult::Completed { outputs, .. }) = preview_external_step(&job) else {
            panic!("Basic test must supply sample output");
        };
        assert_eq!(outputs["text"], "Sample AI response");
        assert_eq!(outputs["usage"]["total_tokens"], 0);
    }

    #[test]
    fn delegated_ai_test_requires_the_published_nodes_explicit_connection_and_model() {
        use crate::modules::execution::domain::draft_delivery::verify_delegated_delivery;
        use crate::modules::workspace::domain::TestDeliveryTargets;
        use crate::shared::types::id::AiConnectionId;

        let (mut workflow, mut definitions) = invoice();
        let raw: Value = serde_json::from_str(include_str!(
            "../../../../resources/node-types/ai_generate_text.v1.json"
        ))
        .unwrap();
        let mut definition = raw["definition"].as_object().unwrap().clone();
        definition.extend(
            json!({
                "node_type": raw["node_type"], "version": raw["version"],
                "status": "published", "revision": 1, "builtin": true
            })
            .as_object()
            .unwrap()
            .clone(),
        );
        definitions.push(serde_json::from_value(Value::Object(definition)).unwrap());
        let index = workflow.nodes.len() - 1;
        let node = &mut workflow.nodes[index];
        node.node_type = "ai_generate_text".into();
        node.node_type_version = 1;
        node.setting
            .insert("connection".into(), json!(AiConnectionId::new()));
        node.setting.insert("model".into(), json!("approved-model"));
        let published = invoice_snapshot(workflow, definitions);
        let targets = TestDeliveryTargets::default();
        let mut draft = published.clone();
        draft.nodes[index]
            .setting
            .insert("instruction".into(), json!("Changed prompt"));
        assert!(verify_delegated_delivery(&draft, &published, &targets).is_ok());
        draft.nodes[index]
            .setting
            .insert("model".into(), json!("other-model"));
        assert!(verify_delegated_delivery(&draft, &published, &targets).is_err());
        draft.nodes[index]
            .setting
            .insert("model".into(), json!("approved-model"));
        draft.nodes[index]
            .setting
            .insert("connection".into(), json!(AiConnectionId::new()));
        assert!(verify_delegated_delivery(&draft, &published, &targets).is_err());
        draft.nodes[index].setting.remove("connection");
        assert!(verify_delegated_delivery(&draft, &published, &targets).is_err());
    }

    #[test]
    fn delegated_discord_test_requires_an_approved_channel_and_the_published_binding() {
        use crate::modules::execution::domain::draft_delivery::verify_delegated_delivery;
        use crate::modules::workspace::domain::TestDeliveryTargets;
        let (mut workflow, mut definitions) = invoice();
        let raw: Value = serde_json::from_str(include_str!(
            "../../../../resources/node-types/discord_send_message.v1.json"
        ))
        .unwrap();
        let mut definition = raw["definition"].as_object().unwrap().clone();
        definition.extend(
            json!({
                "node_type": raw["node_type"], "version": raw["version"],
                "status": "published", "revision": 1, "builtin": true
            })
            .as_object()
            .unwrap()
            .clone(),
        );
        let definition: NodeType = serde_json::from_value(Value::Object(definition)).unwrap();
        let Some(ExecutionDefinition::Http {
            credential_field: Some(field),
            ..
        }) = &definition.execution
        else {
            panic!("Discord must declare its credential field");
        };
        let field = field.clone();
        definitions.push(definition);
        let index = workflow.nodes.len() - 1;
        let node = &mut workflow.nodes[index];
        node.node_type = "discord_send_message".into();
        node.node_type_version = 1;
        node.setting
            .insert(field.clone(), json!("original-credential"));
        node.setting.insert("channel_id".into(), json!("1234"));
        let published = invoice_snapshot(workflow, definitions);
        let approved = TestDeliveryTargets {
            email: None,
            discord_channel: Some("1234".into()),
        };
        let mut draft = published.clone();
        assert!(verify_delegated_delivery(&draft, &published, &approved).is_ok());
        draft.nodes[index]
            .setting
            .insert("channel_id".into(), json!("5678"));
        assert!(verify_delegated_delivery(&draft, &published, &approved).is_err());
        draft.nodes[index]
            .setting
            .insert("channel_id".into(), json!("1234"));
        draft.nodes[index]
            .setting
            .insert(field, json!("other-credential"));
        assert!(verify_delegated_delivery(&draft, &published, &approved).is_err());
    }

    #[test]
    fn draft_email_overrides_dynamic_recipients_and_requires_confirmation_for_live_delivery() {
        use crate::modules::execution::domain::draft_delivery::DraftDelivery;
        let (mut workflow, mut definitions) = invoice();
        let raw: Value = serde_json::from_str(include_str!(
            "../../../../resources/node-types/email_send.v1.json"
        ))
        .unwrap();
        let mut definition = raw["definition"].as_object().unwrap().clone();
        definition.extend(
            json!({
                "node_type": raw["node_type"], "version": raw["version"],
                "status": "published", "revision": 1, "builtin": true
            })
            .as_object()
            .unwrap()
            .clone(),
        );
        definitions.push(serde_json::from_value(Value::Object(definition)).unwrap());
        let index = workflow.nodes.len() - 1;
        workflow.nodes[index].node_type = "email_send".into();
        workflow.nodes[index].node_type_version = 1;
        workflow.nodes[index]
            .setting
            .insert("to".into(), json!("customer@example.com"));
        let mut snapshot = invoice_snapshot(workflow, definitions);
        assert!(
            DraftDelivery::Workflow { confirmed: false }
                .apply(&mut snapshot)
                .is_err()
        );
        DraftDelivery::Workflow { confirmed: true }
            .apply(&mut snapshot)
            .unwrap();
        snapshot.nodes[index].bindings.insert(
            "to".into(),
            DataBinding::Input {
                field: "customer_email".into(),
                pointer: String::new(),
            },
        );
        assert!(
            DraftDelivery::Workflow { confirmed: true }
                .apply(&mut snapshot)
                .is_err()
        );
        DraftDelivery::Test {
            email: Some("qa@example.com".into()),
            discord_channel: None,
            confirmed: true,
        }
        .apply(&mut snapshot)
        .unwrap();
        assert_eq!(snapshot.nodes[index].setting["to"], "qa@example.com");
        assert!(!snapshot.nodes[index].bindings.contains_key("to"));
    }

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


    #[test]
    fn approval_resolves_the_same_execution_once_on_the_selected_port() {
        use crate::modules::execution::domain::execution::ExecutionStatus;
        use crate::shared::types::id::{NodeId, TaskId, UserId, WorkspaceId};

        let definitions = crate::modules::node_catalog::infrastructure::node_type_installation::load(
            &std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/node-types"),
        ).unwrap();
        let definition = definitions.iter().find(|node| node.node_type == "wait_for_approval").unwrap();
        let owner = UserId::new();
        let workflow = Workflow::new(WorkspaceId::new(), owner, "Approvals".into(), None);
        let snapshot = invoice_snapshot(workflow, Vec::new());
        for decision in ["approved", "rejected", "timed_out"] {
            let now = chrono::Utc::now();
            let mut execution = Execution::new(&snapshot, owner, "approval-test".into(), Map::new(), now);
            let id = execution.id;
            execution.nodes.push(crate::modules::execution::domain::execution::NodeRun {
                node_id: NodeId::new(), status: NodeStatus::Running, started_at: Some(now),
                finished_at: None, outputs: Map::new(), selected_ports: Vec::new(),
                error_code: None, reused_from: None, lease_id: Some("lease".into()),
                lease_until: Some(now + chrono::Duration::seconds(10)),
            });
            let task_id = TaskId::new();
            execution.park_for_task(0, task_id, false);
            assert!(execution.status == ExecutionStatus::WaitingForApproval);
            assert!(execution.lease_until.is_none());
            assert!(!execution.resolve_approval(TaskId::new(), decision, now));
            assert!(execution.resolve_approval(task_id, decision, now));
            assert_eq!(execution.id, id);
            assert!(execution.status == ExecutionStatus::Queued);
            assert_eq!(execution.nodes[0].selected_ports, vec![decision]);
            assert!(valid_outputs(definition, &execution.nodes[0].outputs));
            assert!(!execution.resolve_approval(task_id, "rejected", now));
        }
    }

    #[test]
    fn task_form_submission_and_timeout_resume_the_original_execution() {
        use crate::modules::execution::domain::execution::{ExecutionStatus, NodeRun};
        use crate::modules::workflow::domain::input_contract::{InputContract, validate_input, valid_task_form};
        use crate::shared::types::id::{NodeId, TaskId, UserId, WorkspaceId};

        let directory = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/node-types");
        let definitions = crate::modules::node_catalog::infrastructure::node_type_installation::load(&directory).unwrap();
        let definition = definitions.iter().find(|node| node.node_type == "wait_for_input").unwrap();
        let fields: InputContract = serde_json::from_value(json!({
            "paid_on": {"label": "Payment date", "kind": "date", "required": true},
            "reference": {"label": "Reference", "kind": "string", "required": true, "choices": ["confirmed"]},
            "amount": {"label": "Amount", "kind": "number", "required": true}
        })).unwrap();
        assert!(valid_task_form(&fields));
        assert!(validate_input(&fields, &Map::new()).is_err());
        let map = |value: Value| value.as_object().unwrap().clone();
        let submitted = map(json!({"paid_on": "2026-12-03", "reference": "confirmed", "amount": 12.75}));
        assert!(validate_input(&fields, &submitted).is_ok());
        let mut invalid = submitted.clone();
        invalid.insert("paid_on".into(), json!("2026-02-30"));
        assert!(validate_input(&fields, &invalid).is_err());
        invalid = submitted.clone();
        invalid.insert("amount".into(), json!("12.75"));
        assert!(validate_input(&fields, &invalid).is_err());

        let actor = UserId::new();
        let snapshot = invoice_snapshot(Workflow::new(WorkspaceId::new(), actor, "Input request".into(), None), vec![]);
        for (port, values) in [("submitted", Some(submitted)), ("timed_out", None)] {
            let now = chrono::Utc::now();
            let mut execution = Execution::new(&snapshot, actor, "input-test".into(), Map::new(), now);
            let id = execution.id;
            execution.nodes.push(NodeRun {
                node_id: NodeId::new(), status: NodeStatus::Running, started_at: Some(now),
                finished_at: None, outputs: Map::new(), selected_ports: Vec::new(), error_code: None,
                reused_from: None, lease_id: None, lease_until: None,
            });
            let task = TaskId::new();
            execution.park_for_task(0, task, true);
            assert!(execution.status == ExecutionStatus::WaitingForInput);
            assert!(!execution.resolve_approval(task, "approved", now));
            assert!(execution.resolve_task_input(task, values.clone(), now));
            assert_eq!(execution.id, id);
            assert!(execution.status == ExecutionStatus::Queued);
            let node = &execution.nodes[0];
            assert_eq!(node.selected_ports, vec![port]);
            assert!(valid_outputs(definition, &node.outputs));
            assert_eq!(node.outputs.get("data"), Some(&values.map(Value::Object).unwrap_or(Value::Null)));
            assert!(!execution.resolve_task_input(task, None, now));
        }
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
                    delegated_credential: false,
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
