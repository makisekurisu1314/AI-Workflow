use crate::{
    api::routes::{
        request_auth::user,
        response::{ApiError, ApiJson, success},
    },
    app::state::AppState,
    modules::{
        execution::{
            api::dto::execution_response::ExecutionResponse,
            application::{
                execution_repository::ExecutionError as Error, execution_service::ExecutionService,
            },
        },
        trigger::domain::delivery::DeliveryStatus,
    },
    shared::types::id::{NodeId, WebhookDeliveryId, WorkflowId},
};
use axum::{
    Router,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::Deserialize;

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/api/workflows/{workflow_id}/webhook-deliveries",
            get(list_workflow),
        )
        .route(
            "/api/workflows/{workflow_id}/triggers/{node_id}/deliveries",
            get(list),
        )
        .route(
            "/api/workflows/{workflow_id}/triggers/{node_id}/deliveries/{delivery_id}",
            get(detail),
        )
        .route(
            "/api/workflows/{workflow_id}/triggers/{node_id}/deliveries/{delivery_id}/retry",
            post(retry),
        )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListQuery {
    before: Option<WebhookDeliveryId>,
    status: Option<DeliveryStatus>,
    limit: Option<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RetryRequest {
    revision: i64,
    request_key: String,
}

async fn list(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((workflow, node)): Path<(String, String)>,
    query: Result<Query<ListQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    list_deliveries(s, headers, workflow, Some(node), query).await
}

async fn list_workflow(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(workflow): Path<String>,
    query: Result<Query<ListQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    list_deliveries(s, headers, workflow, None, query).await
}

async fn list_deliveries(
    s: AppState,
    headers: HeaderMap,
    workflow: String,
    node: Option<String>,
    query: Result<Query<ListQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workflow: WorkflowId = workflow.parse().map_err(|_| Error::InvalidInput)?;
    let node = node
        .as_deref()
        .map(str::parse::<NodeId>)
        .transpose()
        .map_err(|_| Error::InvalidInput)?;
    let Query(query) = query.map_err(|_| Error::InvalidInput)?;
    Ok(success(
        s.trigger_repository
            .deliveries(
                workflow,
                node,
                actor,
                query.before,
                query.status,
                query.limit.unwrap_or(20),
            )
            .await?,
    )
    .into_response())
}

async fn detail(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((workflow, node, delivery)): Path<(String, String, String)>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workflow = workflow.parse().map_err(|_| Error::InvalidInput)?;
    let node = node.parse().map_err(|_| Error::InvalidInput)?;
    let delivery = delivery.parse().map_err(|_| Error::InvalidInput)?;
    Ok(success(
        s.trigger_repository
            .delivery(workflow, node, actor, delivery)
            .await?,
    )
    .into_response())
}

async fn retry(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((workflow, node, delivery)): Path<(String, String, String)>,
    ApiJson(body): ApiJson<RetryRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workflow = workflow.parse().map_err(|_| Error::InvalidInput)?;
    let node = node.parse().map_err(|_| Error::InvalidInput)?;
    let delivery = delivery.parse().map_err(|_| Error::InvalidInput)?;
    let record = s
        .trigger_repository
        .delivery(workflow, node, actor, delivery)
        .await?;
    let execution = record.execution_id.ok_or(Error::Conflict)?;
    let result = ExecutionService::retry(
        &s.execution_service(),
        execution,
        actor,
        body.revision,
        None,
        body.request_key,
    )
    .await?;
    Ok((
        StatusCode::ACCEPTED,
        success(ExecutionResponse::for_actor(result, &s, actor).await),
    )
        .into_response())
}
