use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SettingKind {
    String,
    Integer,
    Boolean,
    Object,
    Array,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NodeIcon {
    Ai,
    Condition,
    Discord,
    Email,
    Filter,
    Text,
    Github,
    GoogleSheets,
    Http,
    Hubspot,
    ManualTrigger,
    #[serde(rename = "microsoft_365")]
    Microsoft365,
    Ntfy,
    Schedule,
    Trello,
    Webhook,
    Zoho,
    Generic,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NodePresentation {
    pub icon: NodeIcon,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SettingField {
    pub key: String,
    pub label: String,
    pub description: String,
    pub kind: SettingKind,
    pub required: bool,
    pub nullable: bool,
    pub default: Option<Value>,
    pub min_length: Option<usize>,
    pub max_length: Option<usize>,
    pub minimum: Option<i64>,
    pub maximum: Option<i64>,
    pub choices: Vec<String>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub choice_labels: std::collections::BTreeMap<String, String>,
}

impl SettingField {
    pub fn valid(&self, value: &Value) -> bool {
        if value.is_null() {
            return self.nullable;
        }
        match self.kind {
            SettingKind::String => value.as_str().is_some_and(|text| {
                let length = text.chars().count();
                self.min_length.is_none_or(|min| length >= min)
                    && self.max_length.is_none_or(|max| length <= max)
                    && (self.choices.is_empty() || self.choices.iter().any(|choice| choice == text))
            }),
            SettingKind::Integer => value.as_f64().is_some_and(|number| {
                number.is_finite()
                    && number.fract() == 0.0
                    && self.minimum.is_none_or(|min| number >= min as f64)
                    && self.maximum.is_none_or(|max| number <= max as f64)
            }),
            SettingKind::Boolean => value.is_boolean(),
            SettingKind::Object => value.is_object(),
            SettingKind::Array => value.is_array(),
        }
    }

    fn schema(&self) -> Value {
        let kind = match self.kind {
            SettingKind::String => "string",
            SettingKind::Integer => "integer",
            SettingKind::Boolean => "boolean",
            SettingKind::Object => "object",
            SettingKind::Array => "array",
        };
        let mut value = json!({"title": self.label, "description": self.description, "type": kind});
        if self.nullable {
            value["type"] = json!([kind, "null"]);
        }
        for (key, limit) in [
            ("minLength", self.min_length),
            ("maxLength", self.max_length),
        ] {
            if let Some(limit) = limit {
                value[key] = json!(limit);
            }
        }
        for (key, limit) in [("minimum", self.minimum), ("maximum", self.maximum)] {
            if let Some(limit) = limit {
                value[key] = json!(limit);
            }
        }
        if let Some(default) = &self.default {
            value["default"] = default.clone();
        }
        if !self.choices.is_empty() {
            let mut choices = self
                .choices
                .iter()
                .map(|value| json!(value))
                .collect::<Vec<_>>();
            if self.nullable {
                choices.push(Value::Null);
            }
            value["enum"] = Value::Array(choices);
            if !self.choice_labels.is_empty() {
                let mut options = self.choices.iter().map(|choice| json!({"const":choice,"title":self.choice_labels.get(choice).unwrap_or(choice)})).collect::<Vec<_>>();
                if self.nullable {
                    options.push(json!({"const":null,"title":"Not set"}));
                }
                value["oneOf"] = Value::Array(options);
            }
        }
        value
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NodePort {
    pub id: String,
    pub label: String,
    pub max_connections: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DurationHint {
    pub min_ms: u64,
    pub default_ms: u64,
    pub max_ms: u64,
}

impl DurationHint {
    pub fn valid(&self) -> bool {
        self.min_ms <= self.default_ms && self.default_ms <= self.max_ms && self.max_ms <= 130000
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NodeType {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_hint: Option<DurationHint>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub presentation: Option<NodePresentation>,
    pub workspace_id: Option<crate::shared::types::id::WorkspaceId>,
    pub status: DefinitionStatus,
    pub revision: i64,
    pub placement: Placement,
    pub execution: Option<ExecutionDefinition>,
    pub node_type: String,
    pub version: u32,
    pub name: String,
    pub description: String,
    pub category: String,
    pub builtin: bool,
    pub fields: Vec<SettingField>,
    pub data_outputs: Vec<crate::modules::workflow::domain::data_binding::DataOutput>,
    pub inputs: Vec<NodePort>,
    pub outputs: Vec<NodePort>,
}

impl NodeType {
    pub fn executable(&self) -> bool {
        self.status == DefinitionStatus::Published && self.execution.is_some()
    }

    pub fn setting_schema(&self) -> Value {
        let properties = self
            .fields
            .iter()
            .map(|field| (field.key.clone(), field.schema()))
            .collect::<Map<_, _>>();
        let required = self
            .fields
            .iter()
            .filter(|field| field.required)
            .map(|field| field.key.clone())
            .collect::<Vec<_>>();
        json!({"$schema": "https://json-schema.org/draft/2020-12/schema", "type": "object", "additionalProperties": false, "properties": properties, "required": required})
    }

    pub fn output_schema(&self) -> Value {
        let properties = self
            .data_outputs
            .iter()
            .map(|output| {
                let kind = match output.kind {
                    SettingKind::String => "string",
                    SettingKind::Integer => "integer",
                    SettingKind::Boolean => "boolean",
                    SettingKind::Object => "object",
                    SettingKind::Array => "array",
                };
                let mut schema =
                    json!({"title": output.label, "description": output.description, "type": kind});
                if output.nullable {
                    schema["type"] = json!([kind, "null"]);
                }
                (output.key.clone(), schema)
            })
            .collect::<Map<_, _>>();
        let required = self
            .data_outputs
            .iter()
            .map(|output| output.key.clone())
            .collect::<Vec<_>>();
        json!({"$schema": "https://json-schema.org/draft/2020-12/schema", "type": "object", "additionalProperties": false, "properties": properties, "required": required})
    }

    pub fn default_setting(&self) -> Map<String, Value> {
        self.fields
            .iter()
            .filter_map(|field| {
                field
                    .default
                    .clone()
                    .map(|value| (field.key.clone(), value))
            })
            .collect()
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct NodeIssue {
    pub node_id: String,
    pub field: String,
    pub code: &'static str,
    pub message: &'static str,
}

pub fn apply_defaults(
    workflow: &mut crate::modules::workflow::domain::Workflow,
    types: &[NodeType],
) {
    for node in &mut workflow.nodes {
        if let Some(definition) = types
            .iter()
            .find(|item| item.node_type == node.node_type && item.version == node.node_type_version)
        {
            for (key, value) in definition.default_setting() {
                if !node.bindings.contains_key(&key) {
                    node.setting.entry(key).or_insert(value);
                }
            }
        }
    }
}

pub fn validate_nodes(
    workflow: &crate::modules::workflow::domain::Workflow,
    types: &[NodeType],
    complete: bool,
) -> Vec<NodeIssue> {
    let mut issues = Vec::new();
    for node in &workflow.nodes {
        let mut issue = |field: &str, code: &'static str, message: &'static str| {
            issues.push(NodeIssue {
                node_id: node.id.to_string(),
                field: field.to_owned(),
                code,
                message,
            })
        };
        let Some(definition) = types.iter().find(|item| {
            item.node_type == node.node_type && item.version == node.node_type_version
        }) else {
            issue(
                "node_type",
                "UNKNOWN_NODE_TYPE",
                "Node type and version are not registered",
            );
            continue;
        };
        if matches!(
            definition.execution,
            Some(ExecutionDefinition::Trigger { .. })
        ) {
            if !node.bindings.is_empty() {
                issue(
                    "bindings",
                    "TRIGGER_BINDING_INVALID",
                    "Trigger settings cannot depend on node outputs",
                );
            }
            if complete
                && matches!(
                    definition.execution,
                    Some(ExecutionDefinition::Trigger {
                        trigger: TriggerKind::Schedule
                    })
                )
            {
                if crate::modules::trigger::domain::next_schedule(&node.setting, chrono::Utc::now())
                    .is_err()
                {
                    issue(
                        "setting",
                        "INVALID_SCHEDULE",
                        "Use a valid five-field cron and IANA timezone",
                    );
                }
            }
        }
        if complete
            && matches!(
                definition.execution,
                Some(ExecutionDefinition::AiStructured)
            )
        {
            if node
                .setting
                .get("schema")
                .is_some_and(|schema| crate::shared::structured_schema::validate(schema).is_err())
            {
                issue(
                    "setting.schema",
                    "AI_INVALID_SCHEMA",
                    "Schema must use the supported strict object profile",
                );
            }
        }
        let incoming = workflow
            .edges
            .iter()
            .any(|edge| edge.target_node_id == node.id);
        let outgoing = workflow
            .edges
            .iter()
            .any(|edge| edge.source_node_id == node.id);
        if complete
            && !incoming
            && !crate::modules::workflow::domain::entry::is_trigger(node, types)
            && workflow
                .nodes
                .iter()
                .any(|item| crate::modules::workflow::domain::entry::is_trigger(item, types))
        {
            issue(
                "placement",
                "TRIGGER_REQUIRED",
                "Every root must be a trigger when trigger nodes are used",
            );
        }
        let invalid_position = match definition.placement {
            Placement::StartOnly => incoming || (complete && !outgoing),
            Placement::EndOnly => outgoing || (complete && !incoming),
            Placement::MiddleOnly => complete && (!incoming || !outgoing),
            Placement::Anywhere => false,
        };
        if invalid_position {
            issue(
                "placement",
                "INVALID_PLACEMENT",
                "Node connections do not satisfy its placement rule",
            );
        }
        for key in node.setting.keys() {
            if !definition.fields.iter().any(|field| &field.key == key) {
                issue(
                    &format!("setting.{key}"),
                    "UNKNOWN_SETTING",
                    "Setting is not defined for this node type",
                );
            }
        }
        for field in &definition.fields {
            match node.setting.get(&field.key) {
                None if complete && field.required && !node.bindings.contains_key(&field.key) => {
                    issue(
                        &format!("setting.{}", field.key),
                        "REQUIRED_SETTING",
                        "Required setting is missing",
                    )
                }
                Some(value) if complete && !field.valid(value) => issue(
                    &format!("setting.{}", field.key),
                    "INVALID_SETTING",
                    "Setting does not match its type, nullability or constraints",
                ),
                _ => {}
            }
        }
        for (ports, outgoing) in [(&definition.inputs, false), (&definition.outputs, true)] {
            let edges = workflow
                .edges
                .iter()
                .filter(|edge| {
                    if outgoing {
                        edge.source_node_id == node.id
                    } else {
                        edge.target_node_id == node.id
                    }
                })
                .collect::<Vec<_>>();
            for edge in &edges {
                let port = if outgoing {
                    &edge.source_port
                } else {
                    &edge.target_port
                };
                if !ports.iter().any(|item| &item.id == port) {
                    issue(
                        if outgoing { "outputs" } else { "inputs" },
                        "INVALID_PORT",
                        "Edge references an unavailable node port",
                    );
                }
            }
            for port in ports {
                let count = edges
                    .iter()
                    .filter(|edge| {
                        if outgoing {
                            edge.source_port == port.id
                        } else {
                            edge.target_port == port.id
                        }
                    })
                    .count();
                if port.max_connections.is_some_and(|max| count > max) {
                    issue(
                        &port.id,
                        "PORT_CAPACITY",
                        "Node port connection limit exceeded",
                    );
                }
            }
        }
    }
    issues.extend(
        crate::modules::workflow::domain::data_binding::validate_bindings(
            workflow, types, complete,
        ),
    );
    issues
}

#[cfg(test)]
mod draft_settings_tests {
    use super::*;
    use crate::modules::workflow::domain::{Node, Position, Workflow};
    use crate::shared::types::id::{NodeId, UserId, WorkspaceId};

    #[test]
    fn incomplete_configuration_is_saved_as_draft_but_rejected_for_publication() {
        let mut workflow = Workflow::new(WorkspaceId::new(), UserId::new(), "Draft".into(), None);
        let mut definition: NodeType = serde_json::from_value(json!({
            "workspace_id": null, "status": "published", "revision": 1,
            "placement": "anywhere", "execution": null,
            "node_type": "draft_test", "version": 1, "name": "Test",
            "description": "", "category": "test", "builtin": true,
            "fields": [{"key": "message", "label": "Message", "description": "",
                "kind": "string", "required": true, "nullable": false,
                "default": null, "min_length": 5, "max_length": null,
                "minimum": null, "maximum": null, "choices": []}],
            "data_outputs": [], "inputs": [], "outputs": []
        }))
        .unwrap();
        workflow.nodes.push(Node {
            id: NodeId::new(),
            node_type: definition.node_type.clone(),
            node_type_version: 1,
            name: "Test".into(),
            position: Position { x: 0.0, y: 0.0 },
            setting: Map::new(),
            bindings: Default::default(),
        });
        assert!(validate_nodes(&workflow, &[definition.clone()], false).is_empty());
        assert!(
            validate_nodes(&workflow, &[definition.clone()], true)
                .iter()
                .any(|i| i.code == "REQUIRED_SETTING")
        );
        workflow.nodes[0]
            .setting
            .insert("message".into(), json!("hi"));
        assert!(validate_nodes(&workflow, &[definition.clone()], false).is_empty());
        assert!(
            validate_nodes(&workflow, &[definition.clone()], true)
                .iter()
                .any(|i| i.code == "INVALID_SETTING")
        );
        workflow.nodes[0]
            .setting
            .insert("message".into(), json!("hello"));
        assert!(validate_nodes(&workflow, &[definition.clone()], true).is_empty());

        definition.execution = Some(ExecutionDefinition::AiStructured);
        let mut schema = definition.fields[0].clone();
        schema.key = "schema".into();
        schema.kind = SettingKind::Object;
        definition.fields.push(schema);
        workflow.nodes[0].setting.insert("schema".into(), json!({}));
        assert!(validate_nodes(&workflow, &[definition.clone()], false).is_empty());
        assert!(
            validate_nodes(&workflow, &[definition], true)
                .iter()
                .any(|i| i.code == "AI_INVALID_SCHEMA")
        );
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Placement {
    StartOnly,
    EndOnly,
    MiddleOnly,
    Anywhere,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DefinitionStatus {
    Draft,
    Published,
    Disabled,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "source", rename_all = "snake_case", deny_unknown_fields)]
pub enum ValueBinding {
    Setting { field: String },
    Literal { value: Value },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum HttpMethod {
    GET,
    POST,
    PUT,
    PATCH,
    DELETE,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ExecutionDefinition {
    Trigger {
        trigger: TriggerKind,
    },
    Email,
    Http {
        method: HttpMethod,
        url: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        url_field: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        method_field: Option<String>,
        path: Vec<ValueBinding>,
        query: std::collections::BTreeMap<String, ValueBinding>,
        headers: std::collections::BTreeMap<String, ValueBinding>,
        body: Option<crate::modules::node_catalog::domain::http::JsonTemplate>,
        credential_injection:
            Option<crate::modules::node_catalog::domain::http::CredentialInjection>,
        response: std::collections::BTreeMap<
            String,
            crate::modules::node_catalog::domain::http::ResponseBinding,
        >,
        success_statuses: Vec<u16>,
        max_response_bytes: usize,
        credential_field: Option<String>,
        timeout_seconds: u32,
        max_retries: u8,
    },
    Condition,
    FilterList,
    FormatText,
    CreateTask,
    WaitForApproval,
    WaitForInput,
    AiText,
    AiStructured,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TriggerKind {
    Manual,
    Schedule,
    Webhook,
}

pub fn identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value.as_bytes()[0].is_ascii_lowercase()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
}

impl NodeType {
    pub fn validate_definition(&self, publishing: bool) -> Result<(), &'static str> {
        if self
            .duration_hint
            .as_ref()
            .is_some_and(|hint| !hint.valid())
        {
            return Err("Duration hint must satisfy 0 <= min_ms <= default_ms <= max_ms <= 130000");
        }
        if !identifier(&self.node_type)
            || self.version == 0
            || self.name.trim().is_empty()
            || self.name.chars().count() > 100
            || self.description.chars().count() > 1000
            || !identifier(&self.category)
        {
            return Err("Invalid node definition identity or display fields");
        }
        if self.fields.len() > 64 || self.inputs.len() > 16 || self.outputs.len() > 16 {
            return Err("Node definition capacity exceeded");
        }
        crate::modules::workflow::domain::data_binding::validate_outputs(&self.data_outputs)?;
        let mut names = std::collections::HashSet::new();
        for field in &self.fields {
            if !identifier(&field.key)
                || !names.insert(&field.key)
                || field.label.trim().is_empty()
                || field.label.chars().count() > 100
                || field.description.chars().count() > 1000
                || field.choices.len() > 64
            {
                return Err("Invalid or duplicate setting field");
            }
            if field.min_length.is_some_and(|value| value > 8192)
                || field.max_length.is_some_and(|value| value > 8192)
                || matches!((field.min_length, field.max_length), (Some(min), Some(max)) if min > max)
                || matches!((field.minimum, field.maximum), (Some(min), Some(max)) if min > max)
            {
                return Err("Invalid field constraints");
            }
            if field
                .minimum
                .is_some_and(|value| value.unsigned_abs() > 9007199254740991)
                || field
                    .maximum
                    .is_some_and(|value| value.unsigned_abs() > 9007199254740991)
            {
                return Err("Integer bounds exceed exact JSON number range");
            }
            match field.kind {
                SettingKind::String if field.minimum.is_some() || field.maximum.is_some() => {
                    return Err("String fields cannot use numeric bounds");
                }
                SettingKind::Integer
                    if field.min_length.is_some()
                        || field.max_length.is_some()
                        || !field.choices.is_empty() =>
                {
                    return Err("Integer fields cannot use string constraints");
                }
                SettingKind::Boolean | SettingKind::Object | SettingKind::Array
                    if field.min_length.is_some()
                        || field.max_length.is_some()
                        || field.minimum.is_some()
                        || field.maximum.is_some()
                        || !field.choices.is_empty() =>
                {
                    return Err("Boolean fields cannot use string or numeric constraints");
                }
                _ => {}
            }
            if field.choice_labels.iter().any(|(value, label)| {
                !field.choices.contains(value)
                    || label.trim().is_empty()
                    || label.chars().count() > 100
            }) {
                return Err(
                    "Choice labels must refer to declared choices and contain 1 to 100 characters",
                );
            }
            let mut choices = std::collections::HashSet::new();
            for choice in &field.choices {
                if !choices.insert(choice) || !field.valid(&json!(choice)) || choice.len() > 8192 {
                    return Err("Invalid field choices");
                }
            }
            if field
                .default
                .as_ref()
                .is_some_and(|value| !field.valid(value))
            {
                return Err("Default does not satisfy field constraints");
            }
        }
        if serde_json::to_vec(&self.default_setting())
            .map_err(|_| "Invalid defaults")?
            .len()
            > crate::modules::workflow::domain::validator::MAX_SETTING_BYTES
        {
            return Err("Combined defaults exceed node setting limit");
        }
        for ports in [&self.inputs, &self.outputs] {
            let mut ids = std::collections::HashSet::new();
            for port in ports {
                if !identifier(&port.id)
                    || !ids.insert(&port.id)
                    || port.label.trim().is_empty()
                    || port.label.chars().count() > 100
                    || port
                        .max_connections
                        .is_some_and(|max| max == 0 || max > 1000)
                {
                    return Err("Invalid or duplicate node port");
                }
            }
        }
        match self.placement {
            Placement::StartOnly if !self.inputs.is_empty() || self.outputs.is_empty() => {
                return Err("Start-only nodes require outputs and cannot declare inputs");
            }
            Placement::EndOnly if !self.outputs.is_empty() || self.inputs.is_empty() => {
                return Err("End-only nodes require inputs and cannot declare outputs");
            }
            Placement::MiddleOnly if self.inputs.is_empty() || self.outputs.is_empty() => {
                return Err("Middle-only nodes require both inputs and outputs");
            }
            _ => {}
        }
        match &self.execution {
            None if publishing => {
                return Err("Execution definition is required before publication");
            }
            Some(execution @ ExecutionDefinition::Http { .. }) => {
                crate::modules::node_catalog::domain::http::validate(self, execution)?;
            }
            Some(ExecutionDefinition::Email) => {
                let required = ["to", "subject", "body"];
                if required.iter().any(|key| {
                    !self.fields.iter().any(|field| {
                        field.key == *key
                            && field.kind == SettingKind::String
                            && field.required
                            && !field.nullable
                    })
                }) || self.fields.len() != required.len()
                    || self.data_outputs.len() != 1
                    || !self.data_outputs.iter().any(|output| {
                        output.key == "sent"
                            && output.kind == SettingKind::Boolean
                            && !output.nullable
                    })
                {
                    return Err("Email execution settings or outputs do not match the executor");
                }
            }
            Some(ExecutionDefinition::AiText | ExecutionDefinition::AiStructured) => {
                crate::modules::node_catalog::domain::ai::validate(self)?;
            }
            Some(_) if !self.builtin => {
                return Err(
                    "Custom definitions support HTTP, AI text and AI structured execution kinds",
                );
            }
            Some(ExecutionDefinition::Trigger { trigger }) => {
                if self.placement != Placement::StartOnly || !self.data_outputs.is_empty() {
                    return Err("Triggers must be start-only and have no data outputs");
                }
                let expected: &[&str] = if *trigger == TriggerKind::Schedule {
                    &["cron", "timezone"]
                } else {
                    &[]
                };
                if self.fields.len() != expected.len()
                    || expected.iter().any(|key| {
                        !self.fields.iter().any(|field| {
                            field.key == *key
                                && field.kind == SettingKind::String
                                && field.required
                                && !field.nullable
                        })
                    })
                {
                    return Err("Trigger settings do not match its kind");
                }
            }
            Some(ExecutionDefinition::Condition) => {
                self.validate_builtin_execution()?;
            }
            Some(ExecutionDefinition::FilterList) => {
                let fields_match = self.fields.len() == 4
                    && [
                        ("items", SettingKind::Array),
                        ("column_index", SettingKind::Integer),
                        ("operator", SettingKind::String),
                        ("value", SettingKind::String),
                    ]
                    .iter()
                    .all(|(key, kind)| {
                        self.fields.iter().any(|field| {
                            field.key == *key
                                && field.kind == *kind
                                && field.required
                                && !field.nullable
                        })
                    })
                    && self.fields.iter().any(|field| {
                        field.key == "operator"
                            && field.choices.len() == 2
                            && field
                                .choices
                                .iter()
                                .all(|choice| matches!(choice.as_str(), "equals" | "contains"))
                    })
                    && self.fields.iter().any(|field| {
                        field.key == "column_index"
                            && field.minimum == Some(0)
                            && field.maximum == Some(255)
                    });
                let outputs_match = self.data_outputs.len() == 2
                    && self.data_outputs.iter().any(|output| {
                        output.key == "rows"
                            && output.kind == SettingKind::Array
                            && !output.nullable
                    })
                    && self.data_outputs.iter().any(|output| {
                        output.key == "count"
                            && output.kind == SettingKind::Integer
                            && !output.nullable
                    });
                if !fields_match || !outputs_match {
                    return Err("Filter list settings or outputs do not match the executor");
                }
            }
            Some(ExecutionDefinition::WaitForInput) => {
                if self.outputs.len() != 2
                    || !["submitted", "timed_out"].iter().all(|id| self.outputs.iter().any(|port| port.id == *id))
                    || self.data_outputs.len() != 2
                    || !self.data_outputs.iter().any(|field| field.key == "task_id" && field.kind == SettingKind::String && !field.nullable)
                    || !self.data_outputs.iter().any(|field| field.key == "data" && field.kind == SettingKind::Object && field.nullable)
                {
                    return Err("Input request ports and outputs must match the executor");
                }
            }
            Some(ExecutionDefinition::WaitForApproval) => {
                if self.outputs.len() != 3 || !["approved", "rejected", "timed_out"].iter().all(|id| {
                    self.outputs.iter().any(|port| port.id == *id)
                }) || self.data_outputs.len() != 2 || !["task_id", "decision"].iter().all(|key| {
                    self.data_outputs.iter().any(|field| field.key == *key && field.kind == SettingKind::String && !field.nullable)
                }) {
                    return Err("Approval ports and outputs must match the executor");
                }
            }
            Some(ExecutionDefinition::CreateTask) => {
                if self.fields.len() != 3
                    || !["title", "description", "assignee"].iter().all(|key| {
                        self.fields.iter().any(|field| field.key == *key
                            && field.kind == SettingKind::String
                            && !field.nullable
                            && field.required == (*key != "description"))
                    })
                    || self.data_outputs.len() != 1
                    || !self.data_outputs.iter().any(|output| {
                        output.key == "task_id" && output.kind == SettingKind::String && !output.nullable
                    })
                {
                    return Err("Create Task settings or outputs do not match the executor");
                }
            }
            Some(ExecutionDefinition::FormatText) => {
                let fields_match = self.fields.len() == 4
                    && ["input", "operation", "search", "replacement"]
                        .iter()
                        .all(|key| {
                            self.fields
                                .iter()
                                .any(|field| field.key == *key && field.kind == SettingKind::String)
                        })
                    && self
                        .fields
                        .iter()
                        .any(|field| field.key == "input" && field.required && !field.nullable)
                    && self.fields.iter().any(|field| {
                        field.key == "operation"
                            && field.required
                            && !field.nullable
                            && field.choices.len() == 4
                            && field.choices.iter().all(|choice| {
                                matches!(
                                    choice.as_str(),
                                    "trim" | "uppercase" | "lowercase" | "replace"
                                )
                            })
                    })
                    && self.fields.iter().all(|field| {
                        !matches!(field.key.as_str(), "search" | "replacement") || !field.required
                    });
                let outputs_match = self.data_outputs.len() == 1
                    && self.data_outputs.iter().any(|output| {
                        output.key == "result"
                            && output.kind == SettingKind::String
                            && !output.nullable
                    });
                if !fields_match || !outputs_match {
                    return Err("Format text settings or outputs do not match the executor");
                }
            }
            _ => {}
        }
        if serde_json::to_vec(self)
            .map_err(|_| "Invalid definition")?
            .len()
            > 49152
        {
            return Err("Node definition exceeds size limit");
        }
        Ok(())
    }

    fn validate_builtin_execution(&self) -> Result<(), &'static str> {
        let required = ["variable", "operator", "value"];
        if required.iter().any(|key| {
            !self.fields.iter().any(|field| {
                field.key == *key
                    && field.kind == SettingKind::String
                    && field.required
                    && !field.nullable
            })
        }) {
            return Err("Built-in execution requires its declared string settings");
        }
        let (key, kind) = ("matched", SettingKind::Boolean);
        if self.data_outputs.len() != 1
            || !self
                .data_outputs
                .iter()
                .any(|field| field.key == key && field.kind == kind && !field.nullable)
        {
            return Err("Built-in execution output contract does not match the executor");
        }
        if self.outputs.len() != 2
            || !["true", "false"]
                .iter()
                .all(|id| self.outputs.iter().any(|port| port.id == *id))
            || self.fields.iter().any(|field| {
                !required.contains(&field.key.as_str())
                    || (field.key == "operator"
                        && (field.choices.is_empty()
                            || field
                                .choices
                                .iter()
                                .any(|value| value != "equals" && value != "not_equals")))
            })
        {
            return Err("Condition settings or ports do not match the executor");
        }
        Ok(())
    }
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NodeTypeDraft {
    pub duration_hint: Option<DurationHint>,
    #[serde(default)]
    pub presentation: Option<NodePresentation>,
    pub name: String,
    pub description: String,
    pub category: String,
    pub placement: Placement,
    pub fields: Vec<SettingField>,
    pub data_outputs: Vec<crate::modules::workflow::domain::data_binding::DataOutput>,
    pub inputs: Vec<NodePort>,
    pub outputs: Vec<NodePort>,
    pub execution: Option<ExecutionDefinition>,
}

impl NodeTypeDraft {
    pub fn apply(self, definition: &mut NodeType) {
        definition.duration_hint = self.duration_hint;
        definition.presentation = self.presentation;
        definition.name = self.name.trim().to_owned();
        definition.description = self.description.trim().to_owned();
        definition.category = self.category;
        definition.placement = self.placement;
        definition.fields = self.fields;
        definition.data_outputs = self.data_outputs;
        definition.inputs = self.inputs;
        definition.outputs = self.outputs;
        definition.execution = self.execution;
    }
}
