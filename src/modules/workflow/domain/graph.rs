use crate::modules::workflow::domain::Workflow;
use crate::shared::types::id::NodeId;
use std::collections::HashMap;

pub struct WorkflowGraph {
    pub adj: HashMap<NodeId, Vec<NodeId>>,
}

impl WorkflowGraph {
    pub fn build(wf: &Workflow) -> Self {
        let mut adj: HashMap<NodeId, Vec<NodeId>> = HashMap::new();

        for edge in &wf.edges {
            adj.entry(edge.source_node_id)
                .or_default()
                .push(edge.target_node_id);
        }

        Self { adj }
    }

    pub fn entry_nodes(&self, wf: &Workflow) -> Vec<NodeId> {
        let mut in_degree: HashMap<NodeId, usize> = HashMap::new();

        for node in &wf.nodes {
            in_degree.insert(node.id, 0);
        }

        for targets in self.adj.values() {
            for to in targets {
                if let Some(degree) = in_degree.get_mut(to) {
                    *degree += 1;
                }
            }
        }

        wf.nodes
            .iter()
            .filter(|n| in_degree[&n.id] == 0)
            .map(|n| n.id)
            .collect()
    }

    pub fn next_nodes(&self, node_id: NodeId) -> &[NodeId] {
        self.adj.get(&node_id).map(Vec::as_slice).unwrap_or(&[])
    }
}
