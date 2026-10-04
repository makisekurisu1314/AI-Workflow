mod deliveries;
use crate::{
    api::routes::{
        request_auth::user,
        response::{ApiError, ApiJson, success},
    },
    app::state::AppState,
    modules::{
        audit::{
            application::audit,
            domain::{AuditEvent, AuditOutcome, action},
        },
        execution::application::execution_repository::ExecutionError as Error,
        trigger::domain::{
            ActivationRequest, TriggerRequest,
            webhook::{WebhookDelivery, WebhookOutcome},
        },
    },
    shared::types::id::{NodeId, WorkflowId},
};
use axum::{
    Router,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post, put},
};

pub fn router() -> Router<AppState> {
    Router::new()
        .merge(deliveries::router())
        .route(
            "/api/workflows/{workflow_id}/triggers",
            get(status).put(configure),
        )
        .route(
            "/api/workflows/{workflow_id}/triggers/{node_id}",
            put(configure_node),
        )
        .layer(DefaultBodyLimit::max(16 * 1024))
        .merge(
            Router::new()
                .route("/api/hooks/{workflow_id}/{node_id}", post(webhook))
                .layer(DefaultBodyLimit::disable()),
        )
        .layer(axum::middleware::from_fn(
            crate::api::routes::no_store::no_store,
        ))
}

async fn status(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(workflow): Path<String>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workflow = workflow.parse().map_err(|_| Error::InvalidInput)?;
    Ok(success(s.trigger_repository.get(workflow, actor).await?).into_response())
}

async fn configure(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(workflow): Path<String>,
    ApiJson(body): ApiJson<ActivationRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workflow = workflow.parse().map_err(|_| Error::InvalidInput)?;
    let event = audit::prepare(
        AuditEvent::new(action::WORKFLOW_TRIGGERS_CONFIGURED, AuditOutcome::Success)
            .target("workflow", workflow),
    );
    Ok(success(
        s.trigger_repository
            .configure(workflow, actor, body, event)
            .await?,
    )
    .into_response())
}

async fn configure_node(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((workflow, node)): Path<(String, String)>,
    ApiJson(body): ApiJson<TriggerRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workflow = workflow.parse().map_err(|_| Error::InvalidInput)?;
    let node = node.parse().map_err(|_| Error::InvalidInput)?;
    let event = audit::prepare(
        AuditEvent::new(action::WORKFLOW_TRIGGERS_CONFIGURED, AuditOutcome::Success)
            .target("workflow", workflow),
    );
    Ok(success(
        s.trigger_repository
            .configure_node(workflow, node, actor, body, event)
            .await?,
    )
    .into_response())
}

async fn webhook(
    axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<std::net::SocketAddr>,
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((workflow, node)): Path<(String, String)>,
    request: axum::extract::Request,
) -> Result<Response, ApiError> {
    let workflow: WorkflowId = workflow.parse().map_err(|_| Error::InvalidInput)?;
    let node: NodeId = node.parse().map_err(|_| Error::InvalidInput)?;
    if !s.rate_limiter.allow_with_limit(
        format!("webhook:{}", peer.ip()),
        s.trigger_config.webhook_requests_per_window as u32,
    ) {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "WEBHOOK_RATE_LIMITED",
            "Too many webhook requests",
        ));
    }
    let content_type = headers
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .map(str::trim)
        .unwrap_or("");
    if !(content_type.eq_ignore_ascii_case("application/json")
        || (content_type.starts_with("application/") && content_type.ends_with("+json")))
        || headers
            .get("content-encoding")
            .is_some_and(|value| value != "identity")
    {
        return Err(ApiError::new(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "UNSUPPORTED_WEBHOOK_CONTENT",
            "Send uncompressed JSON",
        ));
    }
    let mut selected = std::collections::BTreeMap::new();
    for name in [
        "x-webhook-secret",
        "x-gitlab-token",
        "x-hub-signature-256",
        "x-github-event",
        "x-github-delivery",
        "x-gitlab-event",
        "webhook-id",
        "idempotency-key",
    ] {
        if headers.get_all(name).iter().count() > 1 {
            return Err(Error::InvalidInput.into());
        }
        if let Some(value) = headers.get(name) {
            selected.insert(
                name.to_owned(),
                value.to_str().map_err(|_| Error::InvalidInput)?.to_owned(),
            );
        }
    }
    let body = axum::body::to_bytes(
        request.into_body(),
        s.trigger_config.webhook_max_body_bytes as usize,
    )
    .await
    .map_err(|_| {
        ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "INVALID_WEBHOOK_BODY",
            "Webhook body exceeds the limit or could not be read",
        )
    })?;
    let (delivery_id, outcome) = s
        .trigger_repository
        .webhook(
            workflow,
            node,
            WebhookDelivery {
                headers: selected,
                body: body.to_vec(),
            },
        )
        .await?;
    match outcome {
        WebhookOutcome::Execution(execution) => Ok((StatusCode::ACCEPTED, success(serde_json::json!({"delivery_id":delivery_id,"id":execution.id,"status":execution.status,"entry_node_id":execution.entry_node_id}))).into_response()),
        WebhookOutcome::Ignored(reason) => Ok(success(serde_json::json!({"delivery_id":delivery_id,"ignored":true,"reason":reason})).into_response()),
    }
}
