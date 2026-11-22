use crate::modules::workflow::application::workflow_service::WorkflowServiceDependencies;

use crate::{
    modules::{
        node_catalog::domain::node_type::{
            NodeIssue, NodeType, NodeTypeDraft, apply_defaults, validate_nodes,
        },
        workflow::{
            application::{
                workflow_repository::WorkflowRepositoryError as Error,
                workflow_service::WorkflowService,
            },
            domain::Workflow,
        },
        workspace::domain::WorkspacePermission,
    },
    shared::types::id::{UserId, WorkspaceId},
};

pub struct NodeTypeService;

impl NodeTypeService {
    pub async fn list(
        s: &NodeTypeServiceDependencies,
        workspace: WorkspaceId,
        actor: UserId,
    ) -> Result<Vec<NodeType>, Error> {
        WorkflowService::authorize(
            &s.workflow_service(),
            workspace,
            actor,
            WorkspacePermission::ReadWorkflows,
        )
        .await?;
        s.node_type_repository.list(workspace, false).await
    }

    pub async fn validate(
        s: &NodeTypeServiceDependencies,
        workflow: &mut Workflow,
        actor: UserId,
        complete: bool,
        defaults: bool,
    ) -> Result<Vec<NodeIssue>, Error> {
        let workspace = s
            .workspace_repository
            .get(workflow.workspace_id, actor)
            .await
            .map_err(|_| Error::Storage)?
            .ok_or(Error::NotFound)?;
        if !workspace.can(actor, WorkspacePermission::ReadWorkflows) {
            return Err(Error::Forbidden);
        }
        let types = s
            .node_type_repository
            .list(workflow.workspace_id, false)
            .await?;
        if defaults {
            apply_defaults(workflow, &types);
        }
        let mut issues = validate_nodes(workflow, &types, complete);
        match crate::modules::credential::domain::references(workflow, &types) {
            Err(errors) => issues.extend(errors),
            Ok(ids) => {
                if !ids.is_empty() && !workspace.can(actor, WorkspacePermission::UseCredentials) {
                    return Err(Error::Forbidden);
                }
                for id in ids {
                    let credential = s
                        .credential_repository
                        .get(workflow.workspace_id, id)
                        .await
                        .map_err(|_| Error::Storage)?
                        .ok_or(Error::InvalidGraph(
                            "Credential is unavailable in this workspace",
                        ))?;
                    if !crate::modules::credential::domain::compatible(
                        workflow,
                        &types,
                        id,
                        credential.kind,
                    ) {
                        return Err(Error::InvalidGraph(
                            "Credential type does not match HTTP injection",
                        ));
                    }
                }
            }
        }
        Ok(issues)
    }
}

impl NodeTypeService {
    async fn manager(
        s: &NodeTypeServiceDependencies,
        workspace: WorkspaceId,
        actor: UserId,
    ) -> Result<(), Error> {
        let workspace = s
            .workspace_repository
            .get(workspace, actor)
            .await
            .map_err(|_| Error::Storage)?
            .ok_or(Error::NotFound)?;
        if !workspace.can(actor, WorkspacePermission::ManageNodeTypes) {
            return Err(Error::Forbidden);
        }
        Ok(())
    }

    pub async fn management_list(
        s: &NodeTypeServiceDependencies,
        workspace: WorkspaceId,
        actor: UserId,
    ) -> Result<Vec<NodeType>, Error> {
        Self::manager(s, workspace, actor).await?;
        s.node_type_repository.list(workspace, true).await
    }

    pub async fn detail(
        s: &NodeTypeServiceDependencies,
        workspace: WorkspaceId,
        actor: UserId,
        name: &str,
        version: u32,
    ) -> Result<NodeType, Error> {
        Self::manager(s, workspace, actor).await?;
        s.node_type_repository
            .get(workspace, name, version)
            .await?
            .ok_or(Error::DefinitionNotFound)
    }

    fn event(action: &str, definition: &NodeType) -> crate::modules::audit::domain::AuditEvent {
        let mut event = crate::modules::audit::domain::AuditEvent::new(
            action,
            crate::modules::audit::domain::AuditOutcome::Success,
        )
        .target(
            "node_type",
            format!("{}:{}", definition.node_type, definition.version),
        );
        event.workspace_id = definition.workspace_id.map(|id| id.to_string());
        event.metadata.operation = Some(action.to_owned());
        event.metadata.changed_fields = vec![if action.ends_with("published")
            || action.ends_with("disabled")
        {
            "status".to_owned()
        } else {
            "definition".to_owned()
        }];
        crate::modules::audit::application::audit::prepare(event)
    }

    pub async fn create(
        s: &NodeTypeServiceDependencies,
        workspace: WorkspaceId,
        actor: UserId,
        name: String,
        version: u32,
        body: NodeTypeDraft,
    ) -> Result<NodeType, Error> {
        use crate::modules::node_catalog::domain::node_type::{
            DefinitionStatus, Placement, identifier,
        };
        Self::manager(s, workspace, actor).await?;
        if !identifier(&name) || !name.starts_with("custom_") || name.len() <= 7 || version == 0 {
            return Err(Error::DefinitionInvalid(
                "Custom identifiers must start with custom_ and version must be positive",
            ));
        }
        let mut definition = NodeType {
            duration_hint: None,
            presentation: None,
            workspace_id: Some(workspace),
            status: DefinitionStatus::Draft,
            revision: 1,
            placement: Placement::Anywhere,
            execution: None,
            node_type: name,
            version,
            name: String::new(),
            description: String::new(),
            category: String::new(),
            builtin: false,
            fields: vec![],
            data_outputs: vec![],
            inputs: vec![],
            outputs: vec![],
        };
        body.apply(&mut definition);
        definition
            .validate_definition(false)
            .map_err(Error::DefinitionInvalid)?;
        let event = Self::event(
            crate::modules::audit::domain::action::NODE_TYPE_CREATED,
            &definition,
        );
        s.node_type_repository
            .save(&definition, actor, None, event)
            .await
    }

    pub async fn update(
        s: &NodeTypeServiceDependencies,
        workspace: WorkspaceId,
        actor: UserId,
        name: &str,
        version: u32,
        revision: i64,
        body: NodeTypeDraft,
    ) -> Result<NodeType, Error> {
        use crate::modules::node_catalog::domain::node_type::DefinitionStatus;
        let mut definition = Self::detail(s, workspace, actor, name, version).await?;
        if revision < 1 {
            return Err(Error::InvalidInput);
        }
        if definition.revision != revision {
            return Err(Error::Conflict);
        }
        if definition.status != DefinitionStatus::Draft {
            return Err(Error::DefinitionState);
        }
        body.apply(&mut definition);
        definition
            .validate_definition(false)
            .map_err(Error::DefinitionInvalid)?;
        definition.revision = revision.checked_add(1).ok_or(Error::Conflict)?;
        let event = Self::event(
            crate::modules::audit::domain::action::NODE_TYPE_UPDATED,
            &definition,
        );
        s.node_type_repository
            .save(&definition, actor, Some(revision), event)
            .await
    }

    pub async fn transition(
        s: &NodeTypeServiceDependencies,
        workspace: WorkspaceId,
        actor: UserId,
        name: &str,
        version: u32,
        revision: i64,
        publish: bool,
    ) -> Result<NodeType, Error> {
        use crate::modules::{
            audit::domain::action, node_catalog::domain::node_type::DefinitionStatus,
        };
        let mut definition = Self::detail(s, workspace, actor, name, version).await?;
        if revision < 1 {
            return Err(Error::InvalidInput);
        }
        if definition.revision != revision {
            return Err(Error::Conflict);
        }
        if publish {
            if definition.status != DefinitionStatus::Draft {
                return Err(Error::DefinitionState);
            }
            definition
                .validate_definition(true)
                .map_err(Error::DefinitionInvalid)?;
            definition.status = DefinitionStatus::Published;
        } else {
            if definition.status == DefinitionStatus::Disabled {
                return Err(Error::DefinitionState);
            }
            definition.status = DefinitionStatus::Disabled;
        }
        definition.revision = revision.checked_add(1).ok_or(Error::Conflict)?;
        let event = Self::event(
            if publish {
                action::NODE_TYPE_PUBLISHED
            } else {
                action::NODE_TYPE_DISABLED
            },
            &definition,
        );
        s.node_type_repository
            .save(&definition, actor, Some(revision), event)
            .await
    }
}

#[derive(Clone)]
pub struct NodeTypeServiceDependencies {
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

impl NodeTypeServiceDependencies {
    pub(crate) fn workflow_service(&self) -> WorkflowServiceDependencies {
        WorkflowServiceDependencies {
            workflow_repository: self.workflow_repository.clone(),
            workspace_repository: self.workspace_repository.clone(),
        }
    }
}
