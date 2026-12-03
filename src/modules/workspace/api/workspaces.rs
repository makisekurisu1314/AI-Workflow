use crate::api::routes::no_store::no_store;
use crate::api::routes::request_auth::user;
use crate::modules::workspace::api::dto::workspace_response::{WorkspaceCardSummary, WorkspaceResponse};
use crate::modules::workspace::domain::{TestDeliveryTargets, WorkspacePermission};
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
        workspace::application::{
            workspace_repository::WorkspaceError, workspace_service::WorkspaceService,
        },
    },
    shared::types::id::WorkspaceId,
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/workspaces", post(create).get(list))
        .route(
            "/api/workspaces/{workspace_id}",
            get(get_one).put(update).delete(delete),
        )
        .route(
            "/api/workspaces/{workspace_id}/test-delivery",
            get(test_delivery).put(update_test_delivery),
        )
        .layer(DefaultBodyLimit::max(16 * 1024))
        .layer(axum::middleware::from_fn(no_store))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateWorkspace {
    workspace_name: String,
    description: Option<String>,
    logo_style: Option<crate::shared::logo_style::LogoStyle>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpdateWorkspace {
    name: String,
    description: Option<String>,
    logo_style: Option<crate::shared::logo_style::LogoStyle>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DeleteWorkspace {
    confirmation: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceQuery {
    after: Option<String>,
    limit: Option<u32>,
}

impl From<WorkspaceError> for ApiError {
    fn from(error: WorkspaceError) -> Self {
        match error {
            WorkspaceError::InvitationNotPending => Self::new(
                StatusCode::CONFLICT,
                "INVITATION_NOT_PENDING",
                "Invitation is no longer pending",
            ),
            WorkspaceError::CodeCollision => Self::new(
                StatusCode::CONFLICT,
                "WORKSPACE_CODE_CONFLICT",
                "Retry code generation",
            ),
            WorkspaceError::InvitationNotFound => Self::new(
                StatusCode::NOT_FOUND,
                "INVITATION_NOT_FOUND",
                "Invitation not found",
            ),
            WorkspaceError::Conflict => Self::new(
                StatusCode::CONFLICT,
                "WORKSPACE_CONFLICT",
                "Workspace changed; reload and retry",
            ),
            WorkspaceError::AlreadyMember => Self::new(
                StatusCode::CONFLICT,
                "ALREADY_MEMBER",
                "User is already a member",
            ),
            WorkspaceError::InvalidInvitation => Self::new(
                StatusCode::BAD_REQUEST,
                "INVALID_INVITATION_TOKEN",
                "Invalid or expired invitation token",
            ),
            WorkspaceError::InvalidCode => Self::new(
                StatusCode::BAD_REQUEST,
                "INVALID_WORKSPACE_CODE",
                "Invalid workspace code",
            ),
            WorkspaceError::MemberNotFound => Self::new(
                StatusCode::NOT_FOUND,
                "MEMBER_NOT_FOUND",
                "Member not found",
            ),
            WorkspaceError::OwnerProtected => Self::new(
                StatusCode::CONFLICT,
                "PROTECTED_WORKSPACE_ROLE",
                "The owner and built-in roles are protected",
            ),
            WorkspaceError::Capacity => Self::new(
                StatusCode::CONFLICT,
                "WORKSPACE_CAPACITY_REACHED",
                "Workspace capacity reached",
            ),
            WorkspaceError::RoleNotFound => {
                Self::new(StatusCode::NOT_FOUND, "ROLE_NOT_FOUND", "Role not found")
            }
            WorkspaceError::RoleInUse { .. } => Self::new(
                StatusCode::CONFLICT,
                "ROLE_IN_USE",
                "Reassign members and resolve active invitations before deleting this role",
            ),
            WorkspaceError::InvalidInput => Self::new(
                StatusCode::BAD_REQUEST,
                "INVALID_INPUT",
                "Invalid workspace input",
            ),
            WorkspaceError::NotFound => Self::new(
                StatusCode::NOT_FOUND,
                "WORKSPACE_NOT_FOUND",
                "Workspace not found",
            ),
            WorkspaceError::Forbidden => Self::new(
                StatusCode::FORBIDDEN,
                "FORBIDDEN",
                "Insufficient workspace permission",
            ),
            WorkspaceError::TransactionsRequired => Self::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "TRANSACTIONS_REQUIRED",
                "MongoDB transactions required",
            ),
            WorkspaceError::Storage => Self::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "INTERNAL_ERROR",
                "Workspace service unavailable",
            ),
        }
    }
}

fn id(value: &str) -> Result<WorkspaceId, ApiError> {
    let id = value.parse().map_err(|_| WorkspaceError::InvalidInput)?;
    audit::target("workspace", id);
    Ok(id)
}

async fn create(
    State(s): State<AppState>,
    headers: HeaderMap,
    ApiJson(body): ApiJson<CreateWorkspace>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    let workspace = WorkspaceService::create(
        &s.workspace_service(),
        user,
        body.workspace_name,
        body.description,
        body.logo_style,
    )
    .await?;
    Ok((
        StatusCode::CREATED,
        success(WorkspaceResponse::new(workspace, user)),
    )
        .into_response())
}

async fn list(
    State(s): State<AppState>,
    headers: HeaderMap,
    query: Result<Query<WorkspaceQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    let Query(query) = query.map_err(|_| WorkspaceError::InvalidInput)?;
    let limit = query.limit.unwrap_or(100);
    if !(1..=100).contains(&limit) {
        return Err(WorkspaceError::InvalidInput.into());
    }
    let after = query
        .after
        .as_deref()
        .map(|value| {
            value
                .parse::<WorkspaceId>()
                .map_err(|_| WorkspaceError::InvalidInput)
        })
        .transpose()?;
    let items = s.workspace_repository.list(user, after, limit).await?;
    let readable_workspaces: Vec<_> = items.iter()
        .filter(|workspace| workspace.can(user, WorkspacePermission::ReadWorkflows))
        .map(|workspace| workspace.id)
        .collect();
    let owners: Vec<_> = items.iter()
        .filter(|workspace| workspace.can(user, WorkspacePermission::ReadMembers))
        .map(|workspace| workspace.owner_id)
        .collect::<std::collections::HashSet<_>>().into_iter().collect();
    let (counts, users) = tokio::join!(
        s.workflow_repository.count_by_workspace(&readable_workspaces),
        async {
            if owners.is_empty() { Ok(vec![]) } else { s.user_repository.find_by_ids(&owners).await }
        },
    );
    let names: std::collections::HashMap<_, _> = users.unwrap_or_default().into_iter()
        .map(|owner| (owner.id, owner.name)).collect();
    Ok(success(
        items
            .into_iter()
            .map(|workspace| {
                let read_members = workspace.can(user, WorkspacePermission::ReadMembers);
                let summary = WorkspaceCardSummary {
                    owner_name: read_members.then(|| names.get(&workspace.owner_id).cloned()).flatten(),
                    member_count: read_members.then_some(workspace.members.len()),
                    workflow_count: if workspace.can(user, WorkspacePermission::ReadWorkflows) {
                        counts.as_ref().ok().map(|counts| counts.get(&workspace.id).copied().unwrap_or(0))
                    } else {
                        None
                    },
                    can_delete_workspace: workspace.owner_id == user,
                };
                let mut response = WorkspaceResponse::new(workspace, user);
                response.summary = Some(summary);
                response
            })
            .collect::<Vec<_>>(),
    )
    .into_response())
}

async fn get_one(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    let workspace = s
        .workspace_repository
        .get(id(&value)?, user)
        .await?
        .ok_or(WorkspaceError::NotFound)?;
    Ok(success(WorkspaceResponse::new(workspace, user)).into_response())
}

async fn update(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(body): ApiJson<UpdateWorkspace>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    let workspace = WorkspaceService::update(
        &s.workspace_service(),
        user,
        id(&value)?,
        body.name,
        body.description,
        body.logo_style,
    )
    .await?;
    Ok(success(WorkspaceResponse::new(workspace, user)).into_response())
}

async fn test_delivery(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workspace = s
        .workspace_repository
        .get(id(&value)?, actor)
        .await?
        .ok_or(WorkspaceError::NotFound)?;
    if !workspace.can_manage_test_delivery(actor) {
        return Err(WorkspaceError::Forbidden.into());
    }
    Ok(success(workspace.test_delivery_targets).into_response())
}

async fn update_test_delivery(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(targets): ApiJson<TestDeliveryTargets>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let targets = targets.normalized().map_err(|message| {
        ApiError::new(StatusCode::BAD_REQUEST, "INVALID_TEST_DESTINATION", message)
    })?;
    let updated = s
        .workspace_repository
        .update_test_delivery(id(&value)?, actor, targets)
        .await?;
    Ok(success(updated).into_response())
}

async fn delete(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(body): ApiJson<DeleteWorkspace>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    if body.confirmation != "DELETE" {
        return Err(WorkspaceError::InvalidInput.into());
    }
    s.workspace_repository.delete(id(&value)?, user).await?;
    Ok(message("Workspace deleted.").into_response())
}
