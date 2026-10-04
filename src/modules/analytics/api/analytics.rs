use crate::api::routes::{
    request_auth::user,
    response::{ApiError, success},
};
use crate::{
    app::state::AppState,
    modules::analytics::{
        application::{
            analytics_repository::AnalyticsError as Error, analytics_service::AnalyticsService,
        },
        domain::{AnalyticsInterval, AnalyticsPeriod},
    },
    shared::types::id::{WorkflowId, WorkspaceId},
};
use axum::{
    Router,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/analytics/workflows/{workflow_id}/nodes", get(nodes))
        .route(
            "/api/analytics/workflows/{workflow_id}/statistics",
            get(statistics),
        )
        .route("/api/analytics/executions/trend", get(trend))
        .layer(axum::middleware::from_fn(
            crate::api::routes::no_store::no_store,
        ))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StatisticsQuery {
    mode: Option<crate::modules::execution::domain::execution::ExecutionMode>,
    from: Option<DateTime<Utc>>,
    to: Option<DateTime<Utc>>,
    entry_node_id: Option<crate::shared::types::id::NodeId>,
    version: Option<u32>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TrendQuery {
    mode: Option<crate::modules::execution::domain::execution::ExecutionMode>,
    workspace_id: WorkspaceId,
    workflow_id: Option<WorkflowId>,
    from: Option<DateTime<Utc>>,
    to: Option<DateTime<Utc>>,
    entry_node_id: Option<crate::shared::types::id::NodeId>,
    version: Option<u32>,
    period: Option<AnalyticsPeriod>,
    interval: Option<AnalyticsInterval>,
}
async fn statistics(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(workflow): Path<String>,
    query: Result<Query<StatisticsQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let Query(query) = query.map_err(|_| Error::InvalidInput)?;
    let workflow = workflow.parse().map_err(|_| Error::InvalidInput)?;
    let mut range = AnalyticsService::range(
        query.from,
        query.to,
        AnalyticsPeriod::Month,
        query.version,
        query.mode.unwrap_or_default(),
    )?;
    range.entry_node_id = query.entry_node_id;
    Ok(
        success(
            AnalyticsService::statistics(&s.analytics_service(), actor, workflow, range).await?,
        )
        .into_response(),
    )
}
async fn trend(
    State(s): State<AppState>,
    headers: HeaderMap,
    query: Result<Query<TrendQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let Query(query) = query.map_err(|_| Error::InvalidInput)?;
    let period = query.period.unwrap_or(AnalyticsPeriod::Month);
    let interval = query.interval.unwrap_or(match period {
        AnalyticsPeriod::Day => AnalyticsInterval::Hour,
        AnalyticsPeriod::Year => AnalyticsInterval::Month,
        _ => AnalyticsInterval::Day,
    });
    let mut range = AnalyticsService::range(
        query.from,
        query.to,
        period,
        query.version,
        query.mode.unwrap_or_default(),
    )?;
    range.entry_node_id = query.entry_node_id;
    Ok(success(
        AnalyticsService::trend(
            &s.analytics_service(),
            actor,
            query.workspace_id,
            query.workflow_id,
            range,
            interval,
        )
        .await?,
    )
    .into_response())
}
impl From<Error> for ApiError {
    fn from(error: Error) -> Self {
        match error {
            Error::InvalidInput => Self::new(
                StatusCode::BAD_REQUEST,
                "INVALID_ANALYTICS_INPUT",
                "Invalid range, interval, version or query parameters",
            ),
            Error::NotFound => Self::new(
                StatusCode::NOT_FOUND,
                "ANALYTICS_RESOURCE_NOT_FOUND",
                "Analytics resource not found",
            ),
            Error::Forbidden => Self::new(
                StatusCode::FORBIDDEN,
                "ANALYTICS_FORBIDDEN",
                "Insufficient permissions for analytics",
            ),
            Error::Storage => Self::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "ANALYTICS_UNAVAILABLE",
                "Analytics temporarily unavailable",
            ),
        }
    }
}

async fn nodes(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(workflow): Path<String>,
    query: Result<Query<StatisticsQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let Query(query) = query.map_err(|_| Error::InvalidInput)?;
    let workflow = workflow.parse().map_err(|_| Error::InvalidInput)?;
    let mut range = AnalyticsService::range(
        query.from,
        query.to,
        AnalyticsPeriod::Month,
        query.version,
        query.mode.unwrap_or_default(),
    )?;
    range.entry_node_id = query.entry_node_id;
    Ok(
        success(AnalyticsService::nodes(&s.analytics_service(), actor, workflow, range).await?)
            .into_response(),
    )
}
