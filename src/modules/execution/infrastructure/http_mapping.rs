use crate::{
    modules::{
        credential::domain::CredentialKind,
        node_catalog::domain::{
            http::{CredentialInjection, JsonTemplate, ResponseBinding, scalar},
            node_type::{ExecutionDefinition, HttpMethod, NodeType, SettingKind, ValueBinding},
        },
    },
    shared::types::id::CredentialId,
};
use serde_json::{Map, Value};

pub struct CredentialMaterial {
    pub id: CredentialId,
    pub kind: CredentialKind,
    pub secret: String,
}

pub struct PreparedRequest {
    pub request: reqwest::Request,
    pub max_response_bytes: usize,
    pub max_retries: u8,
}

fn header_name(value: &str, credential: bool) -> Result<reqwest::header::HeaderName, &'static str> {
    let name = crate::modules::node_catalog::domain::http::header_name(value, credential)?;
    reqwest::header::HeaderName::from_bytes(name.as_bytes()).map_err(|_| "Invalid HTTP header name")
}

fn value(binding: &ValueBinding, settings: &Map<String, Value>) -> Result<Value, &'static str> {
    match binding {
        ValueBinding::Literal { value } => Ok(value.clone()),
        ValueBinding::Setting { field } => settings
            .get(field)
            .cloned()
            .ok_or("HTTP setting is missing"),
    }
}
fn render(template: &JsonTemplate, settings: &Map<String, Value>) -> Result<Value, &'static str> {
    match template {
        JsonTemplate::Setting { field } => settings
            .get(field)
            .cloned()
            .ok_or("HTTP body setting is missing"),
        JsonTemplate::Literal { value } => Ok(value.clone()),
        JsonTemplate::Object { fields } => fields
            .iter()
            .map(|(key, item)| Ok((key.clone(), render(item, settings)?)))
            .collect::<Result<Map<_, _>, &'static str>>()
            .map(Value::Object),
        JsonTemplate::Array { items } => items
            .iter()
            .map(|item| render(item, settings))
            .collect::<Result<Vec<_>, _>>()
            .map(Value::Array),
    }
}

pub fn prepare(
    definition: &NodeType,
    settings: &Map<String, Value>,
    credential: Option<&CredentialMaterial>,
) -> Result<PreparedRequest, &'static str> {
    definition.validate_definition(true)?;
    if serde_json::to_vec(settings)
        .map_err(|_| "Invalid resolved settings")?
        .len()
        > 8192
    {
        return Err("Resolved settings exceed limit");
    }
    for key in settings.keys() {
        if !definition.fields.iter().any(|field| &field.key == key) {
            return Err("Unknown resolved setting");
        }
    }
    for field in &definition.fields {
        match settings.get(&field.key) {
            None if field.required => return Err("Required resolved setting is missing"),
            Some(value) if !field.valid(value) => return Err("Invalid resolved setting"),
            _ => {}
        }
    }
    let Some(ExecutionDefinition::Http {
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
        max_response_bytes,
        timeout_seconds,
        max_retries,
        ..
    }) = &definition.execution
    else {
        return Err("HTTP definition required");
    };
    let resolved_url = match url_field {
        Some(field) => settings
            .get(field)
            .and_then(Value::as_str)
            .ok_or("Dynamic HTTP URL setting is missing")?,
        None => url,
    };
    let mut url = url::Url::parse(resolved_url).map_err(|_| "Invalid HTTP URL")?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err("HTTP URL must be HTTPS without credentials or fragment");
    }
    if !path.is_empty() {
        let mut segments = url.path_segments_mut().map_err(|_| "Invalid HTTP path")?;
        segments.pop_if_empty();
        for binding in path {
            let segment = scalar(&value(binding, settings)?)?;
            if segment.is_empty() || segment == "." || segment == ".." {
                return Err("Invalid dynamic path segment");
            }
            segments.push(&segment);
        }
    }
    if !query.is_empty() {
        let mut pairs = url.query_pairs_mut();
        for (key, binding) in query {
            pairs.append_pair(key, &scalar(&value(binding, settings)?)?);
        }
    }
    if url.as_str().len() > 8192 {
        return Err("HTTP request URL exceeds limit");
    }
    let method = match method_field
        .as_ref()
        .and_then(|field| settings.get(field))
        .and_then(Value::as_str)
    {
        Some("GET") => reqwest::Method::GET,
        Some("POST") => reqwest::Method::POST,
        Some("PUT") => reqwest::Method::PUT,
        Some("PATCH") => reqwest::Method::PATCH,
        Some("DELETE") => reqwest::Method::DELETE,
        Some(_) => return Err("Invalid dynamic HTTP method"),
        None => match method {
            HttpMethod::GET => reqwest::Method::GET,
            HttpMethod::POST => reqwest::Method::POST,
            HttpMethod::PUT => reqwest::Method::PUT,
            HttpMethod::PATCH => reqwest::Method::PATCH,
            HttpMethod::DELETE => reqwest::Method::DELETE,
        },
    };
    if method == reqwest::Method::GET && body.is_some() {
        return Err("GET requests cannot have a body");
    }
    let mut request = reqwest::Request::new(method, url);
    *request.timeout_mut() = Some(std::time::Duration::from_secs(u64::from(*timeout_seconds)));
    for (key, binding) in headers {
        request.headers_mut().insert(
            header_name(key, false)?,
            reqwest::header::HeaderValue::from_str(&scalar(&value(binding, settings)?)?)
                .map_err(|_| "Invalid request header value")?,
        );
    }
    if let Some(body) = body {
        let body = serde_json::to_vec(&render(body, settings)?).map_err(|_| "Invalid JSON body")?;
        if body.len() > 65536 {
            return Err("HTTP request body exceeds limit");
        }
        request.headers_mut().insert(
            reqwest::header::CONTENT_TYPE,
            reqwest::header::HeaderValue::from_static("application/json"),
        );
        *request.body_mut() = Some(body.into());
    }
    match (credential_field, credential_injection, credential) {
        (Some(field), Some(injection), Some(material)) => {
            let id = settings
                .get(field)
                .and_then(Value::as_str)
                .and_then(|id| id.parse::<CredentialId>().ok())
                .ok_or("Invalid credential reference")?;
            if id != material.id || injection.kind() != material.kind {
                return Err("Credential does not match HTTP injection");
            }
            if material.secret.is_empty()
                || material.secret.len() > 8192
                || material.secret.chars().any(char::is_control)
            {
                return Err("Invalid credential material");
            }
            let text = match injection {
                CredentialInjection::Bearer => format!("Bearer {}", material.secret),
                CredentialInjection::Trello => {
                    let secret = crate::modules::credential::domain::TrelloSecret::parse(
                        &material.secret,
                    )
                    .ok_or("Invalid Trello credential material")?;
                    format!(
                        "OAuth oauth_consumer_key=\"{}\", oauth_token=\"{}\"",
                        secret.api_key, secret.user_token
                    )
                }
                CredentialInjection::ApiKey { prefix, .. } => {
                    format!("{}{}", prefix.as_deref().unwrap_or(""), material.secret)
                }
            };
            let mut header = reqwest::header::HeaderValue::from_str(&text)
                .map_err(|_| "Credential cannot be used as a header")?;
            header.set_sensitive(true);
            request
                .headers_mut()
                .insert(header_name(injection.header(), true)?, header);
        }
        (None, None, None) => {}
        _ => return Err("HTTP credential material is missing or unexpected"),
    }
    if request
        .headers()
        .iter()
        .map(|(name, value)| name.as_str().len() + value.as_bytes().len())
        .sum::<usize>()
        > 16384
    {
        return Err("HTTP request headers exceed limit");
    }
    Ok(PreparedRequest {
        request,
        max_response_bytes: *max_response_bytes,
        max_retries: *max_retries,
    })
}

pub fn map_response(
    definition: &NodeType,
    status: u16,
    headers: &reqwest::header::HeaderMap,
    body: &[u8],
) -> Result<Map<String, Value>, &'static str> {
    definition.validate_definition(true)?;
    let Some(ExecutionDefinition::Http {
        response,
        success_statuses,
        max_response_bytes,
        ..
    }) = &definition.execution
    else {
        return Err("HTTP definition required");
    };
    if body.len() > *max_response_bytes {
        return Err("HTTP response exceeds limit");
    }
    if !success_statuses.contains(&status) {
        return Err("HTTP response status is not accepted");
    }
    let json = if response.values().any(|mapping| {
        matches!(
            mapping,
            ResponseBinding::Json { .. } | ResponseBinding::JsonBody
        )
    }) {
        Some(serde_json::from_slice::<Value>(body).map_err(|_| "Response is not valid JSON")?)
    } else {
        None
    };
    let mut outputs = Map::new();
    for (key, mapping) in response {
        let value = match mapping {
            ResponseBinding::StatusCode => Value::from(status),
            ResponseBinding::Header { name } => Value::String(
                headers
                    .get(name)
                    .ok_or("Mapped response header is missing")?
                    .to_str()
                    .map_err(|_| "Response header is not text")?
                    .to_owned(),
            ),
            ResponseBinding::Json { pointer } => json
                .as_ref()
                .and_then(|value| value.pointer(pointer))
                .cloned()
                .ok_or("Mapped response field is missing")?,
            ResponseBinding::JsonBody => {
                json.as_ref().cloned().ok_or("Response body is missing")?
            }
        };
        let output = definition
            .data_outputs
            .iter()
            .find(|output| &output.key == key)
            .ok_or("Unknown response output")?;
        let valid = if value.is_null() {
            output.nullable
        } else {
            match output.kind {
                SettingKind::String => value.is_string(),
                SettingKind::Boolean => value.is_boolean(),
                SettingKind::Object => value.is_object(),
                SettingKind::Array => value.is_array(),
                SettingKind::Integer => value
                    .as_f64()
                    .is_some_and(|v| v.is_finite() && v.fract() == 0.0),
            }
        };
        if !valid {
            return Err("Mapped response does not satisfy output type");
        }
        outputs.insert(key.clone(), value);
    }
    if serde_json::to_vec(&outputs)
        .map_err(|_| "Invalid response outputs")?
        .len()
        > 8192
    {
        return Err("Mapped outputs exceed limit");
    }
    Ok(outputs)
}
