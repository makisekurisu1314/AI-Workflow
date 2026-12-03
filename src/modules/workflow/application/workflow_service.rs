use crate::{
    modules::{
        audit::{
            application::audit,
            domain::{AuditEvent, AuditOutcome, action},
        },
        workflow::{
            application::workflow_repository::WorkflowRepositoryError,
            domain::{Workflow, entities::WorkflowFolder},
        },
        workspace::domain::WorkspacePermission,
    },
    shared::types::id::{UserId, WorkflowFolderId, WorkflowId, WorkspaceId},
};

pub struct WorkflowService;

impl WorkflowService {
    pub async fn list_folders(
        s: &WorkflowServiceDependencies,
        workspace: WorkspaceId,
        actor: UserId,
        after: Option<WorkflowFolderId>,
        limit: u32,
    ) -> Result<Vec<WorkflowFolder>, WorkflowRepositoryError> {
        Self::authorize(s, workspace, actor, WorkspacePermission::ReadWorkflows).await?;
        s.workflow_repository
            .list_folders(workspace, after, limit)
            .await
    }

    pub async fn create_folder(
        s: &WorkflowServiceDependencies,
        workspace: WorkspaceId,
        actor: UserId,
        name: String,
    ) -> Result<WorkflowFolder, WorkflowRepositoryError> {
        Self::input(&name, None)?;
        let folder = WorkflowFolder {
            id: WorkflowFolderId::new(),
            workspace_id: workspace,
            name: name.trim().to_owned(),
        };
        let mut event = AuditEvent::new(action::WORKFLOW_FOLDER_CREATED, AuditOutcome::Success)
            .target("workflow_folder", folder.id);
        event.metadata.resource_name = Some(folder.name.clone());
        event.workspace_id = Some(workspace.to_string());
        s.workflow_repository
            .create_folder(&folder, actor, audit::prepare(event))
            .await?;
        Ok(folder)
    }

    pub async fn rename_folder(
        s: &WorkflowServiceDependencies,
        workspace: WorkspaceId,
        id: WorkflowFolderId,
        actor: UserId,
        name: String,
    ) -> Result<WorkflowFolder, WorkflowRepositoryError> {
        Self::input(&name, None)?;
        let folder = WorkflowFolder {
            id,
            workspace_id: workspace,
            name: name.trim().to_owned(),
        };
        let mut event = AuditEvent::new(action::WORKFLOW_FOLDER_RENAMED, AuditOutcome::Success)
            .target("workflow_folder", id);
        event.metadata.resource_name = Some(folder.name.clone());
        event.workspace_id = Some(workspace.to_string());
        event.metadata.changed_fields = vec!["name".to_owned()];
        s.workflow_repository
            .rename_folder(&folder, actor, audit::prepare(event))
            .await?;
        Ok(folder)
    }

    pub async fn delete_folder(
        s: &WorkflowServiceDependencies,
        workspace: WorkspaceId,
        id: WorkflowFolderId,
        actor: UserId,
    ) -> Result<(), WorkflowRepositoryError> {
        let mut event = AuditEvent::new(action::WORKFLOW_FOLDER_DELETED, AuditOutcome::Success)
            .target("workflow_folder", id);
        event.workspace_id = Some(workspace.to_string());
        s.workflow_repository
            .delete_folder(workspace, id, actor, audit::prepare(event))
            .await
    }

    pub async fn move_to_folder(
        s: &WorkflowServiceDependencies,
        id: WorkflowId,
        actor: UserId,
        folder: Option<WorkflowFolderId>,
    ) -> Result<Workflow, WorkflowRepositoryError> {
        let workflow = Self::get(s, id, actor, WorkspacePermission::UpdateWorkflows).await?;
        let mut event = Self::event(action::WORKFLOW_FOLDER_CHANGED, &workflow);
        event.metadata.changed_fields = vec!["folder_id".to_owned()];
        s.workflow_repository
            .move_to_folder(&workflow, folder, actor, event)
            .await
    }

    fn input(name: &str, description: Option<&str>) -> Result<(), WorkflowRepositoryError> {
        if name.trim().is_empty()
            || name.trim().chars().count() > 100
            || description.is_some_and(|value| value.trim().chars().count() > 500)
        {
            return Err(WorkflowRepositoryError::InvalidInput);
        }
        Ok(())
    }

    pub async fn authorize(
        s: &WorkflowServiceDependencies,
        workspace: WorkspaceId,
        actor: UserId,
        permission: WorkspacePermission,
    ) -> Result<crate::modules::workspace::domain::Workspace, WorkflowRepositoryError> {
        let workspace = s
            .workspace_repository
            .get(workspace, actor)
            .await
            .map_err(|_| WorkflowRepositoryError::Storage)?
            .ok_or(WorkflowRepositoryError::NotFound)?;
        if !workspace.can(actor, permission) {
            return Err(WorkflowRepositoryError::PermissionRequired(
                permission.as_str(),
            ));
        }
        Ok(workspace)
    }

    fn event(action: &str, workflow: &Workflow) -> AuditEvent {
        let mut event =
            AuditEvent::new(action, AuditOutcome::Success).target("workflow", workflow.id);
        event.metadata.resource_name = Some(workflow.name.clone());
        event.workspace_id = Some(workflow.workspace_id.to_string());
        audit::prepare(event)
    }

    pub async fn create(
        s: &WorkflowServiceDependencies,
        workspace: WorkspaceId,
        actor: UserId,
        name: String,
        description: Option<String>,
        logo_style: Option<crate::shared::logo_style::LogoStyle>,
        folder_id: Option<WorkflowFolderId>,
    ) -> Result<Workflow, WorkflowRepositoryError> {
        if logo_style.as_ref().is_some_and(|style| !style.is_valid()) {
            return Err(WorkflowRepositoryError::InvalidInput);
        }
        Self::authorize(s, workspace, actor, WorkspacePermission::CreateWorkflows).await?;
        Self::input(&name, description.as_deref())?;
        let mut workflow = Workflow::new(
            workspace,
            actor,
            name.trim().to_owned(),
            description.map(|value| value.trim().to_owned()),
        );
        workflow.folder_id = folder_id;
        workflow.logo_style = logo_style;
        s.workflow_repository
            .create(
                &workflow,
                actor,
                Self::event(action::WORKFLOW_CREATED, &workflow),
            )
            .await
    }

    pub async fn get(
        s: &WorkflowServiceDependencies,
        id: WorkflowId,
        actor: UserId,
        permission: WorkspacePermission,
    ) -> Result<Workflow, WorkflowRepositoryError> {
        let workflow = s
            .workflow_repository
            .find_by_id(id)
            .await?
            .ok_or(WorkflowRepositoryError::NotFound)?;
        Self::authorize(s, workflow.workspace_id, actor, permission).await?;
        Ok(workflow)
    }

    pub async fn list(
        s: &WorkflowServiceDependencies,
        workspace: WorkspaceId,
        actor: UserId,
        after: Option<WorkflowId>,
        limit: u32,
        filter: super::workflow_repository::WorkflowListFilter,
    ) -> Result<
        (Vec<(Workflow, super::workflow_repository::WorkflowTriggerStatus)>, Option<u64>),
        WorkflowRepositoryError,
    > {
        Self::authorize(s, workspace, actor, WorkspacePermission::ReadWorkflows).await?;
        s.workflow_repository.list(workspace, after, limit, filter).await
    }

    pub async fn overview(
        s: &WorkflowServiceDependencies,
        workspace: WorkspaceId,
        actor: UserId,
        include_recent: bool,
    ) -> Result<super::workflow_repository::WorkflowOverview, WorkflowRepositoryError> {
        Self::authorize(s, workspace, actor, WorkspacePermission::ReadWorkflows).await?;
        s.workflow_repository.overview(workspace, include_recent).await
    }

    pub async fn update(
        s: &WorkflowServiceDependencies,
        id: WorkflowId,
        actor: UserId,
        revision: i64,
        name: String,
        description: Option<String>,
        logo_style: Option<crate::shared::logo_style::LogoStyle>,
        inputs: Option<crate::modules::workflow::domain::input_contract::InputContract>,
    ) -> Result<Workflow, WorkflowRepositoryError> {
        if logo_style.as_ref().is_some_and(|style| !style.is_valid()) {
            return Err(WorkflowRepositoryError::InvalidInput);
        }
        let mut workflow = Self::get(s, id, actor, WorkspacePermission::UpdateWorkflows).await?;
        Self::input(&name, description.as_deref())?;
        if revision < 1 {
            return Err(WorkflowRepositoryError::InvalidInput);
        }
        if workflow.revision != revision {
            return Err(WorkflowRepositoryError::Conflict);
        }
        workflow.name = name.trim().to_owned();
        let mut event = Self::event(action::WORKFLOW_UPDATED, &workflow);
        use super::workflow_repository::WorkflowWrite;
        let write = if inputs.is_some() {
            WorkflowWrite::Inputs
        } else {
            WorkflowWrite::Metadata
        };
        if let Some(inputs) = inputs {
            if workflow.status != crate::modules::workflow::domain::WorkflowStatus::Draft {
                return Err(WorkflowRepositoryError::NotDraft);
            }
            if !crate::modules::workflow::domain::input_contract::valid_contract(&inputs) {
                return Err(WorkflowRepositoryError::InvalidInput);
            }
            workflow.inputs = inputs;
            event.metadata.changed_fields.push("inputs".to_owned());
        }
        if let Some(style) = logo_style {
            workflow.logo_style = Some(style);
            event.metadata.changed_fields.push("logo_style".to_owned());
        }
        event.metadata.changed_fields.push("name".to_owned());
        if let Some(description) = description {
            workflow.description = Some(description.trim().to_owned());
            event.metadata.changed_fields.push("description".to_owned());
        }
        s.workflow_repository
            .save(
                &workflow,
                actor,
                WorkspacePermission::UpdateWorkflows,
                write,
                event,
            )
            .await
    }

    pub async fn delete(
        s: &WorkflowServiceDependencies,
        id: WorkflowId,
        actor: UserId,
        revision: i64,
    ) -> Result<(), WorkflowRepositoryError> {
        let mut workflow = Self::get(s, id, actor, WorkspacePermission::DeleteWorkflows).await?;
        if revision < 1 {
            return Err(WorkflowRepositoryError::InvalidInput);
        }
        if workflow.revision != revision {
            return Err(WorkflowRepositoryError::Conflict);
        }
        workflow.deleted = true;
        let mut event = Self::event(action::WORKFLOW_DELETED, &workflow);
        event.metadata.changed_fields.push("deleted".to_owned());
        s.workflow_repository
            .save(
                &workflow,
                actor,
                WorkspacePermission::DeleteWorkflows,
                super::workflow_repository::WorkflowWrite::Delete,
                event,
            )
            .await?;
        Ok(())
    }
}

#[derive(Clone)]
pub struct WorkflowServiceDependencies {
    pub(crate) workflow_repository: std::sync::Arc<
        dyn crate::modules::workflow::application::workflow_repository::WorkflowRepository,
    >,
    pub(crate) workspace_repository: std::sync::Arc<
        dyn crate::modules::workspace::application::workspace_repository::WorkspaceRepository,
    >,
}
