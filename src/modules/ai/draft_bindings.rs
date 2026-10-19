use crate::{modules::workflow::domain::data_binding::DataBinding, shared::types::id::NodeId};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashMap};

fn remap(value: &mut Value, ids: &HashMap<String, NodeId>) -> Result<(), &'static str> {
    if value.get("source").and_then(Value::as_str) == Some("node_output") {
        let key = value
            .get("node_id")
            .and_then(Value::as_str)
            .ok_or("AI_INVALID_RESPONSE")?;
        let id = ids.get(key).ok_or("AI_INVALID_RESPONSE")?;
        value["node_id"] = Value::String(id.to_string());
    }
    Ok(())
}

pub(super) fn decode(
    text: &str,
    ids: &HashMap<String, NodeId>,
) -> Result<BTreeMap<String, DataBinding>, &'static str> {
    let mut values: Map<String, Value> =
        serde_json::from_str(text).map_err(|_| "AI_INVALID_RESPONSE")?;
    if values.len() > 64 {
        return Err("AI_INVALID_RESPONSE");
    }
    for value in values.values_mut() {
        remap(value, ids)?;
        if value.get("source").and_then(Value::as_str) == Some("template") {
            let parts = value
                .get_mut("parts")
                .and_then(Value::as_array_mut)
                .ok_or("AI_INVALID_RESPONSE")?;
            if parts.is_empty() || parts.len() > 64 {
                return Err("AI_INVALID_RESPONSE");
            }
            for part in parts {
                remap(part, ids)?;
            }
        }
    }
    serde_json::from_value(Value::Object(values)).map_err(|_| "AI_INVALID_RESPONSE")
}
