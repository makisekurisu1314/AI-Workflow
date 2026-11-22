use crate::{
    modules::{
        node_catalog::domain::node_type::{
            DefinitionStatus, ExecutionDefinition, NodePort, NodePresentation, NodeType,
            Placement, SettingField,
        },
        workflow::domain::data_binding::DataOutput,
    },
    shared::types::id::WorkspaceId,
};
use serde::Serialize;
use serde_json::{Map, Value};

#[derive(Serialize)]
pub struct NodeTypeResponse {
    duration_hint: Option<crate::modules::node_catalog::domain::node_type::DurationHint>,
    presentation: Option<NodePresentation>,
    workspace_id: Option<WorkspaceId>,
    status: DefinitionStatus,
    revision: i64,
    placement: Placement,
    execution: Option<ExecutionDefinition>,
    node_type: String,
    version: u32,
    name: String,
    description: String,
    category: String,
    builtin: bool,
    fields: Vec<SettingField>,
    data_outputs: Vec<DataOutput>,
    inputs: Vec<NodePort>,
    outputs: Vec<NodePort>,
    executable: bool,
    setting_schema: Value,
    output_schema: Value,
    default_setting: Map<String, Value>,
}

impl From<NodeType> for NodeTypeResponse {
    fn from(definition: NodeType) -> Self {
        let executable = definition.executable();
        let output_schema = definition.output_schema();
        let setting_schema = definition.setting_schema();
        let default_setting = definition.default_setting();
        Self {
            executable,
            duration_hint: definition.duration_hint,
            presentation: definition.presentation,
            workspace_id: definition.workspace_id,
            status: definition.status,
            revision: definition.revision,
            placement: definition.placement,
            execution: definition.execution,
            node_type: definition.node_type,
            version: definition.version,
            name: definition.name,
            description: definition.description,
            category: definition.category,
            builtin: definition.builtin,
            fields: definition.fields,
            data_outputs: definition.data_outputs,
            inputs: definition.inputs,
            outputs: definition.outputs,
            setting_schema,
            output_schema,
            default_setting,
        }
    }
}
