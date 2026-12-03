use crate::api::routes::request_auth::authenticated_user as user;
use crate::modules::identity::domain::user::User;
use axum::{
    Router,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post, put},
};
use serde::{Deserialize, Serialize};

use crate::{
    api::routes::response::{ApiError, ApiJson, message, success},
    app::state::AppState,
    modules::{
        audit::application::audit,
        identity::application::auth_service::AuthError,
        workspace::{
            api::dto::workspace_response::WorkspaceResponse,
            application::{
                membership_service::MembershipService, workspace_repository::WorkspaceError,
            },
            domain::{InvitationStatus, WorkspaceInvitation, WorkspacePermission},
        },
    },
    shared::types::id::{UserId, WorkspaceId},
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/api/workspaces/{workspace_id}/invitations",
            post(invite).get(invitations),
        )
        .route(
            "/api/workspaces/{workspace_id}/invitations/{invitation_id}",
            delete(revoke_invitation),
        )
        .route(
            "/api/workspaces/{workspace_id}/join-code",
            get(join_code).put(manage_join_code),
        )
        .route(
            "/api/workspaces/{workspace_id}/transfer-ownership",
            post(transfer_ownership),
        )
        .route(
            "/api/workspaces/{workspace_id}/members/me",
            get(my_membership),
        )
        .route("/api/workspaces/{workspace_id}/leave", post(leave))
        .route("/api/invitations/accept", post(accept))
        .route("/api/users/me/invitations", get(received_invitations))
        .route(
            "/api/invitations/{invitation_id}/accept",
            post(accept_received),
        )
        .route(
            "/api/invitations/{invitation_id}/decline",
            post(decline_received),
        )
        .route("/api/workspaces/join", post(join))
        .route("/api/workspaces/{workspace_id}/members", get(members))
        .route(
            "/api/workspaces/{workspace_id}/members/{user_id}",
            delete(remove),
        )
        .route(
            "/api/workspaces/{workspace_id}/members/{user_id}/role",
            put(assign_role),
        )
        .route(
            "/api/workspaces/{workspace_id}/roles",
            get(roles).post(create_role),
        )
        .route(
            "/api/workspaces/{workspace_id}/roles/{role_id}",
            put(update_role).delete(delete_role),
        )
        .route(
            "/api/workspaces/{workspace_id}/permissions",
            get(permissions),
        )
        .layer(DefaultBodyLimit::max(16 * 1024))
        .layer(axum::middleware::from_fn(
            crate::api::routes::no_store::no_store,
        ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct InvitationRequest {
    email: String,
    role_id: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AcceptRequest {
    invite_token: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct JoinRequest {
    workspace_code: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AssignRoleRequest {
    role_id: String,
    expected_role_id: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RoleRequest {
    name: String,
    permissions: Vec<WorkspacePermission>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MemberQuery {
    after: Option<String>,
    limit: Option<u32>,
}
#[derive(Serialize)]
struct MemberResponse {
    can_work_tasks: bool,
    user_id: UserId,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    avatar: Option<String>,
    email: String,
    role: String,
    role_id: String,
}

fn id(value: &str) -> Result<WorkspaceId, ApiError> {
    let id = value.parse().map_err(|_| WorkspaceError::InvalidInput)?;
    audit::target("workspace", id);
    Ok(id)
}
fn member_id(value: &str) -> Result<UserId, ApiError> {
    value
        .parse()
        .map_err(|_| WorkspaceError::InvalidInput.into())
}
fn limited(s: &AppState, user: UserId, operation: &str) -> Result<(), ApiError> {
    if !s
        .rate_limiter
        .allow(format!("membership:{operation}:{user}"))
    {
        return Err(AuthError::RateLimited.into());
    }
    Ok(())
}

async fn invite(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(body): ApiJson<InvitationRequest>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    limited(&s, user.id, "invite")?;
    MembershipService::invite(
        &s.membership_service(),
        &user,
        id(&value)?,
        body.email,
        body.role_id,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, message("Invitation email queued.")).into_response())
}
async fn accept(
    State(s): State<AppState>,
    headers: HeaderMap,
    ApiJson(body): ApiJson<AcceptRequest>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    limited(&s, user.id, "accept")?;
    let workspace =
        MembershipService::accept(&s.membership_service(), &user, body.invite_token).await?;
    Ok(success(WorkspaceResponse::new(workspace, user.id)).into_response())
}
async fn join(
    State(s): State<AppState>,
    headers: HeaderMap,
    ApiJson(body): ApiJson<JoinRequest>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    limited(&s, user.id, "join")?;
    if let Some(ip) = audit::current_scope().context.peer_ip {
        if !s
            .rate_limiter
            .allow_with_limit(format!("workspace_join_ip:{ip}"), 100)
        {
            return Err(AuthError::RateLimited.into());
        }
    }
    let workspace =
        MembershipService::join(&s.membership_service(), &user, body.workspace_code).await?;
    Ok(success(WorkspaceResponse::new(workspace, user.id)).into_response())
}
async fn members(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    query: Result<Query<MemberQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    let workspace =
        MembershipService::workspace(&s.membership_service(), id(&value)?, user.id).await?;
    if !workspace.can(user.id, WorkspacePermission::ReadMembers) {
        return Err(WorkspaceError::Forbidden.into());
    }
    let Query(query) = query.map_err(|_| WorkspaceError::InvalidInput)?;
    let limit = query.limit.unwrap_or(100);
    if !(1..=100).contains(&limit) {
        return Err(WorkspaceError::InvalidInput.into());
    }
    let after = query
        .after
        .as_deref()
        .map(member_id)
        .transpose()?
        .map(|id| id.to_string());
    let mut ids = workspace.members.clone();
    ids.sort_by_key(ToString::to_string);
    ids.retain(|id| after.as_ref().is_none_or(|after| id.to_string() > *after));
    ids.truncate(limit as usize);
    let users = s
        .user_repository
        .find_by_ids(&ids)
        .await
        .map_err(|_| WorkspaceError::Storage)?;
    let mut result = Vec::new();
    for id in ids {
        let member = users
            .iter()
            .find(|user| user.id == id)
            .ok_or(WorkspaceError::Storage)?;
        let role = workspace.role(id).ok_or(WorkspaceError::Storage)?;
        result.push(MemberResponse {
            can_work_tasks: workspace.can(id, WorkspacePermission::WorkTasks)
                && workspace.can(id, WorkspacePermission::ReadWorkflows),
            user_id: id,
            name: member.name.clone(),
            avatar: member.avatar.clone(),
            email: member.email.clone(),
            role: role.name.clone(),
            role_id: role.id.clone(),
        });
    }
    Ok(success(result).into_response())
}
async fn remove(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((workspace, member)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    MembershipService::remove(
        &s.membership_service(),
        user.id,
        id(&workspace)?,
        member_id(&member)?,
    )
    .await?;
    Ok(message("Member removed.").into_response())
}
async fn assign_role(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((workspace, member)): Path<(String, String)>,
    ApiJson(body): ApiJson<AssignRoleRequest>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    MembershipService::change_role(
        &s.membership_service(),
        user.id,
        id(&workspace)?,
        member_id(&member)?,
        body.role_id,
        body.expected_role_id,
    )
    .await?;
    Ok(message("Member role updated.").into_response())
}
async fn roles(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    let workspace =
        MembershipService::workspace(&s.membership_service(), id(&value)?, user.id).await?;
    Ok(success(workspace.role_definitions).into_response())
}
async fn permissions(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    MembershipService::workspace(&s.membership_service(), id(&value)?, user.id).await?;
    Ok(success(WorkspacePermission::ALL).into_response())
}
async fn create_role(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(body): ApiJson<RoleRequest>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    let role = MembershipService::save_role(
        &s.membership_service(),
        user.id,
        id(&value)?,
        None,
        body.name,
        body.permissions,
    )
    .await?;
    Ok((StatusCode::CREATED, success(role)).into_response())
}
async fn update_role(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((workspace, role)): Path<(String, String)>,
    ApiJson(body): ApiJson<RoleRequest>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    let role = MembershipService::save_role(
        &s.membership_service(),
        user.id,
        id(&workspace)?,
        Some(role),
        body.name,
        body.permissions,
    )
    .await?;
    Ok(success(role).into_response())
}
async fn delete_role(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((workspace, role)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    if let Err(error) =
        MembershipService::delete_role(&s.membership_service(), user.id, id(&workspace)?, role)
            .await
    {
        if let WorkspaceError::RoleInUse {
            member_count,
            member_ids,
            reassignable_member_ids,
            replacement_role_ids,
            pending_invitation_count,
            pending_invitation_emails,
        } = &error
        {
            let mut members = if member_ids.is_empty() {
                vec![]
            } else {
                s.user_repository
                    .find_by_ids(member_ids)
                    .await
                    .unwrap_or_default()
            };
            members.sort_by(|left, right| {
                left.name
                    .cmp(&right.name)
                    .then_with(|| left.email.cmp(&right.email))
            });
            let members: Vec<_> = members
                .into_iter()
                .map(|member| serde_json::json!({
                    "user_id": member.id,
                    "name": member.name,
                    "email": member.email,
                    "can_reassign": reassignable_member_ids.contains(&member.id),
                }))
                .collect();
            let details = serde_json::json!({
                "member_count": member_count,
                "members": members,
                "replacement_role_ids": replacement_role_ids,
                "pending_invitation_count": pending_invitation_count,
                "pending_invitation_emails": pending_invitation_emails,
            });
            return Err(ApiError::from(error).with_details(details));
        }
        return Err(error.into());
    }
    Ok(message("Role deleted.").into_response())
}

#[derive(Serialize)]
struct InvitationResponse {
    id: String,
    email: String,
    role_id: String,
    invited_by: UserId,
    invited_by_name: Option<String>,
    created_at: i64,
    responded_at: Option<i64>,
    status: InvitationStatus,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct JoinCodeRequest {
    action: String,
}

#[derive(Serialize)]
struct JoinCodeResponse {
    workspace_code: String,
    enabled: bool,
}

fn invitation_response(invite: &WorkspaceInvitation, users: &[User]) -> InvitationResponse {
    InvitationResponse {
        id: invite.correlation_id.clone(),
        email: invite.email.clone(),
        role_id: invite.role_id.clone(),
        invited_by: invite.invited_by,
        invited_by_name: users
            .iter()
            .find(|user| user.id == invite.invited_by)
            .map(|user| user.name.clone()),
        created_at: invite.created_at,
        responded_at: invite.responded_at,
        status: invite.status,
    }
}

fn invitation_page(
    query: Result<Query<MemberQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<(Option<String>, u32), ApiError> {
    let Query(query) = query.map_err(|_| WorkspaceError::InvalidInput)?;
    let limit = query.limit.unwrap_or(100);
    if !(1..=100).contains(&limit) {
        return Err(WorkspaceError::InvalidInput.into());
    }
    let after = query
        .after
        .map(|value| {
            value
                .parse::<ulid::Ulid>()
                .map(|id| id.to_string())
                .map_err(|_| WorkspaceError::InvalidInput)
        })
        .transpose()?;
    Ok((after, limit))
}

async fn invitations(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    query: Result<Query<MemberQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    let (after, limit) = invitation_page(query)?;
    let workspace =
        MembershipService::workspace(&s.membership_service(), id(&value)?, user.id).await?;
    if !workspace.can(user.id, WorkspacePermission::InviteMembers) {
        return Err(WorkspaceError::Forbidden.into());
    }
    let mut items = workspace
        .invitations
        .iter()
        .filter(|invite| {
            MembershipService::can_view_invitation(&workspace, user.id, invite)
                && after
                    .as_ref()
                    .is_none_or(|after| invite.correlation_id > *after)
        })
        .collect::<Vec<_>>();
    items.sort_by(|a, b| a.correlation_id.cmp(&b.correlation_id));
    items.truncate(limit as usize);
    let ids = items
        .iter()
        .map(|invite| invite.invited_by)
        .collect::<Vec<_>>();
    let users = s
        .user_repository
        .find_by_ids(&ids)
        .await
        .map_err(|_| WorkspaceError::Storage)?;
    Ok(success(
        items
            .iter()
            .map(|invite| invitation_response(invite, &users))
            .collect::<Vec<_>>(),
    )
    .into_response())
}

#[derive(Serialize)]
struct ReceivedInvitationResponse {
    workspace_id: WorkspaceId,
    workspace_name: String,
    #[serde(flatten)]
    invitation: InvitationResponse,
}

async fn received_invitations(
    State(s): State<AppState>,
    headers: HeaderMap,
    query: Result<Query<MemberQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    let (after, limit) = invitation_page(query)?;
    let items = s
        .workspace_repository
        .received_invitations(&user.email, after.as_deref(), limit)
        .await?;
    let ids = items
        .iter()
        .map(|item| item.invitation.invited_by)
        .collect::<Vec<_>>();
    let users = s
        .user_repository
        .find_by_ids(&ids)
        .await
        .map_err(|_| WorkspaceError::Storage)?;
    Ok(success(
        items
            .iter()
            .map(|item| ReceivedInvitationResponse {
                workspace_id: item.workspace_id,
                workspace_name: item.workspace_name.clone(),
                invitation: invitation_response(&item.invitation, &users),
            })
            .collect::<Vec<_>>(),
    )
    .into_response())
}

async fn accept_received(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    if value.parse::<ulid::Ulid>().is_err() {
        return Err(WorkspaceError::InvalidInput.into());
    }
    limited(&s, user.id, "accept")?;
    let workspace =
        MembershipService::respond_invitation(&s.membership_service(), &user, &value, true)
            .await?
            .ok_or(WorkspaceError::Storage)?;
    Ok(success(WorkspaceResponse::new(workspace, user.id)).into_response())
}

async fn decline_received(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    if value.parse::<ulid::Ulid>().is_err() {
        return Err(WorkspaceError::InvalidInput.into());
    }
    MembershipService::respond_invitation(&s.membership_service(), &user, &value, false).await?;
    Ok(message("Invitation declined.").into_response())
}

async fn revoke_invitation(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((workspace, invitation)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    if invitation.parse::<ulid::Ulid>().is_err() {
        return Err(WorkspaceError::InvalidInput.into());
    }
    MembershipService::revoke_invitation(
        &s.membership_service(),
        user.id,
        id(&workspace)?,
        invitation,
    )
    .await?;
    Ok(message("Invitation revoked.").into_response())
}

async fn join_code(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    let workspace =
        MembershipService::workspace(&s.membership_service(), id(&value)?, user.id).await?;
    if !workspace.can(user.id, WorkspacePermission::ManageJoinCode) {
        return Err(WorkspaceError::Forbidden.into());
    }
    Ok(success(JoinCodeResponse {
        workspace_code: workspace.workspace_code,
        enabled: workspace.join_code_enabled,
    })
    .into_response())
}

async fn manage_join_code(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(body): ApiJson<JoinCodeRequest>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    let workspace =
        MembershipService::manage_code(&s.membership_service(), user.id, id(&value)?, &body.action)
            .await?;
    Ok(success(JoinCodeResponse {
        workspace_code: workspace.workspace_code,
        enabled: workspace.join_code_enabled,
    })
    .into_response())
}

async fn leave(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    MembershipService::leave(&s.membership_service(), &user, id(&value)?).await?;
    Ok(message("Left workspace.").into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TransferOwnershipRequest {
    user_id: String,
}

#[derive(Serialize)]
struct MyMembershipResponse {
    workspace_id: WorkspaceId,
    user_id: UserId,
    role_id: String,
    role: String,
    permissions: Vec<WorkspacePermission>,
    is_owner: bool,
    can_transfer_ownership: bool,
    can_delete_workspace: bool,
    can_manage_roles: bool,
    can_manage_test_delivery: bool,
}

async fn my_membership(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    let workspace =
        MembershipService::workspace(&s.membership_service(), id(&value)?, user.id).await?;
    let role = workspace.role(user.id).ok_or(WorkspaceError::Storage)?;
    let is_owner = workspace.owner_id == user.id;
    Ok(success(MyMembershipResponse {
        workspace_id: workspace.id,
        user_id: user.id,
        role_id: role.id.clone(),
        role: role.name.clone(),
        permissions: WorkspacePermission::ALL
            .into_iter()
            .filter(|permission| workspace.can(user.id, *permission))
            .collect(),
        is_owner,
        can_transfer_ownership: is_owner,
        can_delete_workspace: is_owner,
        can_manage_roles: is_owner || workspace.can(user.id, WorkspacePermission::ManageRoles),
        can_manage_test_delivery: workspace.can_manage_test_delivery(user.id),
    })
    .into_response())
}

async fn transfer_ownership(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(body): ApiJson<TransferOwnershipRequest>,
) -> Result<Response, ApiError> {
    let user = user(&s, &headers).await?;
    let workspace = MembershipService::transfer_ownership(
        &s.membership_service(),
        user.id,
        id(&value)?,
        member_id(&body.user_id)?,
    )
    .await?;
    Ok(success(WorkspaceResponse::new(workspace, user.id)).into_response())
}
