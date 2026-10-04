pub mod dto;

pub(crate) mod node_types;

use crate::app::state::AppState;
use axum::Router;

pub fn router() -> Router<AppState> {
    Router::new().merge(node_types::router())
}
