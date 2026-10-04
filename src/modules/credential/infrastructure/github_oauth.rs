use crate::{
    app::config::oauth::GitHubOAuthConfig,
    modules::credential::{
        application::{oauth_provider::OAuthProvider, oauth_store::OAuthError as Error},
        domain::oauth::{OAuthGrant, OAuthTokens},
    },
};
use chrono::{DateTime, Utc};
use serde::Deserialize;

pub struct GitHubOAuth {
    config: GitHubOAuthConfig,
    client: reqwest::Client,
}

impl GitHubOAuth {
    pub fn new(config: GitHubOAuthConfig) -> Result<Self, &'static str> {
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
    ) -> Result<T, Error> {
        let mut response = request
            .header("Accept", "application/json")
            .send()
            .await
            .map_err(|_| Error::Provider)?;
        if response.status() == reqwest::StatusCode::UNAUTHORIZED {
            return Err(Error::ReauthRequired);
        }
        if !response.status().is_success() {
            return Err(Error::Provider);
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| Error::Provider)? {
            if body.len() + chunk.len() > 65536 {
                return Err(Error::Provider);
            }
            body.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&body).map_err(|_| Error::Provider)
    }

    async fn token(&self, mut params: Vec<(&str, String)>) -> Result<OAuthGrant, Error> {
        params.push(("client_id", self.config.client_id.clone()));
        params.push(("client_secret", self.config.client_secret.clone()));
        let result: TokenResponse = self
            .json(
                self.client
                    .post("https://github.com/login/oauth/access_token")
                    .form(&params),
            )
            .await?;
        if result.error.is_some() {
            return Err(Error::ReauthRequired);
        }
        if result.token_type.as_deref() != Some("bearer") {
            return Err(Error::Provider);
        }
        let access_token = result
            .access_token
            .filter(|value| valid_secret(value))
            .ok_or(Error::Provider)?;
        if result
            .refresh_token
            .as_ref()
            .is_some_and(|value| !valid_secret(value))
        {
            return Err(Error::Provider);
        }
        let mut scopes: Vec<String> = result
            .scope
            .unwrap_or_default()
            .split([',', ' '])
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
            .collect();
        scopes.sort();
        scopes.dedup();
        if scopes.len() > 64
            || scopes
                .iter()
                .any(|value| value.len() > 100 || value.chars().any(char::is_control))
        {
            return Err(Error::Provider);
        }
        for required in &self.config.scopes {
            if required == "offline_access" {
                continue;
            }
            if !scopes.contains(required)
                && !(required == "public_repo" && scopes.iter().any(|value| value == "repo"))
                && !(required == "read:user" && scopes.iter().any(|value| value == "user"))
            {
                return Err(Error::ReauthRequired);
            }
        }
        Ok(OAuthGrant {
            tokens: OAuthTokens {
                access_token,
                refresh_token: result.refresh_token,
            },
            scopes,
            expires_at: expiry(result.expires_in)?,
            refresh_expires_at: expiry(result.refresh_token_expires_in)?,
        })
    }
}

fn valid_secret(value: &str) -> bool {
    !value.is_empty() && value.len() <= 8192 && !value.chars().any(char::is_control)
}
fn expiry(seconds: Option<u64>) -> Result<Option<DateTime<Utc>>, Error> {
    seconds
        .map(|seconds| {
            if seconds == 0 || seconds > 315360000 {
                return Err(Error::Provider);
            }
            Utc::now()
                .checked_add_signed(chrono::Duration::seconds(seconds as i64))
                .ok_or(Error::Provider)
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
    id: u64,
    login: String,
}

#[async_trait::async_trait]
impl OAuthProvider for GitHubOAuth {
    fn authorization_url(&self, state: &str, challenge: &str) -> String {
        let mut url =
            url::Url::parse("https://github.com/login/oauth/authorize").expect("Static OAuth URL");
        url.query_pairs_mut()
            .append_pair("client_id", &self.config.client_id)
            .append_pair("redirect_uri", &self.config.redirect_uri)
            .append_pair("scope", &self.config.scopes.join(" "))
            .append_pair("state", state)
            .append_pair("code_challenge", challenge)
            .append_pair("code_challenge_method", "S256")
            .append_pair("prompt", "select_account");
        url.into()
    }
    async fn exchange(&self, code: &str, verifier: &str) -> Result<OAuthGrant, Error> {
        self.token(vec![
            ("code", code.into()),
            ("code_verifier", verifier.into()),
            ("redirect_uri", self.config.redirect_uri.clone()),
        ])
        .await
    }
    async fn refresh(&self, token: &str) -> Result<OAuthGrant, Error> {
        self.token(vec![
            ("grant_type", "refresh_token".into()),
            ("refresh_token", token.into()),
        ])
        .await
    }
    async fn account(&self, access_token: &str) -> Result<(String, String), Error> {
        let account: Account = self
            .json(
                self.client
                    .get("https://api.github.com/user")
                    .bearer_auth(access_token),
            )
            .await?;
        if account.id == 0
            || account.login.is_empty()
            || account.login.len() > 100
            || account.login.chars().any(char::is_control)
        {
            return Err(Error::Provider);
        }
        Ok((account.id.to_string(), account.login))
    }
}
