use crate::{
    api::routes::response::{ApiError, ApiJson, Success, message, success},
    app::state::AppState,
    modules::identity::{
        api::dto::{session_response::SessionResponse, user_response::UserResponse},
        application::{
            auth_service::{AuthError, AuthService, valid_token},
            user_service::UserService,
        },
        domain::auth::TokenPurpose,
    },
};

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, Query, Request, State, rejection::QueryRejection},
    http::{
        HeaderMap, HeaderValue, StatusCode,
        header::{AUTHORIZATION, CACHE_CONTROL, COOKIE, SET_COOKIE, USER_AGENT},
    },
    middleware::{self, Next},
    response::Response,
    routing::{delete, get, post, put},
};

use serde::Deserialize;

type Message = Json<Success<serde_json::Value>>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/register", post(register))
        .route("/login", post(login))
        .route("/google", post(google_login))
        .route("/refresh", post(refresh))
        .route("/logout", post(logout))
        .route("/logout-all", post(logout_all))
        .route("/verify-email", post(verify_email))
        .route("/resend-verification", post(resend_verification))
        .route("/forgot-password", post(forgot_password))
        .route("/reset-password", post(reset_password))
        .route("/confirm-email-change", post(confirm_email_change))
        .layer(DefaultBodyLimit::max(16 * 1024))
        .layer(middleware::from_fn(no_store))
}

pub fn users_router() -> Router<AppState> {
    Router::new()
        .route(
            "/me",
            get(me)
                .put(update_me)
                .layer(DefaultBodyLimit::max(192 * 1024)),
        )
        .route("/me/password", put(change_password))
        .route("/me/google", post(link_google))
        .route("/me/email", put(request_email_change))
        .route("/me/sessions", get(list_sessions))
        .route("/me/sessions/{session_id}", delete(revoke_session))
        .layer(DefaultBodyLimit::max(16 * 1024))
        .layer(middleware::from_fn(no_store))
}

async fn no_store(req: Request, next: Next) -> Response {
    let mut response = next.run(req).await;

    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));

    response
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Credentials {
    email: String,
    password: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GoogleLoginRequest {
    google_token: String,
}

async fn google_login(
    State(s): State<AppState>,
    headers: HeaderMap,
    ApiJson(body): ApiJson<GoogleLoginRequest>,
) -> Result<(HeaderMap, Message), ApiError> {
    let (user, access, refresh, expiry) =
        AuthService::google_login(&s.auth_service(), body.google_token, user_agent(&headers))
            .await?;
    Ok((
        cookie(&s, &refresh, expiry - chrono::Utc::now().timestamp()),
        success(serde_json::json!({ "access_token": access, "user": UserResponse::from(user) })),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Registration {
    name: String,
    email: String,
    password: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EmailRequest {
    email: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdateProfileRequest {
    name: String,
    avatar: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TokenRequest {
    token: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ResetRequest {
    token: String,
    password: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChangePasswordRequest {
    current_password: Option<String>,
    google_token: Option<String>,
    new_password: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LinkGoogleRequest {
    current_password: String,
    google_token: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChangeEmailRequest {
    email: String,
    current_password: Option<String>,
    google_token: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SessionQuery {
    after: Option<String>,
    limit: Option<u32>,
}

fn user_agent(headers: &HeaderMap) -> Option<String> {
    headers
        .get(USER_AGENT)
        .and_then(|value| value.to_str().ok())
        .map(|value| {
            value
                .chars()
                .filter(|ch| !ch.is_control())
                .take(512)
                .collect()
        })
}

fn cookie(s: &AppState, token: &str, age: i64) -> HeaderMap {
    let secure = if s.cookie_secure { "; Secure" } else { "" };

    let value = if age <= 0 {
        format!(
            "refresh_token=; HttpOnly; SameSite=Strict; Path=/api/auth; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT{secure}"
        )
    } else {
        format!(
            "refresh_token={token}; HttpOnly; SameSite=Strict; Path=/api/auth; Max-Age={age}{secure}"
        )
    };

    let mut headers = HeaderMap::new();

    headers.insert(
        SET_COOKIE,
        HeaderValue::from_str(&value).expect("valid refresh cookie"),
    );

    headers
}

fn refresh_cookie(headers: &HeaderMap) -> Option<String> {
    let mut token = None;

    for header in headers.get_all(COOKIE) {
        let Ok(header) = header.to_str() else {
            continue;
        };
        for cookie in header.split(';') {
            let Some((name, value)) = cookie.trim().split_once('=') else {
                continue;
            };
            if name != "refresh_token" {
                continue;
            }
            if token.is_some() {
                return None;
            }
            if !valid_token(value) {
                return None;
            }
            token = Some(value.to_owned());
        }
    }
    token
}

fn bearer_token(headers: &HeaderMap) -> Result<&str, AuthError> {
    headers
        .get(AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .ok_or(AuthError::InvalidCredentials)
}

async fn register(
    State(s): State<AppState>,
    ApiJson(x): ApiJson<Registration>,
) -> Result<(StatusCode, Message), ApiError> {
    AuthService::register(&s.auth_service(), x.name, x.email, x.password).await?;

    Ok((
        StatusCode::CREATED,
        message("Account created. Please verify your email."),
    ))
}

async fn login(
    State(s): State<AppState>,
    headers: HeaderMap,
    ApiJson(x): ApiJson<Credentials>,
) -> Result<(HeaderMap, Message), ApiError> {
    let (user, access, refresh, expiry) =
        AuthService::login(&s.auth_service(), x.email, x.password, user_agent(&headers)).await?;

    let max_age = expiry - chrono::Utc::now().timestamp();

    Ok((
        cookie(&s, &refresh, max_age),
        success(serde_json::json!({
            "access_token": access,
            "user": UserResponse::from(user)
        })),
    ))
}

async fn refresh(
    State(s): State<AppState>,
    headers: HeaderMap,
) -> Result<(HeaderMap, Message), ApiError> {
    let token = refresh_cookie(&headers).ok_or(AuthError::InvalidCredentials)?;

    let (access, refresh, expiry) = AuthService::refresh(&s.auth_service(), token).await?;

    let max_age = expiry - chrono::Utc::now().timestamp();

    Ok((
        cookie(&s, &refresh, max_age),
        success(serde_json::json!({
            "access_token": access
        })),
    ))
}

async fn logout(
    State(s): State<AppState>,
    headers: HeaderMap,
) -> Result<(HeaderMap, Message), ApiError> {
    AuthService::logout(
        &s.auth_service(),
        refresh_cookie(&headers).unwrap_or_default(),
    )
    .await?;

    Ok((cookie(&s, "", 0), message("Logout successful.")))
}

async fn me(
    State(s): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Success<UserResponse>>, ApiError> {
    let token = bearer_token(&headers)?;
    let auth = AuthService::authenticate(&s.auth_service(), token).await?;
    let user = auth.user;

    Ok(success(UserResponse::from(user)))
}

async fn update_me(
    State(s): State<AppState>,
    headers: HeaderMap,
    ApiJson(body): ApiJson<UpdateProfileRequest>,
) -> Result<Json<Success<UserResponse>>, ApiError> {
    let user = AuthService::update_profile(
        &s.auth_service(),
        bearer_token(&headers)?,
        body.name,
        body.avatar,
    )
    .await?;
    Ok(success(UserResponse::from(user)))
}

async fn logout_all(
    State(s): State<AppState>,
    headers: HeaderMap,
) -> Result<(HeaderMap, Message), ApiError> {
    let token = bearer_token(&headers)?;
    let auth = AuthService::authenticate(&s.auth_service(), token).await?;
    let user = auth.user;

    AuthService::logout_all(&s.auth_service(), &user).await?;

    Ok((cookie(&s, "", 0), message("All sessions revoked.")))
}

async fn resend_verification(
    State(s): State<AppState>,
    ApiJson(x): ApiJson<EmailRequest>,
) -> Result<(StatusCode, Message), ApiError> {
    AuthService::send_token(&s.auth_service(), x.email, TokenPurpose::EmailVerification).await?;

    Ok((
        StatusCode::ACCEPTED,
        message("If the account is eligible, a verification email will be sent."),
    ))
}

async fn forgot_password(
    State(s): State<AppState>,
    ApiJson(x): ApiJson<EmailRequest>,
) -> Result<(StatusCode, Message), ApiError> {
    AuthService::send_token(&s.auth_service(), x.email, TokenPurpose::PasswordReset).await?;

    Ok((
        StatusCode::ACCEPTED,
        message("If the account is eligible, a password reset email will be sent."),
    ))
}

async fn verify_email(
    State(s): State<AppState>,
    ApiJson(x): ApiJson<TokenRequest>,
) -> Result<Message, ApiError> {
    AuthService::verify_email(&s.auth_service(), x.token).await?;

    Ok(message("Email verified successfully."))
}

async fn reset_password(
    State(s): State<AppState>,
    ApiJson(x): ApiJson<ResetRequest>,
) -> Result<Message, ApiError> {
    AuthService::reset_password(&s.auth_service(), x.token, x.password).await?;

    Ok(message("Password reset successfully."))
}

async fn change_password(
    State(s): State<AppState>,
    headers: HeaderMap,
    ApiJson(body): ApiJson<ChangePasswordRequest>,
) -> Result<(HeaderMap, Message), ApiError> {
    UserService::change_password(
        &s.user_service(),
        bearer_token(&headers)?,
        body.current_password,
        body.google_token,
        body.new_password,
    )
    .await?;

    Ok((
        cookie(&s, "", 0),
        message("Password changed; sign in again."),
    ))
}

async fn link_google(
    State(s): State<AppState>,
    headers: HeaderMap,
    ApiJson(body): ApiJson<LinkGoogleRequest>,
) -> Result<(HeaderMap, Message), ApiError> {
    UserService::link_google(
        &s.user_service(),
        bearer_token(&headers)?,
        body.current_password,
        body.google_token,
    )
    .await?;

    Ok((
        cookie(&s, "", 0),
        message("Google account linked; sign in again."),
    ))
}

async fn request_email_change(
    State(s): State<AppState>,
    headers: HeaderMap,
    ApiJson(body): ApiJson<ChangeEmailRequest>,
) -> Result<(StatusCode, Message), ApiError> {
    UserService::request_email_change(
        &s.user_service(),
        bearer_token(&headers)?,
        body.email,
        body.current_password,
        body.google_token,
    )
    .await?;

    Ok((
        StatusCode::ACCEPTED,
        message("Verification email queued for the new address."),
    ))
}

async fn confirm_email_change(
    State(s): State<AppState>,
    ApiJson(body): ApiJson<TokenRequest>,
) -> Result<(HeaderMap, Message), ApiError> {
    UserService::confirm_email_change(&s.user_service(), body.token).await?;

    Ok((cookie(&s, "", 0), message("Email changed; sign in again.")))
}

async fn list_sessions(
    State(s): State<AppState>,
    headers: HeaderMap,
    query: Result<Query<SessionQuery>, QueryRejection>,
) -> Result<Message, ApiError> {
    let Query(query) = query.map_err(|_| AuthError::InvalidInput)?;

    let (sessions, next_cursor, current_session_id) = UserService::list_sessions(
        &s.user_service(),
        bearer_token(&headers)?,
        query.after,
        query.limit.unwrap_or(20),
    )
    .await?;

    let sessions: Vec<_> = sessions
        .into_iter()
        .map(|session| SessionResponse::new(session, &current_session_id))
        .collect();

    Ok(success(serde_json::json!({
        "sessions": sessions,
        "next_cursor": next_cursor
    })))
}

async fn revoke_session(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(session_id): Path<String>,
) -> Result<(HeaderMap, Message), ApiError> {
    let is_current =
        UserService::revoke_session(&s.user_service(), bearer_token(&headers)?, session_id).await?;
    let headers = if is_current {
        cookie(&s, "", 0)
    } else {
        HeaderMap::new()
    };

    Ok((headers, message("Session revoked.")))
}
