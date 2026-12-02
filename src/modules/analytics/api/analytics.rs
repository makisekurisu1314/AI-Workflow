use crate::api::routes::{
    request_auth::user,
    response::{ApiError, ApiJson, success},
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
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use serde::Deserialize;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/analytics/workflows/{workflow_id}/nodes", get(nodes))
        .route("/api/analytics/workflows/{workflow_id}/report", get(report))
        .route(
            "/api/analytics/ai/recommendation/{workflow_id}",
            post(recommendations),
        )
        .route(
            "/api/analytics/workflows/{workflow_id}/statistics",
            get(statistics),
        )
        .route("/api/analytics/executions/trend", get(trend))
        .layer(axum::middleware::from_fn(
            crate::api::routes::no_store::no_store,
        ))
        .layer(axum::extract::DefaultBodyLimit::max(16 * 1024))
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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RecommendationRequest {
    analysis_type: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RecommendationQuery {
    entry_node_id: Option<crate::shared::types::id::NodeId>,
    version: Option<u32>,
}

async fn recommendations(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    query: Result<Query<RecommendationQuery>, axum::extract::rejection::QueryRejection>,
    ApiJson(input): ApiJson<RecommendationRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    if !s
        .rate_limiter
        .allow_with_limit(format!("ai_analytics:{actor}"), 10)
    {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "AI_ANALYTICS_RATE_LIMITED",
            "Too many analytics recommendation requests",
        ));
    }
    let workflow = value.parse().map_err(|_| Error::InvalidInput)?;
    let Query(query) = query.map_err(|_| Error::InvalidInput)?;
    let mut range = AnalyticsService::range(
        None,
        None,
        AnalyticsPeriod::Month,
        query.version,
        crate::modules::execution::domain::execution::ExecutionMode::Published,
    )?;
    range.entry_node_id = query.entry_node_id;
    let analytics = s.analytics_service();
    let statistics =
        AnalyticsService::statistics(&analytics, actor, workflow, range.clone()).await?;
    let nodes = AnalyticsService::nodes(&analytics, actor, workflow, range).await?;
    let ai =
        s.ai.as_deref()
            .ok_or_else(|| crate::modules::ai::api::error("AI_UNAVAILABLE"))?;
    let result = crate::modules::analytics::application::recommendation_service::generate(
        ai,
        statistics.workspace_id,
        workflow,
        actor,
        &input.analysis_type,
        &statistics,
        &nodes,
    )
    .await
    .map_err(crate::modules::ai::api::error)?;
    Ok(success(result).into_response())
}

async fn report(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    query: Result<Query<StatisticsQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let Query(query) = query.map_err(|_| Error::InvalidInput)?;
    let workflow = value.parse().map_err(|_| Error::InvalidInput)?;
    let mut range = AnalyticsService::range(
        query.from,
        query.to,
        AnalyticsPeriod::Month,
        query.version,
        query.mode.unwrap_or_default(),
    )?;
    range.entry_node_id = query.entry_node_id;
    let interval = match (query.from, query.to) {
        (Some(from), Some(to)) if to - from <= chrono::Duration::days(1) => AnalyticsInterval::Hour,
        _ => AnalyticsInterval::Day,
    };
    let report =
        AnalyticsService::report(&s.analytics_service(), actor, workflow, range, interval).await?;
    let mut response = axum::Json(report).into_response();
    let filename = format!("attachment; filename=workflow-{workflow}-analytics.json");
    let disposition = axum::http::HeaderValue::from_bytes(filename.as_bytes()).map_err(|_| {
        ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "INTERNAL_ERROR",
            "Analytics service unavailable",
        )
    })?;
    response
        .headers_mut()
        .insert(axum::http::header::CONTENT_DISPOSITION, disposition);
    Ok(response)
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
