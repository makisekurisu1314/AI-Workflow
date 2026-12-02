use crate::{
    api::routes::{
        request_auth::user,
        response::{ApiError, ApiJson, success},
    },
    app::state::AppState,
    modules::workflow::{
        api::{dto::canvas_response::CanvasResponse, workflows::workflow_id},
        application::workflow_transfer::{self, WorkflowPackage},
    },
    shared::types::id::WorkspaceId,
};
use axum::{
    Router,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route("/api/workflows/{workflow_id}/export", get(export))
        .route("/api/workflows/{workflow_id}/duplicate", post(duplicate))
        .route(
            "/api/workspaces/{workspace_id}/workflows/import",
            post(import),
        )
        .route(
            "/api/workspaces/{workspace_id}/workflows/import/preview",
            post(preview),
        )
        .layer(DefaultBodyLimit::max(8 * 1024 * 1024))
        .layer(axum::middleware::from_fn(
            crate::api::routes::no_store::no_store,
        ))
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct DuplicateRequest {
    name: Option<String>,
}

async fn duplicate(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(input): ApiJson<DuplicateRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let source = workflow_id(&value)?;
    let workflow =
        workflow_transfer::duplicate(&s.canvas_service(), source, actor, input.name).await?;
    Ok((
        StatusCode::CREATED,
        success(CanvasResponse::for_actor(workflow, &s, actor).await),
    )
        .into_response())
}

async fn export(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workflow = workflow_id(&value)?;
    let package = workflow_transfer::export(&s.canvas_service(), workflow, actor).await?;
    let mut response = axum::Json(package).into_response();
    let filename = format!("attachment; filename=workflow-{workflow}.json");
    let disposition = axum::http::HeaderValue::from_bytes(filename.as_bytes()).map_err(|_| {
        ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "INTERNAL_ERROR",
            "Workflow service unavailable",
        )
    })?;
    response
        .headers_mut()
        .insert(header::CONTENT_DISPOSITION, disposition);
    Ok(response)
}

async fn import(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(package): ApiJson<WorkflowPackage>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workspace = value.parse::<WorkspaceId>().map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "INVALID_INPUT",
            "Invalid workflow input",
        )
    })?;
    let (workflow, reconfigure_required) =
        workflow_transfer::import(&s.canvas_service(), workspace, actor, package).await?;
    Ok((
        StatusCode::CREATED,
        success(serde_json::json!({"canvas":CanvasResponse::for_actor(workflow, &s, actor).await,"reconfigure_required":reconfigure_required})),
    )
        .into_response())
}

async fn preview(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(package): ApiJson<WorkflowPackage>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workspace = value.parse::<WorkspaceId>().map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "INVALID_INPUT",
            "Invalid workflow input",
        )
    })?;
    let preview =
        workflow_transfer::preview(&s.canvas_service(), workspace, actor, package).await?;
    Ok((StatusCode::OK, success(preview)).into_response())
}
