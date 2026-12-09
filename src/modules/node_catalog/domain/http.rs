use crate::modules::credential::domain::CredentialKind;
use crate::modules::node_catalog::domain::node_type::{
    ExecutionDefinition, HttpMethod, NodeType, SettingKind, ValueBinding,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "source", rename_all = "snake_case", deny_unknown_fields)]
pub enum JsonTemplate {
    Setting {
        field: String,
    },
    Literal {
        value: Value,
    },
    Object {
        fields: BTreeMap<String, JsonTemplate>,
    },
    Array {
        items: Vec<JsonTemplate>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case", deny_unknown_fields)]
pub enum CredentialInjection {
    Bearer,
    Trello,
    ApiKey {
        header: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        prefix: Option<String>,
    },
}

impl CredentialInjection {
    pub fn kind(&self) -> CredentialKind {
        match self {
            Self::Bearer => CredentialKind::BearerToken,
            Self::Trello => CredentialKind::Trello,
            Self::ApiKey { .. } => CredentialKind::ApiKey,
        }
    }
    pub(crate) fn header(&self) -> &str {
        match self {
            Self::Bearer | Self::Trello => "authorization",
            Self::ApiKey { header, .. } => header,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "source", rename_all = "snake_case", deny_unknown_fields)]
pub enum ResponseBinding {
    Json { pointer: String },
    JsonBody,
    Header { name: String },
    StatusCode,
}

pub(crate) fn header_name(value: &str, credential: bool) -> Result<String, &'static str> {
    if !valid_header_name(value) {
        return Err("Invalid HTTP header name");
    }
    let name = value.to_ascii_lowercase();
    if matches!(
        name.as_str(),
        "host"
            | "content-length"
            | "transfer-encoding"
            | "connection"
            | "upgrade"
            | "trailer"
            | "te"
            | "proxy-authorization"
            | "proxy-connection"
            | "cookie"
            | "set-cookie"
    ) || (!credential && name == "authorization")
    {
        return Err("Reserved HTTP header");
    }
    Ok(name)
}

fn binding(
    definition: &NodeType,
    value: &ValueBinding,
    credential_field: Option<&str>,
    scalar: bool,
) -> Result<(), &'static str> {
    match value {
        ValueBinding::Setting { field } => {
            if credential_field == Some(field) {
                return Err("Credential fields cannot be mapped as ordinary values");
            }
            if !definition.fields.iter().any(|item| item.key == *field) {
                return Err("Unknown HTTP setting reference");
            }
        }
        ValueBinding::Literal { value }
            if scalar && !(value.is_string() || value.is_boolean() || value.is_number()) =>
        {
            return Err("HTTP text bindings require scalar values");
        }
        _ => {}
    }
    Ok(())
}

fn template(
    definition: &NodeType,
    value: &JsonTemplate,
    credential: Option<&str>,
    depth: usize,
    count: &mut usize,
) -> Result<(), &'static str> {
    *count += 1;
    if depth > 16 || *count > 512 {
        return Err("HTTP body template capacity exceeded");
    }
    match value {
        JsonTemplate::Setting { field } => binding(
            definition,
            &ValueBinding::Setting {
                field: field.clone(),
            },
            credential,
            false,
        ),
        JsonTemplate::Literal { .. } => Ok(()),
        JsonTemplate::Object { fields } => {
            for (key, item) in fields {
                if key.len() > 256 {
                    return Err("HTTP body key is too long");
                }
                template(definition, item, credential, depth + 1, count)?;
            }
            Ok(())
        }
        JsonTemplate::Array { items } => {
            for item in items {
                template(definition, item, credential, depth + 1, count)?;
            }
            Ok(())
        }
    }
}

fn pointer_valid(pointer: &str) -> bool {
    if pointer.len() > 1024 || (!pointer.is_empty() && !pointer.starts_with('/')) {
        return false;
    }
    let mut chars = pointer.chars();
    while let Some(c) = chars.next() {
        if c == '~' && !matches!(chars.next(), Some('0' | '1')) {
            return false;
        }
    }
    true
}

pub fn validate(
    definition: &NodeType,
    execution: &ExecutionDefinition,
) -> Result<(), &'static str> {
    let ExecutionDefinition::Http {
        method,
        url,
        url_field,
        method_field,
        path,
        query,
        headers,
        body,
        credential_field,
        credential_injection,
        response,
        success_statuses,
        max_response_bytes,
        timeout_seconds,
        max_retries,
    } = execution
    else {
        return Err("HTTP definition required");
    };
    if let Some(field) = url_field {
        if !definition.fields.iter().any(|item| {
            item.key == *field
                && item.kind == SettingKind::String
                && item.required
                && !item.nullable
                && item.default.is_none()
        }) {
            return Err("Dynamic URL field must be a required string without a default");
        }
    } else {
        let parsed = url::Url::parse(url).map_err(|_| "Invalid HTTP URL")?;
        if url.len() > 2048
            || parsed.scheme() != "https"
            || parsed.host_str().is_none()
            || !parsed.username().is_empty()
            || parsed.password().is_some()
            || parsed.fragment().is_some()
            || parsed.query().is_some()
        {
            return Err("HTTP URL must be HTTPS without credentials, query or fragment");
        }
    }
    if let Some(field) = method_field {
        if !definition.fields.iter().any(|item| {
            item.key == *field
                && item.kind == SettingKind::String
                && item.required
                && !item.nullable
                && item.default.is_none()
                && !item.choices.is_empty()
                && item.choices.iter().all(|choice| {
                    matches!(choice.as_str(), "GET" | "POST" | "PUT" | "PATCH" | "DELETE")
                })
        }) {
            return Err("Dynamic method field must be a constrained required string");
        }
    }
    if method_field.is_some() && url_field.is_none() {
        return Err("A dynamic method requires a dynamic URL");
    }
    if !(1..=120).contains(timeout_seconds)
        || *max_retries > 5
        || !(1..=1048576).contains(max_response_bytes)
        || path.len() > 32
        || query.len() > 64
        || headers.len() > 32
    {
        return Err("HTTP options exceed limits");
    }
    if success_statuses.is_empty()
        || success_statuses.len() > 64
        || success_statuses
            .iter()
            .any(|status| !(200..=599).contains(status))
        || success_statuses.iter().collect::<HashSet<_>>().len() != success_statuses.len()
    {
        return Err("Invalid HTTP success statuses");
    }
    if method_field.is_none() && matches!(method, HttpMethod::GET) && body.is_some() {
        return Err("GET requests cannot have a body");
    }
    if credential_field.is_some() != credential_injection.is_some() {
        return Err("Credential field and injection must be configured together");
    }
    if [url_field.as_deref(), method_field.as_deref()]
        .into_iter()
        .flatten()
        .any(|field| credential_field.as_deref() == Some(field))
    {
        return Err("URL and method fields cannot be credentials");
    }
    if let Some(field) = credential_field {
        if !definition.fields.iter().any(|item| {
            item.key == *field
                && item.kind == SettingKind::String
                && item.required
                && !item.nullable
                && item.default.is_none()
        }) {
            return Err("Credential field must be required, non-null string without a default");
        }
    }
    for value in path {
        binding(definition, value, credential_field.as_deref(), true)?;
    }
    for (key, value) in query {
        if key.is_empty() || key.len() > 256 || key.chars().any(char::is_control) {
            return Err("Invalid query key");
        }
        binding(definition, value, credential_field.as_deref(), true)?;
    }
    let mut names = HashSet::new();
    for (key, value) in headers {
        let name = header_name(key, false)?;
        if !names.insert(name.to_string()) {
            return Err("Duplicate HTTP header");
        }
        binding(definition, value, credential_field.as_deref(), true)?;
        if let ValueBinding::Literal { value } = value {
            if !scalar(value)?
                .bytes()
                .all(|byte| byte >= 32 && byte != 127 || byte == b'\t')
            {
                return Err("Invalid header value");
            }
        }
    }
    if let Some(injection) = credential_injection {
        if matches!(injection, CredentialInjection::Trello)
            && (url_field.is_some() || url != "https://api.trello.com")
        {
            return Err("Trello credentials require the fixed Trello API URL");
        }
        if let CredentialInjection::ApiKey {
            prefix: Some(prefix),
            ..
        } = injection
        {
            if prefix.len() > 64 || !prefix.bytes().all(|byte| (32..=126).contains(&byte)) {
                return Err("Credential prefix must be at most 64 printable ASCII bytes");
            }
        }
        let name = header_name(injection.header(), true)?;
        if name == "content-type" || !names.insert(name.to_string()) {
            return Err("Credential header conflicts with request headers");
        }
    }
    if body.is_some()
        && headers
            .keys()
            .any(|key| key.eq_ignore_ascii_case("content-type"))
    {
        return Err("JSON body content type is managed automatically");
    }
    if let Some(body) = body {
        template(definition, body, credential_field.as_deref(), 0, &mut 0)?;
    }
    if response.len() != definition.data_outputs.len() {
        return Err("Every declared output requires one response mapping");
    }
    for (key, mapping) in response {
        let output = definition
            .data_outputs
            .iter()
            .find(|item| item.key == *key)
            .ok_or("Unknown response output")?;
        match mapping {
            ResponseBinding::Json { pointer } if !pointer_valid(pointer) => {
                return Err("Invalid response JSON pointer");
            }
            ResponseBinding::JsonBody
                if !matches!(output.kind, SettingKind::Object | SettingKind::Array) =>
            {
                return Err("JSON body output must be object or array");
            }
            ResponseBinding::StatusCode if output.kind != SettingKind::Integer => {
                return Err("Status output must be integer");
            }
            ResponseBinding::Header { name } => {
                if !valid_header_name(name) {
                    return Err("Invalid response header name");
                }
                if matches!(
                    name.to_ascii_lowercase().as_str(),
                    "authorization" | "proxy-authorization" | "set-cookie" | "cookie"
                ) {
                    return Err("Sensitive response headers cannot be mapped");
                }
                if output.kind != SettingKind::String {
                    return Err("Header output must be string");
                }
            }
            _ => {}
        }
    }
    Ok(())
}

pub(crate) fn scalar(value: &Value) -> Result<String, &'static str> {
    match value {
        Value::String(text) => Ok(text.clone()),
        Value::Bool(_) | Value::Number(_) => Ok(value.to_string()),
        _ => Err("HTTP text value must be non-null scalar"),
    }
}

fn valid_header_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 65535
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&byte))
}
