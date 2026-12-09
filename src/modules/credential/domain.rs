pub mod oauth;
use crate::shared::types::id::{CredentialId, UserId, WorkspaceId};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CredentialKind {
    BearerToken,
    ApiKey,
    Trello,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct TrelloSecret {
    pub api_key: String,
    pub user_token: String,
}

impl TrelloSecret {
    pub fn parse(secret: &str) -> Option<Self> {
        let value: Self = serde_json::from_str(secret).ok()?;
        let valid = [&value.api_key, &value.user_token]
            .into_iter()
            .all(|field| {
                !field.is_empty()
                    && field.bytes().all(|byte| {
                        byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~')
                    })
            });
        valid.then_some(value)
    }
}

#[derive(Default)]
pub struct CredentialFilter {
    pub kind: Option<CredentialKind>,
    pub provider: Option<String>,
    pub state: Option<oauth::OAuthState>,
    pub search: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct EncryptedSecret {
    pub version: u32,
    pub nonce: String,
    pub ciphertext: String,
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct Credential {
    pub id: CredentialId,
    pub workspace_id: WorkspaceId,
    pub name: String,
    pub kind: CredentialKind,
    pub oauth: Option<oauth::OAuthMetadata>,
    pub revision: i64,
    pub created_by: UserId,
    pub deleted: bool,
    pub encrypted_secret: Option<EncryptedSecret>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

pub fn references(
    workflow: &crate::modules::workflow::domain::Workflow,
    types: &[crate::modules::node_catalog::domain::node_type::NodeType],
) -> Result<
    std::collections::HashSet<CredentialId>,
    Vec<crate::modules::node_catalog::domain::node_type::NodeIssue>,
> {
    use crate::modules::node_catalog::domain::node_type::NodeIssue;
    let mut ids = std::collections::HashSet::new();
    let mut issues = Vec::new();
    for node in &workflow.nodes {
        let Some(field) = credential_field(node, types) else {
            continue;
        };
        let Some(value) = node.setting.get(field) else {
            continue;
        };
        if let Some(id) = value
            .as_str()
            .and_then(|value| value.parse::<CredentialId>().ok())
        {
            ids.insert(id);
        } else {
            issues.push(NodeIssue {
                node_id: node.id.to_string(),
                field: format!("setting.{field}"),
                code: "INVALID_CREDENTIAL",
                message: "Credential reference must be a credential ID",
            });
        }
    }
    if issues.is_empty() {
        Ok(ids)
    } else {
        Err(issues)
    }
}

pub(crate) fn credential_field<'a>(
    node: &crate::modules::workflow::domain::Node,
    types: &'a [crate::modules::node_catalog::domain::node_type::NodeType],
) -> Option<&'a str> {
    use crate::modules::node_catalog::domain::node_type::ExecutionDefinition;
    match types
        .iter()
        .find(|item| item.node_type == node.node_type && item.version == node.node_type_version)?
        .execution
        .as_ref()?
    {
        ExecutionDefinition::Http {
            credential_field, ..
        } => credential_field.as_deref(),
        _ => None,
    }
}

pub fn compatible(
    workflow: &crate::modules::workflow::domain::Workflow,
    types: &[crate::modules::node_catalog::domain::node_type::NodeType],
    id: CredentialId,
    kind: CredentialKind,
) -> bool {
    compatible_or_retain(workflow, types, id, kind, |_, _| false)
}

pub(crate) fn compatible_or_retain(
    workflow: &crate::modules::workflow::domain::Workflow,
    types: &[crate::modules::node_catalog::domain::node_type::NodeType],
    id: CredentialId,
    kind: CredentialKind,
    retain: impl Fn(&crate::modules::workflow::domain::Node, &str) -> bool,
) -> bool {
    use crate::modules::node_catalog::domain::node_type::ExecutionDefinition;
    workflow.nodes.iter().all(|node| {
        let definition = types.iter().find(|item| {
            item.node_type == node.node_type && item.version == node.node_type_version
        });
        let Some(ExecutionDefinition::Http {
            credential_field: Some(field),
            credential_injection: Some(injection),
            ..
        }) = definition.and_then(|item| item.execution.as_ref())
        else {
            return true;
        };
        let referenced = node
            .setting
            .get(field)
            .and_then(serde_json::Value::as_str)
            .and_then(|value| value.parse::<CredentialId>().ok());
        referenced != Some(id)
            || injection.kind() == kind
            || (kind == CredentialKind::BearerToken
                && injection.kind() == CredentialKind::Trello
                && retain(node, field))
    })
}
