use super::{error, repair_error, service};
use crate::{
    api::routes::{
        request_auth::user,
        response::{ApiError, ApiJson, success},
    },
    app::state::AppState,
    modules::{
        ai::{
            workflow_draft::DraftError,
            workflow_edit::{self, ConfirmEditInput, EditInput},
        },
        workflow::api::dto::canvas_response::CanvasResponse,
    },
    shared::types::id::WorkflowId,
};
use axum::{
    Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
};

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route("/api/workflows/{workflow_id}/ai/edits", post(generate))
        .route(
            "/api/workflows/{workflow_id}/ai/edits/confirm",
            post(confirm),
        )
}

fn id(value: String) -> Result<WorkflowId, ApiError> {
    value.parse().map_err(|_| error("AI_INVALID_INPUT"))
}

async fn generate(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(input): ApiJson<EditInput>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    if !s
        .rate_limiter
        .allow_with_limit(format!("ai_draft:{actor}"), 10)
    {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "AI_DRAFT_RATE_LIMITED",
            "Too many draft generation requests",
        ));
    }
    let preview =
        workflow_edit::generate(service(&s)?, &s.canvas_service(), id(value)?, actor, input)
            .await
            .map_err(|err| match err {
                DraftError::Ai(failure) => failure.into(),
                DraftError::RepairFailed(details) => repair_error(details),
                DraftError::Workflow(err) => err.into(),
            })?;
    Ok(success(preview).into_response())
}

async fn confirm(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(input): ApiJson<ConfirmEditInput>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workflow = workflow_edit::confirm(&s.canvas_service(), id(value)?, actor, input).await?;
    Ok(success(CanvasResponse::for_actor(workflow, &s, actor).await).into_response())
}
