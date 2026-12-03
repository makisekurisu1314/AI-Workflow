use axum::{
    extract::{Path, Query, State},
    http::HeaderMap,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

use crate::{
    api::routes::{
        request_auth::authenticated_user,
        response::{ApiError, success},
    },
    app::state::AppState,
    modules::audit::domain::{ActorKind, AuditEvent, AuditOutcome, action},
    modules::workflow::{
        api::workflows::workflow_id, application::workflow_service::WorkflowService,
    },
    modules::workspace::domain::WorkspacePermission,
    shared::types::id::{UserId, WorkspaceId},
};

#[derive(Deserialize)]
pub struct ActivityQuery {
    limit: Option<u32>,
    page: Option<u32>,
    #[serde(default, rename = "type")]
    kind: WorkspaceActivityType,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "snake_case")]
enum WorkspaceActivityType {
    #[default]
    All,
    Workflows,
    Executions,
    Tasks,
    Workspace,
    Credentials,
}

impl WorkspaceActivityType {
    fn action_prefix(self) -> Option<&'static str> {
        match self {
            Self::All => None,
            Self::Workflows => Some("workflow"),
            Self::Executions => Some("execution"),
            Self::Tasks => Some("task"),
            Self::Workspace => Some("workspace"),
            Self::Credentials => Some("credential"),
        }
    }
}

#[derive(Deserialize)]
pub struct WorkflowActivityQuery {
    limit: Option<u32>,
    #[serde(default, rename = "type")]
    kind: WorkflowActivityType,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "snake_case")]
enum WorkflowActivityType {
    #[default]
    All,
    Publications,
    WorkflowChanges,
    Executions,
}

impl WorkflowActivityType {
    fn actions(&self) -> Option<&'static [&'static str]> {
        match self {
            Self::All => None,
            Self::Publications => Some(&[
                action::WORKFLOW_PUBLISHED,
                action::WORKFLOW_VERSION_RESTORED,
            ]),
            Self::WorkflowChanges => Some(&[
                action::WORKFLOW_CREATED,
                action::WORKFLOW_UPDATED,
                action::WORKFLOW_CANVAS_UPDATED,
                action::WORKFLOW_FOLDER_CHANGED,
                action::WORKFLOW_TRIGGERS_CONFIGURED,
                action::WORKFLOW_DELETED,
            ]),
            Self::Executions => Some(&[
                action::EXECUTION_STARTED,
                action::EXECUTION_TEST_STARTED,
                action::EXECUTION_CANCELLED,
                action::EXECUTION_COMPLETED,
                action::EXECUTION_FAILED,
            ]),
        }
    }
}

#[derive(Serialize)]
pub struct WorkspaceActivityItem {
    id: String,
    kind: String,
    actor_id: Option<String>,
    actor_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    actor_avatar: Option<String>,
    actor_kind: &'static str,
    outcome: &'static str,
    resource_type: Option<String>,
    resource_id: Option<String>,
    resource_name: Option<String>,
    workflow_id: Option<String>,
    workflow_version: Option<u32>,
    operation: Option<String>,
    created_at: chrono::DateTime<chrono::Utc>,
}

pub async fn list(
    State(state): State<AppState>,
    Path(workspace_id): Path<String>,
    Query(query): Query<ActivityQuery>,
    headers: HeaderMap,
) -> Result<impl axum::response::IntoResponse, ApiError> {
    let user = authenticated_user(&state, &headers).await?;
    let workspace_id: WorkspaceId = workspace_id.parse().map_err(|_| {
        ApiError::new(
            axum::http::StatusCode::BAD_REQUEST,
            "INVALID_INPUT",
            "Invalid workspace ID",
        )
    })?;
    let workspace = state
        .workspace_repository
        .get(workspace_id, user.id)
        .await?
        .ok_or_else(|| {
            ApiError::new(
                axum::http::StatusCode::NOT_FOUND,
                "WORKSPACE_NOT_FOUND",
                "Workspace not found",
            )
        })?;

    let can_read_workflows = workspace.can(user.id, WorkspacePermission::ReadWorkflows);
    if let Some(page) = query.page {
        let limit = query.limit.unwrap_or(20);
        if page == 0 || !(1..=100).contains(&limit) {
            return Err(ApiError::new(
                axum::http::StatusCode::BAD_REQUEST,
                "INVALID_INPUT",
                "Invalid activity page or limit",
            ));
        }
        let (events, total) = state
            .audit
            .workspace_activity_page(
                &[workspace.id.to_string()],
                query.kind.action_prefix(),
                Some(page),
                limit,
            )
            .await
            .map_err(|_| audit_unavailable())?;
        let items = describe_events(&state, events, can_read_workflows).await?;
        return Ok(success(serde_json::json!({"items": items, "total": total})));
    }
    let items = activity_items(
        &state,
        workspace.id,
        None,
        None,
        query.limit,
        can_read_workflows,
    )
    .await?;
    Ok(success(serde_json::json!(items)))
}

#[derive(Deserialize)]
pub struct HomeActivityQuery {
    workspace_id: Option<WorkspaceId>,
    page: Option<u32>,
    limit: Option<u32>,
}

pub async fn list_home(
    State(state): State<AppState>,
    Query(query): Query<HomeActivityQuery>,
    headers: HeaderMap,
) -> Result<impl axum::response::IntoResponse, ApiError> {
    let user = authenticated_user(&state, &headers).await?;
    let limit = query.limit.unwrap_or(if query.page.is_some() { 20 } else { 4 });
    if query.page == Some(0) || !(1..=100).contains(&limit) {
        return Err(ApiError::new(axum::http::StatusCode::BAD_REQUEST, "INVALID_INPUT", "Invalid activity page or limit"));
    }
    let mut scopes = HashMap::new();
    if let Some(id) = query.workspace_id {
        if let Some(workspace) = state.workspace_repository.get(id, user.id).await? {
            scopes.insert(id.to_string(), (workspace.can(user.id, WorkspacePermission::ReadWorkflows), workspace.name));
        }
    } else {
        let mut after = None;
        loop {
            let batch = state.workspace_repository.list(user.id, after, 100).await?;
            let done = batch.len() < 100;
            after = batch.last().map(|workspace| workspace.id);
            scopes.extend(batch.into_iter().map(|workspace| {
                (workspace.id.to_string(), (workspace.can(user.id, WorkspacePermission::ReadWorkflows), workspace.name))
            }));
            if done { break; }
        }
    }
    let ids: Vec<_> = scopes.keys().cloned().collect();
    let (events, total) = if ids.is_empty() { (vec![], 0) } else {
        state.audit.workspace_activity_page(&ids, None, query.page, limit).await
            .map_err(|_| audit_unavailable())?
    };
    let actors = activity_actors(&state, &events).await?;
    #[derive(Serialize)]
    struct HomeItem<'a> {
        workspace_id: String,
        workspace_name: &'a str,
        #[serde(flatten)]
        activity: WorkspaceActivityItem,
    }
    let items: Vec<_> = events.into_iter().filter_map(|event| {
        let workspace_id = event.workspace_id.clone()?;
        let (can_read, workspace_name) = scopes.get(&workspace_id)?;
        Some(HomeItem { workspace_id, workspace_name, activity: map_event(event, &actors, *can_read) })
    }).collect();
    Ok(success(serde_json::json!({"items": items, "total": total})))
}

pub async fn list_workflow(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(query): Query<WorkflowActivityQuery>,
    headers: HeaderMap,
) -> Result<impl axum::response::IntoResponse, ApiError> {
    let user = authenticated_user(&state, &headers).await?;
    let id = workflow_id(&id)?;
    let workflow = WorkflowService::get(
        &state.workflow_service(),
        id,
        user.id,
        WorkspacePermission::ReadWorkflows,
    )
    .await?;
    let items = activity_items(
        &state,
        workflow.workspace_id,
        Some(&id.to_string()),
        query.kind.actions(),
        query.limit,
        true,
    )
    .await?;
    Ok(success(items))
}

#[derive(Deserialize)]
pub struct UpdateStreamQuery {
    workspace_id: Option<WorkspaceId>,
    workflow_id: Option<crate::shared::types::id::WorkflowId>,
}

pub async fn stream(
    State(state): State<AppState>,
    Query(query): Query<UpdateStreamQuery>,
    headers: HeaderMap,
) -> Result<axum::response::Response, ApiError> {
    use crate::modules::audit::application::audit::UpdateTopic;
    use axum::{
        http::StatusCode,
        response::{
            IntoResponse, Sse,
            sse::{Event, KeepAlive},
        },
    };
    use futures_util::StreamExt;
    use std::time::Duration;
    use tokio::time::{Instant, timeout};

    let user = authenticated_user(&state, &headers).await?;
    let actor = user.id;
    let workspace = match query.workspace_id {
        Some(id) if state.workspace_repository.get(id, actor).await?.is_some() => Some(id),
        _ => None,
    };
    let permit = state
        .update_stream_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| {
            ApiError::new(
                StatusCode::TOO_MANY_REQUESTS,
                "UPDATE_STREAM_LIMIT",
                "Live update stream capacity reached",
            )
        })?;
    let cursor = timeout(
        Duration::from_secs(5),
        state.audit.watch_updates(actor, workspace, query.workflow_id),
    )
    .await
    .map_err(|_| audit_unavailable())?
    .map_err(|_| audit_unavailable())?;
    let deadline = Instant::now() + Duration::from_secs(300);
    let workflow = query.workflow_id.filter(|_| workspace.is_some());
    let previews = workflow.map(|_| state.parameter_previews.subscribe());
    let events = futures_util::stream::unfold(
        (cursor, previews, state, headers, permit, true),
        move |(mut cursor, mut previews, state, headers, permit, ready)| async move {
            if ready {
                return Some((
                    Ok::<_, std::convert::Infallible>(Event::default().event("ready").data("{}")),
                    (cursor, previews, state, headers, permit, false),
                ));
            }
            loop {
                let topic = tokio::select! {
                    _ = tokio::time::sleep_until(deadline) => return None,
                    next = cursor.next() => match next {
                        Some(Ok(Some(topic))) => topic,
                        Some(Ok(None)) => continue,
                        _ => return None,
                    },
                    next = async {
                        match &mut previews {
                            Some(receiver) => receiver.recv().await,
                            None => std::future::pending().await,
                        }
                    } => match next {
                        Ok(preview) if Some(preview.workspace_id) == workspace
                            && Some(preview.workflow_id) == workflow && preview.actor_id != actor =>
                            UpdateTopic::ParameterPreview(preview),
                        _ => continue,
                    },
                };
                if authenticated_user(&state, &headers).await.is_err() { return None; }
                if !matches!(&topic, UpdateTopic::Inbox) {
                    let Some(workspace) = workspace else { continue };
                    let Some(scope) = state
                        .workspace_repository
                        .get(workspace, actor)
                        .await
                        .ok()
                        .flatten()
                    else {
                        continue;
                    };
                    let permission = match &topic {
                        UpdateTopic::Webhooks => Some(WorkspacePermission::PublishWorkflows),
                        UpdateTopic::Executions | UpdateTopic::CanvasUpdated(_) => Some(WorkspacePermission::ReadWorkflows),
                        UpdateTopic::ParameterPreview(_) => Some(WorkspacePermission::UpdateWorkflows),
                        _ => None,
                    };
                    if permission.is_some_and(|permission| !scope.can(actor, permission)) {
                        continue;
                    }
                    if matches!(&topic, UpdateTopic::ParameterPreview(_))
                        && !scope.can(actor, WorkspacePermission::ReadWorkflows)
                    {
                        continue;
                    }
                    if matches!(&topic, UpdateTopic::Tasks)
                        && ![
                            WorkspacePermission::WorkTasks,
                            WorkspacePermission::ReviewTasks,
                            WorkspacePermission::ManageTasks,
                        ]
                        .into_iter()
                        .any(|permission| scope.can(actor, permission))
                    {
                        continue;
                    }
                }
                let event = match topic {
                    UpdateTopic::CanvasUpdated(update) => Event::default()
                        .event("canvas_update").data(serde_json::json!(update).to_string()),
                    UpdateTopic::ParameterPreview(preview) => Event::default()
                        .event("parameter_preview").data(serde_json::json!(preview).to_string()),
                    topic => Event::default().event("update").data(serde_json::json!({"topic": topic}).to_string()),
                };
                return Some((
                    Ok(event),
                    (cursor, previews, state, headers, permit, false),
                ));
            }
        },
    );
    let mut response = Sse::new(events)
        .keep_alive(KeepAlive::default())
        .into_response();
    response.headers_mut().insert(
        "x-accel-buffering",
        axum::http::HeaderValue::from_static("no"),
    );
    Ok(response)
}

async fn activity_items(
    state: &AppState,
    workspace: WorkspaceId,
    workflow: Option<&str>,
    actions: Option<&[&str]>,
    limit: Option<u32>,
    can_read_workflows: bool,
) -> Result<Vec<WorkspaceActivityItem>, ApiError> {
    let events = state
        .audit
        .list_workspace(
            &workspace.to_string(),
            workflow,
            actions,
            limit.unwrap_or(100).clamp(1, 100),
        )
        .await
        .map_err(|_| audit_unavailable())?;
    describe_events(state, events, can_read_workflows).await
}

fn audit_unavailable() -> ApiError {
    ApiError::new(
        axum::http::StatusCode::SERVICE_UNAVAILABLE,
        "AUDIT_UNAVAILABLE",
        "Workspace activity is temporarily unavailable",
    )
}

async fn describe_events(
    state: &AppState,
    events: Vec<AuditEvent>,
    can_read_workflows: bool,
) -> Result<Vec<WorkspaceActivityItem>, ApiError> {
    let actors = activity_actors(state, &events).await?;
    Ok(events
        .into_iter()
        .map(|event| map_event(event, &actors, can_read_workflows))
        .collect())
}

type ActivityActors = HashMap<String, (String, Option<String>)>;

async fn activity_actors(
    state: &AppState,
    events: &[AuditEvent],
) -> Result<ActivityActors, ApiError> {
    let user_ids: Vec<UserId> = events
        .iter()
        .filter_map(|event| event.actor.id.as_deref()?.parse().ok())
        .collect();
    Ok(state
        .user_repository
        .find_by_ids(&user_ids)
        .await
        .map_err(|_| audit_unavailable())?
        .into_iter()
        .map(|user| (user.id.to_string(), (user.name, user.avatar)))
        .collect())
}

fn map_event(
    event: AuditEvent,
    actors: &ActivityActors,
    can_read_workflows: bool,
) -> WorkspaceActivityItem {
    let actor_id = event.actor.id;
    let actor_kind = match event.actor.kind {
        ActorKind::Anonymous => "anonymous",
        ActorKind::User => "user",
        ActorKind::System => "system",
    };
    let actor = actor_id.as_ref().and_then(|id| actors.get(id));
    let actor_name = match actor_kind {
        "system" => "System".to_owned(),
        "anonymous" => "Unknown".to_owned(),
        _ => actor
            .map(|(name, _)| name.clone())
            .unwrap_or_else(|| "Former member".to_owned()),
    };
    let actor_avatar = if actor_kind == "user" {
        actor.and_then(|(_, avatar)| avatar.clone())
    } else {
        None
    };
    let outcome = match event.outcome {
        AuditOutcome::Success => "success",
        AuditOutcome::Denied => "denied",
        AuditOutcome::Failure => "failure",
        AuditOutcome::Skipped => "skipped",
    };

    WorkspaceActivityItem {
        id: event.id,
        kind: event.action,
        actor_id,
        actor_name,
        actor_avatar,
        actor_kind,
        outcome,
        resource_type: event
            .target
            .as_ref()
            .map(|target| target.resource_type.clone()),
        resource_id: event.target.map(|target| target.id),
        resource_name: if can_read_workflows {
            event.metadata.resource_name
        } else {
            None
        },
        workflow_id: event.metadata.workflow_id,
        workflow_version: event.metadata.workflow_version,
        operation: event.metadata.operation,
        created_at: event.occurred_at,
    }
}
