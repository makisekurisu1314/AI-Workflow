use crate::modules::node_catalog::domain::node_type::{NodeType, SettingKind};

pub fn validate(node: &NodeType) -> Result<(), &'static str> {
    let structured = matches!(
        node.execution,
        Some(super::node_type::ExecutionDefinition::AiStructured)
    );
    let mut fields = vec![
        ("connection", SettingKind::String),
        ("model", SettingKind::String),
        ("instruction", SettingKind::String),
        ("input", SettingKind::String),
        ("max_output_tokens", SettingKind::Integer),
    ];
    if structured {
        fields.push(("schema", SettingKind::Object));
    }
    let outputs = [
        (
            if structured { "data" } else { "text" },
            if structured {
                SettingKind::Object
            } else {
                SettingKind::String
            },
        ),
        ("model", SettingKind::String),
        ("usage", SettingKind::Object),
    ];
    if node.fields.len() != fields.len()
        || fields.iter().any(|(key, kind)| {
            !node.fields.iter().any(|f| {
                f.key == *key
                    && f.kind == *kind
                    && !f.nullable
                    && (f.required || matches!(*key, "connection" | "model" | "instruction"))
            })
        })
        || node.data_outputs.len() != outputs.len()
        || outputs.iter().any(|(key, kind)| {
            !node
                .data_outputs
                .iter()
                .any(|f| f.key == *key && f.kind == *kind && !f.nullable)
        })
        || node.outputs.len() != 1
        || node.outputs[0].id != "next"
    {
        return Err("AI settings and outputs do not match the executor");
    }
    if structured {
        if let Some(schema) = node
            .fields
            .iter()
            .find(|f| f.key == "schema")
            .and_then(|f| f.default.as_ref())
        {
            crate::shared::structured_schema::validate(schema)?;
        }
    }
    Ok(())
}
