pub mod dto;

pub(crate) mod membership;

pub(crate) mod workspaces;

use crate::app::state::AppState;
use axum::Router;

pub fn router() -> Router<AppState> {
    Router::new()
        .merge(workspaces::router())
        .merge(membership::router())
}
