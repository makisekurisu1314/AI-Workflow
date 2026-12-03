use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;

use crate::modules::node_catalog::domain::node_type::SettingKind;

pub type InputContract = BTreeMap<String, InputField>;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InputKind {
    String,
    Date,
    Integer,
    Number,
    Boolean,
    Object,
    Array,
}

impl InputKind {
    pub fn matches_setting(&self, setting: &SettingKind) -> bool {
        matches!(
            (self, setting),
            (Self::String | Self::Date, SettingKind::String)
                | (Self::Integer, SettingKind::Integer)
                | (Self::Boolean, SettingKind::Boolean)
                | (Self::Object, SettingKind::Object)
                | (Self::Array, SettingKind::Array)
        )
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InputField {
    pub label: String,
    pub kind: InputKind,
    pub required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub choices: Vec<String>,
}

impl InputField {
    fn accepts(&self, value: &Value) -> bool {
        match self.kind {
            InputKind::String => value.as_str().is_some_and(|text| {
                self.choices.is_empty() || self.choices.iter().any(|choice| choice == text)
            }),
            InputKind::Date => value.as_str().is_some_and(|date| date.len() == 10 && chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").is_ok()),
            InputKind::Integer => value.is_i64(),
            InputKind::Number => value.is_number(),
            InputKind::Boolean => value.is_boolean(),
            InputKind::Object => value.is_object(),
            InputKind::Array => value.is_array(),
        }
    }
}

pub fn valid_contract(contract: &InputContract) -> bool {
    contract.len() <= 64
        && serde_json::to_vec(contract).is_ok_and(|bytes| bytes.len() <= 8192)
        && contract.iter().all(|(name, field)| {
            !name.is_empty()
                && name.len() <= 100
                && !name.contains('\0')
                && !field.label.trim().is_empty()
                && field.label.chars().count() <= 100
                && (field.choices.is_empty() || field.kind == InputKind::String)
                && field
                    .default
                    .as_ref()
                    .is_none_or(|value| field.accepts(value))
        })
}

pub fn valid_task_form(contract: &InputContract) -> bool {
    !contract.is_empty() && valid_contract(contract)
}

pub fn with_defaults(contract: &InputContract, input: &Map<String, Value>) -> Map<String, Value> {
    let mut effective = input.clone();
    for (name, field) in contract {
        if let Some(value) = &field.default {
            effective
                .entry(name.clone())
                .or_insert_with(|| value.clone());
        }
    }
    effective
}

pub fn validate_input(contract: &InputContract, input: &Map<String, Value>) -> Result<(), String> {
    for (name, value) in input {
        let field = contract
            .get(name)
            .ok_or_else(|| format!("Undeclared input: {name}"))?;
        if !field.accepts(value) {
            return Err(format!(
                "Input {name} has the wrong type or is outside its allowed choices"
            ));
        }
    }
    for (name, field) in contract {
        if field.required && field.default.is_none() && !input.contains_key(name) {
            return Err(format!("Missing required input: {name}"));
        }
    }
    if serde_json::to_vec(&with_defaults(contract, input)).is_ok_and(|bytes| bytes.len() <= 8192) {
        Ok(())
    } else {
        Err("Workflow inputs exceed 8192 bytes after defaults are applied".into())
    }
}
