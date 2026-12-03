use crate::{
    modules::workspace::domain::{Workspace, WorkspacePermission},
    shared::types::id::{UserId, WorkspaceId},
};
use chrono::{DateTime, Utc};
use serde::Serialize;

#[derive(Serialize)]
pub struct WorkspaceResponse {
    id: WorkspaceId,
    #[serde(skip_serializing_if = "Option::is_none")]
    workspace_code: Option<String>,
    join_code_enabled: bool,
    name: String,
    description: String,
    logo_style: Option<crate::shared::logo_style::LogoStyle>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) summary: Option<WorkspaceCardSummary>,
}

#[derive(Serialize)]
pub(crate) struct WorkspaceCardSummary {
    pub owner_name: Option<String>,
    pub member_count: Option<usize>,
    pub workflow_count: Option<u64>,
    pub can_delete_workspace: bool,
}

impl WorkspaceResponse {
    pub fn new(w: Workspace, user: UserId) -> Self {
        let can_view_code = w.can(user, WorkspacePermission::ManageJoinCode);
        Self {
            id: w.id,
            workspace_code: can_view_code.then_some(w.workspace_code),
            join_code_enabled: w.join_code_enabled,
            name: w.name,
            description: w.description,
            logo_style: w.logo_style,
            created_at: w.created_at,
            updated_at: w.updated_at,
            summary: None,
        }
    }
}
