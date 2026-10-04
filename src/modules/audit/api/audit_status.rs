use axum::{
    extract::State,
    http::{HeaderMap, StatusCode, header::AUTHORIZATION},
    response::{IntoResponse, Response},
};

use crate::{
    api::routes::response::{ApiError, success},
    app::state::AppState,
};

pub async fn get(State(s): State<AppState>, headers: HeaderMap) -> Result<Response, ApiError> {
    let token = headers
        .get(AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .unwrap_or("");
    if !s.audit_monitor.authorized(token) {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "INVALID_CREDENTIALS",
            "Invalid monitoring credentials",
        ));
    }
    let status = s.audit_monitor.status();
    let code = if status.healthy {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    Ok((code, [("cache-control", "no-store")], success(status)).into_response())
}
