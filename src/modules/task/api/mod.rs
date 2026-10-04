pub mod dto;

pub(crate) mod tasks;

use crate::app::state::AppState;
use axum::Router;

pub fn router() -> Router<AppState> {
    Router::new().merge(tasks::router())
}
