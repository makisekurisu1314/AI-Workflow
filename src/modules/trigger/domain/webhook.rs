use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WebhookProvider {
    #[default]
    Json,
    Github,
    Gitlab,
}

#[derive(Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FieldFormat {
    #[default]
    Text,
    Json,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebhookField {
    pub pointer: String,
    #[serde(default)]
    pub format: FieldFormat,
    pub default: Option<String>,
    #[serde(default = "required")]
    pub required: bool,
}

fn required() -> bool {
    true
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebhookConfig {
    #[serde(default)]
    pub provider: WebhookProvider,
    pub delivery_id_pointer: Option<String>,
    #[serde(default)]
    pub events: Vec<String>,
    #[serde(default)]
    pub input_mapping: BTreeMap<String, WebhookField>,
}

fn valid_pointer(value: &str) -> bool {
    if value.len() > 512 || (!value.is_empty() && !value.starts_with('/')) {
        return false;
    }
    let mut chars = value.chars();
    while let Some(ch) = chars.next() {
        if ch.is_control() || (ch == '~' && !matches!(chars.next(), Some('0' | '1'))) {
            return false;
        }
    }
    true
}

impl WebhookConfig {
    pub fn valid(&self) -> bool {
        self.input_mapping.len() <= 64
            && self.events.len() <= 32
            && self.events.iter().all(|event| {
                !event.is_empty() && event.len() <= 100 && !event.chars().any(char::is_control)
            })
            && (self.provider != WebhookProvider::Json || self.events.is_empty())
            && self.delivery_id_pointer.as_ref().is_none_or(|pointer| {
                self.provider == WebhookProvider::Json && valid_pointer(pointer)
            })
            && self.input_mapping.iter().all(|(key, field)| {
                !key.is_empty()
                    && key.len() <= 100
                    && !key.contains('\0')
                    && valid_pointer(&field.pointer)
            })
            && serde_json::to_vec(self).is_ok_and(|bytes| bytes.len() <= 8192)
    }

    pub fn map_input(&self, body: &Value) -> Result<Map<String, Value>, &'static str> {
        let mut input = Map::new();
        for (key, field) in &self.input_mapping {
            let value = match body
                .pointer(&field.pointer)
                .filter(|value| !value.is_null())
            {
                Some(value) => match field.format {
                    FieldFormat::Json => {
                        Some(serde_json::to_string(value).map_err(|_| "Invalid mapped JSON")?)
                    }
                    FieldFormat::Text => Some(match value {
                        Value::String(value) => value.clone(),
                        Value::Number(_) | Value::Bool(_) => value.to_string(),
                        _ => return Err("Text mapping requires a scalar"),
                    }),
                },
                None => field.default.clone(),
            };
            if let Some(value) = value {
                input.insert(key.clone(), Value::String(value));
            } else if field.required {
                return Err("Required webhook field is missing");
            }
        }
        Ok(input)
    }
}

pub struct WebhookDelivery {
    pub headers: BTreeMap<String, String>,
    pub body: Vec<u8>,
}

pub enum WebhookOutcome {
    Execution(Box<crate::modules::execution::domain::execution::Execution>),
    Ignored(&'static str),
}
