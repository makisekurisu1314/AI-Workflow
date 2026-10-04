use crate::{
    api::routes::response::{ApiError, success},
    app::state::AppState,
};
use axum::{
    Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
};

pub fn router() -> Router<AppState> {
    Router::new().route("/api/internal/retention/status", get(status))
}

async fn status(State(state): State<AppState>, headers: HeaderMap) -> Result<Response, ApiError> {
    let token = headers
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .unwrap_or("");
    if !state.audit_monitor.authorized(token) {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "INVALID_CREDENTIALS",
            "Invalid monitoring credentials",
        ));
    }
    let service = state.retention.as_ref().ok_or_else(|| {
        ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "RETENTION_UNAVAILABLE",
            "Retention service unavailable",
        )
    })?;
    let status = service.status();
    let code = if status.error_code.is_some() {
        StatusCode::SERVICE_UNAVAILABLE
    } else {
        StatusCode::OK
    };
    Ok((code, [("cache-control", "no-store")], success(serde_json::json!({
        "mode":service.config.mode,"execution_days":service.config.execution_days,"audit_days":service.config.audit_days,
        "batch_size_per_source":service.config.batch_size,"interval_seconds":service.config.interval_seconds,"last_cycle":status
    }))).into_response())
}
