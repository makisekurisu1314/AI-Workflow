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
    modules::audit::domain::{ActorKind, AuditEvent, AuditOutcome},
    modules::workspace::domain::WorkspacePermission,
    shared::types::id::{UserId, WorkspaceId},
};

#[derive(Deserialize)]
pub struct ActivityQuery {
    limit: Option<u32>,
}

#[derive(Serialize)]
pub struct WorkspaceActivityItem {
    id: String,
    kind: String,
    actor_id: Option<String>,
    actor_name: String,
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

    let events = state
        .audit
        .list_workspace(
            &workspace.id.to_string(),
            query.limit.unwrap_or(100).clamp(1, 100),
        )
        .await
        .map_err(|_| {
            ApiError::new(
                axum::http::StatusCode::SERVICE_UNAVAILABLE,
                "AUDIT_UNAVAILABLE",
                "Workspace activity is temporarily unavailable",
            )
        })?;

    let user_ids: Vec<UserId> = events
        .iter()
        .filter_map(|event| event.actor.id.as_deref()?.parse().ok())
        .collect();
    let names: HashMap<String, String> = state
        .user_repository
        .find_by_ids(&user_ids)
        .await
        .map_err(|_| {
            ApiError::new(
                axum::http::StatusCode::SERVICE_UNAVAILABLE,
                "AUDIT_UNAVAILABLE",
                "Workspace activity is temporarily unavailable",
            )
        })?
        .into_iter()
        .map(|user| (user.id.to_string(), user.name))
        .collect();

    let can_read_workflows = workspace.can(user.id, WorkspacePermission::ReadWorkflows);
    let items: Vec<WorkspaceActivityItem> = events
        .into_iter()
        .map(|event| map_event(event, &names, can_read_workflows))
        .collect();
    Ok(success(items))
}

fn map_event(
    event: AuditEvent,
    names: &HashMap<String, String>,
    can_read_workflows: bool,
) -> WorkspaceActivityItem {
    let actor_id = event.actor.id;
    let actor_kind = match event.actor.kind {
        ActorKind::Anonymous => "anonymous",
        ActorKind::User => "user",
        ActorKind::System => "system",
    };
    let actor_name = match actor_kind {
        "system" => "System".to_owned(),
        "anonymous" => "Unknown".to_owned(),
        _ => actor_id
            .as_ref()
            .and_then(|id| names.get(id))
            .cloned()
            .unwrap_or_else(|| "Former member".to_owned()),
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
