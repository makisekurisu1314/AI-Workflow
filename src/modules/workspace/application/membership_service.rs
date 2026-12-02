use chrono::Utc;

use crate::{
    modules::{
        audit::{
            application::audit,
            domain::{AuditEvent, AuditOutcome, action},
        },
        identity::{
            application::auth_service::{hash_token, new_token, normalize_email, valid_token},
            domain::user::User,
        },
        workspace::{
            application::workspace_repository::WorkspaceError,
            domain::{
                InvitationStatus, MAX_INVITATION_RECORDS, MAX_INVITATIONS, MAX_MEMBERS, MAX_ROLES,
                Workspace, WorkspaceInvitation, WorkspacePermission, WorkspaceRole,
            },
        },
    },
    platform::mail::{EmailJob, EmailTask},
    shared::types::id::{UserId, WorkspaceId},
};

pub struct MembershipService;

impl MembershipService {
    async fn save(
        s: &MembershipServiceDependencies,
        workspace: &Workspace,
        event: AuditEvent,
        invitation: Option<(&str, &str)>,
    ) -> Result<Workspace, WorkspaceError> {
        let mut workspace = workspace.clone();
        for _ in 0..5 {
            match s
                .workspace_repository
                .save_membership(&workspace, event.clone(), invitation)
                .await
            {
                Err(WorkspaceError::CodeCollision) => {
                    workspace.workspace_code =
                        crate::modules::workspace::application::workspace_code::generate()?
                }
                result => return result,
            }
        }
        Err(WorkspaceError::Storage)
    }

    fn event(action: &str, workspace: WorkspaceId, member: Option<UserId>) -> AuditEvent {
        let mut event =
            AuditEvent::new(action, AuditOutcome::Success).target("workspace", workspace);
        if let Some(member) = member {
            event = event.target("user", member);
        }
        event.workspace_id = Some(workspace.to_string());
        audit::prepare(event)
    }

    pub async fn workspace(
        s: &MembershipServiceDependencies,
        id: WorkspaceId,
        user: UserId,
    ) -> Result<Workspace, WorkspaceError> {
        audit::target("workspace", id);
        s.workspace_repository
            .get(id, user)
            .await?
            .ok_or(WorkspaceError::NotFound)
    }

    pub async fn invite(
        s: &MembershipServiceDependencies,
        actor: &User,
        id: WorkspaceId,
        email: String,
        role: String,
    ) -> Result<(), WorkspaceError> {
        let mut workspace = Self::workspace(s, id, actor.id).await?;
        let role = workspace
            .role_definitions
            .iter()
            .find(|item| item.id == role && item.id != "owner")
            .cloned()
            .ok_or(WorkspaceError::InvalidInput)?;
        if !workspace.can(actor.id, WorkspacePermission::InviteMembers) {
            return Err(WorkspaceError::Forbidden);
        }
        if !workspace.can_assign_role(actor.id, &role) {
            return Err(WorkspaceError::Forbidden);
        }
        let email = normalize_email(&email).map_err(|_| WorkspaceError::InvalidInput)?;
        if let Some(user) = s
            .user_repository
            .find_by_email(&email)
            .await
            .map_err(|_| WorkspaceError::Storage)?
        {
            if workspace.members.contains(&user.id) {
                return Err(WorkspaceError::AlreadyMember);
            }
        }
        let now = Utc::now().timestamp();
        for invitation in &mut workspace.invitations {
            if invitation.email == email {
                invitation.resolve(InvitationStatus::Revoked);
            }
        }
        while workspace.invitations.len() >= MAX_INVITATION_RECORDS {
            let position = workspace
                .invitations
                .iter()
                .position(|invite| invite.status != InvitationStatus::Pending)
                .ok_or(WorkspaceError::Capacity)?;
            workspace.invitations.remove(position);
        }
        if workspace
            .invitations
            .iter()
            .filter(|invite| invite.status == InvitationStatus::Pending)
            .count()
            >= MAX_INVITATIONS
            || workspace.members.len() >= MAX_MEMBERS
        {
            return Err(WorkspaceError::Capacity);
        }
        let permit = s
            .email_jobs
            .try_reserve()
            .map_err(|_| WorkspaceError::Storage)?;
        let token = new_token().map_err(|_| WorkspaceError::Storage)?;
        let correlation = ulid::Ulid::generate().to_string();
        audit::correlate(Some(&correlation));
        workspace.invitations.push(WorkspaceInvitation {
            email: email.clone(),
            token_hash: hash_token(&token),
            role_id: role.id.clone(),
            invited_by: actor.id,
            status: InvitationStatus::Pending,
            created_at: now,
            responded_at: None,
            correlation_id: correlation,
        });
        let mut event = Self::event(action::WORKSPACE_INVITED, id, None);
        event.metadata.role = Some(role.id.clone());
        Self::save(s, &workspace, event, None).await?;
        let job = EmailJob::new(EmailTask::WorkspaceInvitation {
            email,
            token,
            workspace: id,
        });
        let mut event = job
            .event(action::EMAIL_QUEUED, AuditOutcome::Success)
            .target("workspace", id);
        event.workspace_id = Some(id.to_string());
        permit.send(job);
        audit::write(&s.audit, event).await;
        Ok(())
    }

    pub async fn accept(
        s: &MembershipServiceDependencies,
        user: &User,
        token: String,
    ) -> Result<Workspace, WorkspaceError> {
        if !valid_token(&token) {
            return Err(WorkspaceError::InvalidInvitation);
        }
        let hash = hash_token(&token);
        let mut workspace = s
            .workspace_repository
            .find_by_invitation(&hash, &user.email)
            .await?
            .ok_or(WorkspaceError::InvalidInvitation)?;
        let invitation = workspace
            .invitations
            .iter()
            .find(|invite| {
                invite.token_hash == hash
                    && invite.email == user.email
                    && invite.status == InvitationStatus::Pending
            })
            .cloned()
            .ok_or(WorkspaceError::InvalidInvitation)?;
        audit::target("workspace", workspace.id);
        audit::correlate(Some(&invitation.correlation_id));
        Self::add(&mut workspace, user, &invitation.role_id)?;
        let mut event = Self::event(action::WORKSPACE_JOINED, workspace.id, Some(user.id));
        event.metadata.role = Some(invitation.role_id.clone());
        event.metadata.operation = Some("invitation.accept".to_owned());
        Self::save(s, &workspace, event, Some((&hash, &user.email))).await
    }

    fn add(workspace: &mut Workspace, user: &User, role: &str) -> Result<(), WorkspaceError> {
        if workspace.members.contains(&user.id) {
            return Err(WorkspaceError::AlreadyMember);
        }
        if workspace.members.len() >= MAX_MEMBERS {
            return Err(WorkspaceError::Capacity);
        }
        workspace.members.push(user.id);
        if !workspace
            .role_definitions
            .iter()
            .any(|item| item.id == role && item.id != "owner")
        {
            return Err(WorkspaceError::InvalidInvitation);
        }
        workspace.roles.insert(user.id.to_string(), role.to_owned());
        for invitation in &mut workspace.invitations {
            if invitation.email == user.email {
                invitation.resolve(InvitationStatus::Accepted);
            }
        }
        Ok(())
    }

    pub async fn join(
        s: &MembershipServiceDependencies,
        user: &User,
        code: String,
    ) -> Result<Workspace, WorkspaceError> {
        let code = crate::modules::workspace::application::workspace_code::normalize(&code)?;
        let mut workspace = s
            .workspace_repository
            .find_by_code(&code)
            .await?
            .ok_or(WorkspaceError::InvalidCode)?;
        audit::target("workspace", workspace.id);
        Self::add(&mut workspace, user, "member")?;
        let mut event = Self::event(action::WORKSPACE_JOINED, workspace.id, Some(user.id));
        event.metadata.role = Some("member".to_owned());
        event.metadata.operation = Some("workspace.join".to_owned());
        Self::save(s, &workspace, event, None).await
    }

    pub async fn remove(
        s: &MembershipServiceDependencies,
        actor: UserId,
        id: WorkspaceId,
        member: UserId,
    ) -> Result<(), WorkspaceError> {
        let mut workspace = Self::workspace(s, id, actor).await?;
        if !workspace.can(actor, WorkspacePermission::RemoveMembers) {
            return Err(WorkspaceError::Forbidden);
        }
        if member == workspace.owner_id {
            return Err(WorkspaceError::OwnerProtected);
        }
        if !workspace.members.contains(&member) {
            return Err(WorkspaceError::MemberNotFound);
        }
        if !workspace.can_manage_member(actor, member) {
            return Err(WorkspaceError::Forbidden);
        }
        let previous = workspace
            .role_id(member)
            .ok_or(WorkspaceError::MemberNotFound)?
            .to_owned();
        let user = s
            .user_repository
            .find_by_id(member)
            .await
            .map_err(|_| WorkspaceError::Storage)?;
        workspace.members.retain(|id| *id != member);
        workspace.roles.remove(&member.to_string());
        for invitation in &mut workspace.invitations {
            if invitation.invited_by == member {
                invitation.resolve(InvitationStatus::Revoked);
            }
        }
        if let Some(user) = user {
            for invitation in &mut workspace.invitations {
                if invitation.email == user.email {
                    invitation.resolve(InvitationStatus::Revoked);
                }
            }
        }
        workspace.workspace_code =
            crate::modules::workspace::application::workspace_code::generate()?;
        let mut event = Self::event(action::WORKSPACE_MEMBER_REMOVED, id, Some(member));
        event.metadata.previous_role = Some(previous);
        Self::save(s, &workspace, event, None).await?;
        Ok(())
    }

    pub async fn transfer_ownership(
        s: &MembershipServiceDependencies,
        actor: UserId,
        id: WorkspaceId,
        member: UserId,
    ) -> Result<Workspace, WorkspaceError> {
        let mut workspace = Self::workspace(s, id, actor).await?;
        if actor != workspace.owner_id {
            return Err(WorkspaceError::Forbidden);
        }
        if member == actor {
            return Err(WorkspaceError::InvalidInput);
        }
        let previous = workspace
            .role_id(member)
            .ok_or(WorkspaceError::MemberNotFound)?
            .to_owned();
        s.user_repository
            .find_by_id(member)
            .await
            .map_err(|_| WorkspaceError::Storage)?
            .ok_or(WorkspaceError::MemberNotFound)?;
        workspace.owner_id = member;
        workspace
            .roles
            .insert(actor.to_string(), "admin".to_owned());
        workspace
            .roles
            .insert(member.to_string(), "owner".to_owned());
        for invitation in &mut workspace.invitations {
            if invitation.invited_by == actor || invitation.invited_by == member {
                invitation.resolve(InvitationStatus::Revoked);
            }
        }
        let mut event = Self::event(action::WORKSPACE_OWNERSHIP_TRANSFERRED, id, Some(member));
        event.metadata.previous_role = Some(previous);
        event.metadata.role = Some("owner".to_owned());
        event.metadata.changed_fields = vec![
            "owner_id".to_owned(),
            "roles".to_owned(),
            "invitations".to_owned(),
        ];
        Self::save(s, &workspace, event, None).await
    }

    pub async fn change_role(
        s: &MembershipServiceDependencies,
        actor: UserId,
        id: WorkspaceId,
        member: UserId,
        role: String,
        expected_role_id: Option<String>,
    ) -> Result<(), WorkspaceError> {
        let mut workspace = Self::workspace(s, id, actor).await?;
        if !workspace.can(actor, WorkspacePermission::AssignMemberRole) {
            return Err(WorkspaceError::Forbidden);
        }
        if member == workspace.owner_id {
            return Err(WorkspaceError::OwnerProtected);
        }
        if !workspace.members.contains(&member) {
            return Err(WorkspaceError::MemberNotFound);
        }
        if !workspace.can_manage_member(actor, member) {
            return Err(WorkspaceError::Forbidden);
        }
        let previous = workspace
            .role_id(member)
            .ok_or(WorkspaceError::MemberNotFound)?
            .to_owned();
        if expected_role_id.is_some_and(|expected| expected != previous) {
            return Err(WorkspaceError::Conflict);
        }
        let target = workspace
            .role_definitions
            .iter()
            .find(|item| item.id == role)
            .ok_or(WorkspaceError::InvalidInput)?;
        if !workspace.can_assign_role(actor, target) {
            return Err(WorkspaceError::Forbidden);
        }
        workspace.roles.insert(member.to_string(), role.clone());
        for invitation in &mut workspace.invitations {
            if invitation.invited_by == member {
                invitation.resolve(InvitationStatus::Revoked);
            }
        }
        let mut event = Self::event(action::WORKSPACE_ROLE_CHANGED, id, Some(member));
        event.metadata.previous_role = Some(previous);
        event.metadata.role = Some(role);
        Self::save(s, &workspace, event, None).await?;
        Ok(())
    }
    pub async fn save_role(
        s: &MembershipServiceDependencies,
        actor: UserId,
        id: WorkspaceId,
        role_id: Option<String>,
        name: String,
        mut permissions: Vec<WorkspacePermission>,
    ) -> Result<WorkspaceRole, WorkspaceError> {
        let mut workspace = Self::workspace(s, id, actor).await?;
        if !workspace.can(actor, WorkspacePermission::ManageRoles) {
            return Err(WorkspaceError::Forbidden);
        }
        let name = name.trim();
        if name.is_empty()
            || name.chars().count() > 100
            || permissions.len() > WorkspacePermission::ALL.len()
        {
            return Err(WorkspaceError::InvalidInput);
        }
        let mut unique = Vec::new();
        for permission in permissions.drain(..) {
            if !unique.contains(&permission) {
                unique.push(permission);
            }
        }
        if unique.iter().any(|permission| {
            matches!(
                permission,
                WorkspacePermission::ManageTasks
                    | WorkspacePermission::WorkTasks
                    | WorkspacePermission::ReviewTasks
            )
        }) && !unique.contains(&WorkspacePermission::ReadWorkflows)
        {
            unique.push(WorkspacePermission::ReadWorkflows);
        }
        if workspace.role_definitions.iter().any(|item| {
            Some(&item.id) != role_id.as_ref() && item.name.to_lowercase() == name.to_lowercase()
        }) {
            return Err(WorkspaceError::Conflict);
        }
        let creating = role_id.is_none();
        let role_id = role_id.unwrap_or_else(|| ulid::Ulid::generate().to_string());
        if !creating {
            let previous = workspace
                .role_definitions
                .iter()
                .find(|item| item.id == role_id)
                .ok_or(WorkspaceError::RoleNotFound)?;
            if previous.builtin {
                return Err(WorkspaceError::OwnerProtected);
            }
            if actor != workspace.owner_id
                && previous
                    .permissions
                    .iter()
                    .any(|permission| !workspace.can(actor, *permission))
            {
                return Err(WorkspaceError::Forbidden);
            }
        } else if workspace.role_definitions.len() >= MAX_ROLES {
            return Err(WorkspaceError::Capacity);
        }
        let previous_permissions = workspace
            .role_definitions
            .iter()
            .find(|item| item.id == role_id)
            .map(|item| {
                item.permissions
                    .iter()
                    .map(|permission| permission.as_str().to_owned())
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let affected_issuers = workspace
            .members
            .iter()
            .filter(|user| workspace.role_id(**user) == Some(role_id.as_str()))
            .copied()
            .collect::<Vec<_>>();
        let role = WorkspaceRole {
            id: role_id.clone(),
            name: name.to_owned(),
            permissions: unique,
            builtin: false,
        };
        if actor != workspace.owner_id
            && role
                .permissions
                .iter()
                .any(|permission| !workspace.can(actor, *permission))
        {
            return Err(WorkspaceError::Forbidden);
        }
        workspace.role_definitions.retain(|item| item.id != role_id);
        workspace.role_definitions.push(role.clone());
        for invitation in &mut workspace.invitations {
            if invitation.role_id == role_id || affected_issuers.contains(&invitation.invited_by) {
                invitation.resolve(InvitationStatus::Revoked);
            }
        }
        let mut event = Self::event(
            if creating {
                action::WORKSPACE_ROLE_CREATED
            } else {
                action::WORKSPACE_ROLE_UPDATED
            },
            id,
            None,
        );
        event.metadata.role = Some(role_id);
        event.metadata.changed_fields = vec!["name".to_owned(), "permissions".to_owned()];
        event.metadata.previous_permissions = previous_permissions;
        event.metadata.permissions = role
            .permissions
            .iter()
            .map(|permission| permission.as_str().to_owned())
            .collect();
        Self::save(s, &workspace, event, None).await?;
        Ok(role)
    }

    pub async fn delete_role(
        s: &MembershipServiceDependencies,
        actor: UserId,
        id: WorkspaceId,
        role_id: String,
    ) -> Result<(), WorkspaceError> {
        let mut workspace = Self::workspace(s, id, actor).await?;
        if !workspace.can(actor, WorkspacePermission::ManageRoles) {
            return Err(WorkspaceError::Forbidden);
        }
        let role = workspace
            .role_definitions
            .iter()
            .find(|item| item.id == role_id)
            .ok_or(WorkspaceError::RoleNotFound)?;
        if role.builtin {
            return Err(WorkspaceError::OwnerProtected);
        }
        if actor != workspace.owner_id
            && role
                .permissions
                .iter()
                .any(|permission| !workspace.can(actor, *permission))
        {
            return Err(WorkspaceError::Forbidden);
        }
        let members: Vec<_> = workspace
            .roles
            .iter()
            .filter(|(_, assigned_role)| *assigned_role == &role_id)
            .map(|(id, _)| id)
            .collect();
        let invitations: Vec<_> = workspace
            .invitations
            .iter()
            .filter(|invite| {
                invite.role_id == role_id && invite.status == InvitationStatus::Pending
            })
            .collect();
        if !members.is_empty() || !invitations.is_empty() {
            let member_ids: Vec<UserId> = if workspace.can(actor, WorkspacePermission::ReadMembers) {
                members.iter().filter_map(|id| id.parse().ok()).collect()
            } else {
                vec![]
            };
            let pending_invitation_emails =
                if workspace.can(actor, WorkspacePermission::InviteMembers) {
                    invitations
                        .iter()
                        .filter(|invite| Self::can_view_invitation(&workspace, actor, invite))
                        .map(|invite| invite.email.clone())
                        .collect()
                } else {
                    vec![]
                };
            let mut reassignable_member_ids = vec![];
            let mut replacement_role_ids = vec![];
            if workspace.can(actor, WorkspacePermission::AssignMemberRole) {
                reassignable_member_ids.extend(
                    member_ids
                        .iter()
                        .copied()
                        .filter(|member| workspace.can_manage_member(actor, *member)),
                );
                if !reassignable_member_ids.is_empty() {
                    replacement_role_ids.extend(
                        workspace
                            .role_definitions
                            .iter()
                            .filter(|role| {
                                role.id != role_id && workspace.can_assign_role(actor, role)
                            })
                            .map(|role| role.id.clone()),
                    );
                }
            }
            return Err(WorkspaceError::RoleInUse {
                member_count: members.len(),
                member_ids,
                reassignable_member_ids,
                replacement_role_ids,
                pending_invitation_count: invitations.len(),
                pending_invitation_emails,
            });
        }
        workspace.role_definitions.retain(|item| item.id != role_id);

        let mut event = Self::event(action::WORKSPACE_ROLE_DELETED, id, None);
        event.metadata.role = Some(role_id);
        Self::save(s, &workspace, event, None).await?;
        Ok(())
    }

    pub fn can_view_invitation(
        workspace: &Workspace,
        actor: UserId,
        invite: &WorkspaceInvitation,
    ) -> bool {
        actor == workspace.owner_id
            || workspace.role_id(actor) == Some("admin")
            || invite.invited_by == actor
    }
    pub async fn revoke_invitation(
        s: &MembershipServiceDependencies,
        actor: UserId,
        id: WorkspaceId,
        invitation_id: String,
    ) -> Result<(), WorkspaceError> {
        let mut workspace = Self::workspace(s, id, actor).await?;
        if !workspace.can(actor, WorkspacePermission::InviteMembers) {
            return Err(WorkspaceError::Forbidden);
        }
        let invitation = workspace
            .invitations
            .iter()
            .find(|invite| {
                invite.correlation_id == invitation_id
                    && (actor == workspace.owner_id
                        || workspace.role_id(actor) == Some("admin")
                        || invite.invited_by == actor)
            })
            .ok_or(WorkspaceError::InvitationNotFound)?;
        if invitation.status != InvitationStatus::Pending {
            return Err(WorkspaceError::InvitationNotPending);
        }
        audit::correlate(Some(&invitation.correlation_id));
        for invitation in &mut workspace.invitations {
            if invitation.correlation_id == invitation_id {
                invitation.resolve(InvitationStatus::Revoked);
            }
        }
        Self::save(
            s,
            &workspace,
            Self::event(action::WORKSPACE_INVITATION_REVOKED, id, None),
            None,
        )
        .await?;
        Ok(())
    }

    pub async fn manage_code(
        s: &MembershipServiceDependencies,
        actor: UserId,
        id: WorkspaceId,
        operation: &str,
    ) -> Result<Workspace, WorkspaceError> {
        let mut workspace = Self::workspace(s, id, actor).await?;
        if !workspace.can(actor, WorkspacePermission::ManageJoinCode) {
            return Err(WorkspaceError::Forbidden);
        }
        match operation {
            "reset" => {
                workspace.workspace_code =
                    crate::modules::workspace::application::workspace_code::generate()?
            }
            "enable" => {
                workspace.workspace_code =
                    crate::modules::workspace::application::workspace_code::generate()?;
                workspace.join_code_enabled = true;
            }
            "disable" => workspace.join_code_enabled = false,
            _ => return Err(WorkspaceError::InvalidInput),
        }
        let mut event = Self::event(action::WORKSPACE_JOIN_CODE_CHANGED, id, None);
        event.metadata.operation = Some(operation.to_owned());
        Self::save(s, &workspace, event, None).await
    }

    pub async fn leave(
        s: &MembershipServiceDependencies,
        actor: &User,
        id: WorkspaceId,
    ) -> Result<(), WorkspaceError> {
        let mut workspace = Self::workspace(s, id, actor.id).await?;
        if actor.id == workspace.owner_id {
            return Err(WorkspaceError::OwnerProtected);
        }
        let previous = workspace
            .role_id(actor.id)
            .ok_or(WorkspaceError::MemberNotFound)?
            .to_owned();
        workspace.members.retain(|member| *member != actor.id);
        workspace.roles.remove(&actor.id.to_string());
        for invitation in &mut workspace.invitations {
            if invitation.invited_by == actor.id || invitation.email == actor.email {
                invitation.resolve(InvitationStatus::Revoked);
            }
        }
        workspace.workspace_code =
            crate::modules::workspace::application::workspace_code::generate()?;
        let mut event = Self::event(action::WORKSPACE_MEMBER_LEFT, id, Some(actor.id));
        event.metadata.previous_role = Some(previous);
        Self::save(s, &workspace, event, None).await?;
        Ok(())
    }
    pub async fn respond_invitation(
        s: &MembershipServiceDependencies,
        user: &User,
        invitation_id: &str,
        accept: bool,
    ) -> Result<Option<Workspace>, WorkspaceError> {
        let mut workspace = s
            .workspace_repository
            .find_by_invitation_id(invitation_id, &user.email)
            .await?
            .ok_or(WorkspaceError::InvitationNotFound)?;
        let invitation = workspace
            .invitations
            .iter()
            .find(|invite| invite.correlation_id == invitation_id && invite.email == user.email)
            .cloned()
            .ok_or(WorkspaceError::InvitationNotFound)?;
        if invitation.status != InvitationStatus::Pending {
            return Err(WorkspaceError::InvitationNotPending);
        }
        audit::target("workspace", workspace.id);
        audit::correlate(Some(&invitation.correlation_id));
        if accept {
            Self::add(&mut workspace, user, &invitation.role_id)?;
        } else {
            for invite in &mut workspace.invitations {
                if invite.correlation_id == invitation_id {
                    invite.resolve(InvitationStatus::Declined);
                }
            }
        }
        let mut event = Self::event(
            if accept {
                action::WORKSPACE_JOINED
            } else {
                action::WORKSPACE_INVITATION_DECLINED
            },
            workspace.id,
            Some(user.id),
        );
        event.metadata.role = Some(invitation.role_id);
        event.metadata.operation = Some(
            if accept {
                "invitation.accept"
            } else {
                "invitation.decline"
            }
            .to_owned(),
        );
        let result = Self::save(
            s,
            &workspace,
            event,
            Some((&invitation.token_hash, &user.email)),
        )
        .await?;
        Ok(accept.then_some(result))
    }
}

#[derive(Clone)]
pub struct MembershipServiceDependencies {
    pub(crate) audit: std::sync::Arc<dyn crate::modules::audit::application::audit::AuditLog>,
    pub(crate) email_jobs: tokio::sync::mpsc::Sender<crate::platform::mail::EmailJob>,
    pub(crate) user_repository:
        std::sync::Arc<dyn crate::modules::identity::application::user_repository::UserRepository>,
    pub(crate) workspace_repository: std::sync::Arc<
        dyn crate::modules::workspace::application::workspace_repository::WorkspaceRepository,
    >,
}
