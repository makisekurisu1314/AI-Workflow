pub mod dto;

pub(crate) mod notifications;

use crate::app::state::AppState;
use axum::Router;

pub fn router() -> Router<AppState> {
    Router::new().merge(notifications::router())
}
