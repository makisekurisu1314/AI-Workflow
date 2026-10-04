pub(crate) mod audit;

pub(crate) mod audit_status;

use crate::app::state::AppState;
use axum::Router;

pub fn router() -> Router<AppState> {
    Router::new().route(
        "/api/internal/audit/status",
        axum::routing::get(audit_status::get),
    )
}
