use crate::shared::types::id::{ExecutionId, NodeId, WebhookDeliveryId, WorkflowId};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeliveryStatus {
    Processing,
    Accepted,
    Ignored,
    Rejected,
    Failed,
}

#[derive(Serialize, Deserialize)]
pub struct DeliveryRecord {
    pub id: WebhookDeliveryId,
    pub workflow_id: WorkflowId,
    pub node_id: NodeId,
    pub provider: super::webhook::WebhookProvider,
    pub activation_revision: i64,
    pub node_revision: i64,
    pub version: u32,
    pub status: DeliveryStatus,
    pub reason: Option<String>,
    pub execution_id: Option<ExecutionId>,
    pub received_at: DateTime<Utc>,
    pub finished_at: Option<DateTime<Utc>>,
    pub expires_at: DateTime<Utc>,
}

#[derive(Serialize)]
pub struct DeliveryPage {
    pub items: Vec<DeliveryRecord>,
    pub next_cursor: Option<WebhookDeliveryId>,
}
