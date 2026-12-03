use crate::{
    modules::{
        audit::{
            application::audit,
            domain::{AuditEvent, AuditOutcome, action},
        },
        node_catalog::{
            application::node_type_service::NodeTypeService,
            domain::node_type::{DefinitionStatus, ExecutionDefinition, NodeIssue, NodeType},
        },
        workflow::{
            application::{
                canvas_service::CanvasServiceDependencies,
                workflow_repository::WorkflowRepositoryError as Error,
                workflow_service::WorkflowService,
            },
            domain::{Edge, Node, Workflow, validator::WorkflowValidator},
        },
        workspace::domain::WorkspacePermission,
    },
    shared::types::id::{EdgeId, NodeId, UserId, WorkflowId, WorkspaceId},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};

pub const FORMAT: &str = "ai_workflow.workflow";
pub const VERSION: u32 = 1;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkflowPackage {
    pub format: String,
    pub format_version: u32,
    pub workflow: WorkflowPackageContent,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub node_definitions: Vec<NodeType>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub configuration_mappings: Vec<ConfigurationMapping>,
    #[serde(default)]
    pub reconfigure_required: Vec<ReconfigureRequired>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConfigurationMapping {
    pub node_id: NodeId,
    pub field: String,
    pub target_id: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkflowPackageContent {
    pub name: String,
    pub description: Option<String>,
    #[serde(default)]
    pub variables: BTreeMap<String, Value>,
    #[serde(default)]
    pub inputs: crate::modules::workflow::domain::input_contract::InputContract,
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReconfigureRequired {
    pub node_id: NodeId,
    pub field: String,
}

#[derive(Serialize)]
pub struct WorkflowImportPreview {
    pub workflow: WorkflowImportPreviewSummary,
    pub nodes: usize,
    pub edges: usize,
    pub node_definitions: WorkflowImportDefinitionPreview,
    pub reconfigure_required: Vec<ReconfigureRequired>,
    pub issues: Vec<crate::modules::node_catalog::domain::node_type::NodeIssue>,
    pub required_settings: Vec<crate::modules::node_catalog::domain::node_type::NodeIssue>,
    pub can_import: bool,
}

#[derive(Serialize)]
pub struct WorkflowImportPreviewSummary {
    pub name: String,
    pub description: Option<String>,
}

#[derive(Serialize)]
pub struct WorkflowImportDefinitionPreview {
    pub reused: Vec<String>,
    pub to_install: Vec<String>,
    pub installation_allowed: bool,
}

fn protected_fields(definition: &NodeType) -> Vec<&str> {
    match &definition.execution {
        Some(ExecutionDefinition::Http {
            credential_field: Some(field),
            ..
        }) => vec![field],
        Some(ExecutionDefinition::AiText | ExecutionDefinition::AiStructured) => vec!["connection"],
        _ => Vec::new(),
    }
}

fn configured(value: &Value) -> bool {
    !value.is_null() && value.as_str().is_none_or(|text| !text.trim().is_empty())
}

pub async fn export(
    s: &CanvasServiceDependencies,
    workflow_id: WorkflowId,
    actor: UserId,
) -> Result<WorkflowPackage, Error> {
    let workflow = WorkflowService::get(
        &s.workflow_service(),
        workflow_id,
        actor,
        WorkspacePermission::ReadWorkflows,
    )
    .await?;
    let definitions =
        NodeTypeService::list(&s.node_type_service(), workflow.workspace_id, actor).await?;
    let mut content = WorkflowPackageContent {
        name: workflow.name,
        description: workflow.description,
        variables: workflow.variables.into_iter().collect(),
        inputs: workflow.inputs,
        nodes: workflow.nodes,
        edges: workflow.edges,
    };
    let mut node_definitions = Vec::<NodeType>::new();
    let mut reconfigure_required = Vec::new();
    for node in &mut content.nodes {
        let definition = definitions
            .iter()
            .find(|definition| {
                definition.node_type == node.node_type
                    && definition.version == node.node_type_version
            })
            .ok_or(Error::DefinitionNotFound)?;
        if !definition.builtin
            && !node_definitions.iter().any(|item| {
                item.node_type == definition.node_type && item.version == definition.version
            })
        {
            node_definitions.push(definition.clone());
        }
        for field in protected_fields(definition) {
            if node.setting.remove(field).as_ref().is_some_and(configured) {
                reconfigure_required.push(ReconfigureRequired {
                    node_id: node.id,
                    field: field.to_owned(),
                });
            }
        }
    }
    let package = WorkflowPackage {
        format: FORMAT.to_owned(),
        format_version: VERSION,
        workflow: content,
        node_definitions,
        configuration_mappings: Vec::new(),
        reconfigure_required,
    };
    if serde_json::to_vec(&package)
        .map_err(|_| Error::Storage)?
        .len()
        > 8 * 1024 * 1024
    {
        return Err(Error::InvalidInput);
    }
    Ok(package)
}

pub async fn duplicate(
    s: &CanvasServiceDependencies,
    source_id: WorkflowId,
    actor: UserId,
    name: Option<String>,
) -> Result<Workflow, Error> {
    let source = WorkflowService::get(
        &s.workflow_service(),
        source_id,
        actor,
        WorkspacePermission::ReadWorkflows,
    )
    .await?;
    WorkflowService::authorize(
        &s.workflow_service(),
        source.workspace_id,
        actor,
        WorkspacePermission::CreateWorkflows,
    )
    .await?;

    let default_name = format!(
        "Copy of {}",
        source.name.chars().take(92).collect::<String>()
    );
    let mut name = name.unwrap_or(default_name);
    name = name.trim().to_owned();
    if name.is_empty() || name.chars().count() > 100 {
        return Err(Error::InvalidInput);
    }

    let mut workflow = Workflow::new(source.workspace_id, actor, name, source.description.clone());
    workflow.logo_style = source.logo_style;
    workflow.variables = source.variables;
    workflow.inputs = source.inputs;
    workflow.nodes = source.nodes;
    workflow.edges = source.edges;
    let ids = workflow
        .nodes
        .iter()
        .map(|node| (node.id, NodeId::new()))
        .collect::<HashMap<_, _>>();
    for node in &mut workflow.nodes {
        node.id = ids[&node.id];
        remap_bindings(node, &ids)?;
    }
    for edge in &mut workflow.edges {
        edge.id = EdgeId::new();
        edge.source_node_id = *ids.get(&edge.source_node_id).ok_or(Error::InvalidGraph(
            "Edge references a node outside the workflow",
        ))?;
        edge.target_node_id = *ids.get(&edge.target_node_id).ok_or(Error::InvalidGraph(
            "Edge references a node outside the workflow",
        ))?;
    }
    WorkflowValidator::validate_draft(&workflow).map_err(Error::InvalidGraph)?;
    let definitions =
        NodeTypeService::list(&s.node_type_service(), workflow.workspace_id, actor).await?;
    let connection_issue = |node_id: NodeId, code, message| {
        Error::NodeSettings(vec![NodeIssue {
            node_id: node_id.to_string(),
            field: "connection".to_owned(),
            code,
            message,
        }])
    };
    let connection_ids = workflow
        .nodes
        .iter()
        .filter_map(|node| {
            definitions
                .iter()
                .find(|definition| {
                    definition.node_type == node.node_type
                        && definition.version == node.node_type_version
                })
                .filter(|definition| matches!(
                    definition.execution,
                    Some(ExecutionDefinition::AiText | ExecutionDefinition::AiStructured)
                ))
                .and_then(|_| node.setting.get("connection"))
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
                .map(|value| (node.id, value))
        })
        .map(|(node_id, value)| {
            value
                .parse::<crate::shared::types::id::AiConnectionId>()
                .map(|id| (node_id, id))
                .map_err(|_| connection_issue(node_id, "INVALID_AI_CONNECTION", "Choose a valid AI service in the source workflow and save it before copying."))
        })
        .collect::<Result<Vec<_>, _>>()?;
    if let Some((node_id, _)) = connection_ids.first() {
        let ai = s.ai_service.as_ref().ok_or_else(|| {
            connection_issue(
                *node_id,
                "AI_UNAVAILABLE",
                "AI services are unavailable. Try again when the AI service is available.",
            )
        })?;
        let connections = ai
            .store
            .connections(workflow.workspace_id, actor)
            .await
            .map_err(|_| Error::Storage)?;
        if let Some((node_id, _)) = connection_ids.iter().find(|(_, id)| {
            !connections
                .iter()
                .any(|item| item.id == *id && item.enabled)
        }) {
            return Err(connection_issue(
                *node_id,
                "AI_CONNECTION_UNAVAILABLE",
                "An AI service used by the source workflow is unavailable. Update the AI service in the source workflow and save before copying.",
            ));
        }
    }
    let issues =
        NodeTypeService::validate(&s.node_type_service(), &mut workflow, actor, false, false)
            .await?;
    if !issues.is_empty() {
        return Err(Error::NodeSettings(issues));
    }

    let mut event = AuditEvent::new(action::WORKFLOW_CREATED, AuditOutcome::Success)
        .target("workflow", workflow.id.to_string());
    event.workspace_id = Some(workflow.workspace_id.to_string());
    event.metadata.workflow_id = Some(workflow.id.to_string());
    event.metadata.operation = Some("workflow.duplicated".to_owned());
    event.metadata.changed_fields = vec![
        "name".to_owned(),
        "description".to_owned(),
        "nodes".to_owned(),
        "edges".to_owned(),
        "variables".to_owned(),
    ];
    s.workflow_repository
        .create(&workflow, actor, audit::prepare(event))
        .await
}

pub async fn preview(
    s: &CanvasServiceDependencies,
    workspace: WorkspaceId,
    actor: UserId,
    package: WorkflowPackage,
) -> Result<WorkflowImportPreview, Error> {
    WorkflowService::authorize(
        &s.workflow_service(),
        workspace,
        actor,
        WorkspacePermission::CreateWorkflows,
    )
    .await?;
    if package.format != FORMAT
        || package.format_version != VERSION
        || !crate::modules::workflow::domain::input_contract::valid_contract(
            &package.workflow.inputs,
        )
        || package.reconfigure_required.len()
            > crate::modules::workflow::domain::validator::MAX_NODES
        || package.node_definitions.len() > 200
        || package.configuration_mappings.len() > 400
    {
        return Err(Error::InvalidInput);
    }
    if package.workflow.name.trim().is_empty()
        || package.workflow.name.trim().chars().count() > 100
        || package
            .workflow
            .description
            .as_ref()
            .is_some_and(|value| value.trim().chars().count() > 500)
    {
        return Err(Error::InvalidInput);
    }
    let mut workflow = Workflow::new(
        workspace,
        actor,
        package.workflow.name.trim().to_owned(),
        package
            .workflow
            .description
            .as_ref()
            .map(|value| value.trim().to_owned()),
    );
    workflow.variables = package.workflow.variables.clone().into_iter().collect();
    workflow.inputs = package.workflow.inputs.clone();
    workflow.nodes = package.workflow.nodes.clone();
    workflow.edges = package.workflow.edges.clone();
    if workflow.nodes.is_empty()
        || workflow.nodes.len() > crate::modules::workflow::domain::validator::MAX_NODES
        || workflow.edges.len() > crate::modules::workflow::domain::validator::MAX_EDGES
    {
        return Err(Error::InvalidInput);
    }
    let original_ids = workflow
        .nodes
        .iter()
        .map(|node| node.id)
        .collect::<Vec<_>>();
    if original_ids.iter().copied().collect::<HashSet<_>>().len() != original_ids.len() {
        return Err(Error::InvalidGraph("Duplicate node ID in package"));
    }

    let mut definitions = NodeTypeService::list(&s.node_type_service(), workspace, actor).await?;
    let mut bundled = Vec::<NodeType>::new();
    let mut reused = Vec::new();
    let mut to_install = Vec::new();
    for mut definition in package.node_definitions.iter().cloned() {
        if definition.builtin
            || !definition.node_type.starts_with("custom_")
            || definition.status != DefinitionStatus::Published
            || definition.workspace_id.is_none()
            || definition.validate_definition(true).is_err()
        {
            return Err(Error::InvalidInput);
        }
        definition.workspace_id = Some(workspace);
        definition.revision = 1;
        if bundled.iter().any(|item| {
            item.node_type == definition.node_type && item.version == definition.version
        }) {
            return Err(Error::InvalidInput);
        }
        let key = format!("{}:{}", definition.node_type, definition.version);
        if let Some(existing) = definitions.iter().find(|item| {
            item.node_type == definition.node_type && item.version == definition.version
        }) {
            let mut normalized = existing.clone();
            normalized.workspace_id = Some(workspace);
            normalized.revision = 1;
            if normalized != definition {
                return Err(Error::InvalidGraph(
                    "A target node definition conflicts with the package",
                ));
            }
            reused.push(key);
        } else {
            to_install.push(key);
            bundled.push(definition);
        }
    }
    for node in &workflow.nodes {
        if !definitions
            .iter()
            .any(|item| item.node_type == node.node_type && item.version == node.node_type_version)
            && !bundled.iter().any(|item| {
                item.node_type == node.node_type && item.version == node.node_type_version
            })
        {
            return Err(Error::InvalidGraph(
                "Required node definition is missing from the package",
            ));
        }
    }
    definitions.extend(bundled);

    let target = s
        .workspace_repository
        .get(workspace, actor)
        .await
        .map_err(|_| Error::Storage)?
        .ok_or(Error::NotFound)?;
    let installation_allowed = target.can(actor, WorkspacePermission::ManageNodeTypes);
    let mut reconfigure_required = HashSet::new();
    for node in &mut workflow.nodes {
        let definition = definitions
            .iter()
            .find(|definition| {
                definition.node_type == node.node_type
                    && definition.version == node.node_type_version
            })
            .ok_or(Error::DefinitionNotFound)?;
        for field in protected_fields(definition) {
            if node.setting.remove(field).is_some() {
                reconfigure_required.insert((node.id, field.to_owned()));
            }
        }
    }
    for required in &package.reconfigure_required {
        let node = workflow
            .nodes
            .iter()
            .find(|node| node.id == required.node_id)
            .ok_or(Error::InvalidInput)?;
        let definition = definitions
            .iter()
            .find(|definition| {
                definition.node_type == node.node_type
                    && definition.version == node.node_type_version
            })
            .ok_or(Error::DefinitionNotFound)?;
        if protected_fields(definition).contains(&required.field.as_str()) {
            reconfigure_required.insert((required.node_id, required.field.clone()));
        }
    }
    let mut mapped = HashSet::new();
    for mapping in &package.configuration_mappings {
        if mapping.field.trim().is_empty()
            || mapping.field.len() > 64
            || !mapped.insert((mapping.node_id, mapping.field.clone()))
        {
            return Err(Error::InvalidInput);
        }
        let node = workflow
            .nodes
            .iter_mut()
            .find(|item| item.id == mapping.node_id)
            .ok_or(Error::InvalidInput)?;
        let definition = definitions
            .iter()
            .find(|item| item.node_type == node.node_type && item.version == node.node_type_version)
            .ok_or(Error::DefinitionNotFound)?;
        if !protected_fields(definition).contains(&mapping.field.as_str()) {
            return Err(Error::InvalidInput);
        }
        let target_id = if mapping.field == "connection" {
            let id = mapping
                .target_id
                .parse::<crate::shared::types::id::AiConnectionId>()
                .map_err(|_| Error::InvalidInput)?;
            let ai = s.ai_service.as_ref().ok_or(Error::InvalidInput)?;
            let connections = ai
                .store
                .connections(workspace, actor)
                .await
                .map_err(|_| Error::Storage)?;
            if !connections.iter().any(|item| item.id == id && item.enabled) {
                return Err(Error::InvalidInput);
            }
            id.to_string()
        } else {
            let id = mapping
                .target_id
                .parse::<crate::shared::types::id::CredentialId>()
                .map_err(|_| Error::InvalidInput)?;
            if !target.can(actor, WorkspacePermission::UseCredentials) {
                return Err(Error::Forbidden);
            }
            let credential = s
                .credential_repository
                .get(workspace, id)
                .await
                .map_err(|_| Error::Storage)?
                .ok_or(Error::InvalidInput)?;
            if credential.deleted {
                return Err(Error::InvalidInput);
            }
            id.to_string()
        };
        node.setting
            .insert(mapping.field.clone(), Value::String(target_id));
        reconfigure_required.remove(&(mapping.node_id, mapping.field.clone()));
    }

    WorkflowValidator::validate_draft(&workflow).map_err(Error::InvalidGraph)?;
    crate::modules::node_catalog::domain::node_type::apply_defaults(&mut workflow, &definitions);
    let mut issues = crate::modules::node_catalog::domain::node_type::validate_nodes(
        &workflow,
        &definitions,
        false,
    );
    match crate::modules::credential::domain::references(&workflow, &definitions) {
        Err(errors) => issues.extend(errors),
        Ok(ids) => {
            if !ids.is_empty() && !target.can(actor, WorkspacePermission::UseCredentials) {
                return Err(Error::Forbidden);
            }
            for id in ids {
                let credential = s
                    .credential_repository
                    .get(workspace, id)
                    .await
                    .map_err(|_| Error::Storage)?
                    .ok_or(Error::InvalidInput)?;
                if credential.deleted {
                    return Err(Error::InvalidInput);
                }
                if !crate::modules::credential::domain::compatible(
                    &workflow,
                    &definitions,
                    id,
                    credential.kind,
                ) {
                    return Err(Error::InvalidInput);
                }
            }
        }
    }
    let mut required_settings = crate::modules::node_catalog::domain::node_type::validate_nodes(
        &workflow,
        &definitions,
        true,
    )
    .into_iter()
    .filter(|issue| issue.code == "REQUIRED_SETTING")
    .filter(|issue| {
        !reconfigure_required.iter().any(|required| {
            required.0.to_string() == issue.node_id
                && issue.field.strip_prefix("setting.") == Some(required.1.as_str())
        })
    })
    .collect::<Vec<_>>();
    let mut reconfigure_required = reconfigure_required
        .into_iter()
        .map(|(node_id, field)| ReconfigureRequired { node_id, field })
        .collect::<Vec<_>>();
    reconfigure_required.sort_by(|left, right| {
        left.node_id
            .to_string()
            .cmp(&right.node_id.to_string())
            .then_with(|| left.field.cmp(&right.field))
    });
    let definitions_available = to_install.is_empty() || installation_allowed;
    let can_import = definitions_available && issues.is_empty();
    Ok(WorkflowImportPreview {
        workflow: WorkflowImportPreviewSummary {
            name: package.workflow.name.trim().to_owned(),
            description: package
                .workflow
                .description
                .map(|value| value.trim().to_owned()),
        },
        nodes: workflow.nodes.len(),
        edges: workflow.edges.len(),
        node_definitions: WorkflowImportDefinitionPreview {
            reused,
            to_install,
            installation_allowed,
        },
        reconfigure_required,
        issues,
        required_settings: std::mem::take(&mut required_settings),
        can_import,
    })
}

fn remap_bindings(node: &mut Node, ids: &HashMap<NodeId, NodeId>) -> Result<(), Error> {
    use crate::modules::workflow::domain::data_binding::{DataBinding, TemplatePart};
    for binding in node.bindings.values_mut() {
        match binding {
            DataBinding::NodeOutput { node_id, .. } => {
                *node_id = *ids.get(node_id).ok_or(Error::InvalidGraph(
                    "Binding references a node outside the package",
                ))?
            }
            DataBinding::Input { .. } => {}
            DataBinding::Template { parts } => {
                for part in parts {
                    if let TemplatePart::NodeOutput { node_id, .. } = part {
                        *node_id = *ids.get(node_id).ok_or(Error::InvalidGraph(
                            "Template references a node outside the package",
                        ))?;
                    }
                }
            }
        }
    }
    Ok(())
}

pub async fn import(
    s: &CanvasServiceDependencies,
    workspace: WorkspaceId,
    actor: UserId,
    package: WorkflowPackage,
) -> Result<(Workflow, Vec<ReconfigureRequired>), Error> {
    WorkflowService::authorize(
        &s.workflow_service(),
        workspace,
        actor,
        WorkspacePermission::CreateWorkflows,
    )
    .await?;
    if package.format != FORMAT
        || package.format_version != VERSION
        || !crate::modules::workflow::domain::input_contract::valid_contract(
            &package.workflow.inputs,
        )
        || package.reconfigure_required.len()
            > crate::modules::workflow::domain::validator::MAX_NODES
        || package.node_definitions.len() > 200
        || package.configuration_mappings.len() > 400
    {
        return Err(Error::InvalidInput);
    }
    if package.workflow.name.trim().is_empty()
        || package.workflow.name.trim().chars().count() > 100
        || package
            .workflow
            .description
            .as_ref()
            .is_some_and(|value| value.trim().chars().count() > 500)
    {
        return Err(Error::InvalidInput);
    }
    let mut workflow = Workflow::new(
        workspace,
        actor,
        package.workflow.name.trim().to_owned(),
        package
            .workflow
            .description
            .map(|value| value.trim().to_owned()),
    );
    workflow.variables = package.workflow.variables.into_iter().collect();
    workflow.inputs = package.workflow.inputs;
    workflow.nodes = package.workflow.nodes;
    workflow.edges = package.workflow.edges;
    if workflow.nodes.is_empty()
        || workflow.nodes.len() > crate::modules::workflow::domain::validator::MAX_NODES
        || workflow.edges.len() > crate::modules::workflow::domain::validator::MAX_EDGES
    {
        return Err(Error::InvalidInput);
    }
    let original_ids = workflow
        .nodes
        .iter()
        .map(|node| node.id)
        .collect::<Vec<_>>();
    if original_ids.iter().copied().collect::<HashSet<_>>().len() != original_ids.len() {
        return Err(Error::InvalidGraph("Duplicate node ID in package"));
    }
    let ids = original_ids
        .iter()
        .map(|old| (*old, NodeId::new()))
        .collect::<HashMap<_, _>>();
    let mut definitions = NodeTypeService::list(&s.node_type_service(), workspace, actor).await?;
    let mut bundled = Vec::<NodeType>::new();
    for mut definition in package.node_definitions.iter().cloned() {
        if definition.builtin
            || !definition.node_type.starts_with("custom_")
            || definition.status != DefinitionStatus::Published
            || definition.workspace_id.is_none()
            || definition.validate_definition(true).is_err()
        {
            return Err(Error::InvalidInput);
        }
        definition.workspace_id = Some(workspace);
        definition.revision = 1;
        if bundled.iter().any(|item| {
            item.node_type == definition.node_type && item.version == definition.version
        }) {
            return Err(Error::InvalidInput);
        }
        if let Some(existing) = definitions.iter().find(|item| {
            item.node_type == definition.node_type && item.version == definition.version
        }) {
            let mut normalized = existing.clone();
            normalized.workspace_id = Some(workspace);
            normalized.revision = 1;
            if normalized != definition {
                return Err(Error::InvalidGraph(
                    "A target node definition conflicts with the package",
                ));
            }
        } else {
            bundled.push(definition);
        }
    }
    for node in &workflow.nodes {
        if !definitions
            .iter()
            .any(|item| item.node_type == node.node_type && item.version == node.node_type_version)
            && !bundled.iter().any(|item| {
                item.node_type == node.node_type && item.version == node.node_type_version
            })
        {
            return Err(Error::InvalidGraph(
                "Required node definition is missing from the package",
            ));
        }
    }
    if !bundled.is_empty() {
        let target = s
            .workspace_repository
            .get(workspace, actor)
            .await
            .map_err(|_| Error::Storage)?
            .ok_or(Error::NotFound)?;
        if !target.can(actor, WorkspacePermission::ManageNodeTypes) {
            return Err(Error::Forbidden);
        }
        for definition in &bundled {
            let mut event = AuditEvent::new(action::NODE_TYPE_CREATED, AuditOutcome::Success)
                .target(
                    "node_type",
                    format!("{}:{}", definition.node_type, definition.version),
                );
            event.workspace_id = Some(workspace.to_string());
            event.metadata.operation = Some("node_type.imported".to_owned());
            s.node_type_repository
                .save(definition, actor, None, audit::prepare(event))
                .await?;
        }
        definitions = NodeTypeService::list(&s.node_type_service(), workspace, actor).await?;
    }
    let mut reconfigure_required = HashSet::new();
    for node in &mut workflow.nodes {
        let old_id = node.id;
        let definition = definitions
            .iter()
            .find(|definition| {
                definition.node_type == node.node_type
                    && definition.version == node.node_type_version
            })
            .ok_or(Error::InvalidGraph(
                "Required node type and version must be published in the target workspace",
            ))?;
        node.id = ids[&old_id];
        for field in protected_fields(definition) {
            if node.setting.remove(field).is_some() {
                reconfigure_required.insert((node.id, field.to_owned()));
            }
        }
        remap_bindings(node, &ids)?;
    }
    for edge in &mut workflow.edges {
        edge.id = EdgeId::new();
        edge.source_node_id = *ids.get(&edge.source_node_id).ok_or(Error::InvalidGraph(
            "Edge references a node outside the package",
        ))?;
        edge.target_node_id = *ids.get(&edge.target_node_id).ok_or(Error::InvalidGraph(
            "Edge references a node outside the package",
        ))?;
    }
    for required in &package.reconfigure_required {
        if let Some(new_id) = ids.get(&required.node_id) {
            let node = workflow
                .nodes
                .iter()
                .find(|node| node.id == *new_id)
                .ok_or(Error::InvalidInput)?;
            let definition = definitions
                .iter()
                .find(|definition| {
                    definition.node_type == node.node_type
                        && definition.version == node.node_type_version
                })
                .ok_or(Error::DefinitionNotFound)?;
            if protected_fields(definition).contains(&required.field.as_str()) {
                reconfigure_required.insert((*new_id, required.field.clone()));
            }
        }
    }
    let mut mapped = HashSet::new();
    for mapping in &package.configuration_mappings {
        if mapping.field.trim().is_empty()
            || mapping.field.len() > 64
            || !mapped.insert((mapping.node_id, mapping.field.clone()))
        {
            return Err(Error::InvalidInput);
        }
        let new_id = *ids.get(&mapping.node_id).ok_or(Error::InvalidInput)?;
        let node = workflow
            .nodes
            .iter_mut()
            .find(|item| item.id == new_id)
            .ok_or(Error::InvalidInput)?;
        let definition = definitions
            .iter()
            .find(|item| item.node_type == node.node_type && item.version == node.node_type_version)
            .ok_or(Error::DefinitionNotFound)?;
        if !protected_fields(definition).contains(&mapping.field.as_str()) {
            return Err(Error::InvalidInput);
        }
        let target_id = if mapping.field == "connection" {
            let id = mapping
                .target_id
                .parse::<crate::shared::types::id::AiConnectionId>()
                .map_err(|_| Error::InvalidInput)?;
            let ai = s.ai_service.as_ref().ok_or(Error::InvalidInput)?;
            let connections = ai
                .store
                .connections(workspace, actor)
                .await
                .map_err(|_| Error::Storage)?;
            if !connections.iter().any(|item| item.id == id && item.enabled) {
                return Err(Error::InvalidInput);
            }
            id.to_string()
        } else {
            let id = mapping
                .target_id
                .parse::<crate::shared::types::id::CredentialId>()
                .map_err(|_| Error::InvalidInput)?;
            let credential = s
                .credential_repository
                .get(workspace, id)
                .await
                .map_err(|_| Error::Storage)?
                .ok_or(Error::InvalidInput)?;
            if credential.deleted {
                return Err(Error::InvalidInput);
            }
            id.to_string()
        };
        node.setting
            .insert(mapping.field.clone(), Value::String(target_id));
        reconfigure_required.remove(&(new_id, mapping.field.clone()));
    }
    WorkflowValidator::validate_draft(&workflow).map_err(Error::InvalidGraph)?;
    let issues =
        NodeTypeService::validate(&s.node_type_service(), &mut workflow, actor, false, true)
            .await?;
    if !issues.is_empty() {
        return Err(Error::NodeSettings(issues));
    }
    let mut event = AuditEvent::new(action::WORKFLOW_CREATED, AuditOutcome::Success)
        .target("workflow", workflow.id.to_string());
    event.workspace_id = Some(workspace.to_string());
    event.metadata.workflow_id = Some(workflow.id.to_string());
    event.metadata.operation = Some("workflow.imported".to_owned());
    event.metadata.changed_fields = vec![
        "name".to_owned(),
        "description".to_owned(),
        "nodes".to_owned(),
        "edges".to_owned(),
        "variables".to_owned(),
    ];
    let workflow = s
        .workflow_repository
        .create(&workflow, actor, audit::prepare(event))
        .await?;
    let mut warnings = reconfigure_required
        .into_iter()
        .map(|(node_id, field)| ReconfigureRequired { node_id, field })
        .collect::<Vec<_>>();
    warnings.sort_by(|left, right| {
        left.node_id
            .to_string()
            .cmp(&right.node_id.to_string())
            .then_with(|| left.field.cmp(&right.field))
    });
    Ok((workflow, warnings))
}
