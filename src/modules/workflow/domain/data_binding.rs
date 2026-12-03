use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::input_contract::InputKind;
use crate::modules::{
    node_catalog::domain::node_type::{
        ExecutionDefinition, NodeIssue, NodeType, SettingKind, identifier,
    },
    workflow::domain::{Node, Workflow},
};
use crate::shared::types::id::NodeId;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DataOutput {
    pub key: String,
    pub label: String,
    pub description: String,
    pub kind: SettingKind,
    pub nullable: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "source", rename_all = "snake_case", deny_unknown_fields)]
pub enum DataBinding {
    NodeOutput {
        node_id: NodeId,
        field: String,
        #[serde(default)]
        pointer: String,
    },
    Input {
        field: String,
        #[serde(default)]
        pointer: String,
    },
    Template {
        parts: Vec<TemplatePart>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "source", rename_all = "snake_case", deny_unknown_fields)]
pub enum TemplatePart {
    Literal {
        value: String,
    },
    NodeOutput {
        node_id: NodeId,
        field: String,
        #[serde(default)]
        pointer: String,
    },
    Input {
        field: String,
        #[serde(default)]
        pointer: String,
    },
}

impl DataBinding {
    pub fn references(&self) -> Vec<(Option<NodeId>, &str, &str)> {
        match self {
            Self::NodeOutput {
                node_id,
                field,
                pointer,
            } => vec![(Some(*node_id), field, pointer)],
            Self::Input { field, pointer } => vec![(None, field, pointer)],
            Self::Template { parts } => parts
                .iter()
                .filter_map(|part| match part {
                    TemplatePart::Literal { .. } => None,
                    TemplatePart::Input { field, pointer } => {
                        Some((None, field.as_str(), pointer.as_str()))
                    }
                    TemplatePart::NodeOutput {
                        node_id,
                        field,
                        pointer,
                    } => Some((Some(*node_id), field.as_str(), pointer.as_str())),
                })
                .collect(),
        }
    }
}

pub(crate) fn remove_node_output_bindings(nodes: &mut [Node], removed: &HashSet<NodeId>) {
    if removed.is_empty() {
        return;
    }
    for node in nodes {
        node.bindings.retain(|_, binding| match binding {
            DataBinding::NodeOutput { node_id, .. } => !removed.contains(node_id),
            DataBinding::Template { parts } => {
                let previous_count = parts.len();
                parts.retain(|part| {
                    !matches!(part, TemplatePart::NodeOutput { node_id, .. } if removed.contains(node_id))
                });
                previous_count == parts.len() || !parts.is_empty()
            }
            DataBinding::Input { .. } => true,
        });
    }
}

fn valid_pointer(pointer: &str) -> bool {
    if pointer.len() > 512
        || (!pointer.is_empty() && !pointer.starts_with('/'))
        || pointer.contains('\0')
    {
        return false;
    }
    let mut chars = pointer.chars();
    while let Some(character) = chars.next() {
        if character == '~' && !matches!(chars.next(), Some('0' | '1')) {
            return false;
        }
    }
    pointer.split('/').count() <= 33
}

pub fn validate_outputs(outputs: &[DataOutput]) -> Result<(), &'static str> {
    if outputs.len() > 64 {
        return Err("Node output capacity exceeded");
    }
    let mut names = HashSet::new();
    for output in outputs {
        if !identifier(&output.key)
            || !names.insert(&output.key)
            || output.label.trim().is_empty()
            || output.label.chars().count() > 100
            || output.description.chars().count() > 1000
        {
            return Err("Invalid or duplicate data output");
        }
    }
    Ok(())
}

pub(crate) fn binding_allowed(definition: &NodeType, key: &str) -> bool {
    let credential = matches!(&definition.execution, Some(ExecutionDefinition::Http { credential_field: Some(field), .. }) if field == key);
    !credential
        && !(matches!(definition.execution, Some(ExecutionDefinition::CreateTask | ExecutionDefinition::WaitForApproval | ExecutionDefinition::WaitForInput)) && key == "assignee")
        && !(matches!(definition.execution, Some(ExecutionDefinition::WaitForInput)) && key == "form_fields")
        && !(matches!(
            definition.execution,
            Some(ExecutionDefinition::AiText | ExecutionDefinition::AiStructured)
        ) && matches!(key, "connection" | "model" | "schema"))
}

fn upstream(workflow: &Workflow, source: NodeId, target: NodeId) -> bool {
    let mut seen = HashSet::new();
    let mut pending = vec![target];
    while let Some(id) = pending.pop() {
        if !seen.insert(id) {
            continue;
        }
        for edge in workflow
            .edges
            .iter()
            .filter(|edge| edge.target_node_id == id)
        {
            if edge.source_node_id == source {
                return true;
            }
            pending.push(edge.source_node_id);
        }
    }
    false
}

fn reachable(
    workflow: &Workflow,
    root: NodeId,
    target: NodeId,
    allow: impl Fn(&super::Edge) -> bool,
) -> bool {
    let mut pending = vec![root];
    let mut seen = HashSet::new();
    while let Some(node) = pending.pop() {
        if node == target {
            return true;
        }
        if seen.insert(node) {
            pending.extend(
                workflow
                    .edges
                    .iter()
                    .filter(|edge| edge.source_node_id == node && allow(edge))
                    .map(|edge| edge.target_node_id),
            );
        }
    }
    false
}

fn can_be_skipped(workflow: &Workflow, source: NodeId, target: NodeId) -> bool {
    workflow
        .nodes
        .iter()
        .filter(|root| {
            root.id != source
                && !workflow
                    .edges
                    .iter()
                    .any(|edge| edge.target_node_id == root.id)
        })
        .any(|root| {
            reachable(workflow, root.id, target, |edge| {
                edge.target_node_id != source
            }) && !reachable(workflow, root.id, source, |edge| {
                !workflow
                    .nodes
                    .iter()
                    .any(|node| node.id == edge.source_node_id && node.node_type == "condition")
            })
        })
}

pub fn validate_bindings(
    workflow: &Workflow,
    types: &[NodeType],
    complete: bool,
) -> Vec<NodeIssue> {
    let mut issues = Vec::new();
    let mut skip_checks = HashMap::new();
    for node in &workflow.nodes {
        let Some(definition) = types.iter().find(|item| {
            item.node_type == node.node_type && item.version == node.node_type_version
        }) else {
            continue;
        };
        if matches!(definition.execution, Some(ExecutionDefinition::WaitForInput))
            && (complete || node.setting.contains_key("form_fields"))
            && !node.setting.get("form_fields").cloned()
                .and_then(|value| serde_json::from_value(value).ok())
                .is_some_and(|contract| super::input_contract::valid_task_form(&contract))
        {
            issues.push(crate::modules::node_catalog::domain::node_type::NodeIssue {
                node_id: node.id.to_string(),
                field: "form_fields".into(),
                code: "INVALID_TASK_FORM",
                message: "Add at least one valid field to the task form",
            });
        }
        if complete && matches!(definition.execution, Some(ExecutionDefinition::Condition)) {
            let valid = node
                .setting
                .get("variable")
                .and_then(Value::as_str)
                .is_some_and(|name| {
                    workflow.inputs.get(name).map_or_else(
                        || workflow.variables.get(name).is_some_and(Value::is_string),
                        |field| {
                            field.kind == InputKind::String
                                && (field.required
                                    || field.default.is_some()
                                    || workflow.variables.get(name).is_some_and(Value::is_string))
                        },
                    )
                });
            if !valid {
                issues.push(NodeIssue {
                    node_id: node.id.to_string(),
                    field: "variable".into(),
                    code: "UNDECLARED_CONDITION_INPUT",
                    message: "Condition must name a required text input, a text input with a default, or a workflow text variable",
                });
            }
        }
        if complete
            && matches!(
                definition.execution,
                Some(ExecutionDefinition::Trigger {
                    trigger: crate::modules::node_catalog::domain::node_type::TriggerKind::Schedule
                })
            )
            && workflow
                .inputs
                .values()
                .any(|field| field.required && field.default.is_none())
        {
            issues.push(NodeIssue {
                node_id: node.id.to_string(),
                field: "inputs".into(),
                code: "SCHEDULE_INPUT_NEEDS_DEFAULT",
                message: "Scheduled runs need a default for each required workflow input",
            });
        }
        for (key, binding) in &node.bindings {
            let mut issue = |code, message| {
                issues.push(NodeIssue {
                    node_id: node.id.to_string(),
                    field: format!("bindings.{key}"),
                    code,
                    message,
                })
            };
            let Some(input) = definition.fields.iter().find(|field| &field.key == key) else {
                issue(
                    "UNKNOWN_BINDING",
                    "Binding target is not a declared setting field",
                );
                continue;
            };
            if node.setting.contains_key(key) {
                issue(
                    "BINDING_CONFLICT",
                    "A field cannot have both a setting value and a binding",
                );
            }
            if !binding_allowed(definition, key) {
                issue(
                    "BINDING_NOT_ALLOWED",
                    "Credential references, AI model selection and output schemas must be literal settings",
                );
            }
            let template = matches!(binding, DataBinding::Template { .. });
            if let DataBinding::Template { parts } = binding {
                if parts.is_empty() || parts.len() > 64 || input.kind != SettingKind::String {
                    issue(
                        "INVALID_TEMPLATE",
                        "Templates require a string target and 1 to 64 parts",
                    );
                }
            }
            for (source_id, field, pointer) in binding.references() {
                if field.is_empty()
                    || field.len() > 100
                    || field.contains('\0')
                    || !valid_pointer(pointer)
                {
                    issue("INVALID_BINDING_SOURCE", "Invalid field or JSON pointer");
                    continue;
                }
                let Some(node_id) = source_id else {
                    if complete {
                        match workflow.inputs.get(field) {
                            None => issue(
                                "UNDECLARED_WORKFLOW_INPUT",
                                "Declare the referenced field in the workflow inputs",
                            ),
                            Some(source) => {
                                let structured =
                                    matches!(source.kind, InputKind::Object | InputKind::Array);
                                if (!pointer.is_empty() && !structured)
                                    || (pointer.is_empty()
                                        && (if template {
                                            structured
                                        } else {
                                            !source.kind.matches_setting(&input.kind)
                                        }))
                                {
                                    issue(
                                        "BINDING_TYPE_MISMATCH",
                                        "Workflow input type is incompatible with the reference or target field",
                                    );
                                }
                                if !source.required && source.default.is_none() {
                                    issue(
                                        "OPTIONAL_WORKFLOW_INPUT",
                                        "A referenced workflow input must be required or have a default",
                                    );
                                }
                            }
                        }
                    }
                    continue;
                };
                if node_id == node.id {
                    issue(
                        "INVALID_BINDING_SOURCE",
                        "A node cannot reference its own output",
                    );
                    continue;
                }
                let Some(source) = workflow.nodes.iter().find(|source| source.id == node_id) else {
                    issue(
                        "INVALID_BINDING_SOURCE",
                        "Source node must belong to this workflow",
                    );
                    continue;
                };
                let output = types
                    .iter()
                    .find(|item| {
                        item.node_type == source.node_type
                            && item.version == source.node_type_version
                    })
                    .and_then(|item| item.data_outputs.iter().find(|output| output.key == field));
                let Some(output) = output else {
                    issue(
                        "UNKNOWN_OUTPUT",
                        "Source output is not declared by the pinned node version",
                    );
                    continue;
                };
                if source.node_type == "wait_for_input" && field == "data" {
                    if !pointer.is_empty() {
                        let source_field = source.setting.get("form_fields")
                            .and_then(|contract| contract.pointer(pointer))
                            .and_then(|value| serde_json::from_value::<super::input_contract::InputField>(value.clone()).ok());
                        match source_field {
                            None if complete => issue("UNKNOWN_OUTPUT", "Select a field declared on the source task form"),
                            Some(source_field) if if template {
                                matches!(source_field.kind, InputKind::Object | InputKind::Array)
                            } else {
                                !source_field.kind.matches_setting(&input.kind)
                            } => issue("BINDING_TYPE_MISMATCH", "The submitted field type is incompatible with this parameter"),
                            _ => {},
                        }
                    }
                    if complete && workflow.edges.iter().any(|edge| {
                        edge.source_node_id == node_id && edge.source_port == "timed_out"
                            && reachable(workflow, edge.target_node_id, node.id, |_| true)
                    }) {
                        issue("BRANCH_OUTPUT_UNAVAILABLE", "Submitted fields are unavailable on the Timed out branch");
                    }
                }
                let structured = matches!(output.kind, SettingKind::Object | SettingKind::Array);
                if (!pointer.is_empty() && !structured)
                    || (pointer.is_empty()
                        && if template {
                            structured || output.nullable
                        } else {
                            output.kind != input.kind || (output.nullable && !input.nullable)
                        })
                {
                    issue(
                        "BINDING_TYPE_MISMATCH",
                        "Output is incompatible with the reference or target field",
                    );
                }
                if complete && !upstream(workflow, node_id, node.id) {
                    issue(
                        "BINDING_NOT_UPSTREAM",
                        "Source node must be connected upstream of the target",
                    );
                } else if complete
                    && *skip_checks
                        .entry((node_id, node.id))
                        .or_insert_with(|| can_be_skipped(workflow, node_id, node.id))
                {
                    issue(
                        "BRANCH_OUTPUT_UNAVAILABLE",
                        "This parameter references an output from a node that may be skipped on a path to this node",
                    );
                }
            }
        }
    }
    issues
}

pub fn resolve_settings(
    node: &Node,
    definition: &NodeType,
    outputs: &HashMap<NodeId, Map<String, Value>>,
    input: &Map<String, Value>,
) -> Result<Map<String, Value>, &'static str> {
    if node.node_type != definition.node_type || node.node_type_version != definition.version {
        return Err("Node definition does not match the pinned version");
    }
    let mut settings = node.setting.clone();
    for (key, binding) in &node.bindings {
        if !binding_allowed(definition, key) {
            return Err("Binding is not allowed for this setting field");
        }
        if settings.contains_key(key) {
            return Err("A field cannot have both a setting value and a binding");
        }
        let lookup =
            |source: Option<NodeId>, field: &str, pointer: &str| -> Result<&Value, &'static str> {
                if !valid_pointer(pointer) || source == Some(node.id) {
                    return Err("Invalid data reference");
                }
                let value = match source {
                    Some(id) => outputs.get(&id).and_then(|output| output.get(field)),
                    None => input.get(field),
                }
                .ok_or("Referenced data is unavailable")?;
                value
                    .pointer(pointer)
                    .ok_or("Referenced path is unavailable")
            };
        let value = match binding {
            DataBinding::Input { field, pointer } => lookup(None, field, pointer)?.clone(),
            DataBinding::NodeOutput {
                node_id,
                field,
                pointer,
            } => lookup(Some(*node_id), field, pointer)?.clone(),
            DataBinding::Template { parts } => {
                if parts.is_empty() || parts.len() > 64 {
                    return Err("Invalid template size");
                }
                let mut text = String::new();
                for part in parts {
                    let value = match part {
                        TemplatePart::Literal { value } => value.clone(),
                        TemplatePart::Input { field, pointer } => {
                            scalar_text(lookup(None, field, pointer)?)?
                        }
                        TemplatePart::NodeOutput {
                            node_id,
                            field,
                            pointer,
                        } => scalar_text(lookup(Some(*node_id), field, pointer)?)?,
                    };
                    if text.len() + value.len() > 8192 {
                        return Err("Template exceeds size limit");
                    }
                    text.push_str(&value);
                }
                Value::String(text)
            }
        };
        settings.insert(key.clone(), value);
    }
    for (key, value) in definition.default_setting() {
        settings.entry(key).or_insert(value);
    }
    for key in settings.keys() {
        if !definition.fields.iter().any(|field| &field.key == key) {
            return Err("Unknown setting field");
        }
    }
    for field in &definition.fields {
        match settings.get(&field.key) {
            None if field.required => return Err("Required setting is missing"),
            Some(value) if !field.valid(value) => {
                return Err("Resolved setting does not satisfy field constraints");
            }
            _ => {}
        }
    }
    if serde_json::to_vec(&settings)
        .map_err(|_| "Invalid resolved settings")?
        .len()
        > crate::modules::workflow::domain::validator::MAX_SETTING_BYTES
    {
        return Err("Resolved settings exceed size limit");
    }
    Ok(settings)
}

fn scalar_text(value: &Value) -> Result<String, &'static str> {
    match value {
        Value::String(text) => Ok(text.clone()),
        Value::Bool(_) | Value::Number(_) => Ok(value.to_string()),
        _ => Err("Template references must resolve to non-null scalar values"),
    }
}
