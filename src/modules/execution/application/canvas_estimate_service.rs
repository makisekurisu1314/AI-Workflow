use crate::modules::node_catalog::application::node_type_service::NodeTypeServiceDependencies;
use crate::modules::workflow::application::workflow_service::WorkflowServiceDependencies;

use crate::{
    modules::{
        audit::{
            application::audit,
            domain::{AuditEvent, AuditOutcome, action},
        },
        execution::domain::canvas_estimate::{CanvasEstimate, CanvasEstimateRequest},
        workflow::application::workflow_repository::WorkflowRepositoryError as Error,
        workspace::domain::WorkspacePermission,
    },
    shared::types::id::{UserId, WorkspaceId},
};

use crate::modules::{
    node_catalog::application::node_type_service::NodeTypeService,
    workflow::application::workflow_service::WorkflowService,
};

pub struct CanvasEstimateService;

impl CanvasEstimateService {
    pub async fn estimate(
        s: &CanvasEstimateServiceDependencies,
        workspace: WorkspaceId,
        actor: UserId,
        request: CanvasEstimateRequest,
    ) -> Result<CanvasEstimate, Error> {
        WorkflowService::authorize(
            &s.workflow_service(),
            workspace,
            actor,
            WorkspacePermission::UpdateWorkflows,
        )
        .await?;
        if !request.valid() {
            return Err(Error::InvalidInput);
        }
        let types = NodeTypeService::list(&s.node_type_service(), workspace, actor).await?;
        let request = request
            .select_entry(workspace, actor, &types)
            .map_err(|_| Error::InvalidInput)?;
        let history = if request.workflow_id.is_some() {
            Some(
                s.execution_repository
                    .canvas_history(workspace, actor, &request, &types)
                    .await
                    .map_err(|error| {
                        use crate::modules::execution::application::execution_repository::ExecutionError;
                        match error {
                            ExecutionError::Validation(error) => error,
                            ExecutionError::NotFound => Error::NotFound,
                            ExecutionError::Forbidden => Error::Forbidden,
                            ExecutionError::Conflict => Error::Conflict,
                            ExecutionError::InvalidInput => Error::InvalidInput,
                            ExecutionError::TransactionsRequired => Error::TransactionsRequired,
                            _ => Error::Storage,
                        }
                    })?,
            )
        } else {
            None
        };
        let workflow_id = request.workflow_id;
        let mut result = request
            .clone()
            .estimate(workspace, actor, &types, history.as_ref());
        if workflow_id.is_none() {
            s.execution_repository
                .adjust_canvas_queue(workspace, actor, &request, &mut result)
                .await
                .map_err(|error| {
                    use crate::modules::execution::application::execution_repository::ExecutionError;
                    match error {
                        ExecutionError::NotFound => Error::NotFound,
                        ExecutionError::Forbidden => Error::Forbidden,
                        ExecutionError::TransactionsRequired => Error::TransactionsRequired,
                        _ => Error::Storage,
                    }
                })?;
        }
        let mut event = AuditEvent::new(action::ANALYTICS_ACCESS, AuditOutcome::Success)
            .target("workspace", workspace);
        event.workspace_id = Some(workspace.to_string());
        event.metadata.operation = Some("canvas_estimate".into());
        event.metadata.workflow_id = workflow_id.map(|id| id.to_string());
        audit::record(&s.audit, event).await;
        Ok(result)
    }
}

#[derive(Clone)]
pub struct CanvasEstimateServiceDependencies {
    pub(crate) audit: std::sync::Arc<dyn crate::modules::audit::application::audit::AuditLog>,
    pub(crate) credential_repository: std::sync::Arc<
        dyn crate::modules::credential::application::credential_repository::CredentialRepository,
    >,
    pub(crate) execution_repository: std::sync::Arc<
        dyn crate::modules::execution::application::execution_repository::ExecutionRepository,
    >,
    pub(crate) node_type_repository: std::sync::Arc<
        dyn crate::modules::node_catalog::application::node_type_repository::NodeTypeRepository,
    >,
    pub(crate) workflow_repository: std::sync::Arc<
        dyn crate::modules::workflow::application::workflow_repository::WorkflowRepository,
    >,
    pub(crate) workspace_repository: std::sync::Arc<
        dyn crate::modules::workspace::application::workspace_repository::WorkspaceRepository,
    >,
}

impl CanvasEstimateServiceDependencies {
    pub(crate) fn node_type_service(&self) -> NodeTypeServiceDependencies {
        NodeTypeServiceDependencies {
            credential_repository: self.credential_repository.clone(),
            node_type_repository: self.node_type_repository.clone(),
            workflow_repository: self.workflow_repository.clone(),
            workspace_repository: self.workspace_repository.clone(),
        }
    }
    pub(crate) fn workflow_service(&self) -> WorkflowServiceDependencies {
        WorkflowServiceDependencies {
            workflow_repository: self.workflow_repository.clone(),
            workspace_repository: self.workspace_repository.clone(),
        }
    }
}
