use crate::modules::workspace::infrastructure::bson_models::WorkspaceDocument;
use crate::modules::{
    node_catalog::{
        application::node_type_repository::NodeTypeRepository,
        domain::{
            http::CredentialInjection,
            node_type::{ExecutionDefinition, NodeType},
        },
    },
    workflow::application::workflow_repository::WorkflowRepositoryError,
};
use async_trait::async_trait;
use mongodb::{
    Collection, Database, IndexModel,
    bson::{self, doc},
    options::IndexOptions,
};

pub struct MongoNodeTypeRepository {
    collection: Collection<NodeType>,
    database: Database,
}

fn builtin_update(existing: &NodeType, desired: &NodeType) -> Option<NodeType> {
    if existing.fields.len() != desired.fields.len()
        || existing.inputs.len() != desired.inputs.len()
        || existing.outputs.len() != desired.outputs.len()
        || existing.data_outputs.len() != desired.data_outputs.len()
    {
        return None;
    }

    let mut updated = existing.clone();
    updated.name = desired.name.clone();
    updated.description = desired.description.clone();
    updated.category = desired.category.clone();
    updated.presentation = desired.presentation.clone();

    for (field, target) in updated.fields.iter_mut().zip(&desired.fields) {
        if field.key != target.key {
            return None;
        }
        field.label = target.label.clone();
        field.description = target.description.clone();
        field.choice_labels = target.choice_labels.clone();
    }
    for (port, target) in updated.inputs.iter_mut().zip(&desired.inputs) {
        if port.id != target.id {
            return None;
        }
        port.label = target.label.clone();
    }
    for (port, target) in updated.outputs.iter_mut().zip(&desired.outputs) {
        if port.id != target.id {
            return None;
        }
        port.label = target.label.clone();
    }
    for (output, target) in updated.data_outputs.iter_mut().zip(&desired.data_outputs) {
        if output.key != target.key {
            return None;
        }
        output.label = target.label.clone();
        output.description = target.description.clone();
    }

    // Repair the shipped Trello v1 definitions so existing workflows can rebind
    // credentials without replacing nodes or changing their version references.
    if updated.builtin && updated.version == 1 && updated.node_type.starts_with("trello_") {
        if let (
            Some(ExecutionDefinition::Http {
                credential_injection: injection @ Some(CredentialInjection::Bearer),
                ..
            }),
            Some(ExecutionDefinition::Http {
                credential_injection: Some(CredentialInjection::Trello),
                ..
            }),
        ) = (&mut updated.execution, &desired.execution)
        {
            *injection = Some(CredentialInjection::Trello);
        }
    }
    (updated == *desired).then_some(updated)
}

impl MongoNodeTypeRepository {
    pub fn from_database(database: Database) -> Self {
        Self {
            collection: database.collection("node_types"),
            database,
        }
    }

    async fn ensure_indexes(&self) -> mongodb::error::Result<()> {
        self.collection
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "workspace_id": 1, "node_type": 1, "version": 1 })
                    .options(IndexOptions::builder().unique(true).build())
                    .build(),
            )
            .await?;
        Ok(())
    }

    pub async fn initialize(&self, definitions: &[NodeType]) -> mongodb::error::Result<()> {
        self.ensure_indexes().await?;
        for definition in definitions {
            definition
                .validate_definition(true)
                .map_err(mongodb::error::Error::custom)?;
            let filter = doc! { "workspace_id": null, "builtin": true, "node_type": &definition.node_type, "version": i64::from(definition.version) };
            let document =
                bson::serialize_to_document(definition).map_err(mongodb::error::Error::custom)?;
            self.collection
                .update_one(filter.clone(), doc! { "$setOnInsert": document })
                .upsert(true)
                .await?;
            let stored = self.collection.find_one(filter.clone()).await?;
            match stored {
                None => {
                    return Err(mongodb::error::Error::custom(format!(
                        "System node {} version {} was not installed",
                        definition.node_type, definition.version
                    )));
                }
                Some(stored) if stored == *definition => {}
                Some(stored) => {
                    let Some(updated) = builtin_update(&stored, definition) else {
                        return Err(mongodb::error::Error::custom(format!(
                            "System node {} version {} changed outside its presentation metadata; use a new version",
                            definition.node_type, definition.version
                        )));
                    };
                    self.collection
                        .replace_one(filter, updated)
                        .await?;
                }
            }
        }
        Ok(())
    }
}

#[async_trait]
impl NodeTypeRepository for MongoNodeTypeRepository {
    async fn list(
        &self,
        workspace: crate::shared::types::id::WorkspaceId,
        all: bool,
    ) -> Result<Vec<NodeType>, WorkflowRepositoryError> {
        let mut filter = doc! { "$or": [{ "workspace_id": null, "builtin": true }, { "workspace_id": workspace.to_string(), "builtin": false }] };
        if !all {
            filter.insert("status", "published");
        }
        let mut cursor = self
            .collection
            .find(filter)
            .sort(doc! { "node_type": 1, "version": 1 })
            .await
            .map_err(|_| WorkflowRepositoryError::Storage)?;
        let mut types = Vec::new();
        while cursor
            .advance()
            .await
            .map_err(|_| WorkflowRepositoryError::Storage)?
        {
            types.push(
                cursor
                    .deserialize_current()
                    .map_err(|_| WorkflowRepositoryError::Storage)?,
            );
        }
        Ok(types)
    }
    async fn get(
        &self,
        workspace: crate::shared::types::id::WorkspaceId,
        name: &str,
        version: u32,
    ) -> Result<Option<NodeType>, WorkflowRepositoryError> {
        self.collection.find_one(doc! { "workspace_id": workspace.to_string(), "node_type": name, "version": i64::from(version), "builtin": false }).await.map_err(registry_error)
    }

    async fn save(
        &self,
        definition: &NodeType,
        actor: crate::shared::types::id::UserId,
        previous_revision: Option<i64>,
        event: crate::modules::audit::domain::AuditEvent,
    ) -> Result<NodeType, WorkflowRepositoryError> {
        use mongodb::options::{Acknowledgment, ReadConcern, WriteConcern};
        self.ensure_indexes().await.map_err(registry_error)?;
        let topology = self
            .database
            .run_command(doc! { "hello": 1 })
            .await
            .map_err(registry_error)?;
        if topology.get_str("setName").is_err() && topology.get_str("msg").ok() != Some("isdbgrid")
        {
            return Err(WorkflowRepositoryError::TransactionsRequired);
        }
        let mut session = self
            .database
            .client()
            .start_session()
            .await
            .map_err(registry_error)?;
        session
            .start_transaction()
            .read_concern(ReadConcern::snapshot())
            .write_concern(
                WriteConcern::builder()
                    .w(Acknowledgment::Majority)
                    .journal(true)
                    .build(),
            )
            .await
            .map_err(registry_error)?;
        let result = self
            .save_transaction(definition, actor, previous_revision, &event, &mut session)
            .await;
        let saved = match result {
            Ok(saved) => saved,
            Err(error) => {
                let _ = session.abort_transaction().await;
                return Err(error);
            }
        };
        for _ in 0..3 {
            match session.commit_transaction().await {
                Ok(()) => return Ok(saved),
                Err(error) if error.contains_label("UnknownTransactionCommitResult") => continue,
                Err(error) => return Err(registry_error(error)),
            }
        }
        Err(WorkflowRepositoryError::Storage)
    }
}

fn registry_error(error: mongodb::error::Error) -> WorkflowRepositoryError {
    use mongodb::error::{ErrorKind, WriteFailure};
    if error.contains_label("TransientTransactionError")
        || matches!(error.kind.as_ref(), ErrorKind::Write(WriteFailure::WriteError(write)) if write.code == 11000)
    {
        WorkflowRepositoryError::Conflict
    } else {
        WorkflowRepositoryError::Storage
    }
}

impl MongoNodeTypeRepository {
    async fn save_transaction(
        &self,
        definition: &NodeType,
        actor: crate::shared::types::id::UserId,
        previous_revision: Option<i64>,
        event: &crate::modules::audit::domain::AuditEvent,
        session: &mut mongodb::ClientSession,
    ) -> Result<NodeType, WorkflowRepositoryError> {
        use crate::modules::audit::infrastructure::audit_outbox;
        let workspace_id = definition
            .workspace_id
            .ok_or(WorkflowRepositoryError::Forbidden)?;
        let workspaces = self.database.collection::<WorkspaceDocument>("workspaces");
        let filter =
            doc! { "id": workspace_id.to_string(), "deleted": false, "members": actor.to_string() };
        let workspace = workspaces
            .find_one(filter.clone())
            .session(&mut *session)
            .await
            .map(|record| record.map(WorkspaceDocument::into_domain))
            .map_err(registry_error)?
            .ok_or(WorkflowRepositoryError::NotFound)?;
        if !workspace.can(
            actor,
            crate::modules::workspace::domain::WorkspacePermission::ManageNodeTypes,
        ) || definition.builtin
        {
            return Err(WorkflowRepositoryError::Forbidden);
        }
        let locked = workspaces
            .update_one(
                filter,
                doc! { "$inc": { "node_type_write_version": 1_i64 } },
            )
            .session(&mut *session)
            .await
            .map_err(registry_error)?;
        if locked.matched_count != 1 {
            return Err(WorkflowRepositoryError::Conflict);
        }
        let filter = doc! { "workspace_id": workspace_id.to_string(), "node_type": &definition.node_type, "version": i64::from(definition.version), "builtin": false };
        let mut document = bson::serialize_to_document(definition)
            .map_err(|_| WorkflowRepositoryError::Storage)?;
        if let Some(revision) = previous_revision {
            let mut filter = filter;
            filter.insert("revision", revision);
            let update = audit_outbox::append(doc! { "$set": document }, event, false)
                .map_err(registry_error)?;
            let saved = self
                .collection
                .find_one_and_update(audit_outbox::bounded(filter), update)
                .return_document(mongodb::options::ReturnDocument::After)
                .session(&mut *session)
                .await
                .map_err(registry_error)?
                .ok_or(WorkflowRepositoryError::Conflict)?;
            Ok(saved)
        } else {
            let count = self
                .collection
                .count_documents(
                    doc! { "workspace_id": workspace_id.to_string(), "builtin": false },
                )
                .session(&mut *session)
                .await
                .map_err(registry_error)?;
            if count >= 200 {
                return Err(WorkflowRepositoryError::DefinitionInvalid(
                    "Workspace node definition capacity reached",
                ));
            }
            document.insert(
                "_audit_outbox",
                vec![audit_outbox::entry(event).map_err(registry_error)?],
            );
            self.collection
                .clone_with_type::<bson::Document>()
                .insert_one(document)
                .session(&mut *session)
                .await
                .map_err(registry_error)?;
            Ok(definition.clone())
        }
    }
}
