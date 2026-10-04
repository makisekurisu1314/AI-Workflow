use crate::api::routes::request_auth::user;
use axum::{
    Router,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::Deserialize;

use crate::{
    api::routes::response::{ApiError, ApiJson, message, success},
    app::state::AppState,
    modules::{
        audit::application::audit,
        workflow::{
            api::dto::workflow_response::WorkflowResponse,
            application::{
                workflow_repository::WorkflowRepositoryError, workflow_service::WorkflowService,
            },
        },
        workspace::domain::WorkspacePermission,
    },
    shared::types::id::{WorkflowId, WorkspaceId},
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/api/workspaces/{workspace_id}/workflows",
            post(create).get(list),
        )
        .route(
            "/api/workflows/{workflow_id}",
            get(get_one).put(update).delete(delete),
        )
        .layer(DefaultBodyLimit::max(16 * 1024))
        .layer(axum::middleware::from_fn(
            crate::api::routes::no_store::no_store,
        ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateWorkflowRequest {
    name: String,
    description: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdateWorkflowRequest {
    name: String,
    description: Option<String>,
    revision: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DeleteWorkflowRequest {
    confirmation: String,
    revision: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WorkflowQuery {
    after: Option<String>,
    limit: Option<u32>,
}

impl From<WorkflowRepositoryError> for ApiError {
    fn from(error: WorkflowRepositoryError) -> Self {
        match error {
            WorkflowRepositoryError::AlreadyPublished => Self::new(
                StatusCode::CONFLICT,
                "WORKFLOW_ALREADY_PUBLISHED",
                "Current draft revision has already been published",
            ),
            WorkflowRepositoryError::VersionNotFound => Self::new(
                StatusCode::NOT_FOUND,
                "WORKFLOW_VERSION_NOT_FOUND",
                "Workflow version not found",
            ),
            WorkflowRepositoryError::VersionCapacity => Self::new(
                StatusCode::CONFLICT,
                "WORKFLOW_VERSION_CAPACITY",
                "Workflow version capacity reached",
            ),
            WorkflowRepositoryError::DefinitionInvalid(message) => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "INVALID_NODE_DEFINITION",
                message,
            ),
            WorkflowRepositoryError::DefinitionNotFound => Self::new(
                StatusCode::NOT_FOUND,
                "NODE_DEFINITION_NOT_FOUND",
                "Node definition not found",
            ),
            WorkflowRepositoryError::DefinitionState => Self::new(
                StatusCode::CONFLICT,
                "NODE_DEFINITION_STATE",
                "Operation is not allowed for this node definition state",
            ),
            WorkflowRepositoryError::NodeSettings(issues) => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "INVALID_NODE_SETTINGS",
                "Node configuration is invalid",
            )
            .with_details(serde_json::json!(issues)),
            WorkflowRepositoryError::InvalidGraph(message) => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "INVALID_WORKFLOW_GRAPH",
                message,
            ),
            WorkflowRepositoryError::NodeNotFound => Self::new(
                StatusCode::NOT_FOUND,
                "NODE_NOT_FOUND",
                "Node not found in workflow",
            ),
            WorkflowRepositoryError::EdgeNotFound => Self::new(
                StatusCode::NOT_FOUND,
                "EDGE_NOT_FOUND",
                "Edge not found in workflow",
            ),
            WorkflowRepositoryError::NotDraft => Self::new(
                StatusCode::CONFLICT,
                "WORKFLOW_NOT_DRAFT",
                "Workflow must be draft for this operation",
            ),
            WorkflowRepositoryError::InvalidInput => Self::new(
                StatusCode::BAD_REQUEST,
                "INVALID_INPUT",
                "Invalid workflow input",
            ),
            WorkflowRepositoryError::NotFound => Self::new(
                StatusCode::NOT_FOUND,
                "WORKFLOW_NOT_FOUND",
                "Workflow or workspace not found",
            ),
            WorkflowRepositoryError::Forbidden => Self::new(
                StatusCode::FORBIDDEN,
                "FORBIDDEN",
                "Insufficient workflow permission",
            ),
            WorkflowRepositoryError::Conflict => Self::new(
                StatusCode::CONFLICT,
                "WORKFLOW_CONFLICT",
                "Workflow or workspace changed; reload and retry",
            ),
            WorkflowRepositoryError::TransactionsRequired => Self::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "WORKFLOW_TRANSACTIONS_REQUIRED",
                "Workflow writes require MongoDB transaction support",
            ),
            WorkflowRepositoryError::Storage => Self::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "INTERNAL_ERROR",
                "Workflow service unavailable",
            ),
        }
    }
}

fn workspace_id(value: &str) -> Result<WorkspaceId, ApiError> {
    let id = value
        .parse()
        .map_err(|_| WorkflowRepositoryError::InvalidInput)?;
    audit::target("workspace", id);
    Ok(id)
}

pub(crate) fn workflow_id(value: &str) -> Result<WorkflowId, ApiError> {
    let id = value
        .parse()
        .map_err(|_| WorkflowRepositoryError::InvalidInput)?;
    audit::target("workflow", id);
    Ok(id)
}

async fn create(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(body): ApiJson<CreateWorkflowRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workflow = WorkflowService::create(
        &s.workflow_service(),
        workspace_id(&value)?,
        actor,
        body.name,
        body.description,
    )
    .await?;
    Ok((
        StatusCode::CREATED,
        success(WorkflowResponse::from(workflow)),
    )
        .into_response())
}

async fn list(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    query: Result<Query<WorkflowQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let Query(query) = query.map_err(|_| WorkflowRepositoryError::InvalidInput)?;
    let limit = query.limit.unwrap_or(100);
    if !(1..=100).contains(&limit) {
        return Err(WorkflowRepositoryError::InvalidInput.into());
    }
    let after = query
        .after
        .map(|value| {
            value
                .parse::<WorkflowId>()
                .map_err(|_| WorkflowRepositoryError::InvalidInput)
        })
        .transpose()?;
    let workflows = WorkflowService::list(
        &s.workflow_service(),
        workspace_id(&value)?,
        actor,
        after,
        limit,
    )
    .await?;
    Ok(success(
        workflows
            .into_iter()
            .map(WorkflowResponse::from)
            .collect::<Vec<_>>(),
    )
    .into_response())
}

async fn get_one(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workflow = WorkflowService::get(
        &s.workflow_service(),
        workflow_id(&value)?,
        actor,
        WorkspacePermission::ReadWorkflows,
    )
    .await?;
    Ok(success(WorkflowResponse::from(workflow)).into_response())
}

async fn update(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(body): ApiJson<UpdateWorkflowRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workflow = WorkflowService::update(
        &s.workflow_service(),
        workflow_id(&value)?,
        actor,
        body.revision,
        body.name,
        body.description,
    )
    .await?;
    Ok(success(WorkflowResponse::from(workflow)).into_response())
}

async fn delete(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(body): ApiJson<DeleteWorkflowRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let id = workflow_id(&value)?;
    if body.confirmation != "DELETE" {
        return Err(WorkflowRepositoryError::InvalidInput.into());
    }
    WorkflowService::delete(&s.workflow_service(), id, actor, body.revision).await?;
    Ok(message("Workflow deleted.").into_response())
}
