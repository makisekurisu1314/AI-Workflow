use std::{
    collections::HashSet,
    fs,
    io::{self, Read},
    path::Path,
};

use serde::Deserialize;

use crate::modules::node_catalog::domain::node_type::{
    DefinitionStatus, NodeType, NodeTypeDraft, Placement,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Installation {
    node_type: String,
    version: u32,
    definition: NodeTypeDraft,
}

pub fn load(directory: &Path) -> io::Result<Vec<NodeType>> {
    let mut paths = fs::read_dir(directory)
        .map_err(|error| io::Error::other(format!("{}: {error}", directory.display())))?
        .map(|entry| entry.map(|entry| entry.path()))
        .collect::<io::Result<Vec<_>>>()?;
    paths.retain(|path| {
        path.extension()
            .is_some_and(|extension| extension == "json")
    });
    paths.sort();
    if paths.is_empty() {
        return Err(io::Error::other(
            "Node installation directory contains no JSON definitions",
        ));
    }
    let mut identities = HashSet::new();
    let mut definitions = Vec::new();
    for path in paths {
        let invalid = |message: String| io::Error::other(format!("{}: {message}", path.display()));
        let mut bytes = Vec::new();
        fs::File::open(&path)?.take(65537).read_to_end(&mut bytes)?;
        if bytes.len() > 65536 {
            return Err(invalid("Installation file exceeds 64 KiB".into()));
        }
        let installation: Installation =
            serde_json::from_slice(&bytes).map_err(|error| invalid(error.to_string()))?;
        if installation.node_type.starts_with("custom_") {
            return Err(invalid(
                "System identifiers cannot use the reserved custom_ prefix".into(),
            ));
        }
        if !identities.insert((installation.node_type.clone(), installation.version)) {
            return Err(invalid("Duplicate node type and version".into()));
        }
        let mut definition = NodeType {
            duration_hint: None,
            presentation: None,
            workspace_id: None,
            status: DefinitionStatus::Published,
            revision: 1,
            placement: Placement::Anywhere,
            execution: None,
            node_type: installation.node_type,
            version: installation.version,
            name: String::new(),
            description: String::new(),
            category: String::new(),
            builtin: true,
            fields: vec![],
            data_outputs: vec![],
            inputs: vec![],
            outputs: vec![],
        };
        installation.definition.apply(&mut definition);
        definition
            .validate_definition(true)
            .map_err(|error| invalid(error.into()))?;
        definitions.push(definition);
    }
    Ok(definitions)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn create_task_is_a_valid_builtin_with_a_task_id_output() {
        let directory = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/node-types");
        let definition = load(&directory).unwrap().into_iter()
            .find(|definition| definition.node_type == "create_task").unwrap();
        assert_eq!(definition.execution, Some(crate::modules::node_catalog::domain::node_type::ExecutionDefinition::CreateTask));
        assert_eq!(definition.data_outputs[0].key, "task_id");
        assert!(definition.fields.iter().any(|field| field.key == "assignee" && field.required));
    }
}
