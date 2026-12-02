use super::{
    application::AiService,
    domain::{AiDefaults, AiError, AiFeedbackInput, ConnectionInput, ValidationInput},
};
use crate::{
    api::routes::{
        request_auth::user,
        response::{ApiError, ApiJson, success},
    },
    app::state::AppState,
    shared::types::id::{AiConnectionId, WorkspaceId},
};
use axum::{
    Router,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post, put},
};

mod workflow_edits;

pub fn router() -> Router<AppState> {
    Router::new()
        .merge(workflow_edits::router())
        .route(
            "/api/workspaces/{workspace_id}/ai/workflow-drafts",
            post(generate_draft),
        )
        .route(
            "/api/workspaces/{workspace_id}/ai/workflow-drafts/confirm",
            post(confirm_draft),
        )
        .route(
            "/api/workspaces/{workspace_id}/ai/workflow-drafts/refine",
            post(refine_draft),
        )
        .route("/api/ai/providers", get(providers))
        .route(
            "/api/workspaces/{workspace_id}/ai/validate",
            post(validate_connection),
        )
        .route(
            "/api/workspaces/{workspace_id}/ai/connections",
            get(connections).post(create),
        )
        .route(
            "/api/workspaces/{workspace_id}/ai/connections/{connection_id}",
            put(update),
        )
        .route(
            "/api/workspaces/{workspace_id}/ai/defaults",
            get(defaults).put(set_defaults),
        )
        .route("/api/workspaces/{workspace_id}/ai/usage", get(usage))
        .route(
            "/api/workspaces/{workspace_id}/ai/feedback",
            post(submit_feedback),
        )
        .route(
            "/api/workspaces/{workspace_id}/ai/feedback/summary",
            get(feedback_summary),
        )
        .layer(DefaultBodyLimit::max(256 * 1024))
        .layer(axum::middleware::from_fn(
            crate::api::routes::no_store::no_store,
        ))
}

pub(crate) fn error(code: &'static str) -> ApiError {
    let status = match code {
        "AI_INVALID_INPUT" | "AI_INVALID_SCHEMA" => StatusCode::BAD_REQUEST,
        "AI_FORBIDDEN" => StatusCode::FORBIDDEN,
        "AI_NOT_FOUND" => StatusCode::NOT_FOUND,
        "AI_CONFLICT" | "AI_CONNECTION_LIMIT" | "AI_ALREADY_REQUESTED" => StatusCode::CONFLICT,
        "AI_DAILY_LIMIT" | "AI_CONCURRENCY_LIMIT" => StatusCode::TOO_MANY_REQUESTS,
        "AI_CAPABILITY_UNSUPPORTED"
        | "AI_DRAFT_NODE_UNAVAILABLE"
        | "AI_DRAFT_UNSUPPORTED"
        | "AI_DRAFT_CATALOG_TOO_LARGE" => {
            StatusCode::UNPROCESSABLE_ENTITY
        }
        "AI_AUTH_REJECTED"
        | "AI_PROVIDER_FAILED"
        | "AI_INVALID_RESPONSE"
        | "AI_INVALID_JSON"
        | "AI_SCHEMA_MISMATCH"
        | "AI_VALIDATION_FAILED"
        | "AI_INCOMPLETE_RESPONSE"
        | "AI_UNSUPPORTED_RESPONSE"
        | "AI_RESPONSE_TOO_LARGE" => StatusCode::BAD_GATEWAY,
        "AI_TIMEOUT" => StatusCode::GATEWAY_TIMEOUT,
        "AI_PROVIDER_RATE_LIMITED" => StatusCode::TOO_MANY_REQUESTS,
        _ => StatusCode::SERVICE_UNAVAILABLE,
    };
    ApiError::new(status, code, "AI request could not be completed")
}

impl From<AiError> for ApiError {
    fn from(failure: AiError) -> Self {
        let response = error(failure.code);
        match failure.provider_http_status {
            Some(status) => response.with_details(serde_json::json!({"provider_http_status": status})),
            None => response,
        }
    }
}

async fn generate_draft(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(w): Path<String>,
    ApiJson(input): ApiJson<super::workflow_draft::GenerateInput>,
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
    let preview = super::workflow_draft::generate(
        service(&s)?,
        &s.canvas_service(),
        workspace(w)?,
        actor,
        input,
    )
    .await
    .map_err(|err| match err {
        super::workflow_draft::DraftError::RepairFailed(details) => repair_error(details),
        super::workflow_draft::DraftError::Ai(failure) => failure.into(),
        super::workflow_draft::DraftError::Workflow(err) => err.into(),
    })?;
    Ok(success(preview).into_response())
}

fn repair_error(details: serde_json::Value) -> ApiError {
    ApiError::new(
        StatusCode::UNPROCESSABLE_ENTITY,
        "AI_REPAIR_FAILED",
        "AI could not produce a valid draft within the repair limit",
    )
    .with_details(details)
}

async fn confirm_draft(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(w): Path<String>,
    ApiJson(proposal): ApiJson<super::workflow_draft::DraftProposal>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workflow =
        super::workflow_draft::confirm(&s.canvas_service(), workspace(w)?, actor, proposal).await?;
    Ok((
        StatusCode::CREATED,
        success(
            crate::modules::workflow::api::dto::canvas_response::CanvasResponse::for_actor(
                workflow, &s, actor,
            )
            .await,
        ),
    )
        .into_response())
}

async fn refine_draft(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(w): Path<String>,
    ApiJson(input): ApiJson<super::workflow_draft::RefineInput>,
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
    let preview = super::workflow_draft::refine(
        service(&s)?,
        &s.canvas_service(),
        workspace(w)?,
        actor,
        input,
    )
    .await
    .map_err(|err| match err {
        super::workflow_draft::DraftError::RepairFailed(details) => repair_error(details),
        super::workflow_draft::DraftError::Ai(failure) => failure.into(),
        super::workflow_draft::DraftError::Workflow(err) => err.into(),
    })?;
    Ok(success(preview).into_response())
}
fn service(s: &AppState) -> Result<&AiService, ApiError> {
    s.ai.as_deref().ok_or_else(|| error("AI_UNAVAILABLE"))
}
fn workspace(value: String) -> Result<WorkspaceId, ApiError> {
    value.parse().map_err(|_| error("AI_INVALID_INPUT"))
}

async fn providers(State(s): State<AppState>, headers: HeaderMap) -> Result<Response, ApiError> {
    user(&s, &headers).await?;
    let c = &service(&s)?.config;
    let providers = c
        .providers
        .iter()
        .map(|provider| {
            let mut value =
                serde_json::to_value(provider).expect("AI provider metadata is serializable");
            value["model_capabilities"] = serde_json::json!(
                provider
                    .models
                    .iter()
                    .map(|model| (
                        model.clone(),
                        provider
                            .model_capabilities
                            .get(model)
                            .cloned()
                            .unwrap_or_default()
                    ))
                    .collect::<std::collections::BTreeMap<_, _>>()
            );
            value
        })
        .collect::<Vec<_>>();
    Ok(success(serde_json::json!({"capabilities":{"text_generation":true,"structured_output":true,"tool_calling":false,"streaming":false,"schema_profile":"workflow_strict_v1"},"providers":providers,"platform_default":{"enabled":c.default_provider.is_some(),"provider":c.default_provider,"model":c.default_model},"limits":{"daily_requests":c.daily_requests,"daily_output_tokens":c.daily_output_tokens,"max_output_tokens":c.max_output_tokens,"max_concurrent":c.max_concurrent}})).into_response())
}
async fn connections(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(w): Path<String>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    Ok(success(
        service(&s)?
            .store
            .connections(workspace(w)?, actor)
            .await
            .map_err(error)?,
    )
    .into_response())
}
async fn create(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(w): Path<String>,
    ApiJson(input): ApiJson<ConnectionInput>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let ai = service(&s)?;
    Ok((
        StatusCode::CREATED,
        success(
            ai.store
                .save_connection(&ai.config, workspace(w)?, actor, None, input)
                .await
                .map_err(error)?,
        ),
    )
        .into_response())
}
async fn update(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((w, id)): Path<(String, String)>,
    ApiJson(input): ApiJson<ConnectionInput>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let ai = service(&s)?;
    let id: AiConnectionId = id.parse().map_err(|_| error("AI_INVALID_INPUT"))?;
    Ok(success(
        ai.store
            .save_connection(&ai.config, workspace(w)?, actor, Some(id), input)
            .await
            .map_err(error)?,
    )
    .into_response())
}
async fn defaults(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(w): Path<String>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    Ok(success(
        service(&s)?
            .store
            .defaults(workspace(w)?, actor, None)
            .await
            .map_err(error)?,
    )
    .into_response())
}
async fn set_defaults(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(w): Path<String>,
    ApiJson(input): ApiJson<AiDefaults>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    Ok(success(
        service(&s)?
            .store
            .defaults(workspace(w)?, actor, Some(input))
            .await
            .map_err(error)?,
    )
    .into_response())
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct UsageQuery {
    before: Option<String>,
    limit: Option<u32>,
}
async fn usage(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(w): Path<String>,
    query: Result<Query<UsageQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let Query(q) = query.map_err(|_| error("AI_INVALID_INPUT"))?;
    Ok(success(
        service(&s)?
            .store
            .usage(workspace(w)?, actor, q.before, q.limit.unwrap_or(50))
            .await
            .map_err(error)?,
    )
    .into_response())
}

async fn submit_feedback(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(w): Path<String>,
    ApiJson(input): ApiJson<AiFeedbackInput>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    Ok(success(
        service(&s)?
            .store
            .submit_feedback(workspace(w)?, actor, input)
            .await
            .map_err(error)?,
    )
    .into_response())
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct FeedbackSummaryQuery {
    days: Option<u32>,
}

async fn feedback_summary(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(w): Path<String>,
    query: Result<Query<FeedbackSummaryQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let Query(q) = query.map_err(|_| error("AI_INVALID_INPUT"))?;
    Ok(success(
        service(&s)?
            .store
            .feedback_summary(workspace(w)?, actor, q.days.unwrap_or(30))
            .await
            .map_err(error)?,
    )
    .into_response())
}

async fn validate_connection(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(w): Path<String>,
    ApiJson(input): ApiJson<ValidationInput>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    if !s
        .rate_limiter
        .allow_with_limit(format!("ai_validate:{actor}"), 10)
    {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "AI_VALIDATION_RATE_LIMITED",
            "Too many AI validation requests",
        ));
    }
    let structured = input.structured_output;
    let key = input.request_key.clone();
    let workspace = workspace(w)?;
    let started = std::time::Instant::now();
    let response = service(&s)?
        .validate_connection(workspace, actor, input)
        .await
        .map_err(ApiError::from)?;
    Ok(success(serde_json::json!({"valid":true,"model":response.model,"structured_output":structured,"usage":response.usage,"duration_ms":started.elapsed().as_millis() as u64,"usage_id":format!("validation:{workspace}:{key}")})).into_response())
}
