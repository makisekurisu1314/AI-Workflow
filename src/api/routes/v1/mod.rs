use axum::{Router, routing::get};

use crate::app::state::AppState;

pub mod health;

pub fn routes() -> Router<AppState> {
    Router::new().route("/health", get(health::get))
}
