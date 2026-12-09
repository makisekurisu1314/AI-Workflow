use crate::{
    modules::{
        audit::domain::AuditEvent,
        credential::domain::Credential,
        execution::domain::{execution::Execution, execution_summary::ExecutionSummary},
        node_catalog::domain::node_type::NodeType,
    },
    shared::types::id::{ExecutionId, TaskId, UserId, WorkflowId},
};
use async_trait::async_trait;
use serde_json::{Map, Value};
use std::{
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};

static START_RETRY_SEQUENCE: AtomicU64 = AtomicU64::new(0);

fn start_retry_delay(request_key: &str, attempt: u32) -> Duration {
    let backoff_ms = 25_u64.saturating_mul(1_u64 << attempt.min(5));
    let sequence = START_RETRY_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let key_hash = request_key
        .bytes()
        .fold(sequence ^ 0x9e37_79b9_7f4a_7c15, |hash, byte| {
            hash.wrapping_mul(0x100_0000_01b3) ^ u64::from(byte)
        });
    let jitter_ms = key_hash % (backoff_ms / 2 + 1);
    Duration::from_millis(backoff_ms + jitter_ms)
}

pub struct ExecutionJob {
    pub execution: Execution,
    pub index: usize,
    pub definition: NodeType,
    pub settings: Map<String, Value>,
    pub variables: Map<String, Value>,
    pub credential: Option<Credential>,
    pub(crate) delegated_credential: bool,
    pub lease_id: String,
    pub lease_until: chrono::DateTime<chrono::Utc>,
}

pub enum ExecutionClaim {
    Idle,
    Advanced,
    Job(Box<ExecutionJob>),
}

#[derive(Clone)]
pub enum NodeResult {
    Completed {
        outputs: Map<String, Value>,
        ports: Vec<String>,
    },
    Failed(&'static str),
    ParkedForTask,
}

#[derive(Debug)]
pub enum ExecutionError {
    Archived,
    Validation(crate::modules::workflow::application::workflow_repository::WorkflowRepositoryError),
    Storage,
    TransactionsRequired,
    NotFound,
    Forbidden,
    Conflict,
    AlreadyRetried,
    DeliveryUncertain,
    InvalidInput,
    InputContract(String),
    DraftDelivery(&'static str),
    Capacity,
    Unsupported,
}

#[async_trait]
pub trait ExecutionRepository: Send + Sync {
    async fn estimate_published(
        &self,
        workflow: WorkflowId,
        actor: UserId,
        version: u32,
        task: Option<(TaskId, i64)>,
        entry_node_id: Option<crate::shared::types::id::NodeId>,
        input: Map<String, Value>,
    ) -> Result<crate::modules::execution::domain::prediction::WorkflowEstimate, ExecutionError>;
    async fn adjust_canvas_queue(
        &self,
        workspace: crate::shared::types::id::WorkspaceId,
        actor: UserId,
        request: &crate::modules::execution::domain::canvas_estimate::CanvasEstimateRequest,
        estimate: &mut crate::modules::execution::domain::canvas_estimate::CanvasEstimate,
    ) -> Result<(), ExecutionError>;
    async fn canvas_history(
        &self,
        workspace: crate::shared::types::id::WorkspaceId,
        actor: UserId,
        request: &crate::modules::execution::domain::canvas_estimate::CanvasEstimateRequest,
        types: &[NodeType],
    ) -> Result<crate::modules::execution::domain::prediction::WorkflowEstimate, ExecutionError>;

    async fn estimate(
        &self,
        workflow: WorkflowId,
        actor: UserId,
        revision: i64,
        entry_node_id: Option<crate::shared::types::id::NodeId>,
        input: Map<String, Value>,
    ) -> Result<crate::modules::execution::domain::prediction::WorkflowEstimate, ExecutionError>;

    async fn start(
        &self,
        workflow: WorkflowId,
        actor: UserId,
        source: crate::modules::execution::domain::execution::ExecutionSource,
        task: Option<(TaskId, i64)>,
        request_key: String,
        entry_node_id: Option<crate::shared::types::id::NodeId>,
        input: Map<String, Value>,
        event: AuditEvent,
    ) -> Result<Execution, ExecutionError>;
    async fn start_with_conflict_retry(
        &self,
        workflow: WorkflowId,
        actor: UserId,
        source: crate::modules::execution::domain::execution::ExecutionSource,
        task: Option<(TaskId, i64)>,
        request_key: String,
        entry_node_id: Option<crate::shared::types::id::NodeId>,
        input: Map<String, Value>,
        event: AuditEvent,
    ) -> Result<Execution, ExecutionError> {
        const MAX_ATTEMPTS: u32 = 16;

        for attempt in 0..MAX_ATTEMPTS {
            let result = self
                .start(
                    workflow,
                    actor,
                    source.clone(),
                    task,
                    request_key.clone(),
                    entry_node_id,
                    input.clone(),
                    event.clone(),
                )
                .await;

            match result {
                Err(ExecutionError::Conflict) if attempt + 1 < MAX_ATTEMPTS => {
                    tokio::time::sleep(start_retry_delay(&request_key, attempt)).await;
                }
                result => return result,
            }
        }

        unreachable!()
    }
    async fn get(&self, id: ExecutionId, actor: UserId) -> Result<Execution, ExecutionError>;
    async fn list(
        &self,
        workflow: WorkflowId,
        actor: UserId,
        task: Option<TaskId>,
        mode: crate::modules::execution::domain::execution::ExecutionMode,
        before: Option<ExecutionId>,
        limit: u32,
    ) -> Result<Vec<ExecutionSummary>, ExecutionError>;
    async fn cancel(
        &self,
        id: ExecutionId,
        actor: UserId,
        revision: i64,
        event: AuditEvent,
    ) -> Result<Execution, ExecutionError>;
    async fn claim(&self) -> Result<ExecutionClaim, ExecutionError>;
    async fn finish(&self, job: &ExecutionJob, result: NodeResult) -> Result<(), ExecutionError>;
}
