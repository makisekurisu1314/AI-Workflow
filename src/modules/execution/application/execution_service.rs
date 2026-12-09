use serde_json::{Map, Value};

use crate::{
    modules::{
        audit::{
            application::audit,
            domain::{AuditEvent, AuditOutcome, action},
        },
        execution::{
            application::execution_repository::ExecutionError as Error,
            domain::{
                execution::{Execution, MAX_INPUT_BYTES},
                execution_summary::ExecutionSummary,
            },
        },
    },
    shared::types::id::{ExecutionId, TaskId, UserId, WorkflowId},
};

pub struct ExecutionService;

impl ExecutionService {
    pub async fn estimate_published(
        s: &ExecutionServiceDependencies,
        workflow: WorkflowId,
        actor: UserId,
        version: u32,
        task: Option<(TaskId, i64)>,
        entry_node_id: Option<crate::shared::types::id::NodeId>,
        input: Map<String, Value>,
    ) -> Result<crate::modules::execution::domain::prediction::WorkflowEstimate, Error> {
        if version == 0 || task.is_some_and(|(_, revision)| revision < 1) {
            return Err(Error::InvalidInput);
        }
        Self::validate_input("estimate", &input)?;
        let result = s
            .execution_repository
            .estimate_published(workflow, actor, version, task, entry_node_id, input)
            .await?;
        let mut event = AuditEvent::new(action::ANALYTICS_ACCESS, AuditOutcome::Success)
            .target("workflow", workflow);
        event.workspace_id = Some(result.workspace_id.to_string());
        event.metadata.workflow_id = Some(workflow.to_string());
        event.metadata.workflow_version = Some(version);
        event.metadata.task_id = task.map(|(id, _)| id.to_string());
        event.metadata.operation = Some(
            if task.is_some() {
                "task_estimate"
            } else {
                "published_estimate"
            }
            .into(),
        );
        audit::record(&s.audit, event).await;
        Ok(result)
    }

    pub async fn progress(
        s: &ExecutionServiceDependencies,
        id: ExecutionId,
        actor: UserId,
    ) -> Result<crate::modules::execution::domain::prediction::ExecutionProgress, Error> {
        let execution = s.execution_repository.get(id, actor).await?;
        let mut event = AuditEvent::new(action::ANALYTICS_ACCESS, AuditOutcome::Success)
            .target("execution", id);
        event.workspace_id = Some(execution.workspace_id.to_string());
        event.metadata.workflow_id = Some(execution.workflow_id.to_string());
        event.metadata.task_id = execution.task_id.map(|id| id.to_string());
        event.metadata.operation = Some("execution_progress".into());
        audit::record(&s.audit, event).await;
        Ok(
            crate::modules::execution::domain::prediction::ExecutionProgress::from_execution(
                &execution,
                chrono::Utc::now(),
            ),
        )
    }
    pub async fn estimate(
        s: &ExecutionServiceDependencies,
        workflow: WorkflowId,
        actor: UserId,
        revision: i64,
        entry_node_id: Option<crate::shared::types::id::NodeId>,
        input: Map<String, Value>,
    ) -> Result<crate::modules::execution::domain::prediction::WorkflowEstimate, Error> {
        if revision < 1 {
            return Err(Error::InvalidInput);
        }
        Self::validate_input("estimate", &input)?;
        let result = s
            .execution_repository
            .estimate(workflow, actor, revision, entry_node_id, input)
            .await?;
        let mut event = AuditEvent::new(action::ANALYTICS_ACCESS, AuditOutcome::Success)
            .target("workflow", workflow);
        event.metadata.workflow_id = Some(workflow.to_string());
        event.metadata.source_revision = Some(revision);
        event.metadata.operation = Some("draft_estimate".into());
        event.workspace_id = Some(result.workspace_id.to_string());
        audit::record(&s.audit, event).await;
        Ok(result)
    }

    pub async fn analysis(
        s: &ExecutionServiceDependencies,
        id: ExecutionId,
        actor: UserId,
    ) -> Result<crate::modules::execution::domain::prediction::ExecutionAnalysis, Error> {
        let execution = s.execution_repository.get(id, actor).await?;
        let mut event = AuditEvent::new(action::ANALYTICS_ACCESS, AuditOutcome::Success)
            .target("execution", id);
        event.workspace_id = Some(execution.workspace_id.to_string());
        event.metadata.workflow_id = Some(execution.workflow_id.to_string());
        event.metadata.source_revision = Some(execution.source_revision);
        event.metadata.operation = Some("execution_analysis".into());
        audit::record(&s.audit, event).await;
        Ok(
            crate::modules::execution::domain::prediction::ExecutionAnalysis::from_execution(
                &execution,
            ),
        )
    }

    pub(crate) fn validate_input(
        request_key: &str,
        input: &Map<String, Value>,
    ) -> Result<(), Error> {
        if request_key.is_empty()
            || request_key.len() > 100
            || !request_key
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
            || input.len() > 64
            || serde_json::to_vec(&input)
                .map_err(|_| Error::InvalidInput)?
                .len()
                > MAX_INPUT_BYTES
            || input
                .iter()
                .any(|(key, _value)| key.is_empty() || key.len() > 100 || key.contains('\0'))
        {
            return Err(Error::InvalidInput);
        }
        Ok(())
    }
    pub async fn test_run(
        s: &ExecutionServiceDependencies,
        workflow: WorkflowId,
        actor: UserId,
        revision: i64,
        request_key: String,
        entry_node_id: Option<crate::shared::types::id::NodeId>,
        input: Map<String, Value>,
        delivery: crate::modules::execution::domain::draft_delivery::DraftDelivery,
    ) -> Result<Execution, Error> {
        if revision < 1 {
            return Err(Error::InvalidInput);
        }
        Self::validate_input(&request_key, &input)?;
        s.execution_repository
            .start_with_conflict_retry(
                workflow,
                actor,
                crate::modules::execution::domain::execution::ExecutionSource::Draft {
                    revision,
                    delivery,
                },
                None,
                request_key,
                entry_node_id,
                input,
                Self::event(action::EXECUTION_TEST_STARTED, workflow),
            )
            .await
    }
    pub async fn test_runs(
        s: &ExecutionServiceDependencies,
        workflow: WorkflowId,
        actor: UserId,
        before: Option<ExecutionId>,
        limit: u32,
    ) -> Result<Vec<ExecutionSummary>, Error> {
        if !(1..=100).contains(&limit) {
            return Err(Error::InvalidInput);
        }
        s.execution_repository
            .list(
                workflow,
                actor,
                None,
                crate::modules::execution::domain::execution::ExecutionMode::Draft,
                before,
                limit,
            )
            .await
    }

    fn event(name: &str, id: impl ToString) -> AuditEvent {
        audit::prepare(AuditEvent::new(name, AuditOutcome::Success).target("execution", id))
    }

    pub async fn start(
        s: &ExecutionServiceDependencies,
        workflow: WorkflowId,
        actor: UserId,
        version: u32,
        request_key: String,
        entry_node_id: Option<crate::shared::types::id::NodeId>,
        input: Map<String, Value>,
    ) -> Result<Execution, Error> {
        Self::start_scoped(
            s,
            workflow,
            actor,
            version,
            None,
            request_key,
            entry_node_id,
            input,
        )
        .await
    }

    pub async fn start_scoped(
        s: &ExecutionServiceDependencies,
        workflow: WorkflowId,
        actor: UserId,
        version: u32,
        task: Option<(crate::shared::types::id::TaskId, i64)>,
        request_key: String,
        entry_node_id: Option<crate::shared::types::id::NodeId>,
        input: Map<String, Value>,
    ) -> Result<Execution, Error> {
        if task.is_some_and(|(_, revision)| revision < 1) || version == 0 {
            return Err(Error::InvalidInput);
        }
        Self::validate_input(&request_key, &input)?;
        s.execution_repository
            .start_with_conflict_retry(
                workflow,
                actor,
                crate::modules::execution::domain::execution::ExecutionSource::Published(version),
                task,
                request_key,
                entry_node_id,
                input,
                Self::event(action::EXECUTION_STARTED, workflow),
            )
            .await
    }

    pub async fn retry(
        s: &ExecutionServiceDependencies,
        id: ExecutionId,
        actor: UserId,
        revision: i64,
        task_revision: Option<i64>,
        request_key: String,
    ) -> Result<Execution, Error> {
        if revision < 1 || task_revision.is_some_and(|value| value < 1) {
            return Err(Error::InvalidInput);
        }
        Self::validate_input(&request_key, &Map::new())?;
        let original = s.execution_repository.get(id, actor).await?;
        if original.task_id.is_some() != task_revision.is_some() {
            return Err(Error::InvalidInput);
        }
        s.execution_repository
            .start_with_conflict_retry(
                original.workflow_id,
                actor,
                crate::modules::execution::domain::execution::ExecutionSource::Retry {
                    id,
                    revision,
                },
                original.task_id.zip(task_revision),
                request_key,
                original.entry_node_id,
                original.input,
                Self::event(action::EXECUTION_STARTED, id),
            )
            .await
    }

    pub async fn get(
        s: &ExecutionServiceDependencies,
        id: ExecutionId,
        actor: UserId,
    ) -> Result<Execution, Error> {
        s.execution_repository.get(id, actor).await
    }

    pub async fn list(
        s: &ExecutionServiceDependencies,
        workflow: WorkflowId,
        actor: UserId,
        before: Option<ExecutionId>,
        limit: u32,
    ) -> Result<Vec<ExecutionSummary>, Error> {
        Self::list_scoped(s, workflow, actor, None, before, limit).await
    }

    pub async fn list_scoped(
        s: &ExecutionServiceDependencies,
        workflow: WorkflowId,
        actor: UserId,
        task: Option<crate::shared::types::id::TaskId>,
        before: Option<ExecutionId>,
        limit: u32,
    ) -> Result<Vec<ExecutionSummary>, Error> {
        if !(1..=100).contains(&limit) {
            return Err(Error::InvalidInput);
        }
        s.execution_repository
            .list(
                workflow,
                actor,
                task,
                crate::modules::execution::domain::execution::ExecutionMode::Published,
                before,
                limit,
            )
            .await
    }

    pub async fn cancel(
        s: &ExecutionServiceDependencies,
        id: ExecutionId,
        actor: UserId,
        revision: i64,
    ) -> Result<Execution, Error> {
        if revision < 1 {
            return Err(Error::InvalidInput);
        }
        s.execution_repository
            .cancel(
                id,
                actor,
                revision,
                Self::event(action::EXECUTION_CANCELLED, id),
            )
            .await
    }
}

#[derive(Clone)]
pub struct ExecutionServiceDependencies {
    pub(crate) audit: std::sync::Arc<dyn crate::modules::audit::application::audit::AuditLog>,
    pub(crate) execution_repository: std::sync::Arc<
        dyn crate::modules::execution::application::execution_repository::ExecutionRepository,
    >,
}
