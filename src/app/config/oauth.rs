#[derive(Clone)]
pub struct GitHubOAuthConfig {
    pub client_id: String,
    pub client_secret: String,
    pub redirect_uri: String,
    pub scopes: Vec<String>,
}

impl GitHubOAuthConfig {
    pub(super) fn from_env() -> Option<Self> {
        let client_id = super::optional("OAUTH_GITHUB_CLIENT_ID");
        let client_secret = super::optional("OAUTH_GITHUB_CLIENT_SECRET");
        let redirect_uri = super::optional("OAUTH_GITHUB_REDIRECT_URI");
        if client_id.is_none() && client_secret.is_none() && redirect_uri.is_none() {
            return None;
        }
        let client_id = client_id.expect("OAUTH_GITHUB_CLIENT_ID is required");
        assert!(
            client_id.len() <= 100
                && client_id
                    .bytes()
                    .all(|ch| ch.is_ascii_alphanumeric() || b"_.-".contains(&ch)),
            "Invalid OAUTH_GITHUB_CLIENT_ID"
        );
        let client_secret = client_secret.expect("OAUTH_GITHUB_CLIENT_SECRET is required");
        assert!(
            !client_secret.chars().any(char::is_control),
            "Invalid OAUTH_GITHUB_CLIENT_SECRET"
        );
        let redirect_uri = redirect_uri.expect("OAUTH_GITHUB_REDIRECT_URI is required");
        let url = url::Url::parse(&redirect_uri).expect("Invalid OAUTH_GITHUB_REDIRECT_URI");
        let loopback = matches!(url.host_str(), Some("127.0.0.1" | "[::1]" | "localhost"));
        assert!(
            (url.scheme() == "https" || (loopback && url.scheme() == "http"))
                && url.host_str().is_some()
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
                && url.path() == "/api/oauth/github/callback",
            "Invalid OAUTH_GITHUB_REDIRECT_URI"
        );
        let mut scopes: Vec<String> = super::optional("OAUTH_GITHUB_SCOPES")
            .unwrap_or_else(|| "read:user public_repo offline_access".into())
            .split_whitespace()
            .map(str::to_owned)
            .collect();
        scopes.sort();
        scopes.dedup();
        assert!(
            !scopes.is_empty()
                && scopes.iter().all(|scope| matches!(
                    scope.as_str(),
                    "read:user" | "public_repo" | "repo" | "read:org" | "gist" | "offline_access"
                )),
            "Invalid OAUTH_GITHUB_SCOPES"
        );
        Some(Self {
            client_id,
            client_secret,
            redirect_uri,
            scopes,
        })
    }
}

#[derive(Clone)]
pub struct OAuth2ProviderConfig {
    pub provider: String,
    pub client_id: String,
    pub client_secret: String,
    pub redirect_uri: String,
    pub scopes: Vec<String>,
    pub authorization_url: String,
    pub token_url: String,
    pub account_url: String,
}

impl OAuth2ProviderConfig {
    pub(super) fn from_env(
        provider: &str,
        callback_path: &str,
        authorization_url: &str,
        token_url: &str,
        account_url: &str,
        default_scopes: &str,
    ) -> Option<Self> {
        let prefix = format!("OAUTH_{}", provider.to_ascii_uppercase());
        let client_id = super::optional(&format!("{prefix}_CLIENT_ID"));
        let client_secret = super::optional(&format!("{prefix}_CLIENT_SECRET"));
        let redirect_uri = super::optional(&format!("{prefix}_REDIRECT_URI"));
        if client_id.is_none() && client_secret.is_none() {
            return None;
        }
        let client_id = client_id.expect("OAuth client ID is required");
        assert!(
            !client_id.is_empty()
                && client_id.len() <= 512
                && !client_id.chars().any(char::is_control),
            "Invalid OAuth client ID"
        );
        let client_secret = client_secret.expect("OAuth client secret is required");
        assert!(
            !client_secret.is_empty()
                && client_secret.len() <= 2048
                && !client_secret.chars().any(char::is_control),
            "Invalid OAuth client secret"
        );
        let redirect_uri = redirect_uri.expect("OAuth redirect URI is required");
        let parsed = url::Url::parse(&redirect_uri).expect("Invalid OAuth redirect URI");
        let loopback = matches!(parsed.host_str(), Some("127.0.0.1" | "[::1]" | "localhost"));
        assert!(
            (parsed.scheme() == "https" || (loopback && parsed.scheme() == "http"))
                && parsed.host_str().is_some()
                && parsed.username().is_empty()
                && parsed.password().is_none()
                && parsed.query().is_none()
                && parsed.fragment().is_none()
                && parsed.path() == callback_path,
            "Invalid OAuth redirect URI"
        );
        let mut scopes = super::optional(&format!("{prefix}_SCOPES"))
            .unwrap_or_else(|| default_scopes.to_owned())
            .split_whitespace()
            .map(str::to_owned)
            .collect::<Vec<_>>();
        scopes.sort();
        scopes.dedup();
        assert!(
            !scopes.is_empty()
                && scopes.len() <= 32
                && scopes
                    .iter()
                    .all(|value| { value.len() <= 512 && !value.chars().any(char::is_control) }),
            "Invalid OAuth scopes"
        );
        Some(Self {
            provider: provider.to_owned(),
            client_id,
            client_secret,
            redirect_uri,
            scopes,
            authorization_url: authorization_url.to_owned(),
            token_url: token_url.to_owned(),
            account_url: account_url.to_owned(),
        })
    }
}
