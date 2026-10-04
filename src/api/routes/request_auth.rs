use axum::http::{HeaderMap, header::AUTHORIZATION};

use crate::api::routes::response::ApiError;
use crate::{
    app::state::AppState,
    modules::identity::{
        application::auth_service::{AuthError, AuthService},
        domain::user::User,
    },
    shared::types::id::UserId,
};

pub(crate) async fn authenticated_user(
    s: &AppState,
    headers: &HeaderMap,
) -> Result<User, ApiError> {
    let token = headers
        .get(AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .ok_or(AuthError::InvalidCredentials)?;
    Ok(AuthService::authenticate(&s.auth_service(), token)
        .await?
        .user)
}

pub(crate) async fn user(s: &AppState, headers: &HeaderMap) -> Result<UserId, ApiError> {
    Ok(authenticated_user(s, headers).await?.id)
}
