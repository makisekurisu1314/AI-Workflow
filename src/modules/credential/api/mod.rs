pub(crate) mod credentials;
mod oauth;

pub mod dto;

use crate::app::state::AppState;
use axum::Router;

pub fn router() -> Router<AppState> {
    Router::new()
        .merge(credentials::router())
        .merge(oauth::router())
}
