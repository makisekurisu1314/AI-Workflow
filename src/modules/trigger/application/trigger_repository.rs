use crate::{
    modules::{
        audit::domain::AuditEvent,
        execution::application::execution_repository::ExecutionError,
        trigger::domain::{
            Activation, ActivationRequest, TriggerRequest,
            webhook::{WebhookDelivery, WebhookOutcome},
        },
    },
    shared::types::id::{NodeId, UserId, WorkflowId},
};

#[async_trait::async_trait]
pub trait TriggerRepository: Send + Sync {
    async fn get(&self, workflow: WorkflowId, actor: UserId) -> Result<Activation, ExecutionError>;
    async fn configure(
        &self,
        workflow: WorkflowId,
        actor: UserId,
        request: ActivationRequest,
        event: AuditEvent,
    ) -> Result<Activation, ExecutionError>;
    async fn configure_node(
        &self,
        workflow: WorkflowId,
        node: NodeId,
        actor: UserId,
        request: TriggerRequest,
        event: AuditEvent,
    ) -> Result<Activation, ExecutionError>;
    async fn webhook(
        &self,
        workflow: WorkflowId,
        node: NodeId,
        delivery: WebhookDelivery,
    ) -> Result<(crate::shared::types::id::WebhookDeliveryId, WebhookOutcome), ExecutionError>;
    async fn deliveries(
        &self,
        workflow: WorkflowId,
        node: Option<NodeId>,
        actor: UserId,
        before: Option<crate::shared::types::id::WebhookDeliveryId>,
        status: Option<crate::modules::trigger::domain::delivery::DeliveryStatus>,
        limit: u32,
    ) -> Result<crate::modules::trigger::domain::delivery::DeliveryPage, ExecutionError>;
    async fn delivery(
        &self,
        workflow: WorkflowId,
        node: NodeId,
        actor: UserId,
        id: crate::shared::types::id::WebhookDeliveryId,
    ) -> Result<crate::modules::trigger::domain::delivery::DeliveryRecord, ExecutionError>;
    async fn dispatch_due(&self, limit: u64) -> Result<(), ExecutionError>;
    async fn reconcile_interrupted_deliveries(&self, limit: u64) -> Result<(), ExecutionError>;
}
