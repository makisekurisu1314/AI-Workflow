use crate::modules::workflow::domain::Workflow;
use std::collections::{HashMap, HashSet, VecDeque};

pub const MAX_NODES: usize = 200;
pub const MAX_EDGES: usize = 1000;
pub const MAX_SETTING_BYTES: usize = 8192;

pub struct WorkflowValidator;

impl WorkflowValidator {
    pub fn validate(wf: &Workflow) -> Result<(), &'static str> {
        Self::validate_draft(wf)?;
        if wf.nodes.is_empty() {
            return Err("Workflow requires at least one node");
        }
        Ok(())
    }

    pub fn validate_draft(wf: &Workflow) -> Result<(), &'static str> {
        if wf.nodes.len() > MAX_NODES || wf.edges.len() > MAX_EDGES {
            return Err("Workflow graph capacity exceeded");
        }
        let mut nodes = HashSet::new();
        for node in &wf.nodes {
            if !nodes.insert(node.id) {
                return Err("Duplicate node ID");
            }
            if node.name.trim().is_empty() || node.name.chars().count() > 100 {
                return Err("Invalid node name");
            }
            if node.node_type.is_empty()
                || node.node_type.len() > 64
                || !node
                    .node_type
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
            {
                return Err("Invalid node type identifier");
            }
            if !node.position.x.is_finite()
                || !node.position.y.is_finite()
                || node.position.x.abs() > 1000000.0
                || node.position.y.abs() > 1000000.0
            {
                return Err("Invalid node position");
            }
            if node.bindings.len() > 64
                || serde_json::to_vec(&node.bindings)
                    .map_err(|_| "Invalid node bindings")?
                    .len()
                    > MAX_SETTING_BYTES
            {
                return Err("Node bindings exceed size limit");
            }
            if serde_json::to_vec(&node.setting)
                .map_err(|_| "Invalid node setting")?
                .len()
                > MAX_SETTING_BYTES
            {
                return Err("Node setting exceeds size limit");
            }
        }
        let mut ids = HashSet::new();
        let mut pairs = HashSet::new();
        let mut degrees = nodes
            .iter()
            .map(|id| (*id, 0_usize))
            .collect::<HashMap<_, _>>();
        let mut adjacent = HashMap::<_, Vec<_>>::new();
        for edge in &wf.edges {
            if !ids.insert(edge.id) {
                return Err("Duplicate edge ID");
            }
            if !nodes.contains(&edge.source_node_id) || !nodes.contains(&edge.target_node_id) {
                return Err("Edge nodes must belong to this workflow");
            }
            if edge.source_node_id == edge.target_node_id {
                return Err("Self connections are not allowed");
            }
            if !pairs.insert((
                edge.source_node_id,
                edge.target_node_id,
                &edge.source_port,
                &edge.target_port,
            )) {
                return Err("Duplicate connection");
            }
            *degrees
                .get_mut(&edge.target_node_id)
                .ok_or("Invalid edge target")? += 1;
            adjacent
                .entry(edge.source_node_id)
                .or_default()
                .push(edge.target_node_id);
        }
        let mut queue = degrees
            .iter()
            .filter(|(_, degree)| **degree == 0)
            .map(|(id, _)| *id)
            .collect::<VecDeque<_>>();
        let mut visited = 0;
        while let Some(id) = queue.pop_front() {
            visited += 1;
            if let Some(targets) = adjacent.get(&id) {
                for target in targets {
                    let degree = degrees.get_mut(target).ok_or("Invalid edge target")?;
                    *degree -= 1;
                    if *degree == 0 {
                        queue.push_back(*target);
                    }
                }
            }
        }
        if visited != nodes.len() {
            return Err("Workflow cycles are not allowed");
        }
        Ok(())
    }
}
