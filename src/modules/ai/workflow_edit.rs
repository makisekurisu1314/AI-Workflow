use super::{
    application::AiService,
    workflow_draft::{self, DraftError, DraftPreview, DraftProposal, GenerateInput, NodeSelection},
};
use crate::{
    modules::{
        audit::{
            application::audit,
            domain::{AuditEvent, AuditOutcome, action},
        },
        node_catalog::domain::node_type::{ExecutionDefinition, NodeType},
        workflow::{
            application::{
                canvas_service::CanvasServiceDependencies,
                workflow_repository::WorkflowRepositoryError as Error,
                workflow_service::WorkflowService,
            },
            domain::{Node, Workflow, WorkflowStatus},
        },
        workspace::domain::WorkspacePermission,
    },
    shared::types::id::{AiConnectionId, UserId, WorkflowId},
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EditInput {
    #[serde(default = "workflow_draft::default_max_repairs")]
    pub max_repairs: u8,
    #[serde(default = "workflow_draft::default_semantic_review")]
    pub semantic_review: bool,
    pub revision: i64,
    pub request_key: String,
    pub prompt: String,
    pub connection_id: Option<AiConnectionId>,
    #[serde(default)]
    pub node_types: Vec<NodeSelection>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConfirmEditInput {
    pub revision: i64,
    pub proposal: DraftProposal,
}

#[derive(Serialize)]
pub struct EditPreview {
    pub base_revision: i64,
    pub changes: Value,
    #[serde(flatten)]
    pub preview: DraftPreview,
}

fn protected(definition: &NodeType) -> Vec<&str> {
    match &definition.execution {
        Some(ExecutionDefinition::Http {
            credential_field: Some(field),
            ..
        }) => vec![field],
        Some(ExecutionDefinition::AiText | ExecutionDefinition::AiStructured) => vec!["connection"],
        _ => vec![],
    }
}

pub(super) fn restore_protected(
    setting: &mut Map<String, Value>,
    old: &Node,
    definition: &NodeType,
) {
    for key in protected(definition) {
        if let Some(value) = old.setting.get(key) {
            setting.insert(key.to_owned(), value.clone());
        }
    }
}

pub(super) fn model_context(workflow: &Workflow, types: &[NodeType]) -> Value {
    let nodes = workflow.nodes.iter().map(|node| {
        let mut setting = node.setting.clone();
        if let Some(definition) = types.iter().find(|definition| definition.node_type == node.node_type && definition.version == node.node_type_version) {
            for key in protected(definition) { setting.remove(key); }
        }
        json!({"key":node.id,"node_type":node.node_type,"version":node.node_type_version,"name":node.name,"setting_json":Value::Object(setting).to_string(),"bindings_json":serde_json::to_string(&node.bindings).expect("bindings are serializable")})
    }).collect::<Vec<_>>();
    let edges = workflow.edges.iter().map(|edge| json!({"source":edge.source_node_id,"target":edge.target_node_id,"source_port":edge.source_port,"target_port":edge.target_port})).collect::<Vec<_>>();
    json!({"name":workflow.name,"description":workflow.description,"nodes":nodes,"edges":edges})
}

async fn current(
    s: &CanvasServiceDependencies,
    id: WorkflowId,
    actor: UserId,
    revision: i64,
) -> Result<Workflow, Error> {
    let workflow = WorkflowService::get(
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
    Ok(workflow)
}

pub async fn generate(
    ai: &AiService,
    s: &CanvasServiceDependencies,
    id: WorkflowId,
    actor: UserId,
    input: EditInput,
) -> Result<EditPreview, DraftError> {
    let base = current(s, id, actor, input.revision).await?;
    if base.nodes.len() > workflow_draft::MAX_DRAFT_NODES
        || base.edges.len() > workflow_draft::MAX_DRAFT_EDGES
    {
        return Err(DraftError::Ai("AI_INVALID_INPUT".into()));
    }
    let auto_select = input.node_types.is_empty();
    let mut types = input.node_types;
    if !auto_select {
        for node in &base.nodes {
            if !types.iter().any(|item| {
                item.node_type == node.node_type && item.version == node.node_type_version
            }) {
                types.push(NodeSelection {
                    node_type: node.node_type.clone(),
                    version: node.node_type_version,
                });
            }
        }
    }
    let preview = workflow_draft::generate_for(
        ai,
        s,
        base.workspace_id,
        actor,
        GenerateInput {
            max_repairs: input.max_repairs,
            semantic_review: input.semantic_review,
            request_key: input.request_key,
            prompt: input.prompt,
            connection_id: input.connection_id,
            use_platform_default: false,
            node_types: types,
        },
        Some(&base),
    )
    .await?;
    current(s, id, actor, input.revision).await?;
    let before = base
        .nodes
        .iter()
        .map(|node| node.id)
        .collect::<std::collections::HashSet<_>>();
    let after = preview
        .proposal
        .nodes
        .iter()
        .map(|node| node.id)
        .collect::<std::collections::HashSet<_>>();
    let changed = preview
        .proposal
        .nodes
        .iter()
        .filter(|node| {
            base.nodes
                .iter()
                .find(|old| old.id == node.id)
                .is_some_and(|old| json!(old) != json!(node))
        })
        .map(|node| node.id)
        .collect::<Vec<_>>();
    let changes = json!({"added_node_ids":after.difference(&before).collect::<Vec<_>>(),"removed_node_ids":before.difference(&after).collect::<Vec<_>>(),"updated_node_ids":changed,"edges_changed":json!(base.edges)!=json!(preview.proposal.edges),"name_changed":base.name!=preview.proposal.name,"description_changed":base.description!=preview.proposal.description});
    Ok(EditPreview {
        base_revision: base.revision,
        changes,
        preview,
    })
}

pub async fn confirm(
    s: &CanvasServiceDependencies,
    id: WorkflowId,
    actor: UserId,
    input: ConfirmEditInput,
) -> Result<Workflow, Error> {
    if input.proposal.draft_id != id {
        return Err(Error::InvalidInput);
    }
    let mut base = current(s, id, actor, input.revision).await?;
    let (proposed, _) = workflow_draft::validate(
        s,
        base.workspace_id,
        actor,
        input.proposal,
        WorkspacePermission::UpdateWorkflows,
    )
    .await?;
    base.name = proposed.name;
    base.description = proposed.description;
    base.nodes = proposed.nodes;
    base.edges = proposed.edges;
    let mut event = AuditEvent::new(action::WORKFLOW_CANVAS_UPDATED, AuditOutcome::Success)
        .target("workflow", id.to_string());
    event.workspace_id = Some(base.workspace_id.to_string());
    event.metadata.workflow_id = Some(id.to_string());
    event.metadata.operation = Some("ai.edit_confirmed".into());
    event.metadata.changed_fields = vec![
        "name".into(),
        "description".into(),
        "nodes".into(),
        "edges".into(),
    ];
    s.workflow_repository
        .save(
            &base,
            actor,
            WorkspacePermission::UpdateWorkflows,
            crate::modules::workflow::application::workflow_repository::WorkflowWrite::Canvas,
            audit::prepare(event),
        )
        .await
}
