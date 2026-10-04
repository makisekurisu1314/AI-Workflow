pub(crate) mod analytics;

use crate::app::state::AppState;
use axum::Router;

pub fn router() -> Router<AppState> {
    Router::new().merge(analytics::router())
}
