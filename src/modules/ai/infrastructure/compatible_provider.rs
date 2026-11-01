use crate::{
    app::config::ai::AiProviderConfig,
    modules::ai::{
        application::AiProvider,
        domain::{AiRequest, AiResponse, TokenUsage},
    },
};
use serde_json::{Value, json};

pub struct CompatibleProvider;

#[async_trait::async_trait]
impl AiProvider for CompatibleProvider {
    async fn generate(
        &self,
        provider: &AiProviderConfig,
        model: &str,
        secret: Option<&str>,
        request: &AiRequest,
    ) -> Result<AiResponse, &'static str> {
        let url = url::Url::parse(&format!(
            "{}/chat/completions",
            provider.base_url.trim_end_matches('/')
        ))
        .map_err(|_| "AI_PROVIDER_UNAVAILABLE")?;
        let host = url.host_str().ok_or("AI_PROVIDER_UNAVAILABLE")?;
        let port = url
            .port_or_known_default()
            .ok_or("AI_PROVIDER_UNAVAILABLE")?;
        let resolved = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            tokio::net::lookup_host((host.trim_matches(['[', ']']), port)),
        )
        .await
        .map_err(|_| "AI_DNS_FAILED")?
        .map_err(|_| "AI_DNS_FAILED")?;
        let mut addresses = Vec::new();
        for address in resolved {
            match address.ip() {
                std::net::IpAddr::V4(ip) => {
                    if !provider.allow_private && !crate::platform::network::public_ipv4(ip) {
                        return Err("AI_DESTINATION_DENIED");
                    }
                    addresses.push(address);
                }
                std::net::IpAddr::V6(_) if provider.allow_private => addresses.push(address),
                _ => {}
            }
        }
        if addresses.is_empty() {
            return Err("AI_DNS_FAILED");
        }
        let client = reqwest::Client::builder()
            .no_proxy()
            .user_agent("ai-workflow/0.1")
            .redirect(reqwest::redirect::Policy::none())
            .resolve_to_addrs(host, &addresses)
            .connect_timeout(std::time::Duration::from_secs(10))
            .timeout(std::time::Duration::from_secs(100))
            .build()
            .map_err(|_| "AI_PROVIDER_UNAVAILABLE")?;
        let mut body = json!({"model":model,"stream":false,"messages":[{"role":"system","content":request.instruction},{"role":"user","content":request.input}]});
        if provider.supports_candidate_count {
            body["n"] = json!(1);
        }
        if let Some(schema) = &request.schema {
            body["response_format"] = json!({"type":"json_schema","json_schema":{"name":"workflow_output","strict":true,"schema":schema}});
        }
        body[&provider.token_parameter] = json!(request.max_output_tokens);
        let mut call = client.post(url).json(&body);
        if let Some(secret) = secret {
            call = call.bearer_auth(secret);
        }
        let mut response = call.send().await.map_err(|_| "AI_TRANSPORT_FAILED")?;
        match response.status().as_u16() {
            401 | 403 => return Err("AI_AUTH_REJECTED"),
            429 => return Err("AI_PROVIDER_RATE_LIMITED"),
            200 => {}
            _ => return Err("AI_PROVIDER_FAILED"),
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| "AI_TRANSPORT_FAILED")? {
            if bytes.len() + chunk.len() > 65536 {
                return Err("AI_RESPONSE_TOO_LARGE");
            }
            bytes.extend_from_slice(&chunk);
        }
        let response: Value = serde_json::from_slice(&bytes).map_err(|_| "AI_INVALID_RESPONSE")?;
        let choice = response
            .get("choices")
            .and_then(Value::as_array)
            .filter(|items| items.len() == 1)
            .and_then(|items| items.first())
            .ok_or("AI_INVALID_RESPONSE")?;
        if choice["finish_reason"] != "stop" {
            return Err("AI_INCOMPLETE_RESPONSE");
        }
        if choice["message"]["tool_calls"]
            .as_array()
            .is_some_and(|items| !items.is_empty())
            || !choice["message"]["refusal"].is_null()
        {
            return Err("AI_UNSUPPORTED_RESPONSE");
        }
        let text = choice["message"]["content"]
            .as_str()
            .ok_or("AI_INVALID_RESPONSE")?;
        if text.len() > 32768 {
            return Err("AI_RESPONSE_TOO_LARGE");
        }
        let reported_model = response["model"].as_str().unwrap_or(model);
        if reported_model.len() > 200 || reported_model.chars().any(char::is_control) {
            return Err("AI_INVALID_RESPONSE");
        }
        Ok(AiResponse {
            data: None,
            text: text.into(),
            model: reported_model.into(),
            usage: TokenUsage {
                input_tokens: response["usage"]["prompt_tokens"]
                    .as_u64()
                    .filter(|value| *value <= i64::MAX as u64),
                output_tokens: response["usage"]["completion_tokens"]
                    .as_u64()
                    .filter(|value| *value <= i64::MAX as u64),
                total_tokens: response["usage"]["total_tokens"]
                    .as_u64()
                    .filter(|value| *value <= i64::MAX as u64),
            },
        })
    }
}
