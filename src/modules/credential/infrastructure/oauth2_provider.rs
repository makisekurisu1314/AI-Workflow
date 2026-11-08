use crate::{
    app::config::oauth::OAuth2ProviderConfig,
    modules::credential::{
        application::{oauth_provider::OAuthProvider, oauth_store::OAuthError},
        domain::oauth::{OAuthGrant, OAuthTokens},
    },
};
use chrono::{DateTime, Utc};
use serde::Deserialize;

pub struct OAuth2Provider {
    config: OAuth2ProviderConfig,
    client: reqwest::Client,
}

impl OAuth2Provider {
    pub fn new(config: OAuth2ProviderConfig) -> Result<Self, &'static str> {
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(std::time::Duration::from_secs(5))
            .timeout(std::time::Duration::from_secs(20))
            .user_agent("ai-workflow-oauth")
            .build()
            .map_err(|_| "OAuth client unavailable")?;
        Ok(Self { config, client })
    }

    async fn json<T: serde::de::DeserializeOwned>(
        &self,
        request: reqwest::RequestBuilder,
    ) -> Result<T, OAuthError> {
        let mut response = request
            .header("Accept", "application/json")
            .send()
            .await
            .map_err(|_| OAuthError::Provider)?;
        if response.status() == reqwest::StatusCode::UNAUTHORIZED {
            return Err(OAuthError::ReauthRequired);
        }
        if !response.status().is_success() {
            return Err(OAuthError::Provider);
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| OAuthError::Provider)? {
            if body.len() + chunk.len() > 65536 {
                return Err(OAuthError::Provider);
            }
            body.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&body).map_err(|_| OAuthError::Provider)
    }

    async fn token(
        &self,
        grant_type: &str,
        values: &[(&str, &str)],
    ) -> Result<OAuthGrant, OAuthError> {
        let mut form = vec![
            ("client_id", self.config.client_id.as_str()),
            ("client_secret", self.config.client_secret.as_str()),
            ("grant_type", grant_type),
        ];
        form.extend_from_slice(values);
        let result: TokenResponse = self
            .json(self.client.post(&self.config.token_url).form(&form))
            .await?;
        if result.error.is_some() {
            return Err(OAuthError::ReauthRequired);
        }
        if result
            .token_type
            .as_deref()
            .is_some_and(|value| !value.eq_ignore_ascii_case("bearer"))
        {
            return Err(OAuthError::Provider);
        }
        let access_token = result
            .access_token
            .filter(|value| valid(value))
            .ok_or(OAuthError::Provider)?;
        let refresh_token = result.refresh_token.filter(|value| valid(value));
        let scopes = result.scope.unwrap_or_else(|| self.config.scopes.join(" "));
        let mut scopes = scopes
            .split_whitespace()
            .map(str::to_owned)
            .collect::<Vec<_>>();
        scopes.sort();
        scopes.dedup();
        if scopes.len() > 64
            || scopes
                .iter()
                .any(|value| value.len() > 512 || value.chars().any(char::is_control))
        {
            return Err(OAuthError::Provider);
        }
        if self
            .config
            .scopes
            .iter()
            .filter(|scope| {
                !matches!(
                    scope.as_str(),
                    "offline_access" | "openid" | "profile" | "email"
                )
            })
            .any(|required| !scopes.contains(required))
        {
            return Err(OAuthError::ReauthRequired);
        }
        Ok(OAuthGrant {
            tokens: OAuthTokens {
                access_token,
                refresh_token,
            },
            scopes,
            expires_at: expiry(result.expires_in)?,
            refresh_expires_at: expiry(result.refresh_token_expires_in)?,
        })
    }
}

#[async_trait::async_trait]
impl OAuthProvider for OAuth2Provider {
    fn authorization_url(&self, state: &str, challenge: &str) -> String {
        let mut url = url::Url::parse(&self.config.authorization_url).expect("Static OAuth URL");
        url.query_pairs_mut()
            .append_pair("client_id", &self.config.client_id)
            .append_pair("redirect_uri", &self.config.redirect_uri)
            .append_pair("response_type", "code")
            .append_pair("response_mode", "query")
            .append_pair("scope", &self.config.scopes.join(" "))
            .append_pair("state", state)
            .append_pair("code_challenge", challenge)
            .append_pair("code_challenge_method", "S256")
            .append_pair(
                "prompt",
                if self.config.provider == "google" {
                    "consent"
                } else {
                    "select_account"
                },
            );
        if self.config.provider == "google" {
            url.query_pairs_mut().append_pair("access_type", "offline");
        }
        url.into()
    }

    async fn exchange(&self, code: &str, verifier: &str) -> Result<OAuthGrant, OAuthError> {
        self.token(
            "authorization_code",
            &[
                ("code", code),
                ("redirect_uri", &self.config.redirect_uri),
                ("code_verifier", verifier),
            ],
        )
        .await
    }

    async fn refresh(&self, token: &str) -> Result<OAuthGrant, OAuthError> {
        self.token("refresh_token", &[("refresh_token", token)])
            .await
    }

    async fn account(&self, access_token: &str) -> Result<(String, String), OAuthError> {
        let account: Account = self
            .json(
                self.client
                    .get(&self.config.account_url)
                    .bearer_auth(access_token),
            )
            .await?;
        let id = account
            .sub
            .or(account.id)
            .filter(|value| valid(value))
            .ok_or(OAuthError::Provider)?;
        let name = account
            .name
            .or(account.display_name)
            .or(account.email)
            .filter(|value| valid(value))
            .ok_or(OAuthError::Provider)?;
        Ok((id, name))
    }
}

fn valid(value: &str) -> bool {
    !value.is_empty() && value.len() <= 8192 && !value.chars().any(char::is_control)
}

fn expiry(seconds: Option<u64>) -> Result<Option<DateTime<Utc>>, OAuthError> {
    seconds
        .map(|seconds| {
            if seconds == 0 || seconds > 315360000 {
                return Err(OAuthError::Provider);
            }
            Utc::now()
                .checked_add_signed(chrono::Duration::seconds(seconds as i64))
                .ok_or(OAuthError::Provider)
        })
        .transpose()
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: Option<String>,
    refresh_token: Option<String>,
    token_type: Option<String>,
    scope: Option<String>,
    expires_in: Option<u64>,
    refresh_token_expires_in: Option<u64>,
    error: Option<String>,
}

#[derive(Deserialize)]
struct Account {
    id: Option<String>,
    sub: Option<String>,
    #[serde(rename = "displayName")]
    display_name: Option<String>,
    name: Option<String>,
    email: Option<String>,
}
