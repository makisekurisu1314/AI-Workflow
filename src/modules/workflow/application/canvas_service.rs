use crate::modules::node_catalog::application::node_type_service::NodeTypeServiceDependencies;
use crate::modules::workflow::application::workflow_service::WorkflowServiceDependencies;
use crate::modules::workflow::application::workflow_repository::WorkflowWrite;
use crate::modules::workflow::domain::data_binding::remove_node_output_bindings;
use std::collections::HashSet;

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
            domain::{Edge, Node, Workflow, WorkflowStatus, validator::WorkflowValidator},
        },
        workspace::domain::WorkspacePermission,
    },
    shared::types::id::{EdgeId, NodeId, UserId, WorkflowId},
};

pub enum CanvasChange {
    Replace { nodes: Vec<Node>, edges: Vec<Edge> },
    Parameters(Vec<ParameterChange>),
    AddNode(Node),
    UpdateNode(Node),
    DeleteNode(NodeId),
    AddEdge(Edge),
    UpdateEdge(Edge),
    DeleteEdge(EdgeId),
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ParameterChange {
    node_id: NodeId,
    field: String,
    change: ParameterValue,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "snake_case")]
enum ParameterValue {
    Set(serde_json::Value),
    Bind(crate::modules::workflow::domain::data_binding::DataBinding),
    Unset,
}

pub struct CanvasService;

impl CanvasService {
    pub async fn change(
        s: &CanvasServiceDependencies,
        id: WorkflowId,
        actor: UserId,
        revision: i64,
        change: CanvasChange,
    ) -> Result<Workflow, Error> {
        let mut workflow = WorkflowService::get(
            &s.workflow_service(),
            id,
            actor,
            WorkspacePermission::UpdateWorkflows,
        )
        .await?;
        WorkflowService::authorize(
            &s.workflow_service(),
            workflow.workspace_id,
            actor,
            WorkspacePermission::ReadWorkflows,
        )
        .await?;
        if revision < 1 {
            return Err(Error::InvalidInput);
        }
        if workflow.revision != revision {
            return Err(Error::Conflict);
        }
        if workflow.status != WorkflowStatus::Draft {
            return Err(Error::NotDraft);
        }
        let mut write = WorkflowWrite::Canvas;
        let (operation, target, fields) = match change {
            CanvasChange::Replace { mut nodes, edges } => {
                let incoming_ids: HashSet<_> = nodes.iter().map(|node| node.id).collect();
                let removed = workflow
                    .nodes
                    .iter()
                    .map(|node| node.id)
                    .filter(|id| !incoming_ids.contains(id))
                    .collect();
                remove_node_output_bindings(&mut nodes, &removed);
                for node in &mut nodes {
                    node.name = node.name.trim().to_owned();
                }
                if edges == workflow.edges && positions_only(&workflow.nodes, &nodes) {
                    write = WorkflowWrite::CanvasPositions;
                }
                workflow.nodes = nodes;
                workflow.edges = edges;
                (
                    if write == WorkflowWrite::CanvasPositions { "canvas.move" } else { "canvas.replace" },
                    workflow.id.to_string(),
                    if write == WorkflowWrite::CanvasPositions { vec!["positions"] } else { vec!["nodes", "edges"] },
                )
            }
            CanvasChange::Parameters(fields) => {
                let mut keys = HashSet::new();
                let mut paths = Vec::with_capacity(fields.len());
                if fields.is_empty() || fields.len() > 64 {
                    return Err(Error::InvalidInput);
                }
                for field in fields {
                    if !crate::modules::node_catalog::domain::node_type::identifier(&field.field)
                        || !keys.insert((field.node_id, field.field.clone()))
                    {
                        return Err(Error::InvalidInput);
                    }
                    let (index, node) = workflow.nodes.iter_mut().enumerate()
                        .find(|(_, node)| node.id == field.node_id)
                        .ok_or(Error::NodeNotFound)?;
                    paths.push((index, field.field.clone()));
                    node.setting.remove(&field.field);
                    node.bindings.remove(&field.field);
                    match field.change {
                        ParameterValue::Set(value) => { node.setting.insert(field.field, value); }
                        ParameterValue::Bind(binding) => { node.bindings.insert(field.field, binding); }
                        ParameterValue::Unset => {}
                    }
                }
                write = WorkflowWrite::CanvasParameters(paths);
                ("canvas.parameters", workflow.id.to_string(), vec!["parameters"])
            }
            CanvasChange::AddNode(node) => {
                let target = node.id.to_string();
                workflow.nodes.push(node);
                ("node.create", target, vec!["nodes"])
            }
            CanvasChange::UpdateNode(node) => {
                let target = node.id.to_string();
                let stored = workflow
                    .nodes
                    .iter_mut()
                    .find(|item| item.id == node.id)
                    .ok_or(Error::NodeNotFound)?;
                *stored = node;
                ("node.update", target, vec!["nodes"])
            }
            CanvasChange::DeleteNode(id) => {
                if !workflow.nodes.iter().any(|node| node.id == id) {
                    return Err(Error::NodeNotFound);
                }
                workflow.nodes.retain(|node| node.id != id);
                remove_node_output_bindings(&mut workflow.nodes, &HashSet::from([id]));
                workflow
                    .edges
                    .retain(|edge| edge.source_node_id != id && edge.target_node_id != id);
                ("node.delete", id.to_string(), vec!["nodes", "edges"])
            }
            CanvasChange::AddEdge(edge) => {
                let target = edge.id.to_string();
                workflow.edges.push(edge);
                ("edge.create", target, vec!["edges"])
            }
            CanvasChange::UpdateEdge(edge) => {
                let target = edge.id.to_string();
                let stored = workflow
                    .edges
                    .iter_mut()
                    .find(|item| item.id == edge.id)
                    .ok_or(Error::EdgeNotFound)?;
                *stored = edge;
                ("edge.update", target, vec!["edges"])
            }
            CanvasChange::DeleteEdge(id) => {
                if !workflow.edges.iter().any(|edge| edge.id == id) {
                    return Err(Error::EdgeNotFound);
                }
                workflow.edges.retain(|edge| edge.id != id);
                ("edge.delete", id.to_string(), vec!["edges"])
            }
        };
        if write == WorkflowWrite::Canvas {
            let definitions = s.node_type_repository.list(workflow.workspace_id, false).await?;
            crate::modules::node_catalog::domain::node_type::apply_defaults(&mut workflow, &definitions);
        }
        // The repository validates settings and credential changes against the saved revision in its write transaction.
        WorkflowValidator::validate_draft(&workflow).map_err(Error::InvalidGraph)?;
        let mut event = AuditEvent::new(action::WORKFLOW_CANVAS_UPDATED, AuditOutcome::Success)
            .target(
                if operation.starts_with("node") {
                    "node"
                } else if operation.starts_with("edge") {
                    "edge"
                } else {
                    "workflow"
                },
                target,
            );
        event.workspace_id = Some(workflow.workspace_id.to_string());
        event.metadata.workflow_id = Some(workflow.id.to_string());
        event.metadata.operation = Some(operation.to_owned());
        event.metadata.changed_fields = fields.into_iter().map(str::to_owned).collect();
        s.workflow_repository
            .save(
                &workflow,
                actor,
                WorkspacePermission::UpdateWorkflows,
                write,
                audit::prepare(event),
            )
            .await
    }
}

fn positions_only(previous: &[Node], next: &[Node]) -> bool {
    previous.len() == next.len()
        && previous.iter().zip(next).all(|(old, new)| {
            old.id == new.id && old.node_type == new.node_type
                && old.node_type_version == new.node_type_version
                && old.name == new.name && old.setting == new.setting && old.bindings == new.bindings
        })
        && previous.iter().zip(next).any(|(old, new)| old.position != new.position)
}

#[derive(Clone)]
pub struct CanvasServiceDependencies {
    pub(crate) ai_service: Option<std::sync::Arc<crate::modules::ai::application::AiService>>,
    pub(crate) credential_repository: std::sync::Arc<
        dyn crate::modules::credential::application::credential_repository::CredentialRepository,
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

impl CanvasServiceDependencies {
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
