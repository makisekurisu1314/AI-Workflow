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
        execution::application::execution_repository::ExecutionError as TriggerError,
        trigger::domain::ActivationRequest,
        workflow::{
            api::{
                dto::workflow_version_response::{
                    RestoredDraftResponse, VersionResponse, VersionSummaryResponse,
                },
                workflows::workflow_id,
            },
            application::{
                workflow_repository::WorkflowRepositoryError as Error,
                workflow_version_service::WorkflowVersionService,
            },
        },
    },
};
use axum::{
    Router,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::Deserialize;
use std::collections::HashMap;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/workflows/{workflow_id}/publish", post(publish))
        .route("/api/workflows/{workflow_id}/versions", get(list))
        .route(
            "/api/workflows/{workflow_id}/versions/{version}/restore",
            post(restore),
        )
        .route(
            "/api/workflows/{workflow_id}/versions/{version}",
            get(detail),
        )
        .layer(DefaultBodyLimit::max(16 * 1024))
        .layer(axum::middleware::from_fn(
            crate::api::routes::no_store::no_store,
        ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PublishRequest {
    revision: i64,
    version_note: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct VersionQuery {
    before: Option<u32>,
    limit: Option<u32>,
}

async fn publish(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    ApiJson(body): ApiJson<PublishRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workflow = workflow_id(&id)?;
    let version = WorkflowVersionService::publish(
        &s.workflow_version_service(),
        workflow,
        actor,
        body.revision,
        body.version_note,
    )
    .await?;
    match s.trigger_repository.get(workflow, actor).await {
        Ok(activation) if activation.version != version.summary.version => {
            let mut event =
                AuditEvent::new(action::WORKFLOW_TRIGGERS_CONFIGURED, AuditOutcome::Success)
                    .target("workflow", workflow);
            event.workspace_id = Some(version.summary.workspace_id.to_string());
            event.metadata.workflow_id = Some(workflow.to_string());
            event.metadata.workflow_version = Some(version.summary.version);
            event.metadata.operation = Some("publish_auto_switch".into());
            let request = ActivationRequest {
                revision: activation.revision,
                version: version.summary.version,
                enabled: activation.enabled,
            };
            if let Err(error) = s
                .trigger_repository
                .configure(workflow, actor, request, audit::prepare(event))
                .await
            {
                eprintln!(
                    "published workflow trigger version could not be synchronized: workflow={} version={} error={error:?}",
                    workflow, version.summary.version,
                );
            }
        }
        Ok(_) | Err(TriggerError::NotFound) => {}
        Err(error) => eprintln!(
            "published workflow trigger status could not be read: workflow={} version={} error={error:?}",
            workflow, version.summary.version,
        ),
    }
    Ok((
        StatusCode::CREATED,
        success(VersionResponse::for_actor(version, &s, actor).await),
    )
        .into_response())
}

async fn list(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    query: Result<Query<VersionQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let Query(query) = query.map_err(|_| Error::InvalidInput)?;
    let versions = WorkflowVersionService::list(
        &s.workflow_version_service(),
        workflow_id(&id)?,
        actor,
        query.before,
        query.limit.unwrap_or(20),
    )
    .await?;
    let publisher_ids: Vec<_> = versions
        .iter()
        .map(|version| version.published_by)
        .collect();
    let publishers: HashMap<_, _> = if publisher_ids.is_empty() {
        HashMap::new()
    } else {
        s.user_repository
            .find_by_ids(&publisher_ids)
            .await
            .map_err(|_| Error::Storage)?
            .into_iter()
            .map(|user| (user.id, user.name))
            .collect()
    };
    Ok(success(
        versions
            .into_iter()
            .map(|version| {
                let publisher = publishers.get(&version.published_by).cloned();
                let mut response = VersionSummaryResponse::from(version);
                response.published_by_name = publisher;
                response
            })
            .collect::<Vec<_>>(),
    )
    .into_response())
}

async fn detail(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((id, version)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let version = version.parse::<u32>().map_err(|_| Error::InvalidInput)?;
    let snapshot = WorkflowVersionService::get(
        &s.workflow_version_service(),
        workflow_id(&id)?,
        actor,
        version,
    )
    .await?;
    Ok(success(VersionResponse::for_actor(snapshot, &s, actor).await).into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RestoreRequest {
    revision: i64,
}

async fn restore(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((id, version)): Path<(String, String)>,
    ApiJson(body): ApiJson<RestoreRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let version = version.parse::<u32>().map_err(|_| Error::InvalidInput)?;
    let draft = WorkflowVersionService::restore(
        &s.workflow_version_service(),
        workflow_id(&id)?,
        actor,
        version,
        body.revision,
    )
    .await?;
    Ok(success(RestoredDraftResponse::for_actor(draft, &s, actor).await).into_response())
}
