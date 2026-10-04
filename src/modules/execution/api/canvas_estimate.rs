use axum::{
    Router,
    extract::{DefaultBodyLimit, Path, State},
    http::HeaderMap,
    response::{IntoResponse, Response},
    routing::post,
};

use crate::api::routes::{
    request_auth::user,
    response::{ApiError, ApiJson, success},
};
use crate::{
    app::state::AppState,
    modules::{
        execution::{
            application::canvas_estimate_service::CanvasEstimateService,
            domain::canvas_estimate::CanvasEstimateRequest,
        },
        workflow::application::workflow_repository::WorkflowRepositoryError as Error,
    },
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/api/workspaces/{workspace_id}/canvas/estimate",
            post(estimate),
        )
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024))
        .layer(axum::middleware::from_fn(
            crate::api::routes::no_store::no_store,
        ))
}

async fn estimate(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(workspace): Path<String>,
    ApiJson(body): ApiJson<CanvasEstimateRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workspace = workspace.parse().map_err(|_| Error::InvalidInput)?;
    Ok(success(
        CanvasEstimateService::estimate(&s.canvas_estimate_service(), workspace, actor, body)
            .await?,
    )
    .into_response())
}
