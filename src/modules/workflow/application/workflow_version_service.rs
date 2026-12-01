use crate::modules::workflow::application::workflow_service::WorkflowServiceDependencies;

use crate::{
    modules::{
        audit::{
            application::audit,
            domain::{AuditEvent, AuditOutcome, action},
        },
        workflow::{
            application::{
                workflow_repository::WorkflowRepositoryError as Error,
                workflow_service::WorkflowService,
            },
            domain::version::{WorkflowVersion, WorkflowVersionSummary},
        },
        workspace::domain::WorkspacePermission,
    },
    shared::types::id::{UserId, WorkflowId},
};

pub struct WorkflowVersionService;

impl WorkflowVersionService {
    pub async fn publish(
        s: &WorkflowVersionServiceDependencies,
        id: WorkflowId,
        actor: UserId,
        revision: i64,
        note: Option<String>,
    ) -> Result<WorkflowVersion, Error> {
        let note = note
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty());
        if revision < 1
            || note
                .as_ref()
                .is_some_and(|value| value.chars().count() > 500)
        {
            return Err(Error::InvalidInput);
        }
        let workflow = WorkflowService::get(
            &s.workflow_service(),
            id,
            actor,
            WorkspacePermission::ReadWorkflows,
        )
        .await?;
        WorkflowService::authorize(
            &s.workflow_service(),
            workflow.workspace_id,
            actor,
            WorkspacePermission::PublishWorkflows,
        )
        .await?;
        let mut event = AuditEvent::new(action::WORKFLOW_PUBLISHED, AuditOutcome::Success)
            .target("workflow", id);
        event.metadata.resource_name = Some(workflow.name.clone());
        event.workspace_id = Some(workflow.workspace_id.to_string());
        event.metadata.workflow_id = Some(id.to_string());
        event.metadata.changed_fields = vec!["published_version".into()];
        s.workflow_repository
            .publish(id, actor, revision, note, audit::prepare(event))
            .await
    }

    pub async fn restore(
        s: &WorkflowVersionServiceDependencies,
        id: WorkflowId,
        actor: UserId,
        version: u32,
        revision: i64,
    ) -> Result<crate::modules::workflow::domain::Workflow, Error> {
        if version == 0 || revision < 1 {
            return Err(Error::InvalidInput);
        }
        let mut workflow = WorkflowService::get(
            &s.workflow_service(),
            id,
            actor,
            WorkspacePermission::ReadWorkflows,
        )
        .await?;
        WorkflowService::authorize(
            &s.workflow_service(),
            workflow.workspace_id,
            actor,
            WorkspacePermission::UpdateWorkflows,
        )
        .await?;
        if workflow.revision != revision {
            return Err(Error::Conflict);
        }
        if workflow.status != crate::modules::workflow::domain::WorkflowStatus::Draft {
            return Err(Error::NotDraft);
        }
        let snapshot = s
            .workflow_repository
            .version(id, version)
            .await?
            .ok_or(Error::VersionNotFound)?;
        if snapshot.summary.workspace_id != workflow.workspace_id {
            return Err(Error::VersionNotFound);
        }
        workflow.name = snapshot.summary.name;
        workflow.description = snapshot.summary.description;
        workflow.nodes = snapshot.nodes;
        workflow.inputs = snapshot.inputs;
        workflow.edges = snapshot.edges;
        workflow.variables = snapshot.variables;
        let mut event = AuditEvent::new(action::WORKFLOW_VERSION_RESTORED, AuditOutcome::Success)
            .target("workflow", id);
        event.workspace_id = Some(workflow.workspace_id.to_string());
        event.metadata.workflow_id = Some(id.to_string());
        event.metadata.workflow_version = Some(version);
        event.metadata.source_revision = Some(snapshot.summary.source_revision);
        event.metadata.operation = Some("restore_draft".into());
        event.metadata.changed_fields = vec![
            "name".into(),
            "description".into(),
            "nodes".into(),
            "edges".into(),
            "variables".into(),
        ];
        s.workflow_repository
            .save(
                &workflow,
                actor,
                WorkspacePermission::UpdateWorkflows,
                super::workflow_repository::WorkflowWrite::Restore,
                audit::prepare(event),
            )
            .await
    }

    pub async fn list(
        s: &WorkflowVersionServiceDependencies,
        id: WorkflowId,
        actor: UserId,
        before: Option<u32>,
        limit: u32,
    ) -> Result<Vec<WorkflowVersionSummary>, Error> {
        if before == Some(0) || !(1..=100).contains(&limit) {
            return Err(Error::InvalidInput);
        }
        WorkflowService::get(
            &s.workflow_service(),
            id,
            actor,
            WorkspacePermission::ReadWorkflows,
        )
        .await?;
        s.workflow_repository.versions(id, before, limit).await
    }

    pub async fn get(
        s: &WorkflowVersionServiceDependencies,
        id: WorkflowId,
        actor: UserId,
        version: u32,
    ) -> Result<WorkflowVersion, Error> {
        if version == 0 {
            return Err(Error::InvalidInput);
        }
        WorkflowService::get(
            &s.workflow_service(),
            id,
            actor,
            WorkspacePermission::ReadWorkflows,
        )
        .await?;
        s.workflow_repository
            .version(id, version)
            .await?
            .ok_or(Error::VersionNotFound)
    }
}

#[derive(Clone)]
pub struct WorkflowVersionServiceDependencies {
    pub(crate) workflow_repository: std::sync::Arc<
        dyn crate::modules::workflow::application::workflow_repository::WorkflowRepository,
    >,
    pub(crate) workspace_repository: std::sync::Arc<
        dyn crate::modules::workspace::application::workspace_repository::WorkspaceRepository,
    >,
}

impl WorkflowVersionServiceDependencies {
    pub(crate) fn workflow_service(&self) -> WorkflowServiceDependencies {
        WorkflowServiceDependencies {
            workflow_repository: self.workflow_repository.clone(),
            workspace_repository: self.workspace_repository.clone(),
        }
    }
}
