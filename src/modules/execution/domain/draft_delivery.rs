use crate::modules::{
    node_catalog::domain::node_type::{ExecutionDefinition, HttpMethod, NodeType},
    workflow::domain::{Node, version::WorkflowVersion},
    workspace::domain::TestDeliveryTargets,
};
use serde::Deserialize;
use serde_json::Value;

#[derive(Clone, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case", deny_unknown_fields)]
pub enum DraftDelivery {
    Preview,
    Test {
        email: Option<String>,
        discord_channel: Option<String>,
        #[serde(default)]
        confirmed: bool,
    },
    Workflow {
        confirmed: bool,
    },
}

impl Default for DraftDelivery {
    fn default() -> Self {
        Self::Test {
            email: None,
            discord_channel: None,
            confirmed: false,
        }
    }
}

impl DraftDelivery {
    pub(crate) fn apply(&self, snapshot: &mut WorkflowVersion) -> Result<(), &'static str> {
        if matches!(self, Self::Preview) {
            return Ok(());
        }
        for node in &mut snapshot.nodes {
            let definition = snapshot.node_definitions.iter().find(|definition| {
                definition.node_type == node.node_type
                    && definition.version == node.node_type_version
            });
            let Some(definition) = definition else {
                continue;
            };
            let Some((field, email)) = delivery_field(definition) else {
                if matches!(definition.execution, Some(ExecutionDefinition::Http { .. }))
                    && !is_public_test_read(&definition.execution, node)
                {
                    return Err(
                        "This test includes an HTTP action with an unverified destination. Remove it from the draft test path to continue.",
                    );
                }
                continue;
            };

            let target = match self {
                Self::Preview => unreachable!("preview returns before resolving delivery targets"),
                Self::Test { email: address, discord_channel, confirmed } => {
                    if !confirmed {
                        return Err("Confirm the test delivery destinations before running this test.");
                    }
                    if email { address.as_deref() } else { discord_channel.as_deref() }
                }
                Self::Workflow { confirmed } => {
                    if !confirmed {
                        return Err("Confirm the workflow delivery destinations before running this test.");
                    }
                    if node.bindings.contains_key(field) {
                        return Err("A workflow destination is calculated during execution. Choose test destinations to run this test.");
                    }
                    node.setting.get(field).and_then(Value::as_str)
                }
            }.map(str::trim);

            let Some(target) = target.filter(|target| {
                if email {
                    target.len() <= 254 && target.parse::<lettre::Address>().is_ok()
                } else {
                    (1..=20).contains(&target.len())
                        && target.bytes().all(|byte| byte.is_ascii_digit())
                }
            }) else {
                return Err(if email {
                    "Enter a valid email address for this test."
                } else {
                    "Enter a valid Discord channel ID for this test."
                });
            };
            let value = Value::String(target.to_owned());
            node.bindings.remove(field);
            node.setting.insert(field.into(), value);
        }
        Ok(())
    }
}

fn is_public_test_read(execution: &Option<ExecutionDefinition>, node: &Node) -> bool {
    let Some(ExecutionDefinition::Http {
        method: HttpMethod::GET,
        method_field: None,
        url,
        url_field,
        credential_field: None,
        credential_injection: None,
        body: None,
        headers,
        ..
    }) = execution else {
        return false;
    };
    if !headers.is_empty() {
        return false;
    }
    let address = match url_field {
        Some(field) if !node.bindings.contains_key(field) => {
            node.setting.get(field).and_then(Value::as_str)
        }
        Some(_) => None,
        None => Some(url.as_str()),
    };
    address.and_then(|value| url::Url::parse(value).ok()).is_some_and(|url| {
        url.scheme() == "https"
            && matches!(url.host(), Some(url::Host::Domain(_)))
            && url.port_or_known_default() == Some(443)
            && url.username().is_empty()
            && url.password().is_none()
            && url.fragment().is_none()
    })
}

#[cfg(test)]
#[test]
fn only_fixed_public_get_requests_bypass_draft_delivery_confirmation() {
    use serde_json::json;

    let example: Value =
        serde_json::from_str(include_str!("../../../../docs/examples/public-get-node.json"))
            .unwrap();
    let execution = &example["definition"]["execution"];
    let classify = |execution: Value, settings: Value, bindings: Value| {
        let node: Node = serde_json::from_value(json!({
            "id": crate::shared::types::id::NodeId::new(),
            "name":"Read record","node_type":"http_get","node_type_version":1,
            "position":{"x":0,"y":0},"setting":settings,"bindings":bindings
        })).unwrap();
        is_public_test_read(&serde_json::from_value(execution).unwrap(), &node)
    };
    assert!(classify(execution.clone(), json!({}), json!({})));
    let mut configured = execution.clone();
    configured["url_field"] = json!("url");
    let settings = json!({"url":"https://jsonplaceholder.typicode.com/posts/1"});
    assert!(classify(configured.clone(), settings.clone(), json!({})));
    assert!(!classify(configured.clone(), settings, json!({
        "url":{"source":"input","field":"address","pointer":""}
    })));
    for url in ["http://example.test", "https://127.0.0.1", "https://user:pass@example.test", "https://example.test:8443"] {
        assert!(!classify(configured.clone(), json!({"url":url}), json!({})));
    }
    for (field, value) in [
        ("method", json!("POST")),
        ("method_field", json!("request_method")),
        ("url_field", json!("request_url")),
        ("credential_field", json!("connection")),
        ("headers", json!({"X-Api-Key":{"source":"literal","value":"test"}})),
    ] {
        let mut modified = execution.clone();
        modified[field] = value;
        assert!(!classify(modified, json!({}), json!({})), "{field} must stay restricted");
    }
}

pub(crate) fn delivery_field(definition: &NodeType) -> Option<(&'static str, bool)> {
    match &definition.execution {
        Some(ExecutionDefinition::Email) => Some(("to", true)),
        Some(ExecutionDefinition::Http { .. }) if definition.builtin && definition.version == 1 => {
            match definition.node_type.as_str() {
                "microsoft_365_send_email" => Some(("to_email", true)),
                "discord_send_message" => Some(("channel_id", false)),
                _ => None,
            }
        }
        _ => None,
    }
}

impl TestDeliveryTargets {
    pub(crate) fn allows(
        &self,
        definition: &NodeType,
        settings: &serde_json::Map<String, Value>,
    ) -> bool {
        let Some((field, email)) = delivery_field(definition) else {
            return false;
        };
        let approved = if email {
            self.email.as_deref()
        } else {
            self.discord_channel.as_deref()
        };
        approved.is_some_and(|target| settings.get(field).and_then(Value::as_str) == Some(target))
    }

    pub(crate) fn verify_snapshot(&self, snapshot: &WorkflowVersion) -> Result<(), &'static str> {
        for node in &snapshot.nodes {
            let definition = snapshot
                .node_definitions
                .iter()
                .find(|definition| {
                    definition.node_type == node.node_type
                        && definition.version == node.node_type_version
                })
                .ok_or("A test node definition is unavailable.")?;
            if delivery_field(definition).is_some() && !self.allows(definition, &node.setting) {
                return Err(
                    "This test must send only to the configured test mailbox or Discord channel.",
                );
            }
        }
        Ok(())
    }
}

pub(crate) fn is_ai_test_node(definition: &NodeType) -> bool {
    matches!(
        definition.execution,
        Some(ExecutionDefinition::AiText | ExecutionDefinition::AiStructured)
    )
}

pub(crate) fn verify_delegated_delivery(
    snapshot: &WorkflowVersion,
    published: &WorkflowVersion,
    targets: &TestDeliveryTargets,
) -> Result<(), &'static str> {
    targets.verify_snapshot(snapshot)?;
    for node in &snapshot.nodes {
        let definition = snapshot
            .node_definitions
            .iter()
            .find(|definition| {
                definition.node_type == node.node_type
                    && definition.version == node.node_type_version
            })
            .ok_or("A test node definition is unavailable.")?;
        if is_ai_test_node(definition) {
            let connection = node.setting.get("connection").and_then(Value::as_str);
            let model_override = |step: &crate::modules::workflow::domain::Node| {
                step.setting
                    .get("model")
                    .and_then(Value::as_str)
                    .filter(|model| !model.is_empty())
                    .map(str::to_owned)
            };
            let same_published_connection = published.nodes.iter().any(|previous| {
                previous.id == node.id
                    && previous.node_type == node.node_type
                    && previous.node_type_version == node.node_type_version
                    && previous.setting.get("connection").and_then(Value::as_str) == connection
                    && model_override(previous) == model_override(node)
                    && !previous.bindings.contains_key("connection")
                    && !previous.bindings.contains_key("model")
            });
            if !definition.builtin
                || !connection.is_some_and(|id| {
                    id.parse::<crate::shared::types::id::AiConnectionId>()
                        .is_ok()
                })
                || !same_published_connection
                || node.bindings.contains_key("connection")
                || node.bindings.contains_key("model")
            {
                return Err(
                    "This test requires the same AI connection and model configured on this node in the published version. Select an explicit connection before publishing.",
                );
            }
            continue;
        }
        let Some(ExecutionDefinition::Http {
            credential_field: Some(field),
            ..
        }) = &definition.execution
        else {
            continue;
        };
        let credential = node.setting.get(field);
        let same_published_binding = published.nodes.iter().any(|previous| {
            previous.id == node.id
                && previous.node_type == node.node_type
                && previous.node_type_version == node.node_type_version
                && previous.setting.get(field) == credential
        });
        if !same_published_binding
            || credential.is_none()
            || node.bindings.contains_key(field)
            || !targets.allows(definition, &node.setting)
        {
            return Err(
                "Only the same email or Discord credentials bound to this node in the published workflow can be used for this test.",
            );
        }
    }
    Ok(())
}
