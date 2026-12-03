use std::collections::HashMap;

use chrono::{DateTime, Utc};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::modules::{
    node_catalog::domain::node_type::NodeType,
    workflow::domain::{data_binding::resolve_settings, version::WorkflowVersion},
};
use crate::shared::types::id::{ExecutionId, NodeId, TaskId, UserId, WorkflowId, WorkspaceId};

pub const MAX_INPUT_BYTES: usize = 8192;
pub const MAX_OUTPUT_BYTES: usize = 8192;
pub const MAX_ACTIVE_EXECUTIONS: i64 = 100;
pub const NODE_TIMEOUT_SECONDS: u64 = 130;
pub const NODE_LEASE_SECONDS: i64 = 180;

pub fn valid_outputs(definition: &NodeType, outputs: &Map<String, Value>) -> bool {
    use crate::modules::node_catalog::domain::node_type::SettingKind;
    outputs.len() == definition.data_outputs.len()
        && definition.data_outputs.iter().all(|field| {
            outputs.get(&field.key).is_some_and(|value| {
                if value.is_null() {
                    return field.nullable;
                }
                match field.kind {
                    SettingKind::String => value.is_string(),
                    SettingKind::Integer => value.is_i64(),
                    SettingKind::Boolean => value.is_boolean(),
                    SettingKind::Object => value.is_object(),
                    SettingKind::Array => value.is_array(),
                }
            })
        })
        && serde_json::to_vec(outputs).is_ok_and(|bytes| bytes.len() <= MAX_OUTPUT_BYTES)
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExecutionMode {
    #[default]
    Published,
    Draft,
}

#[derive(Clone)]
pub enum ExecutionSource {
    Retry {
        id: ExecutionId,
        revision: i64,
    },
    Triggered {
        delivery_id: Option<crate::shared::types::id::WebhookDeliveryId>,
        activation_revision: i64,
        body_hash: Option<[u8; 32]>,
        version: u32,
        revision: i64,
        due: Option<DateTime<Utc>>,
    },
    Published(u32),
    Draft {
        revision: i64,
        delivery: super::draft_delivery::DraftDelivery,
    },
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExecutionStatus {
    Queued,
    Running,
    WaitingForApproval,
    WaitingForInput,
    Completed,
    Failed,
    Cancelled,
}

impl ExecutionStatus {
    pub fn terminal(self) -> bool {
        matches!(self, Self::Completed | Self::Failed | Self::Cancelled)
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NodeStatus {
    Pending,
    Running,
    WaitingForApproval,
    WaitingForInput,
    Completed,
    Skipped,
    Failed,
    Cancelled,
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct NodeRun {
    pub started_at: Option<DateTime<Utc>>,
    pub finished_at: Option<DateTime<Utc>>,
    pub node_id: NodeId,
    pub status: NodeStatus,
    pub outputs: Map<String, Value>,
    pub selected_ports: Vec<String>,
    pub error_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reused_from: Option<ExecutionId>,
    #[serde(default)]
    pub lease_id: Option<String>,
    #[serde(default)]
    pub lease_until: Option<DateTime<Utc>>,
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct Execution {
    #[serde(default)]
    pub archived: bool,
    pub estimate: Option<crate::modules::execution::domain::prediction::WorkflowEstimate>,
    pub id: ExecutionId,
    pub retry_of: Option<ExecutionId>,
    pub trigger_revision: Option<i64>,
    #[serde(skip)]
    pub webhook_body_hash: Option<String>,
    pub entry_node_id: Option<crate::shared::types::id::NodeId>,
    pub task_id: Option<TaskId>,
    pub workflow_id: WorkflowId,
    pub workspace_id: WorkspaceId,
    pub version: Option<u32>,
    pub mode: ExecutionMode,
    #[serde(default)]
    pub preview: bool,
    pub source_revision: i64,
    pub started_by: UserId,
    pub request_key: String,
    pub input: Map<String, Value>,
    pub status: ExecutionStatus,
    pub revision: i64,
    pub nodes: Vec<NodeRun>,
    pub active_node_id: Option<NodeId>,
    pub lease_until: Option<DateTime<Utc>>,
    pub error_code: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub finished_at: Option<DateTime<Utc>>,
}

impl Execution {
    pub fn new(
        snapshot: &WorkflowVersion,
        actor: UserId,
        request_key: String,
        input: Map<String, Value>,
        now: DateTime<Utc>,
    ) -> Self {
        Self {
            archived: false,
            estimate: None,
            id: ExecutionId::new(),
            retry_of: None,
            trigger_revision: None,
            webhook_body_hash: None,
            entry_node_id: None,
            task_id: None,
            workflow_id: snapshot.summary.workflow_id,
            workspace_id: snapshot.summary.workspace_id,
            version: Some(snapshot.summary.version),
            mode: ExecutionMode::Published,
            preview: false,
            source_revision: snapshot.summary.source_revision,
            started_by: actor,
            request_key,
            input,
            status: ExecutionStatus::Queued,
            revision: 1,
            nodes: snapshot
                .nodes
                .iter()
                .map(|node| NodeRun {
                    started_at: None,
                    finished_at: None,
                    node_id: node.id,
                    status: NodeStatus::Pending,
                    outputs: Map::new(),
                    selected_ports: Vec::new(),
                    error_code: None,
                    reused_from: None,
                    lease_id: None,
                    lease_until: None,
                })
                .collect(),
            active_node_id: None,
            lease_until: None,
            error_code: None,
            created_at: now,
            updated_at: now,
            finished_at: None,
        }
    }

    pub fn resume_from(&mut self, original: &Self, snapshot: &WorkflowVersion) -> bool {
        for run in &mut self.nodes {
            let Some(previous) = original
                .nodes
                .iter()
                .find(|previous| previous.node_id == run.node_id)
            else {
                continue;
            };
            if previous.status == NodeStatus::Completed {
                run.status = NodeStatus::Completed;
                run.outputs.clone_from(&previous.outputs);
                run.selected_ports.clone_from(&previous.selected_ports);
                run.reused_from = Some(previous.reused_from.unwrap_or(original.id));
                continue;
            }

            let is_delivery = snapshot.nodes.iter().find(|node| node.id == run.node_id).is_some_and(|node| {
                matches!(node.node_type.as_str(), "discord_send_message" | "microsoft_365_send_email") || snapshot.node_definitions.iter().any(|definition| {
                    definition.node_type == node.node_type && definition.version == node.node_type_version &&
                        matches!(definition.execution, Some(crate::modules::node_catalog::domain::node_type::ExecutionDefinition::Email))
                })
            });
            if is_delivery
                && previous.started_at.is_some()
                && !matches!(
                    previous.error_code.as_deref(),
                    Some(
                        "EMAIL_SETTINGS_INVALID"
                            | "INVALID_EXECUTION_DEFINITION"
                            | "HTTP_PREPARATION_FAILED"
                            | "HTTP_DESTINATION_DENIED"
                            | "HTTP_DNS_FAILED"
                            | "HTTP_CLIENT_UNAVAILABLE"
                            | "HTTP_RESPONSE_STATUS_400"
                            | "HTTP_RESPONSE_STATUS_401"
                            | "HTTP_RESPONSE_STATUS_403"
                            | "HTTP_RESPONSE_STATUS_404"
                            | "HTTP_RESPONSE_STATUS_429"
                    )
                )
            {
                return false;
            }
        }
        true
    }

    pub fn stop(&mut self, status: ExecutionStatus, code: Option<&str>, now: DateTime<Utc>) {
        for node in &mut self.nodes {
            if matches!(node.status, NodeStatus::Running | NodeStatus::Pending | NodeStatus::WaitingForApproval | NodeStatus::WaitingForInput) {
                node.finished_at = Some(now);
                node.status =
                    if node.status == NodeStatus::Running && status == ExecutionStatus::Failed {
                        node.error_code = code.map(str::to_owned);
                        NodeStatus::Failed
                    } else {
                        NodeStatus::Cancelled
                    };
                node.lease_id = None;
                node.lease_until = None;
            }
        }
        self.status = status;
        self.error_code = code.map(str::to_owned);
        self.active_node_id = None;
        self.lease_until = None;
        self.finished_at = Some(now);
    }

    pub fn fail_node(&mut self, index: usize, code: &str, now: DateTime<Utc>) {
        if let Some(node) = self.nodes.get_mut(index) {
            node.status = NodeStatus::Failed;
            node.error_code = Some(code.to_owned());
            node.finished_at = Some(now);
            node.lease_id = None;
            node.lease_until = None;
        }
        for node in &mut self.nodes {
            if matches!(node.status, NodeStatus::Pending | NodeStatus::WaitingForApproval | NodeStatus::WaitingForInput) {
                node.status = NodeStatus::Cancelled;
                node.finished_at = Some(now);
                node.lease_id = None;
                node.lease_until = None;
            }
        }
        self.error_code.get_or_insert_with(|| code.to_owned());
        self.active_node_id = self
            .nodes
            .iter()
            .find(|node| node.status == NodeStatus::Running)
            .map(|node| node.node_id);
        self.lease_until = self
            .nodes
            .iter()
            .filter(|node| node.status == NodeStatus::Running)
            .filter_map(|node| node.lease_until)
            .max();
        if self.active_node_id.is_some() {
            self.status = ExecutionStatus::Running;
            self.finished_at = None;
        } else {
            self.status = ExecutionStatus::Failed;
            self.finished_at = Some(now);
        }
    }

    pub fn park_for_task(&mut self, index: usize, task_id: TaskId, is_input: bool) {
        let node = &mut self.nodes[index];
        node.status = if is_input { NodeStatus::WaitingForInput } else { NodeStatus::WaitingForApproval };
        node.lease_id = None;
        node.lease_until = None;
        node.outputs.insert("task_id".into(), serde_json::json!(task_id));
        self.refresh_active_nodes();
    }

    pub fn resolve_approval(&mut self, task_id: TaskId, decision: &str, now: DateTime<Utc>) -> bool {
        self.resume_task_wait(task_id, NodeStatus::WaitingForApproval, decision,
            "decision", serde_json::json!(decision), now)
    }

    pub fn resolve_task_input(&mut self, task_id: TaskId, input: Option<Map<String, Value>>, now: DateTime<Utc>) -> bool {
        let port = if input.is_some() { "submitted" } else { "timed_out" };
        self.resume_task_wait(task_id, NodeStatus::WaitingForInput, port, "data",
            input.map(Value::Object).unwrap_or(Value::Null), now)
    }

    fn resume_task_wait(&mut self, task_id: TaskId, waiting: NodeStatus, port: &str, output: &str, value: Value, now: DateTime<Utc>) -> bool {
        if self.status.terminal() { return false; }
        let task_id = serde_json::json!(task_id);
        let Some(node) = self.nodes.iter_mut().find(|node| {
            node.status == waiting && node.outputs.get("task_id") == Some(&task_id)
        }) else { return false; };
        node.status = NodeStatus::Completed;
        node.finished_at = Some(now);
        node.outputs.insert(output.into(), value);
        node.selected_ports = vec![port.into()];
        self.refresh_active_nodes();
        true
    }

    fn refresh_active_nodes(&mut self) {
        self.active_node_id = self.nodes.iter().find(|node| node.status == NodeStatus::Running)
            .map(|node| node.node_id);
        self.lease_until = self.nodes.iter().filter(|node| node.status == NodeStatus::Running)
            .filter_map(|node| node.lease_until).max();
        self.status = if self.active_node_id.is_some() {
            ExecutionStatus::Running
        } else if self.nodes.iter().any(|node| node.status == NodeStatus::WaitingForApproval) {
            ExecutionStatus::WaitingForApproval
        } else if self.nodes.iter().any(|node| node.status == NodeStatus::WaitingForInput) {
            ExecutionStatus::WaitingForInput
        } else {
            ExecutionStatus::Queued
        };
    }

    pub fn schedule(&mut self, snapshot: &WorkflowVersion, now: DateTime<Utc>) -> Option<usize> {
        loop {
            let mut skipped = false;
            for index in 0..self.nodes.len() {
                if self.nodes[index].status != NodeStatus::Pending {
                    continue;
                }
                let incoming: Vec<_> = snapshot
                    .edges
                    .iter()
                    .filter(|edge| edge.target_node_id == self.nodes[index].node_id)
                    .collect();
                if incoming.iter().any(|edge| {
                    self.nodes
                        .iter()
                        .find(|node| node.node_id == edge.source_node_id)
                        .is_none_or(|node| {
                            !matches!(node.status, NodeStatus::Completed | NodeStatus::Skipped)
                        })
                }) {
                    continue;
                }
                let active = incoming.is_empty()
                    || incoming.iter().any(|edge| {
                        self.nodes.iter().any(|node| {
                            node.node_id == edge.source_node_id
                                && node.status == NodeStatus::Completed
                                && node.selected_ports.contains(&edge.source_port)
                        })
                    });
                if active {
                    return Some(index);
                }
                self.nodes[index].status = NodeStatus::Skipped;
                self.nodes[index].finished_at = Some(now);
                skipped = true;
            }
            if !skipped {
                return None;
            }
        }
    }

    pub fn settings(
        &self,
        snapshot: &WorkflowVersion,
        index: usize,
    ) -> Result<(NodeType, Map<String, Value>), &'static str> {
        let node = snapshot
            .nodes
            .iter()
            .find(|node| node.id == self.nodes[index].node_id)
            .ok_or("INVALID_SNAPSHOT")?;
        let definition = snapshot
            .node_definitions
            .iter()
            .find(|item| item.node_type == node.node_type && item.version == node.node_type_version)
            .ok_or("INVALID_SNAPSHOT")?;
        let outputs: HashMap<_, _> = self
            .nodes
            .iter()
            .filter(|node| node.status == NodeStatus::Completed)
            .map(|node| (node.node_id, node.outputs.clone()))
            .collect();
        let input = crate::modules::workflow::domain::input_contract::with_defaults(
            &snapshot.inputs,
            &self.input,
        );
        let settings = resolve_settings(node, definition, &outputs, &input)
            .map_err(|_| "SETTING_RESOLUTION_FAILED")?;
        Ok((definition.clone(), settings))
    }
}
