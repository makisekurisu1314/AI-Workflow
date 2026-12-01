use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::modules::execution::domain::prediction::{
    PredictionBasis, PredictionMetric, PredictionRange, SelectedPrediction, WorkflowEstimate,
};
use crate::modules::{
    node_catalog::domain::node_type::{
        DurationHint, ExecutionDefinition, NodeIssue, NodeType, apply_defaults, validate_nodes,
    },
    workflow::domain::{
        Edge, Node, Position, Workflow,
        data_binding::DataBinding,
        validator::{MAX_EDGES, MAX_NODES, MAX_SETTING_BYTES, WorkflowValidator},
    },
};
use crate::shared::types::id::{EdgeId, NodeId, UserId, WorkflowId, WorkspaceId};

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CanvasEstimateRequest {
    pub entry_node_id: Option<NodeId>,
    pub workflow_id: Option<WorkflowId>,
    pub request_id: String,
    pub canvas_revision: u64,
    pub nodes: Vec<EstimateNode>,
    #[serde(default)]
    pub edges: Vec<EstimateEdge>,
    #[serde(default)]
    pub variables: Map<String, Value>,
    pub inputs: crate::modules::workflow::domain::input_contract::InputContract,
    #[serde(default)]
    pub input: Map<String, Value>,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EstimateNode {
    pub id: NodeId,
    pub node_type: String,
    pub node_type_version: u32,
    #[serde(default)]
    pub setting: Map<String, Value>,
    #[serde(default)]
    pub bindings: BTreeMap<String, DataBinding>,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EstimateEdge {
    pub source_node_id: NodeId,
    pub target_node_id: NodeId,
    pub source_port: String,
    pub target_port: String,
}

#[derive(Serialize)]
pub struct CanvasEstimate {
    pub entry_node_id: Option<NodeId>,
    pub queue: Option<crate::modules::execution::domain::queue_prediction::QueueEstimate>,
    pub node_execution: Option<SelectedPrediction>,
    pub request_id: String,
    pub canvas_revision: u64,
    pub workspace_id: WorkspaceId,
    pub generated_at: chrono::DateTime<chrono::Utc>,
    pub basis: &'static str,
    pub execution_model: &'static str,
    pub total: Option<SelectedPrediction>,
    pub nodes: Vec<CanvasNodeEstimate>,
    pub issues: Vec<NodeIssue>,
    pub graph_issue: Option<&'static str>,
    pub warnings: Vec<&'static str>,
}

#[derive(Serialize)]
pub struct CanvasNodeEstimate {
    pub prediction: Option<SelectedPrediction>,
    pub node_id: NodeId,
    pub basis: &'static str,
    pub duration: Option<DurationHint>,
    pub participation: &'static str,
}

impl CanvasEstimateRequest {
    pub fn select_entry(
        mut self,
        workspace: WorkspaceId,
        actor: UserId,
        types: &[NodeType],
    ) -> Result<Self, &'static str> {
        use crate::modules::workflow::domain::version::{WorkflowVersion, WorkflowVersionSummary};
        let workflow = self.workflow(workspace, actor, types);
        let snapshot = WorkflowVersion {
            summary: WorkflowVersionSummary {
                workflow_id: workflow.id,
                workspace_id: workspace,
                version: 0,
                source_revision: 1,
                published_revision: 1,
                published_by: actor,
                published_at: chrono::Utc::now(),
                version_note: None,
                name: workflow.name,
                description: workflow.description,
            },
            nodes: workflow.nodes,
            edges: workflow.edges,
            variables: workflow.variables,
            inputs: workflow.inputs,

            node_definitions: types.to_vec(),
            credential_ids: vec![],
        };
        let (selected, entry) =
            crate::modules::workflow::domain::entry::select(&snapshot, self.entry_node_id)?;
        self.entry_node_id = entry;
        self.nodes
            .retain(|node| selected.nodes.iter().any(|item| item.id == node.id));
        self.edges.retain(|edge| {
            self.nodes.iter().any(|node| node.id == edge.source_node_id)
                && self.nodes.iter().any(|node| node.id == edge.target_node_id)
        });
        Ok(self)
    }

    pub fn from_snapshot(
        snapshot: &crate::modules::workflow::domain::version::WorkflowVersion,
        input: &Map<String, Value>,
    ) -> Self {
        Self {
            entry_node_id: snapshot
                .nodes
                .iter()
                .find(|node| {
                    crate::modules::workflow::domain::entry::is_trigger(
                        node,
                        &snapshot.node_definitions,
                    )
                })
                .map(|node| node.id),
            workflow_id: Some(snapshot.summary.workflow_id),
            request_id: "saved-estimate".into(),
            canvas_revision: snapshot.summary.source_revision as u64,
            nodes: snapshot
                .nodes
                .iter()
                .map(|node| EstimateNode {
                    id: node.id,
                    node_type: node.node_type.clone(),
                    node_type_version: node.node_type_version,
                    setting: node.setting.clone(),
                    bindings: node.bindings.clone(),
                })
                .collect(),
            edges: snapshot
                .edges
                .iter()
                .map(|edge| EstimateEdge {
                    source_node_id: edge.source_node_id,
                    target_node_id: edge.target_node_id,
                    source_port: edge.source_port.clone(),
                    target_port: edge.target_port.clone(),
                })
                .collect(),
            variables: snapshot.variables.clone().into_iter().collect(),
            inputs: snapshot.inputs.clone(),
            input: input.clone(),
        }
    }

    pub fn workflow(&self, workspace: WorkspaceId, actor: UserId, types: &[NodeType]) -> Workflow {
        let mut workflow = Workflow::new(workspace, actor, "Canvas estimate".into(), None);
        workflow.variables = self.variables.clone().into_iter().collect();
        workflow.inputs = self.inputs.clone();
        workflow.nodes = self
            .nodes
            .clone()
            .into_iter()
            .map(|node| Node {
                id: node.id,
                name: node.node_type.clone(),
                node_type: node.node_type,
                node_type_version: node.node_type_version,
                position: Position { x: 0.0, y: 0.0 },
                setting: node.setting,
                bindings: node.bindings,
            })
            .collect();
        workflow.edges = self
            .edges
            .clone()
            .into_iter()
            .map(|edge| Edge {
                id: EdgeId::new(),
                source_node_id: edge.source_node_id,
                target_node_id: edge.target_node_id,
                source_port: edge.source_port,
                target_port: edge.target_port,
            })
            .collect();
        apply_defaults(&mut workflow, types);
        workflow
    }

    pub fn valid(&self) -> bool {
        let mut ids = HashSet::new();
        let values_valid = |values: &Map<String, Value>| {
            values.len() <= 64
                && values
                    .iter()
                    .all(|(key, _value)| !key.is_empty() && key.len() <= 100 && !key.contains('\0'))
                && serde_json::to_vec(values).is_ok_and(|bytes| bytes.len() <= MAX_SETTING_BYTES)
        };
        !self.request_id.is_empty()
            && self.request_id.len() <= 100
            && self
                .request_id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
            && self.canvas_revision <= 9007199254740991
            && self.nodes.len() <= MAX_NODES
            && self.edges.len() <= MAX_EDGES
            && values_valid(&self.variables)
            && self.variables.values().all(Value::is_string)
            && values_valid(&self.input)
            && crate::modules::workflow::domain::input_contract::valid_contract(&self.inputs)
            && self.nodes.iter().all(|node| {
                ids.insert(node.id)
                    && crate::modules::node_catalog::domain::node_type::identifier(&node.node_type)
                    && node.node_type_version > 0
                    && node.bindings.len() <= 64
                    && serde_json::to_vec(&node.setting)
                        .is_ok_and(|bytes| bytes.len() <= MAX_SETTING_BYTES)
                    && serde_json::to_vec(&node.bindings)
                        .is_ok_and(|bytes| bytes.len() <= MAX_SETTING_BYTES)
            })
            && self
                .edges
                .iter()
                .all(|edge| edge.source_port.len() <= 64 && edge.target_port.len() <= 64)
    }

    pub fn estimate(
        self,
        workspace: WorkspaceId,
        actor: UserId,
        types: &[NodeType],
        history: Option<&WorkflowEstimate>,
    ) -> CanvasEstimate {
        let mut workflow = self.workflow(workspace, actor, types);
        let graph_issue = WorkflowValidator::validate_draft(&workflow).err();
        let mut issues = validate_nodes(&workflow, types, true);
        workflow.variables.extend(
            crate::modules::workflow::domain::input_contract::with_defaults(
                &self.inputs,
                &self.input,
            ),
        );
        let mut nodes = Vec::new();
        for node in &workflow.nodes {
            let definition = types.iter().find(|definition| {
                definition.node_type == node.node_type
                    && definition.version == node.node_type_version
            });
            let executable = definition.is_some_and(NodeType::executable);
            if definition.is_some() && !executable {
                issues.push(NodeIssue {
                    node_id: node.id.to_string(),
                    field: "node_type".into(),
                    code: "EXECUTOR_UNAVAILABLE",
                    message: "Node does not have an executable definition",
                });
            }
            let duration = definition
                .filter(|_| executable)
                .and_then(|definition| definition.duration_hint.clone());
            let historical = history
                .and_then(|history| {
                    history
                        .nodes
                        .iter()
                        .find(|sample| sample.node_id == node.id)
                })
                .and_then(|sample| sample.duration.as_ref());
            let prediction = if executable {
                historical
                    .map(|value| {
                        SelectedPrediction::historical(value, PredictionMetric::NodeExecution)
                    })
                    .or_else(|| duration.as_ref().map(SelectedPrediction::baseline))
            } else {
                None
            };
            nodes.push(CanvasNodeEstimate {
                prediction: prediction.clone(),
                node_id: node.id,
                basis: match prediction.as_ref().map(|prediction| prediction.basis) {
                    Some(PredictionBasis::History) => "history",
                    Some(_) => "baseline",
                    None => "unknown",
                },
                duration,
                participation: "unknown",
            });
        }
        let structure_valid = graph_issue.is_none()
            && !issues.iter().any(|issue| {
                matches!(
                    issue.code,
                    "TRIGGER_REQUIRED"
                        | "TRIGGER_BINDING_INVALID"
                        | "INVALID_PORT"
                        | "PORT_CAPACITY"
                        | "UNKNOWN_NODE_TYPE"
                        | "INVALID_PLACEMENT"
                        | "EXECUTOR_UNAVAILABLE"
                )
            });
        let mut warnings = vec![
            "baseline_not_measured",
            "queue_and_scheduling_time_excluded",
            "credentials_not_checked",
        ];
        let mut total = if structure_valid {
            aggregate(&workflow, types, &mut nodes, &mut warnings)
        } else {
            None
        };
        let node_execution = total.clone();
        if structure_valid {
            if let Some(duration) = history.and_then(|history| history.turnaround.as_ref()) {
                total = Some(SelectedPrediction::historical(
                    duration,
                    PredictionMetric::Turnaround,
                ));
                warnings.retain(|warning| {
                    !matches!(
                        *warning,
                        "queue_and_scheduling_time_excluded"
                            | "branch_range_is_conservative"
                            | "missing_duration_hint"
                    )
                });
            }
        }
        let queue = history.and_then(|history| history.queue.clone());
        if queue.is_some() && structure_valid {
            total = history.and_then(|history| history.prediction.clone());
            if queue
                .as_ref()
                .is_some_and(|queue| queue.status == "adjusted")
            {
                warnings.retain(|warning| *warning != "queue_and_scheduling_time_excluded");
                warnings.push("queue_estimate_is_approximate");
            } else {
                warnings.push("queue_estimate_unavailable");
                if !warnings.contains(&"queue_and_scheduling_time_excluded") {
                    warnings.push("queue_and_scheduling_time_excluded");
                }
            }
        }
        if !nodes.iter().any(|node| {
            node.prediction
                .as_ref()
                .is_some_and(|prediction| prediction.basis == PredictionBasis::Baseline)
        }) {
            warnings.retain(|warning| *warning != "baseline_not_measured");
        }
        let basis = match total.as_ref().map(|prediction| prediction.basis) {
            Some(PredictionBasis::History) => "history",
            Some(PredictionBasis::Baseline) => "baseline",
            Some(PredictionBasis::Mixed) => "mixed",
            None => "unavailable",
        };
        CanvasEstimate {
            entry_node_id: self.entry_node_id,
            queue,
            node_execution,
            request_id: self.request_id,
            canvas_revision: self.canvas_revision,
            workspace_id: workspace,
            generated_at: chrono::Utc::now(),
            basis,
            execution_model: "serial",
            total,
            nodes,
            issues,
            graph_issue,
            warnings,
        }
    }
}

fn aggregate(
    workflow: &Workflow,
    types: &[NodeType],
    nodes: &mut [CanvasNodeEstimate],
    warnings: &mut Vec<&'static str>,
) -> Option<SelectedPrediction> {
    let mut active = HashMap::<NodeId, (bool, bool)>::new();
    let mut selected = HashMap::<NodeId, Option<&str>>::new();
    for node in &workflow.nodes {
        let definition = types.iter().find(|definition| {
            definition.node_type == node.node_type && definition.version == node.node_type_version
        })?;
        if matches!(definition.execution, Some(ExecutionDefinition::Condition)) {
            let branch = if node.bindings.is_empty() {
                node.setting
                    .get("variable")
                    .and_then(Value::as_str)
                    .and_then(|key| workflow.variables.get(key))
                    .and_then(Value::as_str)
                    .zip(node.setting.get("value").and_then(Value::as_str))
                    .and_then(|(actual, expected)| {
                        match node.setting.get("operator").and_then(Value::as_str) {
                            Some("equals") => Some(actual == expected),
                            Some("not_equals") => Some(actual != expected),
                            _ => None,
                        }
                    })
                    .map(|matched| if matched { "true" } else { "false" })
            } else {
                None
            };
            selected.insert(node.id, branch);
        }
    }
    loop {
        let before = active.len();
        for node in &workflow.nodes {
            if active.contains_key(&node.id) {
                continue;
            }
            let incoming: Vec<_> = workflow
                .edges
                .iter()
                .filter(|edge| edge.target_node_id == node.id)
                .collect();
            if incoming
                .iter()
                .any(|edge| !active.contains_key(&edge.source_node_id))
            {
                continue;
            }
            let mut state = (incoming.is_empty(), incoming.is_empty());
            for edge in incoming {
                let (certain, possible) = active[&edge.source_node_id];
                let (port_certain, port_possible) = match selected.get(&edge.source_node_id) {
                    Some(Some(port)) => (*port == edge.source_port, *port == edge.source_port),
                    Some(None) => (false, true),
                    None => (true, true),
                };
                state.0 |= certain && port_certain;
                state.1 |= possible && port_possible;
            }
            active.insert(node.id, state);
        }
        if active.len() == before {
            break;
        }
    }
    let mut minimum = 0.0;
    let mut expected = 0.0;
    let mut maximum = 0.0;
    let mut history_used = false;
    let mut baseline_used = false;
    let mut uncertain = false;
    let mut missing = false;
    for node in nodes {
        let (certain, possible) = *active.get(&node.node_id)?;
        node.participation = if certain {
            "included"
        } else if possible {
            "conditional"
        } else {
            "skipped"
        };
        if !possible {
            continue;
        }
        uncertain |= !certain;
        if let Some(duration) = &node.prediction {
            history_used |= duration.basis == PredictionBasis::History;
            baseline_used |= duration.basis == PredictionBasis::Baseline;
            if certain {
                minimum += duration.min_ms;
                expected += duration.expected_ms?;
            }
            maximum += duration.max_ms;
        } else {
            missing = true;
        }
    }
    if uncertain {
        warnings.push("branch_range_is_conservative");
    }
    if missing {
        warnings.push("missing_duration_hint");
        return None;
    }
    Some(SelectedPrediction {
        basis: match (history_used, baseline_used) {
            (true, true) => PredictionBasis::Mixed,
            (true, false) => PredictionBasis::History,
            _ => PredictionBasis::Baseline,
        },
        metric: PredictionMetric::NodeExecution,
        range_kind: PredictionRange::ComposedRange,
        samples: 0,
        min_ms: minimum,
        expected_ms: (!uncertain).then_some(expected),
        max_ms: maximum,
    })
}
