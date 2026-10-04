use crate::modules::notification::infrastructure::notification_writer::NotificationEvent;
use crate::{
    modules::{
        audit::domain::AuditEvent,
        notification::domain::NotificationKind as Kind,
        workspace::domain::{InvitationStatus, Workspace, WorkspacePermission},
    },
    shared::types::id::UserId,
};
use mongodb::{
    ClientSession, Database,
    bson::{Document, doc},
};

pub(super) async fn emit(
    database: &Database,
    session: &mut ClientSession,
    before: &Workspace,
    current: &Workspace,
    event: &AuditEvent,
) -> mongodb::error::Result<()> {
    let mut recipients = Vec::new();
    for user in &current.members {
        if !before.members.contains(user) {
            recipients.push((current.owner_id, Kind::WorkspaceMemberJoined));
        } else if before.owner_id == current.owner_id
            && (before.role_id(*user) != current.role_id(*user)
                || WorkspacePermission::ALL.iter().any(|permission| {
                    before.can(*user, *permission) != current.can(*user, *permission)
                }))
        {
            recipients.push((*user, Kind::WorkspaceRoleChanged));
        }
    }
    for user in &before.members {
        if !current.members.contains(user) {
            let left = event.actor.id.as_deref() == Some(user.to_string().as_str());
            recipients.push((
                current.owner_id,
                if left {
                    Kind::WorkspaceMemberLeft
                } else {
                    Kind::WorkspaceMemberRemoved
                },
            ));
            if !left {
                recipients.push((*user, Kind::WorkspaceMemberRemoved));
            }
        }
    }
    if before.owner_id != current.owner_id {
        recipients.push((current.owner_id, Kind::WorkspaceOwnershipTransferred));
        recipients.push((before.owner_id, Kind::WorkspaceOwnershipTransferred));
    }
    for invitation in &current.invitations {
        let old = before
            .invitations
            .iter()
            .find(|old| old.correlation_id == invitation.correlation_id);
        if old.is_some_and(|old| old.status == invitation.status) {
            continue;
        }
        let mut invitation_recipients = Vec::new();
        match invitation.status {
            InvitationStatus::Pending | InvitationStatus::Revoked => {
                let user = database
                    .collection::<Document>("users")
                    .find_one(doc! {"email": &invitation.email})
                    .projection(doc! {"id":1})
                    .session(&mut *session)
                    .await?;
                if let Some(id) = user
                    .as_ref()
                    .and_then(|user| user.get_str("id").ok())
                    .and_then(|id| id.parse::<UserId>().ok())
                {
                    invitation_recipients.push((
                        id,
                        if invitation.status == InvitationStatus::Pending {
                            Kind::WorkspaceInvited
                        } else {
                            Kind::WorkspaceInvitationRevoked
                        },
                    ));
                }
            }
            InvitationStatus::Accepted => {
                if current.members.contains(&invitation.invited_by) {
                    recipients.push((invitation.invited_by, Kind::WorkspaceMemberJoined));
                }
            }
            InvitationStatus::Declined => {
                if current.members.contains(&invitation.invited_by) {
                    invitation_recipients
                        .push((invitation.invited_by, Kind::WorkspaceInvitationDeclined));
                }
                invitation_recipients.push((current.owner_id, Kind::WorkspaceInvitationDeclined));
            }
        }
        let mut notification = NotificationEvent::new(
            event,
            current.id,
            "workspace_invitation",
            &invitation.correlation_id,
        );
        notification.source_event_id = format!("{}:{}", event.id, invitation.correlation_id);
        notification
            .write(database, session, &invitation_recipients)
            .await?;
    }
    NotificationEvent::new(event, current.id, "workspace", current.id)
        .write(database, session, &recipients)
        .await
}
