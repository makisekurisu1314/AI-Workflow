use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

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

#[derive(Debug, Clone, Serialize, Deserialize)]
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

#[derive(Debug, Clone, Serialize, Deserialize)]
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

pub fn validate_bindings(
    workflow: &Workflow,
    types: &[NodeType],
    complete: bool,
) -> Vec<NodeIssue> {
    let mut issues = Vec::new();
    for node in &workflow.nodes {
        let Some(definition) = types.iter().find(|item| {
            item.node_type == node.node_type && item.version == node.node_type_version
        }) else {
            continue;
        };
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
