pub(crate) mod audit;

pub(crate) mod audit_status;
pub(crate) mod workspace_activity;

use crate::app::state::AppState;
use axum::Router;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/api/internal/audit/status",
            axum::routing::get(audit_status::get),
        )
        .route(
            "/api/workspaces/{workspace_id}/activity",
            axum::routing::get(workspace_activity::list),
        )
}
