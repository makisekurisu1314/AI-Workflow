pub mod ai;
pub mod oauth;
pub mod retention;
use std::net::SocketAddr;

#[derive(Clone)]
pub struct AppConfig {
    pub ai: ai::AiConfig,
    pub retention: retention::RetentionConfig,
    pub github_oauth: Option<oauth::GitHubOAuthConfig>,
    pub oauth_providers: Vec<oauth::OAuth2ProviderConfig>,
    pub trigger: TriggerConfig,
    pub prediction: PredictionConfig,
    pub notification: NotificationConfig,
    pub task: TaskConfig,
    pub execution: ExecutionConfig,
    pub bind_addr: SocketAddr,
    pub mongodb_uri: String,
    pub mongodb_database: String,
    pub jwt_secret: String,
    pub google_client_id: Option<String>,
    pub smtp: SmtpConfig,
    pub cookie_secure: bool,
    pub public_app_url: url::Url,
    pub audit: AuditConfig,
    pub credential_encryption_key: [u8; 32],
    pub node_types_dir: std::path::PathBuf,
}

#[derive(Clone)]
pub struct NotificationConfig {
    pub stream_max_connections: u64,
    pub retention_days: u64,
    pub deleted_retention_days: u64,
    pub email_max_attempts: u64,
    pub delivery_poll_seconds: u64,
    pub poll_interval_seconds: u64,
    pub due_soon_seconds: u64,
    pub batch_size: u64,
}
impl NotificationConfig {
    fn from_env() -> Self {
        Self {
            stream_max_connections: number("NOTIFICATION_STREAM_MAX_CONNECTIONS", 128, 1, 10000),
            retention_days: number("NOTIFICATION_RETENTION_DAYS", 90, 1, 3650),
            deleted_retention_days: number("NOTIFICATION_DELETED_RETENTION_DAYS", 7, 1, 365),
            email_max_attempts: number("NOTIFICATION_EMAIL_MAX_ATTEMPTS", 8, 1, 20),
            delivery_poll_seconds: number("NOTIFICATION_DELIVERY_POLL_SECONDS", 5, 1, 60),
            poll_interval_seconds: number("NOTIFICATION_POLL_INTERVAL_SECONDS", 60, 5, 3600),
            due_soon_seconds: number("NOTIFICATION_DUE_SOON_SECONDS", 86400, 60, 2592000),
            batch_size: number("NOTIFICATION_BATCH_SIZE", 100, 1, 1000),
        }
    }
}

#[derive(Clone)]
pub struct ExecutionConfig {
    pub allowed_hosts: Vec<String>,
    pub poll_interval_ms: u64,
    pub max_parallel_nodes: usize,
}

impl ExecutionConfig {
    fn from_env() -> Self {
        let allowed_hosts: Vec<_> = optional("EXECUTION_HTTP_ALLOWED_HOSTS")
            .unwrap_or_default()
            .split(',')
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_ascii_lowercase)
            .collect();
        for host in &allowed_hosts {
            assert!(
                host.len() <= 253
                    && host.contains('.')
                    && host.split('.').all(|label| !label.is_empty()
                        && label.len() <= 63
                        && !label.starts_with('-')
                        && !label.ends_with('-')
                        && label
                            .bytes()
                            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-'))
                    && host.parse::<std::net::IpAddr>().is_err(),
                "EXECUTION_HTTP_ALLOWED_HOSTS must contain exact DNS names separated by commas"
            );
        }
        Self {
            allowed_hosts,
            poll_interval_ms: number("EXECUTION_POLL_INTERVAL_MS", 1000, 100, 60000),
            max_parallel_nodes: number("EXECUTION_MAX_PARALLEL_NODES", 4, 1, 64) as usize,
        }
    }
}

#[derive(Clone)]
pub struct AuditConfig {
    pub spool_dir: std::path::PathBuf,
    pub poll_interval_ms: u64,
    pub batch_size: u64,
    pub retry_base_ms: u64,
    pub retry_max_ms: u64,
    pub operation_timeout_ms: u64,
    pub alert_pending_count: u64,
    pub alert_oldest_seconds: u64,
    pub alert_attempts: u64,
    pub alert_interval_seconds: u64,
    pub monitor_token: Option<String>,
    pub alert_webhook_url: Option<url::Url>,
}

impl AuditConfig {
    fn from_env() -> Self {
        let monitor_token = optional("AUDIT_MONITOR_TOKEN");
        assert!(
            monitor_token.as_ref().is_none_or(|token| token.len() >= 32),
            "AUDIT_MONITOR_TOKEN must contain at least 32 bytes"
        );
        let alert_webhook_url = optional("AUDIT_ALERT_WEBHOOK_URL").map(|value| {
            let url = url::Url::parse(&value).expect("Invalid AUDIT_ALERT_WEBHOOK_URL");
            assert!(
                url.scheme() == "https"
                    && url.host().is_some()
                    && url.username().is_empty()
                    && url.password().is_none()
                    && url.fragment().is_none(),
                "AUDIT_ALERT_WEBHOOK_URL must be HTTPS without credentials or fragment"
            );
            url
        });
        let result = Self {
            spool_dir: optional("AUDIT_SPOOL_DIR")
                .unwrap_or_else(|| ".audit-spool".to_owned())
                .into(),
            poll_interval_ms: number("AUDIT_POLL_INTERVAL_MS", 1000, 100, 60000),
            batch_size: number("AUDIT_BATCH_SIZE", 100, 1, 1000),
            retry_base_ms: number("AUDIT_RETRY_BASE_MS", 1000, 100, 60000),
            retry_max_ms: number("AUDIT_RETRY_MAX_MS", 60000, 1000, 3600000),
            operation_timeout_ms: number("AUDIT_OPERATION_TIMEOUT_MS", 5000, 100, 60000),
            alert_pending_count: number("AUDIT_ALERT_PENDING_COUNT", 1000, 1, 10000000),
            alert_oldest_seconds: number("AUDIT_ALERT_OLDEST_SECONDS", 300, 1, 86400),
            alert_attempts: number("AUDIT_ALERT_ATTEMPTS", 5, 1, 1000),
            alert_interval_seconds: number("AUDIT_ALERT_INTERVAL_SECONDS", 60, 10, 86400),
            monitor_token,
            alert_webhook_url,
        };
        assert!(
            result.retry_max_ms >= result.retry_base_ms,
            "AUDIT_RETRY_MAX_MS must be at least AUDIT_RETRY_BASE_MS"
        );
        result
    }
}

fn optional(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

fn number(name: &str, default: u64, minimum: u64, maximum: u64) -> u64 {
    let value = optional(name)
        .map(|value| {
            value
                .parse::<u64>()
                .unwrap_or_else(|_| panic!("{name} must be an integer"))
        })
        .unwrap_or(default);
    assert!(
        (minimum..=maximum).contains(&value),
        "{name} is outside the allowed range"
    );
    value
}

#[derive(Clone)]
pub struct SmtpConfig {
    pub host: String,
    pub port: u16,
    pub security: SmtpSecurity,
    pub username: String,
    pub password: String,
    pub from: lettre::message::Mailbox,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SmtpSecurity {
    Tls,
    Starttls,
}

#[derive(Clone)]
pub struct TaskConfig {
    pub attachment_max_bytes: usize,
}

impl Default for TaskConfig {
    fn default() -> Self {
        Self {
            attachment_max_bytes: 5 * 1024 * 1024,
        }
    }
}

impl TaskConfig {
    fn from_env() -> Self {
        Self {
            attachment_max_bytes: number(
                "TASK_ATTACHMENT_MAX_BYTES",
                5 * 1024 * 1024,
                1,
                crate::modules::task::domain::attachment::MAX_ATTACHMENT_BYTES as u64,
            ) as usize,
        }
    }
}

impl AppConfig {
    pub fn from_env() -> Self {
        dotenvy::dotenv().expect("Failed to load .env");

        let (smtp_security, smtp_port) = smtp_connection(
            &std::env::var("SMTP_SECURITY").unwrap_or_else(|_| "tls".to_owned()),
            std::env::var("SMTP_PORT").ok().as_deref(),
        )
        .expect("Invalid SMTP connection settings");

        let jwt_secret = required("JWT_SECRET");

        assert!(
            jwt_secret.len() >= 32,
            "JWT_SECRET must contain at least 32 bytes"
        );

        let public_app_url = public_app_url(&required("PUBLIC_APP_URL")).expect(
            "PUBLIC_APP_URL must be an HTTPS origin \
                     (HTTP allowed only for loopback development)",
        );

        let bind_addr = std::env::var("BIND_ADDR")
            .unwrap_or_else(|_| "127.0.0.1:8080".to_owned())
            .parse()
            .expect("BIND_ADDR must be a valid socket address");

        let mongodb_uri =
            std::env::var("MONGODB_URI").unwrap_or_else(|_| "mongodb://127.0.0.1:27017".to_owned());

        let mongodb_database =
            std::env::var("MONGODB_DATABASE").unwrap_or_else(|_| "ai_workflow".to_owned());

        let cookie_secure = std::env::var("COOKIE_SECURE")
            .unwrap_or_else(|_| "true".to_owned())
            .parse()
            .expect("COOKIE_SECURE must be true or false");

        Self {
            github_oauth: oauth::GitHubOAuthConfig::from_env(),
            oauth_providers: [
                oauth::OAuth2ProviderConfig::from_env(
                    "google",
                    "/api/oauth/google/callback",
                    "https://accounts.google.com/o/oauth2/v2/auth",
                    "https://oauth2.googleapis.com/token",
                    "https://openidconnect.googleapis.com/v1/userinfo",
                    "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile https://www.googleapis.com/auth/spreadsheets",
                ),
                oauth::OAuth2ProviderConfig::from_env(
                    "microsoft",
                    "/api/oauth/microsoft/callback",
                    "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
                    "https://login.microsoftonline.com/common/oauth2/v2.0/token",
                    "https://graph.microsoft.com/v1.0/me",
                    "offline_access User.Read Mail.Send Calendars.ReadWrite",
                ),
            ]
            .into_iter()
            .flatten()
            .collect(),
            trigger: TriggerConfig {
                delivery_retention_days: number("TRIGGER_DELIVERY_RETENTION_DAYS", 30, 1, 365),
                webhook_max_body_bytes: number(
                    "TRIGGER_WEBHOOK_MAX_BODY_BYTES",
                    1048576,
                    1024,
                    16777216,
                ),
                webhook_requests_per_window: number(
                    "TRIGGER_WEBHOOK_REQUESTS_PER_WINDOW",
                    300,
                    1,
                    10000,
                ),
                poll_interval_seconds: number("TRIGGER_POLL_INTERVAL_SECONDS", 5, 1, 60),
                batch_size: number("TRIGGER_BATCH_SIZE", 50, 1, 200),
            },
            ai: ai::AiConfig::from_env(),
            retention: retention::RetentionConfig::from_env(),
            prediction: PredictionConfig::from_env(),
            notification: NotificationConfig::from_env(),
            task: TaskConfig::from_env(),
            audit: AuditConfig::from_env(),
            execution: ExecutionConfig::from_env(),
            credential_encryption_key: credential_key(),
            node_types_dir: optional("NODE_TYPES_DIR")
                .unwrap_or_else(|| "resources/node-types".to_owned())
                .into(),
            google_client_id: std::env::var("GOOGLE_CLIENT_ID")
                .ok()
                .map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty()),
            bind_addr,
            mongodb_uri,
            mongodb_database,
            jwt_secret,
            public_app_url,
            smtp: SmtpConfig {
                host: required("SMTP_HOST"),
                port: smtp_port,
                security: smtp_security,
                username: required("SMTP_USERNAME"),
                password: required("SMTP_PASSWORD"),
                from: required("SMTP_FROM")
                    .parse()
                    .expect("SMTP_FROM must be a valid mailbox"),
            },
            cookie_secure,
        }
    }
}

fn smtp_connection(
    security: &str,
    port: Option<&str>,
) -> Result<(SmtpSecurity, u16), &'static str> {
    let security = match security.trim().to_ascii_lowercase().as_str() {
        "tls" => SmtpSecurity::Tls,
        "starttls" => SmtpSecurity::Starttls,
        _ => return Err("SMTP_SECURITY must be tls or starttls"),
    };

    let port = match port {
        Some(value) => value
            .trim()
            .parse::<u16>()
            .ok()
            .filter(|port| *port != 0)
            .ok_or("SMTP_PORT must be an integer between 1 and 65535")?,
        None => match security {
            SmtpSecurity::Tls => 465,
            SmtpSecurity::Starttls => 587,
        },
    };

    Ok((security, port))
}

fn required(name: &str) -> String {
    let value = std::env::var(name).unwrap_or_else(|_| panic!("{name} must be configured"));

    assert!(!value.trim().is_empty(), "{name} must not be empty");

    value
}

fn public_app_url(value: &str) -> Result<url::Url, &'static str> {
    let url = url::Url::parse(value).map_err(|_| "Invalid URL")?;

    let local = match url.host() {
        Some(url::Host::Domain(host)) => host.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    };

    let valid_scheme = url.scheme() == "https" || (url.scheme() == "http" && local);

    if url.host().is_none()
        || !valid_scheme
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
    {
        return Err("Expected HTTPS origin or loopback HTTP origin");
    }

    Ok(url)
}

fn credential_key() -> [u8; 32] {
    let mut key = [0_u8; 32];
    hex::decode_to_slice(required("CREDENTIAL_ENCRYPTION_KEY"), &mut key)
        .expect("CREDENTIAL_ENCRYPTION_KEY must be 64 hexadecimal characters");
    assert!(
        key.iter().any(|byte| *byte != 0),
        "CREDENTIAL_ENCRYPTION_KEY must not be all zero"
    );
    key
}

#[derive(Clone)]
pub struct PredictionConfig {
    pub worker_count: u64,
    pub queue_scan_limit: u64,
    pub scheduling_overhead_ms: u64,
    pub lookback_days: u64,
    pub sample_limit: u64,
    pub minimum_samples: u64,
}

impl PredictionConfig {
    fn from_env() -> Self {
        let sample_limit = number("PREDICTION_SAMPLE_LIMIT", 100, 5, 200);
        Self {
            worker_count: number("PREDICTION_WORKER_COUNT", 1, 1, 64),
            queue_scan_limit: number("PREDICTION_QUEUE_SCAN_LIMIT", 100, 1, 1000),
            scheduling_overhead_ms: number("PREDICTION_SCHEDULING_OVERHEAD_MS", 50, 0, 60000),
            lookback_days: number("PREDICTION_LOOKBACK_DAYS", 90, 1, 365),
            minimum_samples: number("PREDICTION_MINIMUM_SAMPLES", 5, 3, sample_limit),
            sample_limit,
        }
    }
}

#[derive(Clone)]
pub struct TriggerConfig {
    pub delivery_retention_days: u64,
    pub webhook_max_body_bytes: u64,
    pub webhook_requests_per_window: u64,
    pub poll_interval_seconds: u64,
    pub batch_size: u64,
}
