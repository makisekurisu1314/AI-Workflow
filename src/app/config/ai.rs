use serde::{Deserialize, Serialize};

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct AiProviderConfig {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing)]
    pub base_url: String,
    pub models: Vec<String>,
    #[serde(default)]
    pub model_capabilities:
        std::collections::BTreeMap<String, crate::modules::ai::domain::ModelCapabilities>,
    pub requires_auth: bool,
    #[serde(default, skip_serializing)]
    pub allow_private: bool,
    #[serde(default = "token_parameter")]
    pub token_parameter: String,
    #[serde(default = "supports_candidate_count", skip_serializing)]
    pub supports_candidate_count: bool,
}

fn token_parameter() -> String {
    "max_tokens".into()
}

fn supports_candidate_count() -> bool {
    true
}

#[derive(Clone)]
pub struct AiConfig {
    pub providers: Vec<AiProviderConfig>,
    pub default_provider: Option<String>,
    pub default_model: Option<String>,
    pub default_api_key: Option<String>,
    pub daily_requests: u64,
    pub daily_output_tokens: u64,
    pub max_output_tokens: u32,
    pub max_concurrent: u64,
}

impl AiConfig {
    pub fn from_env() -> Self {
        let providers: Vec<AiProviderConfig> = serde_json::from_str(
            &super::optional("AI_PROVIDERS_JSON").unwrap_or_else(|| "[]".into()),
        )
        .expect("AI_PROVIDERS_JSON must be an array of provider definitions");
        assert!(providers.len() <= 32, "Too many AI providers");
        let mut ids = std::collections::HashSet::new();
        for provider in &providers {
            assert!(
                crate::modules::node_catalog::domain::node_type::identifier(&provider.id)
                    && ids.insert(&provider.id),
                "Invalid or duplicate AI provider ID"
            );
            assert!(
                !provider.name.trim().is_empty() && provider.name.chars().count() <= 100,
                "Invalid AI provider name"
            );
            let url = url::Url::parse(&provider.base_url).expect("Invalid AI base URL");
            assert!(
                url.host_str().is_some()
                    && url.username().is_empty()
                    && url.password().is_none()
                    && url.query().is_none()
                    && url.fragment().is_none(),
                "Invalid AI base URL"
            );
            assert!(
                url.scheme() == "https" || (provider.allow_private && url.scheme() == "http"),
                "AI requires HTTPS unless an administrator explicitly allows a private endpoint"
            );
            assert!(
                !provider.models.is_empty()
                    && provider.models.len() <= 100
                    && provider.models.iter().all(|model| !model.trim().is_empty()
                        && model.len() <= 200
                        && !model.chars().any(char::is_control)),
                "Invalid AI model allowlist"
            );
            assert!(
                provider
                    .model_capabilities
                    .keys()
                    .all(|model| provider.models.contains(model)),
                "AI capability model must be in allowlist"
            );
            assert!(
                matches!(
                    provider.token_parameter.as_str(),
                    "max_tokens" | "max_completion_tokens"
                ),
                "Invalid AI output token parameter"
            );
        }
        let default_provider = super::optional("AI_DEFAULT_PROVIDER");
        let default_model = super::optional("AI_DEFAULT_MODEL");
        let default_api_key = super::optional("AI_DEFAULT_API_KEY");
        assert!(
            default_provider.is_some() == default_model.is_some(),
            "AI default provider and model must be configured together"
        );
        if let Some(id) = &default_provider {
            let provider = providers
                .iter()
                .find(|provider| &provider.id == id)
                .expect("Unknown default AI provider");
            assert!(
                provider.models.contains(default_model.as_ref().unwrap()),
                "Default AI model is not allowed"
            );
            assert!(
                !provider.requires_auth || default_api_key.is_some(),
                "Default AI API key is required"
            );
        }
        assert!(
            default_api_key
                .as_ref()
                .is_none_or(|key| key.len() <= 8192 && !key.chars().any(char::is_control)),
            "Invalid AI API key"
        );
        Self {
            providers,
            default_provider,
            default_model,
            default_api_key,
            daily_requests: super::number("AI_DAILY_REQUESTS_PER_WORKSPACE", 100, 1, 100000),
            daily_output_tokens: super::number(
                "AI_DAILY_OUTPUT_TOKENS_PER_WORKSPACE",
                100000,
                1,
                100000000,
            ),
            max_output_tokens: super::number("AI_MAX_OUTPUT_TOKENS", 2048, 1, 8192) as u32,
            max_concurrent: super::number("AI_MAX_CONCURRENT_PER_WORKSPACE", 2, 1, 100),
        }
    }
}
