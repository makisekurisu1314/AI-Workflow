use std::collections::HashSet;

use crate::modules::{
    node_catalog::domain::node_type::{ExecutionDefinition, NodeType},
    workflow::domain::{Node, version::WorkflowVersion},
};
use crate::shared::types::id::NodeId;

pub fn is_trigger(node: &Node, types: &[NodeType]) -> bool {
    types.iter().any(|definition| {
        definition.node_type == node.node_type
            && definition.version == node.node_type_version
            && matches!(
                definition.execution,
                Some(ExecutionDefinition::Trigger { .. })
            )
    })
}

pub fn select(
    snapshot: &WorkflowVersion,
    requested: Option<NodeId>,
) -> Result<(WorkflowVersion, Option<NodeId>), &'static str> {
    let triggers: Vec<_> = snapshot
        .nodes
        .iter()
        .filter(|node| is_trigger(node, &snapshot.node_definitions))
        .map(|node| node.id)
        .collect();
    let entry = match (requested, triggers.as_slice()) {
        (Some(id), _) if triggers.contains(&id) => Some(id),
        (Some(_), _) => return Err("Entry must identify a trigger node"),
        (None, []) => None,
        (None, [id]) => Some(*id),
        _ => return Err("Select an entry when multiple triggers exist"),
    };
    let mut selected = snapshot.clone();
    if let Some(entry) = entry {
        let mut reachable = HashSet::from([entry]);
        loop {
            let before = reachable.len();
            for edge in &snapshot.edges {
                if reachable.contains(&edge.source_node_id) {
                    reachable.insert(edge.target_node_id);
                }
            }
            if reachable.len() == before {
                break;
            }
        }
        selected.nodes.retain(|node| reachable.contains(&node.id));
        selected.edges.retain(|edge| {
            reachable.contains(&edge.source_node_id) && reachable.contains(&edge.target_node_id)
        });
        for node in &selected.nodes {
            for binding in node.bindings.values() {
                for (node_id, _, _) in binding.references() {
                    if node_id.is_some_and(|id| !reachable.contains(&id)) {
                        return Err("Binding references a node outside this trigger path");
                    }
                }
            }
        }
        selected.node_definitions.retain(|definition| {
            selected.nodes.iter().any(|node| {
                node.node_type == definition.node_type
                    && node.node_type_version == definition.version
            })
        });
        let mut credentials = HashSet::new();
        for node in &selected.nodes {
            if let Some(field) = selected.node_definitions.iter().find_map(|definition| {
                if definition.node_type != node.node_type
                    || definition.version != node.node_type_version
                {
                    return None;
                }
                match &definition.execution {
                    Some(ExecutionDefinition::Http {
                        credential_field, ..
                    }) => credential_field.as_ref(),
                    _ => None,
                }
            }) {
                if let Some(id) = node.setting.get(field).and_then(|value| value.as_str()) {
                    credentials.insert(id.to_owned());
                }
            }
        }
        selected
            .credential_ids
            .retain(|id| credentials.contains(&id.to_string()));
    }
    Ok((selected, entry))
}
