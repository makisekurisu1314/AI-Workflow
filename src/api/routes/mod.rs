use crate::app::state::AppState;
use crate::modules::{
    analytics, audit, credential, execution, identity, node_catalog, notification, task, workflow,
    workspace,
};
use axum::Router;

pub(crate) mod no_store;
pub(crate) mod request_auth;
pub mod response;
pub mod v1;

pub fn create_routes() -> Router<AppState> {
    Router::new()
        .merge(crate::modules::ai::api::router())
        .merge(crate::modules::retention::api::router())
        .merge(crate::modules::trigger::api::router())
        .merge(analytics::api::router())
        .merge(workspace::api::router())
        .merge(workflow::api::router())
        .merge(execution::api::router())
        .merge(task::api::router())
        .merge(notification::api::router())
        .merge(credential::api::router())
        .merge(node_catalog::api::router())
        .merge(audit::api::router())
        .merge(identity::api::router())
        .nest("/api/v1", v1::routes())
}
