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
        .route(
            "/api/workspaces/activity",
            axum::routing::get(workspace_activity::list_home).layer(axum::middleware::from_fn(
                crate::api::routes::no_store::no_store,
            )),
        )
        .route(
            "/api/updates/stream",
            axum::routing::get(workspace_activity::stream).layer(axum::middleware::from_fn(
                crate::api::routes::no_store::no_store,
            )),
        )
        .route(
            "/api/workflows/{workflow_id}/activity",
            axum::routing::get(workspace_activity::list_workflow).layer(axum::middleware::from_fn(
                crate::api::routes::no_store::no_store,
            )),
        )
}
