use async_trait::async_trait;

use crate::{
    modules::workspace::domain::{TestDeliveryTargets, Workspace},
    shared::types::id::{UserId, WorkspaceId},
};

#[derive(Debug)]
pub enum WorkspaceError {
    TransactionsRequired,
    InvalidInput,
    NotFound,
    Forbidden,
    Storage,
    Conflict,
    AlreadyMember,
    InvalidInvitation,
    InvalidCode,
    MemberNotFound,
    OwnerProtected,
    Capacity,
    RoleNotFound,
    RoleInUse {
        member_count: usize,
        member_ids: Vec<UserId>,
        reassignable_member_ids: Vec<UserId>,
        replacement_role_ids: Vec<String>,
        pending_invitation_count: usize,
        pending_invitation_emails: Vec<String>,
    },
    CodeCollision,
    InvitationNotFound,
    InvitationNotPending,
}

#[async_trait]
pub trait WorkspaceRepository: Send + Sync {
    async fn received_invitations(
        &self,
        email: &str,
        after: Option<&str>,
        limit: u32,
    ) -> Result<Vec<crate::modules::workspace::domain::ReceivedInvitation>, WorkspaceError>;
    async fn find_by_invitation_id(
        &self,
        id: &str,
        email: &str,
    ) -> Result<Option<Workspace>, WorkspaceError>;

    async fn find_by_code(&self, code: &str) -> Result<Option<Workspace>, WorkspaceError>;
    async fn find_by_invitation(
        &self,
        hash: &str,
        email: &str,
    ) -> Result<Option<Workspace>, WorkspaceError>;
    async fn save_membership(
        &self,
        workspace: &Workspace,
        event: crate::modules::audit::domain::AuditEvent,
        invitation: Option<(&str, &str)>,
    ) -> Result<Workspace, WorkspaceError>;

    async fn create(&self, workspace: &Workspace) -> Result<Workspace, WorkspaceError>;
    async fn list(
        &self,
        user: UserId,
        after: Option<WorkspaceId>,
        limit: u32,
    ) -> Result<Vec<Workspace>, WorkspaceError>;
    async fn get(&self, id: WorkspaceId, user: UserId)
    -> Result<Option<Workspace>, WorkspaceError>;
    async fn update(
        &self,
        id: WorkspaceId,
        user: UserId,
        name: &str,
        description: Option<&str>,
        logo_style: Option<crate::shared::logo_style::LogoStyle>,
    ) -> Result<Workspace, WorkspaceError>;
    async fn update_test_delivery(
        &self,
        id: WorkspaceId,
        actor: UserId,
        targets: TestDeliveryTargets,
    ) -> Result<TestDeliveryTargets, WorkspaceError>;
    async fn delete(&self, id: WorkspaceId, user: UserId) -> Result<(), WorkspaceError>;
}
