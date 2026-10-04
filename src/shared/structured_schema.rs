use serde_json::Value;
use std::collections::HashSet;

pub fn validate(schema: &Value) -> Result<(), &'static str> {
    if schema.get("type").and_then(Value::as_str) != Some("object")
        || serde_json::to_vec(schema)
            .map_err(|_| "AI_INVALID_SCHEMA")?
            .len()
            > 4096
    {
        return Err("AI_INVALID_SCHEMA");
    }
    validate_node(schema, 0, &mut 0)
}

fn types(schema: &Value) -> Option<Vec<&str>> {
    let value = schema.get("type")?;
    let values = if let Some(kind) = value.as_str() {
        vec![kind]
    } else {
        let list = value.as_array()?;
        if list.len() != 2 || !list.contains(&Value::String("null".into())) {
            return None;
        }
        list.iter().map(Value::as_str).collect::<Option<Vec<_>>>()?
    };
    let unique: HashSet<_> = values.iter().collect();
    (unique.len() == values.len()
        && values.iter().all(|kind| {
            matches!(
                *kind,
                "object" | "array" | "string" | "number" | "integer" | "boolean" | "null"
            )
        }))
    .then_some(values)
}

fn validate_node(schema: &Value, depth: usize, count: &mut usize) -> Result<(), &'static str> {
    *count += 1;
    if depth > 6 || *count > 128 {
        return Err("AI_INVALID_SCHEMA");
    }
    let object = schema.as_object().ok_or("AI_INVALID_SCHEMA")?;
    let kinds = types(schema).ok_or("AI_INVALID_SCHEMA")?;
    let kind = kinds
        .iter()
        .find(|kind| **kind != "null")
        .copied()
        .unwrap_or("null");
    let extra: &[&str] = match kind {
        "object" => &["properties", "required", "additionalProperties"],
        "array" => &["items"],
        _ => &["enum"],
    };
    if object.keys().any(|key| {
        !matches!(key.as_str(), "type" | "description") && !extra.contains(&key.as_str())
    }) || object
        .get("description")
        .is_some_and(|value| value.as_str().is_none_or(|value| value.len() > 500))
    {
        return Err("AI_INVALID_SCHEMA");
    }
    if kind == "object" {
        let properties = schema
            .get("properties")
            .and_then(Value::as_object)
            .ok_or("AI_INVALID_SCHEMA")?;
        let required = schema
            .get("required")
            .and_then(Value::as_array)
            .ok_or("AI_INVALID_SCHEMA")?;
        let required = required
            .iter()
            .map(Value::as_str)
            .collect::<Option<HashSet<_>>>()
            .ok_or("AI_INVALID_SCHEMA")?;
        if properties.len() > 32
            || schema["additionalProperties"] != false
            || required.len() != properties.len()
            || schema["required"].as_array().unwrap().len() != required.len()
            || properties.keys().any(|key| {
                key.is_empty()
                    || key.len() > 100
                    || key.chars().any(char::is_control)
                    || !required.contains(key.as_str())
            })
        {
            return Err("AI_INVALID_SCHEMA");
        }
        for child in properties.values() {
            validate_node(child, depth + 1, count)?;
        }
    } else if kind == "array" {
        validate_node(
            schema.get("items").ok_or("AI_INVALID_SCHEMA")?,
            depth + 1,
            count,
        )?;
    } else if let Some(values) = schema.get("enum") {
        let values = values.as_array().ok_or("AI_INVALID_SCHEMA")?;
        if values.is_empty()
            || values.len() > 32
            || values.iter().any(|value| !matches_type(&kinds, value))
        {
            return Err("AI_INVALID_SCHEMA");
        }
    }
    Ok(())
}

fn matches_type(kinds: &[&str], value: &Value) -> bool {
    kinds.iter().any(|kind| match *kind {
        "null" => value.is_null(),
        "string" => value.is_string(),
        "boolean" => value.is_boolean(),
        "number" => value.is_number(),
        "integer" => {
            value.is_i64()
                || value.is_u64()
                || value
                    .as_f64()
                    .is_some_and(|v| v.is_finite() && v.fract() == 0.0)
        }
        "object" => value.is_object(),
        "array" => value.is_array(),
        _ => false,
    })
}

pub fn matches(schema: &Value, value: &Value) -> bool {
    let Some(kinds) = types(schema) else {
        return false;
    };
    if !matches_type(&kinds, value)
        || schema
            .get("enum")
            .is_some_and(|items| !items.as_array().is_some_and(|items| items.contains(value)))
    {
        return false;
    }
    if let Some(object) = value.as_object() {
        let Some(properties) = schema.get("properties").and_then(Value::as_object) else {
            return false;
        };
        object.len() == properties.len()
            && properties
                .iter()
                .all(|(key, child)| object.get(key).is_some_and(|value| matches(child, value)))
    } else if let Some(array) = value.as_array() {
        schema
            .get("items")
            .is_some_and(|child| array.iter().all(|value| matches(child, value)))
    } else {
        true
    }
}
