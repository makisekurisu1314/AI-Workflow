use axum::Router;

use crate::{api::routes, app::state::AppState};

pub fn build_router(state: AppState) -> Router {
    routes::create_routes()
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            crate::modules::audit::api::audit::audit_request,
        ))
        .with_state(state)
}
