use chrono::Utc;

use crate::{
    modules::{
        audit::application::audit,
        workspace::{application::workspace_repository::WorkspaceError, domain::Workspace},
    },
    shared::types::id::{UserId, WorkspaceId},
};

pub struct WorkspaceService;

impl WorkspaceService {
    fn name(value: &str) -> Result<&str, WorkspaceError> {
        let value = value.trim();
        if value.is_empty() || value.chars().count() > 100 {
            return Err(WorkspaceError::InvalidInput);
        }
        Ok(value)
    }

    fn description(value: &str) -> Result<&str, WorkspaceError> {
        if value.chars().count() > 500 {
            return Err(WorkspaceError::InvalidInput);
        }
        Ok(value)
    }

    pub async fn create(
        s: &WorkspaceServiceDependencies,
        user: UserId,
        name: String,
        description: Option<String>,
        logo_style: Option<crate::shared::logo_style::LogoStyle>,
    ) -> Result<Workspace, WorkspaceError> {
        if logo_style.as_ref().is_some_and(|style| !style.is_valid()) {
            return Err(WorkspaceError::InvalidInput);
        }
        let now = Utc::now();
        let mut workspace = Workspace {
            id: WorkspaceId::new(),
            workspace_code: crate::modules::workspace::application::workspace_code::generate()?,
            join_code_enabled: true,
            name: Self::name(&name)?.to_owned(),
            description: Self::description(description.as_deref().unwrap_or(""))?.to_owned(),
            logo_style,
            owner_id: user,
            members: vec![user],
            deleted: false,
            roles: Default::default(),
            invitations: Vec::new(),
            role_definitions: crate::modules::workspace::domain::default_roles(),
            membership_version: 0,
            test_delivery_targets: Default::default(),
            created_at: now,
            updated_at: now,
        };
        audit::target("workspace", workspace.id);
        for _ in 0..5 {
            match s.workspace_repository.create(&workspace).await {
                Err(WorkspaceError::CodeCollision) => {
                    workspace.workspace_code =
                        crate::modules::workspace::application::workspace_code::generate()?
                }
                result => return result,
            }
        }
        Err(WorkspaceError::Storage)
    }

    pub async fn update(
        s: &WorkspaceServiceDependencies,
        user: UserId,
        id: WorkspaceId,
        name: String,
        description: Option<String>,
        logo_style: Option<crate::shared::logo_style::LogoStyle>,
    ) -> Result<Workspace, WorkspaceError> {
        if logo_style.as_ref().is_some_and(|style| !style.is_valid()) {
            return Err(WorkspaceError::InvalidInput);
        }
        let name = Self::name(&name)?;
        let description = description.as_deref().map(Self::description).transpose()?;
        audit::target("workspace", id);
        s.workspace_repository
            .update(id, user, name, description, logo_style)
            .await
    }
}

#[derive(Clone)]
pub struct WorkspaceServiceDependencies {
    pub(crate) workspace_repository: std::sync::Arc<
        dyn crate::modules::workspace::application::workspace_repository::WorkspaceRepository,
    >,
}
