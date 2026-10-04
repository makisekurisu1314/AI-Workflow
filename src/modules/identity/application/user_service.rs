use crate::modules::identity::application::auth_service::AuthServiceDependencies;

use crate::{
    modules::{
        audit::{
            application::audit::{self, record},
            domain::{AuditEvent, AuditOutcome, action},
        },
        identity::{
            application::{
                auth_service::{
                    AuthError, AuthService, credential_tag, hash_token, new_token, valid_password,
                    valid_token,
                },
                user_repository::UserRepositoryError,
            },
            domain::{
                auth::TokenPurpose,
                user::{RefreshSession, User},
            },
            infrastructure::password_service,
        },
    },
    platform::mail::{EmailJob, EmailTask},
};

use chrono::{Duration, Utc};

pub struct UserService;

impl UserService {
    pub async fn change_password(
        s: &UserServiceDependencies,
        token: &str,
        current_password: Option<String>,
        google_token: Option<String>,
        new_password: String,
    ) -> Result<(), AuthError> {
        let auth = AuthService::authenticate(&s.auth_service(), token).await?;
        let user = auth.user;

        if !valid_password(&new_password) {
            return Err(AuthError::InvalidInput);
        }

        Self::reauthenticate(s, &user, current_password, google_token).await?;

        let password_hash =
            password_service::bounded(move || password_service::hash(&new_password))
                .await
                .map_err(|_| AuthError::Storage)?
                .map_err(|_| AuthError::Storage)?;

        let changed = s
            .user_repository
            .change_password(&user, &password_hash, &new_token()?)
            .await
            .map_err(|_| AuthError::Storage)?;

        if !changed {
            return Err(AuthError::InvalidCredentials);
        }

        AuthService::revoke_all(&s.auth_service(), user.id).await?;

        Ok(())
    }

    pub async fn link_google(
        s: &UserServiceDependencies,
        token: &str,
        current_password: String,
        google_token: String,
    ) -> Result<(), AuthError> {
        let auth = AuthService::authenticate(&s.auth_service(), token).await?;
        let user = auth.user;

        Self::reauthenticate(s, &user, Some(current_password), None).await?;

        if google_token.is_empty() || google_token.len() > 12000 {
            return Err(AuthError::InvalidInput);
        }

        if user.google_sub.is_some() {
            return Err(AuthError::GoogleAlreadyLinked);
        }

        let verifier = s
            .google_verifier
            .as_ref()
            .ok_or(AuthError::GoogleUnavailable)?;
        let identity = verifier.verify(&google_token).await?;

        if identity.email.trim().to_lowercase() != user.email {
            return Err(AuthError::GoogleEmailMismatch);
        }

        let linked = s
            .user_repository
            .link_google(&user, &identity.sub, &new_token()?)
            .await
            .map_err(|error| match error {
                UserRepositoryError::DuplicateEmail => AuthError::GoogleAlreadyLinked,
                _ => AuthError::Storage,
            })?;

        if !linked {
            return Err(AuthError::InvalidCredentials);
        }

        AuthService::revoke_all(&s.auth_service(), user.id).await?;

        Ok(())
    }

    pub async fn request_email_change(
        s: &UserServiceDependencies,
        token: &str,
        email: String,
        current_password: Option<String>,
        google_token: Option<String>,
    ) -> Result<(), AuthError> {
        let auth = AuthService::authenticate(&s.auth_service(), token).await?;
        let user = auth.user;
        let email = email.trim().to_lowercase();

        if email == user.email
            || email.chars().count() > 254
            || email.parse::<lettre::Address>().is_err()
        {
            return Err(AuthError::InvalidInput);
        }

        Self::reauthenticate(s, &user, current_password, google_token).await?;

        if s.user_repository
            .find_by_email(&email)
            .await
            .map_err(|_| AuthError::Storage)?
            .is_some()
        {
            return Err(AuthError::EmailAlreadyRegistered);
        }

        let permit = s.email_jobs.try_reserve().map_err(|_| AuthError::Storage)?;
        let token = new_token()?;
        let expires_at =
            (Utc::now() + Duration::minutes(TokenPurpose::EmailChange.ttl_minutes())).timestamp();

        let correlation_id = ulid::Ulid::generate().to_string();
        audit::correlate(Some(&correlation_id));

        let stored = s
            .user_repository
            .request_email_change(
                &user,
                &email,
                &hash_token(&token),
                expires_at,
                &correlation_id,
            )
            .await
            .map_err(|_| AuthError::Storage)?;

        if !stored {
            return Err(AuthError::InvalidCredentials);
        }

        let job = EmailJob::new(EmailTask::EmailChange {
            email,
            token,
            user: user.id,
        });
        let event = job
            .event(action::EMAIL_QUEUED, AuditOutcome::Success)
            .target("user", user.id);
        permit.send(job);
        audit::write(&s.audit, event).await;

        Ok(())
    }

    pub async fn confirm_email_change(
        s: &UserServiceDependencies,
        token: String,
    ) -> Result<(), AuthError> {
        if !valid_token(&token) {
            return Err(AuthError::InvalidEmailChangeToken);
        }

        let token_hash = hash_token(&token);

        if !s
            .rate_limiter
            .allow(format!("consume:email_change:{token_hash}"))
        {
            return Err(AuthError::RateLimited);
        }

        let permit = s.email_jobs.try_reserve().map_err(|_| AuthError::Storage)?;

        let consumed = s
            .user_repository
            .confirm_email_change(&token_hash, &new_token()?)
            .await
            .map_err(|error| match error {
                UserRepositoryError::DuplicateEmail => AuthError::EmailAlreadyRegistered,
                _ => AuthError::Storage,
            })?
            .ok_or(AuthError::InvalidEmailChangeToken)?;

        audit::correlate(consumed.correlation_id.as_deref());
        let user = consumed.user;

        audit::identify(user.id, None);

        let job = EmailJob::new(EmailTask::EmailChanged {
            email: user.email,
            user: user.id,
        });
        let event = job
            .event(action::EMAIL_QUEUED, AuditOutcome::Success)
            .target("user", user.id);
        permit.send(job);
        audit::write(&s.audit, event).await;

        AuthService::revoke_all(&s.auth_service(), user.id).await?;

        Ok(())
    }

    pub async fn list_sessions(
        s: &UserServiceDependencies,
        token: &str,
        after: Option<String>,
        limit: u32,
    ) -> Result<(Vec<RefreshSession>, Option<String>, String), AuthError> {
        let auth = AuthService::authenticate(&s.auth_service(), token).await?;
        let user = auth.user;
        let current_session_id = auth.claims.sid;

        if !(1..=100).contains(&limit) || after.as_ref().is_some_and(|value| !valid_token(value)) {
            return Err(AuthError::InvalidInput);
        }

        let mut sessions = s
            .refresh_sessions
            .list_active(user.id, &credential_tag(&user), after.as_deref(), limit + 1)
            .await
            .map_err(|_| AuthError::Storage)?;

        let next_cursor = if sessions.len() > limit as usize {
            sessions.truncate(limit as usize);

            sessions.last().map(|session| session.session_id.clone())
        } else {
            None
        };

        Ok((sessions, next_cursor, current_session_id))
    }

    pub async fn revoke_session(
        s: &UserServiceDependencies,
        token: &str,
        session_id: String,
    ) -> Result<bool, AuthError> {
        let auth = AuthService::authenticate(&s.auth_service(), token).await?;
        let user = auth.user;
        let current_session_id = auth.claims.sid;

        if !valid_token(&session_id) {
            return Err(AuthError::InvalidInput);
        }

        audit::target("session", &session_id);

        let revoked = s
            .refresh_sessions
            .revoke_session(user.id, &session_id)
            .await
            .map_err(|_| AuthError::Storage)?;

        if !revoked {
            return Err(AuthError::SessionNotFound);
        }

        Ok(current_session_id == session_id)
    }

    async fn reauthenticate(
        s: &UserServiceDependencies,
        user: &User,
        current_password: Option<String>,
        google_token: Option<String>,
    ) -> Result<(), AuthError> {
        if !s.rate_limiter.allow(format!("reauth:{}", user.id)) {
            record(
                &s.audit,
                AuditEvent::new(action::AUTH_REAUTHENTICATED, AuditOutcome::Denied)
                    .reason("RATE_LIMITED"),
            )
            .await;
            return Err(AuthError::RateLimited);
        }

        let valid = match (current_password, google_token) {
            (Some(password), None) => {
                if password.is_empty() || password.len() > 1024 {
                    return Err(AuthError::InvalidInput);
                }

                let hash = user
                    .password_hash
                    .clone()
                    .ok_or(AuthError::InvalidCredentials)?;

                password_service::bounded(move || password_service::verify(&password, &hash))
                    .await
                    .map_err(|_| AuthError::Storage)?
            }
            (None, Some(token)) => {
                if token.is_empty() || token.len() > 12000 {
                    return Err(AuthError::InvalidInput);
                }

                let verifier = s
                    .google_verifier
                    .as_ref()
                    .ok_or(AuthError::GoogleUnavailable)?;
                let identity = verifier.verify(&token).await?;

                user.google_sub.as_deref() == Some(identity.sub.as_str())
            }
            _ => return Err(AuthError::InvalidInput),
        };

        if !valid {
            record(
                &s.audit,
                AuditEvent::new(action::AUTH_REAUTHENTICATED, AuditOutcome::Denied)
                    .reason("INVALID_CREDENTIALS"),
            )
            .await;
            return Err(AuthError::InvalidCredentials);
        }

        Ok(())
    }
}

#[derive(Clone)]
pub struct UserServiceDependencies {
    pub(crate) audit: std::sync::Arc<dyn crate::modules::audit::application::audit::AuditLog>,
    pub(crate) email_jobs: tokio::sync::mpsc::Sender<crate::platform::mail::EmailJob>,
    pub(crate) google_verifier: Option<std::sync::Arc<crate::modules::identity::infrastructure::google::GoogleVerifier>>,
    pub(crate) jwt_service: crate::modules::identity::infrastructure::jwt_service::JwtService,
    pub(crate) rate_limiter: std::sync::Arc<crate::platform::rate_limit::RateLimiter>,
    pub(crate) refresh_sessions: std::sync::Arc<dyn crate::modules::identity::application::refresh_session_repository::RefreshSessionRepository>,
    pub(crate) user_repository: std::sync::Arc<dyn crate::modules::identity::application::user_repository::UserRepository>,
}

impl UserServiceDependencies {
    pub(crate) fn auth_service(&self) -> AuthServiceDependencies {
        AuthServiceDependencies {
            audit: self.audit.clone(),
            email_jobs: self.email_jobs.clone(),
            google_verifier: self.google_verifier.clone(),
            jwt_service: self.jwt_service.clone(),
            rate_limiter: self.rate_limiter.clone(),
            refresh_sessions: self.refresh_sessions.clone(),
            user_repository: self.user_repository.clone(),
        }
    }
}
