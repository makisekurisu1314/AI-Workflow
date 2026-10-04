use crate::{
    modules::{
        audit::{
            application::audit,
            domain::{AuditEvent, AuditOutcome, action},
        },
        workflow::{application::workflow_repository::WorkflowRepositoryError, domain::Workflow},
        workspace::domain::WorkspacePermission,
    },
    shared::types::id::{UserId, WorkflowId, WorkspaceId},
};

pub struct WorkflowService;

impl WorkflowService {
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
    ) -> Result<(), WorkflowRepositoryError> {
        let workspace = s
            .workspace_repository
            .get(workspace, actor)
            .await
            .map_err(|_| WorkflowRepositoryError::Storage)?
            .ok_or(WorkflowRepositoryError::NotFound)?;
        if !workspace.can(actor, permission) {
            return Err(WorkflowRepositoryError::Forbidden);
        }
        Ok(())
    }

    fn event(action: &str, workflow: &Workflow) -> AuditEvent {
        let mut event =
            AuditEvent::new(action, AuditOutcome::Success).target("workflow", workflow.id);
        event.workspace_id = Some(workflow.workspace_id.to_string());
        audit::prepare(event)
    }

    pub async fn create(
        s: &WorkflowServiceDependencies,
        workspace: WorkspaceId,
        actor: UserId,
        name: String,
        description: Option<String>,
    ) -> Result<Workflow, WorkflowRepositoryError> {
        Self::authorize(s, workspace, actor, WorkspacePermission::CreateWorkflows).await?;
        Self::input(&name, description.as_deref())?;
        let workflow = Workflow::new(
            workspace,
            actor,
            name.trim().to_owned(),
            description.map(|value| value.trim().to_owned()),
        );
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
    ) -> Result<Vec<Workflow>, WorkflowRepositoryError> {
        Self::authorize(s, workspace, actor, WorkspacePermission::ReadWorkflows).await?;
        s.workflow_repository.list(workspace, after, limit).await
    }

    pub async fn update(
        s: &WorkflowServiceDependencies,
        id: WorkflowId,
        actor: UserId,
        revision: i64,
        name: String,
        description: Option<String>,
    ) -> Result<Workflow, WorkflowRepositoryError> {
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
