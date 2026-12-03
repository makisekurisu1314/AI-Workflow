use crate::{
    modules::{
        audit::{
            application::audit::{self, record},
            domain::{AuditEvent, AuditOutcome, action},
        },
        identity::{
            application::user_repository::UserRepositoryError,
            domain::{
                auth::TokenPurpose,
                user::{RefreshSession, User},
            },
            infrastructure::{jwt_service::Claims, password_service},
        },
    },
    platform::mail::{EmailJob, EmailTask},
    shared::types::id::UserId,
};

use chrono::{Duration, Utc};
use sha2::{Digest, Sha256};

pub struct AuthenticatedUser {
    pub user: User,
    pub claims: Claims,
}

pub struct AuthService;

fn valid_avatar(value: &str) -> bool {
    use base64::{Engine, engine::general_purpose::STANDARD};

    if value.is_empty() {
        return true;
    }
    if value.len() > 180_000 {
        return false;
    }
    let Some((kind, encoded)) = value.split_once(",") else {
        return false;
    };
    let Ok(bytes) = STANDARD.decode(encoded) else {
        return false;
    };
    match kind {
        "data:image/png;base64" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "data:image/jpeg;base64" => bytes.starts_with(b"\xff\xd8\xff"),
        "data:image/webp;base64" => {
            bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(&b"WEBP"[..])
        }
        _ => false,
    }
}

impl AuthService {
    pub async fn update_profile(
        s: &AuthServiceDependencies,
        token: &str,
        name: String,
        avatar: Option<String>,
    ) -> Result<User, AuthError> {
        let auth = Self::authenticate(s, token).await?;
        let user = auth.user;

        let name = name.trim();

        if name.is_empty()
            || name.chars().count() > 100
            || avatar.as_deref().is_some_and(|value| !valid_avatar(value))
        {
            return Err(AuthError::InvalidInput);
        }

        let updated = s
            .user_repository
            .update_profile(user.id, name, avatar.as_deref())
            .await
            .map_err(|_| AuthError::Storage)?
            .ok_or(AuthError::InvalidCredentials)?;

        Ok(updated)
    }

    pub async fn register(
        s: &AuthServiceDependencies,
        name: String,
        email: String,
        password: String,
    ) -> Result<User, AuthError> {
        let email = normalize_email(&email)?;
        let name = name.trim().to_owned();

        if name.is_empty() || name.chars().count() > 100 || !valid_password(&password) {
            return Err(AuthError::InvalidInput);
        }

        if let Some(user) = s
            .user_repository
            .find_by_email(&email)
            .await
            .map_err(|_| AuthError::Storage)?
        {
            audit::target("user", user.id);
            return Err(AuthError::EmailAlreadyRegistered);
        }

        let password_hash = password_service::bounded(move || password_service::hash(&password))
            .await
            .map_err(|_| AuthError::Storage)?
            .map_err(|_| AuthError::Storage)?;

        let now = Utc::now();

        let user = User {
            avatar: None,
            id: UserId::new(),
            name,
            email,
            password_hash: Some(password_hash),
            google_sub: None,
            credential_version: None,
            session_version: None,
            email_verified: false,
            created_at: now,
            updated_at: now,
        };

        let user = s
            .user_repository
            .create(&user)
            .await
            .map_err(|error| match error {
                UserRepositoryError::DuplicateEmail => AuthError::EmailAlreadyRegistered,
                _ => AuthError::Storage,
            })?;

        let _ = Self::send_token(s, user.email.clone(), TokenPurpose::EmailVerification).await;

        Ok(user)
    }

    pub async fn login(
        s: &AuthServiceDependencies,
        email: String,
        password: String,
        user_agent: Option<String>,
    ) -> Result<(User, String, String, i64), AuthError> {
        let email = normalize_email(&email)?;

        if !s
            .rate_limiter
            .allow(format!("login:{}", hash_token(&email)))
        {
            return Err(AuthError::RateLimited);
        }

        if password.is_empty() {
            return Err(AuthError::InvalidInput);
        }

        if password.len() > 1024 {
            return Err(AuthError::InvalidCredentials);
        }

        let user = s
            .user_repository
            .find_by_email(&email)
            .await
            .map_err(|_| AuthError::Storage)?;

        if let Some(user) = &user {
            audit::target("user", user.id);
        }

        let hash = user.as_ref().and_then(|user| user.password_hash.clone());

        let valid = password_service::bounded(move || match hash {
            Some(hash) => password_service::verify(&password, &hash),
            None => {
                let _ = password_service::hash(&password);
                false
            }
        })
        .await
        .map_err(|_| AuthError::Storage)?;

        if !valid {
            return Err(AuthError::InvalidCredentials);
        }

        let user = user.ok_or(AuthError::InvalidCredentials)?;

        if !user.email_verified {
            return Err(AuthError::EmailNotVerified);
        }

        Self::issue_session(s, user, user_agent, "password").await
    }

    pub async fn google_login(
        s: &AuthServiceDependencies,
        token: String,
        user_agent: Option<String>,
    ) -> Result<(User, String, String, i64), AuthError> {
        if token.is_empty() || token.len() > 12000 {
            return Err(AuthError::InvalidInput);
        }

        let verifier = s
            .google_verifier
            .as_ref()
            .ok_or(AuthError::GoogleUnavailable)?;

        if !s
            .rate_limiter
            .allow(format!("google_token:{}", hash_token(&token)))
        {
            return Err(AuthError::RateLimited);
        }

        let identity = match verifier.verify(&token).await {
            Ok(identity) => identity,
            Err(error) => {
                return Err(error);
            }
        };

        if !s
            .rate_limiter
            .allow(format!("google_sub:{}", hash_token(&identity.sub)))
        {
            return Err(AuthError::RateLimited);
        }

        let existing = s
            .user_repository
            .find_by_google_sub(&identity.sub)
            .await
            .map_err(|_| AuthError::Storage)?;

        let user = if let Some(user) = existing {
            user
        } else {
            let email = normalize_email(&identity.email)?;

            if s.user_repository
                .find_by_email(&email)
                .await
                .map_err(|_| AuthError::Storage)?
                .is_some()
            {
                return Err(AuthError::AccountLinkRequired);
            }

            let name = identity.name.as_deref().unwrap_or("Google user").trim();

            let name = if name.is_empty() { "Google user" } else { name };

            let now = Utc::now();

            let candidate = User {
                avatar: None,
                id: UserId::new(),
                name: name.chars().take(100).collect(),
                email,
                password_hash: None,
                google_sub: Some(identity.sub.clone()),
                credential_version: None,
                session_version: None,
                email_verified: identity.email_verified,
                created_at: now,
                updated_at: now,
            };

            match s.user_repository.create(&candidate).await {
                Ok(user) => user,

                Err(UserRepositoryError::DuplicateEmail) => {
                    if let Some(user) = s
                        .user_repository
                        .find_by_google_sub(&identity.sub)
                        .await
                        .map_err(|_| AuthError::Storage)?
                    {
                        user
                    } else {
                        return Err(AuthError::AccountLinkRequired);
                    }
                }

                Err(_) => {
                    return Err(AuthError::Storage);
                }
            }
        };

        if !user.email_verified {
            let _ = Self::send_token(s, user.email.clone(), TokenPurpose::EmailVerification).await;

            return Err(AuthError::EmailNotVerified);
        }

        Self::issue_session(s, user, user_agent, "google").await
    }

    async fn issue_session(
        s: &AuthServiceDependencies,
        user: User,
        user_agent: Option<String>,
        method: &str,
    ) -> Result<(User, String, String, i64), AuthError> {
        audit::identify(user.id, None);
        audit::target("user", user.id);

        let now = Utc::now().timestamp();
        let expires_at = now + Duration::days(30).num_seconds();

        let refresh = new_token()?;
        let sid = new_token()?;

        let credential_tag = credential_tag(&user);

        let access = s
            .jwt_service
            .issue_access_token(user.id, &sid, &credential_tag)
            .map_err(|_| AuthError::Token)?;

        s.refresh_sessions
            .create(
                &RefreshSession {
                    token_hash: hash_token(&refresh),
                    user_id: user.id,
                    session_id: sid.clone(),
                    credential_tag,
                    expires_at,
                    revoked_at: None,
                    user_agent,
                    created_at: now,
                    last_used_at: now,
                },
                method,
            )
            .await
            .map_err(|_| AuthError::Storage)?;

        audit::identify(user.id, Some(&sid));

        Ok((user, access, refresh, expires_at))
    }

    pub async fn refresh(
        s: &AuthServiceDependencies,
        token: String,
    ) -> Result<(String, String, i64), AuthError> {
        if !valid_token(&token) {
            return Err(AuthError::InvalidCredentials);
        }

        let token_hash = hash_token(&token);

        let session = s
            .refresh_sessions
            .find_active(&token_hash)
            .await
            .map_err(|_| AuthError::Storage)?
            .ok_or(AuthError::InvalidCredentials)?;

        let user = s
            .user_repository
            .find_by_id(session.user_id)
            .await
            .map_err(|_| AuthError::Storage)?
            .ok_or(AuthError::InvalidCredentials)?;

        if !user.email_verified {
            return Err(AuthError::EmailNotVerified);
        }

        if credential_tag(&user) != session.credential_tag {
            return Err(AuthError::InvalidCredentials);
        }

        let next = new_token()?;
        let next_hash = hash_token(&next);

        s.refresh_sessions
            .rotate(&token_hash, &next_hash)
            .await
            .map_err(|_| AuthError::Storage)?
            .ok_or(AuthError::InvalidCredentials)?;

        let access = s
            .jwt_service
            .issue_access_token(
                session.user_id,
                &session.session_id,
                &session.credential_tag,
            )
            .map_err(|_| AuthError::Token)?;

        audit::identify(session.user_id, Some(&session.session_id));

        Ok((access, next, session.expires_at))
    }

    pub async fn logout(s: &AuthServiceDependencies, token: String) -> Result<(), AuthError> {
        let session = if valid_token(&token) {
            s.refresh_sessions
                .find_active(&hash_token(&token))
                .await
                .map_err(|_| AuthError::Storage)?
        } else {
            None
        };

        if let Some(session) = session {
            s.refresh_sessions
                .revoke_session(session.user_id, &session.session_id)
                .await
                .map_err(|_| AuthError::Storage)?;
            audit::identify(session.user_id, Some(&session.session_id));
        } else {
            record(
                &s.audit,
                AuditEvent::new(action::AUTH_SESSION_REVOKED, AuditOutcome::Skipped)
                    .reason("NO_ACTIVE_SESSION"),
            )
            .await;
        }

        Ok(())
    }

    pub async fn logout_all(s: &AuthServiceDependencies, user: &User) -> Result<(), AuthError> {
        let changed = s
            .user_repository
            .invalidate_sessions(user, &new_token()?)
            .await
            .map_err(|_| AuthError::Storage)?;
        if !changed {
            return Err(AuthError::InvalidCredentials);
        }
        s.refresh_sessions
            .revoke_all(user.id, Some(&credential_tag(user)))
            .await
            .map_err(|_| AuthError::Storage)?;
        Ok(())
    }

    pub async fn revoke_all(s: &AuthServiceDependencies, user_id: UserId) -> Result<(), AuthError> {
        s.refresh_sessions
            .revoke_all(user_id, None)
            .await
            .map_err(|_| AuthError::Storage)?;

        record(
            &s.audit,
            AuditEvent::new(action::AUTH_SESSIONS_REVOKED, AuditOutcome::Success)
                .target("user", user_id),
        )
        .await;

        Ok(())
    }

    pub async fn send_token(
        s: &AuthServiceDependencies,
        email: String,
        purpose: TokenPurpose,
    ) -> Result<(), AuthError> {
        let email = normalize_email(&email)?;

        if !s
            .rate_limiter
            .allow(format!("{}:{}", purpose.as_str(), hash_token(&email),))
        {
            let mut event =
                AuditEvent::new(action::EMAIL_QUEUED, AuditOutcome::Skipped).reason("RATE_LIMITED");
            event.metadata.email_purpose = Some(purpose.as_str().to_owned());
            record(&s.audit, event).await;
            return Ok(());
        }

        let job = EmailJob::new(EmailTask::Token { email, purpose });
        let event = job.event(action::EMAIL_QUEUED, AuditOutcome::Success);
        s.email_jobs.try_send(job).map_err(|_| AuthError::Storage)?;
        audit::write(&s.audit, event).await;
        Ok(())
    }

    pub async fn verify_email(s: &AuthServiceDependencies, token: String) -> Result<(), AuthError> {
        if !valid_token(&token) {
            return Err(AuthError::InvalidVerificationToken);
        }

        let token_hash = hash_token(&token);

        if !s
            .rate_limiter
            .allow(format!("consume:verification:{token_hash}"))
        {
            return Err(AuthError::RateLimited);
        }

        let consumed = s
            .user_repository
            .consume_token(TokenPurpose::EmailVerification, &token_hash, None)
            .await
            .map_err(|_| AuthError::Storage)?
            .ok_or(AuthError::InvalidVerificationToken)?;

        audit::correlate(consumed.correlation_id.as_deref());
        let user = consumed.user;

        audit::identify(user.id, None);

        Ok(())
    }

    pub async fn reset_password(
        s: &AuthServiceDependencies,
        token: String,
        password: String,
    ) -> Result<(), AuthError> {
        if !valid_token(&token) {
            return Err(AuthError::InvalidResetToken);
        }

        if !valid_password(&password) {
            return Err(AuthError::InvalidInput);
        }

        let token_hash = hash_token(&token);

        if !s.rate_limiter.allow(format!("consume:reset:{token_hash}")) {
            return Err(AuthError::RateLimited);
        }

        let password_hash = password_service::bounded(move || password_service::hash(&password))
            .await
            .map_err(|_| AuthError::Storage)?
            .map_err(|_| AuthError::Storage)?;

        let consumed = s
            .user_repository
            .consume_token(
                TokenPurpose::PasswordReset,
                &token_hash,
                Some(&password_hash),
            )
            .await
            .map_err(|_| AuthError::Storage)?
            .ok_or(AuthError::InvalidResetToken)?;

        audit::correlate(consumed.correlation_id.as_deref());
        let user = consumed.user;

        audit::identify(user.id, None);
        Self::revoke_all(s, user.id).await?;

        Ok(())
    }

    pub async fn authenticate(
        s: &AuthServiceDependencies,
        token: &str,
    ) -> Result<AuthenticatedUser, AuthError> {
        let claims = s
            .jwt_service
            .verify(token)
            .map_err(|_| AuthError::InvalidCredentials)?;

        let user_id: UserId = claims
            .sub
            .parse()
            .map_err(|_| AuthError::InvalidCredentials)?;

        let session_active = s
            .refresh_sessions
            .is_active(&claims.sid, user_id)
            .await
            .map_err(|_| AuthError::Storage)?;

        if !session_active {
            return Err(AuthError::InvalidCredentials);
        }

        let user = s
            .user_repository
            .find_by_id(user_id)
            .await
            .map_err(|_| AuthError::Storage)?
            .ok_or(AuthError::InvalidCredentials)?;

        if !user.email_verified {
            return Err(AuthError::EmailNotVerified);
        }

        if credential_tag(&user) != claims.credential_tag {
            return Err(AuthError::InvalidCredentials);
        }

        audit::identify(user.id, Some(&claims.sid));
        audit::target("user", user.id);

        Ok(AuthenticatedUser { user, claims })
    }
}

pub fn normalize_email(email: &str) -> Result<String, AuthError> {
    let email = email.trim().to_lowercase();

    if email.is_empty() || email.len() > 254 || email.parse::<lettre::Address>().is_err() {
        return Err(AuthError::InvalidInput);
    }

    Ok(email)
}

pub fn valid_token(token: &str) -> bool {
    token.len() == 64
        && token
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub fn valid_password(password: &str) -> bool {
    (8..=1024).contains(&password.len())
}

pub fn new_token() -> Result<String, AuthError> {
    let mut bytes = [0u8; 32];

    getrandom::fill(&mut bytes).map_err(|_| AuthError::Token)?;

    Ok(hex::encode(bytes))
}

pub fn hash_token(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

pub fn credential_tag(user: &User) -> String {
    let password_hash = user.password_hash.as_deref().unwrap_or("");

    let tag = match &user.credential_version {
        Some(version) => hash_token(&format!("{password_hash}:{version}")),

        None => hash_token(password_hash),
    };
    match &user.session_version {
        Some(version) => hash_token(&format!("{tag}:{version}")),
        None => tag,
    }
}

#[derive(Debug)]
pub enum AuthError {
    InvalidEmailChangeToken,
    GoogleAlreadyLinked,
    GoogleEmailMismatch,
    SessionNotFound,
    GoogleUnavailable,
    AccountLinkRequired,
    InvalidInput,
    EmailNotVerified,
    InvalidVerificationToken,
    InvalidResetToken,
    EmailAlreadyRegistered,
    InvalidCredentials,
    Storage,
    Token,
    RateLimited,
}

#[derive(Clone)]
pub struct AuthServiceDependencies {
    pub(crate) audit: std::sync::Arc<dyn crate::modules::audit::application::audit::AuditLog>,
    pub(crate) email_jobs: tokio::sync::mpsc::Sender<crate::platform::mail::EmailJob>,
    pub(crate) google_verifier: Option<std::sync::Arc<crate::modules::identity::infrastructure::google::GoogleVerifier>>,
    pub(crate) jwt_service: crate::modules::identity::infrastructure::jwt_service::JwtService,
    pub(crate) rate_limiter: std::sync::Arc<crate::platform::rate_limit::RateLimiter>,
    pub(crate) refresh_sessions: std::sync::Arc<dyn crate::modules::identity::application::refresh_session_repository::RefreshSessionRepository>,
    pub(crate) user_repository: std::sync::Arc<dyn crate::modules::identity::application::user_repository::UserRepository>,
}
