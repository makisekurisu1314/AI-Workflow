pub(crate) mod canvas_estimate;

pub mod dto;

pub(crate) mod executions;

use crate::app::state::AppState;
use axum::Router;

pub fn router() -> Router<AppState> {
    Router::new()
        .merge(executions::router())
        .merge(canvas_estimate::router())
}
