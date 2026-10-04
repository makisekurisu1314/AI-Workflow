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
