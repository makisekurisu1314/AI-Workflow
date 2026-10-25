pub(crate) mod canvas;

pub mod dto;

pub(crate) mod workflow_transfer;
pub(crate) mod workflow_versions;

pub(crate) mod workflows;

use crate::app::state::AppState;
use axum::Router;

pub fn router() -> Router<AppState> {
    Router::new()
        .merge(workflows::router())
        .merge(workflow_versions::router())
        .merge(workflow_transfer::router())
        .merge(canvas::router())
}
