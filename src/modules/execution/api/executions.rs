use crate::{
    api::routes::{
        request_auth::user,
        response::{ApiError, ApiJson, success},
    },
    modules::{
        execution::api::dto::execution_response::{ExecutionResponse, ExecutionSummaryResponse},
        workflow::api::workflows::workflow_id,
    },
};
use crate::{
    app::state::AppState,
    modules::execution::application::{
        execution_repository::ExecutionError as Error, execution_service::ExecutionService,
    },
    shared::types::id::ExecutionId,
};
use axum::{
    Router,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Map, Value};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/workflows/{workflow_id}/estimate", post(estimate))
        .route(
            "/api/workflows/{workflow_id}/versions/{version}/estimate",
            post(estimate_published),
        )
        .route("/api/executions/{instance_id}/progress", get(progress))
        .route("/api/executions/{instance_id}/analysis", get(analysis))
        .route(
            "/api/workflows/{workflow_id}/test-runs",
            post(test_run).get(test_runs),
        )
        .route("/api/workflows/{workflow_id}/instances", post(start))
        .route("/api/workflows/{workflow_id}/executions", get(list))
        .route("/api/executions/{instance_id}", get(detail))
        .route("/api/executions/{instance_id}/cancel", post(cancel))
        .route("/api/executions/{instance_id}/retry", post(retry))
        .layer(DefaultBodyLimit::max(16 * 1024))
        .layer(axum::middleware::from_fn(
            crate::api::routes::no_store::no_store,
        ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StartRequest {
    entry_node_id: Option<crate::shared::types::id::NodeId>,
    version: u32,
    request_key: String,
    #[serde(default)]
    input: Map<String, Value>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RevisionRequest {
    revision: i64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListQuery {
    before: Option<String>,
    limit: Option<u32>,
}

fn id(value: &str) -> Result<ExecutionId, Error> {
    value.parse().map_err(|_| Error::InvalidInput)
}
async fn start(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(workflow): Path<String>,
    ApiJson(body): ApiJson<StartRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let execution = ExecutionService::start(
        &s.execution_service(),
        workflow_id(&workflow)?,
        actor,
        body.version,
        body.request_key,
        body.entry_node_id,
        body.input,
    )
    .await?;
    Ok((
        StatusCode::ACCEPTED,
        success(ExecutionResponse::for_actor(execution, &s, actor).await),
    )
        .into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RetryRequest {
    revision: i64,
    task_revision: Option<i64>,
    request_key: String,
}

async fn retry(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(instance): Path<String>,
    ApiJson(body): ApiJson<RetryRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let execution = ExecutionService::retry(
        &s.execution_service(),
        id(&instance)?,
        actor,
        body.revision,
        body.task_revision,
        body.request_key,
    )
    .await?;
    Ok((
        StatusCode::ACCEPTED,
        success(ExecutionResponse::for_actor(execution, &s, actor).await),
    )
        .into_response())
}

async fn detail(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(instance): Path<String>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let execution = ExecutionService::get(&s.execution_service(), id(&instance)?, actor).await?;
    Ok(success(ExecutionResponse::for_actor(execution, &s, actor).await).into_response())
}

async fn list(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(workflow): Path<String>,
    query: Result<Query<ListQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let Query(query) = query.map_err(|_| Error::InvalidInput)?;
    let before = query.before.as_deref().map(id).transpose()?;
    let executions = ExecutionService::list(
        &s.execution_service(),
        workflow_id(&workflow)?,
        actor,
        before,
        query.limit.unwrap_or(20),
    )
    .await?;
    let mut context = crate::api::allowed_actions::ActionContext::new(&s, actor);
    let mut items = Vec::with_capacity(executions.len());
    for execution in executions {
        items.push(
            ExecutionSummaryResponse::from(execution)
                .with_actions(&mut context, actor, None)
                .await,
        );
    }
    Ok(success(items).into_response())
}

async fn cancel(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(instance): Path<String>,
    ApiJson(body): ApiJson<RevisionRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let execution =
        ExecutionService::cancel(&s.execution_service(), id(&instance)?, actor, body.revision)
            .await?;
    Ok(success(ExecutionResponse::for_actor(execution, &s, actor).await).into_response())
}

impl From<Error> for ApiError {
    fn from(error: Error) -> Self {
        let (status, code, message) = match error {
            Error::Archived => (
                StatusCode::GONE,
                "EXECUTION_ARCHIVED",
                "Execution details have been archived",
            ),
            Error::Validation(error) => return error.into(),
            Error::InputContract(message) => {
                return Self::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "EXECUTION_INPUT_CONTRACT",
                    "Workflow input does not match its contract",
                )
                .with_details(serde_json::json!({ "message": message }));
            }
            Error::InvalidInput => (
                StatusCode::BAD_REQUEST,
                "INVALID_EXECUTION_INPUT",
                "Invalid execution input",
            ),
            Error::NotFound => (
                StatusCode::NOT_FOUND,
                "EXECUTION_RESOURCE_NOT_FOUND",
                "Execution resource not found",
            ),
            Error::Forbidden => (
                StatusCode::FORBIDDEN,
                "EXECUTION_FORBIDDEN",
                "Execution permission denied",
            ),
            Error::Conflict => (
                StatusCode::CONFLICT,
                "EXECUTION_CONFLICT",
                "Execution changed or action is unavailable; reload before retrying",
            ),
            Error::AlreadyRetried => (
                StatusCode::CONFLICT,
                "EXECUTION_ALREADY_RETRIED",
                "This run already has a retry. Open the newer run in History to continue.",
            ),
            Error::DeliveryUncertain => (
                StatusCode::CONFLICT,
                "EXECUTION_DELIVERY_UNCERTAIN",
                "Retry paused because an email or Discord message may already have been sent. Check the destination before taking further action.",
            ),
            Error::Capacity => (
                StatusCode::CONFLICT,
                "EXECUTION_CAPACITY",
                "Workspace active execution limit reached",
            ),
            Error::DraftDelivery(message) => (
                StatusCode::UNPROCESSABLE_ENTITY,
                "DRAFT_TEST_DELIVERY",
                message,
            ),
            Error::Unsupported => (
                StatusCode::UNPROCESSABLE_ENTITY,
                "EXECUTOR_UNAVAILABLE",
                "Workflow contains an unsupported node",
            ),
            Error::TransactionsRequired => (
                StatusCode::SERVICE_UNAVAILABLE,
                "TRANSACTIONS_REQUIRED",
                "MongoDB transactions are required",
            ),
            Error::Storage => (
                StatusCode::SERVICE_UNAVAILABLE,
                "EXECUTION_STORAGE_UNAVAILABLE",
                "Execution storage unavailable",
            ),
        };
        Self::new(status, code, message)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TestRunRequest {
    entry_node_id: Option<crate::shared::types::id::NodeId>,
    revision: i64,
    request_key: String,
    #[serde(default)]
    input: Map<String, Value>,
    #[serde(default)]
    delivery: crate::modules::execution::domain::draft_delivery::DraftDelivery,
}
async fn test_run(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(workflow): Path<String>,
    ApiJson(body): ApiJson<TestRunRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let execution = ExecutionService::test_run(
        &s.execution_service(),
        workflow_id(&workflow)?,
        actor,
        body.revision,
        body.request_key,
        body.entry_node_id,
        body.input,
        body.delivery,
    )
    .await?;
    Ok((
        StatusCode::ACCEPTED,
        success(ExecutionResponse::for_actor(execution, &s, actor).await),
    )
        .into_response())
}
async fn test_runs(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(workflow): Path<String>,
    query: Result<Query<ListQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let Query(query) = query.map_err(|_| Error::InvalidInput)?;
    let before = query.before.as_deref().map(id).transpose()?;
    let executions = ExecutionService::test_runs(
        &s.execution_service(),
        workflow_id(&workflow)?,
        actor,
        before,
        query.limit.unwrap_or(20),
    )
    .await?;
    let mut context = crate::api::allowed_actions::ActionContext::new(&s, actor);
    let mut items = Vec::with_capacity(executions.len());
    for execution in executions {
        items.push(
            ExecutionSummaryResponse::from(execution)
                .with_actions(&mut context, actor, None)
                .await,
        );
    }
    Ok(success(items).into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EstimateRequest {
    entry_node_id: Option<crate::shared::types::id::NodeId>,
    revision: i64,
    #[serde(default)]
    input: Map<String, Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PublishedEstimateRequest {
    entry_node_id: Option<crate::shared::types::id::NodeId>,
    #[serde(default)]
    input: Map<String, Value>,
}

async fn estimate_published(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((workflow, version)): Path<(String, String)>,
    ApiJson(body): ApiJson<PublishedEstimateRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let version = version.parse().map_err(|_| Error::InvalidInput)?;
    let result = ExecutionService::estimate_published(
        &s.execution_service(),
        workflow_id(&workflow)?,
        actor,
        version,
        None,
        body.entry_node_id,
        body.input,
    )
    .await?;
    Ok(success(result).into_response())
}

async fn progress(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(instance): Path<String>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    Ok(
        success(ExecutionService::progress(&s.execution_service(), id(&instance)?, actor).await?)
            .into_response(),
    )
}

async fn estimate(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(workflow): Path<String>,
    ApiJson(body): ApiJson<EstimateRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let result = ExecutionService::estimate(
        &s.execution_service(),
        workflow_id(&workflow)?,
        actor,
        body.revision,
        body.entry_node_id,
        body.input,
    )
    .await?;
    Ok(success(result).into_response())
}

async fn analysis(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(instance): Path<String>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let result = ExecutionService::analysis(&s.execution_service(), id(&instance)?, actor).await?;
    Ok(success(result).into_response())
}
