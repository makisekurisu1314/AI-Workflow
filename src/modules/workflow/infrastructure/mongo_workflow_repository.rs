use crate::modules::credential::infrastructure::bson_models::CredentialDocument;
use crate::modules::workflow::infrastructure::bson_models::WorkflowDocument;
use crate::modules::workflow::infrastructure::bson_models::WorkflowVersionDocument;
use crate::modules::workspace::infrastructure::bson_models::WorkspaceDocument;
use async_trait::async_trait;
use futures_util::TryStreamExt;
use mongodb::{
    Client, ClientSession, Collection, Database, IndexModel,
    bson::{self, Bson, Document, doc},
    options::{Acknowledgment, IndexOptions, ReadConcern, ReturnDocument, WriteConcern},
};

use crate::modules::audit::infrastructure::audit_outbox;
use crate::platform::workspace_transaction::{TransactionError, WorkspaceTransaction};
use crate::{
    modules::{
        audit::domain::AuditEvent,
        workflow::{
            application::workflow_repository::{
                CanvasPresence, WorkflowRepository, WorkflowRepositoryError, WorkflowTriggerStatus,
                WorkflowWrite,
            },
            domain::{Node, Workflow, entities::WorkflowFolder},
        },
        workspace::domain::{Workspace, WorkspacePermission},
    },
    shared::types::id::{NodeId, UserId, WorkflowFolderId, WorkflowId, WorkspaceId},
};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum SnapshotCredentialPolicy {
    Require,
    RetainDraftBindings,
    CheckAtExecution,
}

pub struct MongoWorkflowRepository {
    pub(super) collection: Collection<WorkflowDocument>,
    pub(super) database: Database,
}

fn retains_credential_binding(previous: &[Node], node: &Node, field: &str) -> bool {
    previous.iter().any(|existing| {
        existing.id == node.id
            && existing.node_type == node.node_type
            && existing.node_type_version == node.node_type_version
            && existing.setting.get(field) == node.setting.get(field)
    })
}

#[cfg(test)]
#[test]
fn preserving_a_credential_binding_requires_the_same_node_and_credential() {
    let credential = crate::shared::types::id::CredentialId::new();
    let previous = [Node {
        id: crate::shared::types::id::NodeId::new(),
        node_type: "send_message".into(),
        node_type_version: 1,
        name: "Send message".into(),
        position: crate::modules::workflow::domain::entities::Position { x: 0.0, y: 0.0 },
        setting: [("credential".into(), serde_json::json!(credential))]
            .into_iter()
            .collect(),
        bindings: Default::default(),
    }];
    let mut changed = previous[0].clone();
    changed.name = "Notify team".into();
    changed.position.x = 40.0;
    assert!(retains_credential_binding(
        &previous,
        &changed,
        "credential"
    ));

    let mut copied = changed.clone();
    copied.id = crate::shared::types::id::NodeId::new();
    assert!(!retains_credential_binding(
        &previous,
        &copied,
        "credential"
    ));

    let mut upgraded = changed.clone();
    upgraded.node_type_version += 1;
    assert!(!retains_credential_binding(
        &previous,
        &upgraded,
        "credential"
    ));

    changed.setting.insert(
        "credential".into(),
        serde_json::json!(crate::shared::types::id::CredentialId::new()),
    );
    assert!(!retains_credential_binding(
        &previous,
        &changed,
        "credential"
    ));
}

fn workflow_trigger_status(
    published: bool,
    trigger_kinds: Option<&[Bson]>,
    enabled: bool,
) -> WorkflowTriggerStatus {
    use WorkflowTriggerStatus::*;
    if !published {
        return Draft;
    }
    let Some(kinds) = trigger_kinds else {
        return Unavailable;
    };
    if !kinds.is_empty() && kinds.iter().all(|kind| kind.as_str() == Some("manual")) {
        return ManualOnly;
    }
    if enabled { Enabled } else { Disabled }
}

#[cfg(test)]
#[test]
fn list_status_uses_published_trigger_types_and_activation() {
    use WorkflowTriggerStatus::*;
    let manual = [Bson::from("manual")];
    let mixed = [Bson::from("manual"), Bson::from("webhook")];
    assert_eq!(workflow_trigger_status(false, None, true), Draft);
    assert_eq!(workflow_trigger_status(true, None, true), Unavailable);
    assert_eq!(
        workflow_trigger_status(true, Some(&manual), false),
        ManualOnly
    );
    assert_eq!(
        workflow_trigger_status(true, Some(&mixed), false),
        Disabled
    );
    assert_eq!(
        workflow_trigger_status(true, Some(&mixed), true),
        Enabled
    );
}

pub(super) fn storage(error: mongodb::error::Error) -> WorkflowRepositoryError {
    if error.contains_label("TransientTransactionError")
        || matches!(error.kind.as_ref(), mongodb::error::ErrorKind::Write(mongodb::error::WriteFailure::WriteError(write)) if write.code == 11000)
        || matches!(error.kind.as_ref(), mongodb::error::ErrorKind::Command(command) if command.code == 11000)
    {
        return WorkflowRepositoryError::Conflict;
    }
    if matches!(error.kind.as_ref(), mongodb::error::ErrorKind::Command(command) if command.code == 20)
    {
        return WorkflowRepositoryError::TransactionsRequired;
    }
    WorkflowRepositoryError::Storage
}

impl From<TransactionError> for WorkflowRepositoryError {
    fn from(error: TransactionError) -> Self {
        match error {
            TransactionError::Storage => Self::Storage,
            TransactionError::Conflict => Self::Conflict,
            TransactionError::Forbidden => Self::Forbidden,
            TransactionError::NotFound => Self::NotFound,
            TransactionError::TransactionsRequired => Self::TransactionsRequired,
        }
    }
}

impl MongoWorkflowRepository {
    pub async fn connect(uri: &str, database_name: &str) -> mongodb::error::Result<Self> {
        let client = Client::with_uri_str(uri).await?;
        Ok(Self::from_database(client.database(database_name)))
    }

    pub fn from_database(database: Database) -> Self {
        Self {
            collection: database.collection("workflows"),
            database,
        }
    }

    pub async fn ensure_folder_indexes(&self) -> mongodb::error::Result<()> {
        self.collection
            .create_index(
                IndexModel::builder()
                    .keys(doc! {"workspace_id": 1, "folder_id": 1})
                    .build(),
            )
            .await?;
        self.database
            .collection::<WorkflowFolder>("workflow_folders")
            .create_indexes([
                IndexModel::builder()
                    .keys(doc! {"workspace_id": 1, "id": 1})
                    .options(IndexOptions::builder().unique(true).build())
                    .build(),
                IndexModel::builder()
                    .keys(doc! {"workspace_id": 1, "name_key": 1})
                    .options(IndexOptions::builder().unique(true).build())
                    .build(),
            ])
            .await?;
        Ok(())
    }

    pub async fn ensure_canvas_presence_indexes(&self) -> mongodb::error::Result<()> {
        self.database
            .collection::<Document>("workflow_canvas_presence")
            .create_indexes([
                IndexModel::builder()
                    .keys(doc! {"workflow_id": 1, "expires_at": -1})
                    .build(),
                IndexModel::builder()
                    .keys(doc! {"expires_at": 1})
                    .options(
                        IndexOptions::builder()
                            .expire_after(std::time::Duration::ZERO)
                            .build(),
                    )
                    .build(),
            ])
            .await?;
        Ok(())
    }

    pub async fn ensure_indexes(&self) -> mongodb::error::Result<()> {
        self.ensure_version_indexes().await?;
        self.collection
            .create_indexes([
                IndexModel::builder()
                    .keys(doc! { "id": 1 })
                    .options(IndexOptions::builder().unique(true).build())
                    .build(),
                IndexModel::builder()
                    .keys(doc! { "workspace_id": 1, "deleted": 1, "id": 1 })
                    .build(),
                IndexModel::builder()
                    .keys(doc! { "workspace_id": 1, "deleted": 1, "folder_id": 1, "id": 1 })
                    .build(),
                IndexModel::builder()
                    .keys(doc! { "workspace_id": 1, "deleted": 1, "updated_at": -1, "id": 1 })
                    .build(),
            ])
            .await?;
        Ok(())
    }

    fn value(value: &impl serde::Serialize) -> Result<Bson, WorkflowRepositoryError> {
        bson::serialize_to_bson(value).map_err(|_| WorkflowRepositoryError::Storage)
    }

    async fn write(
        &self,
        workflow: &Workflow,
        actor: UserId,
        permission: WorkspacePermission,
        event: AuditEvent,
        write: WorkflowWrite,
    ) -> Result<Workflow, WorkflowRepositoryError> {
        let topology = self
            .database
            .run_command(doc! { "hello": 1 })
            .await
            .map_err(storage)?;
        if topology.get_str("setName").is_err() && topology.get_str("msg").ok() != Some("isdbgrid")
        {
            return Err(WorkflowRepositoryError::TransactionsRequired);
        }
        if !matches!(&write, WorkflowWrite::CanvasPositions | WorkflowWrite::CanvasParameters(_)) {
            self.ensure_indexes().await.map_err(storage)?;
        }
        let mut session = self
            .database
            .client()
            .start_session()
            .await
            .map_err(storage)?;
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
            .map_err(storage)?;
        let result = self
            .write_in_transaction(workflow, actor, permission, &event, write, &mut session)
            .await;
        let result = match result {
            Ok(result) => result,
            Err(error) => {
                let _ = session.abort_transaction().await;
                return Err(error);
            }
        };
        for _ in 0..3 {
            match session.commit_transaction().await {
                Ok(()) => return Ok(result),
                Err(error) if error.contains_label("UnknownTransactionCommitResult") => continue,
                Err(error) => return Err(storage(error)),
            }
        }
        Err(WorkflowRepositoryError::Storage)
    }

    async fn previous_draft(
        &self,
        workflow: &Workflow,
        session: &mut ClientSession,
    ) -> Result<Workflow, WorkflowRepositoryError> {
        self.collection
            .find_one(doc! {
                "id": Self::value(&workflow.id)?,
                "workspace_id": Self::value(&workflow.workspace_id)?,
                "deleted": false,
                "status": "draft",
                "revision": workflow.revision,
            })
            .session(&mut *session)
            .await
            .map_err(storage)?
            .map(WorkflowDocument::into_domain)
            .ok_or(WorkflowRepositoryError::Conflict)
    }

    pub(super) async fn validate_snapshot(
        &self,
        workflow: &Workflow,
        actor: UserId,
        workspace: &Workspace,
        complete: bool,
        credential_policy: SnapshotCredentialPolicy,
        session: &mut ClientSession,
    ) -> Result<
        (
            Vec<crate::modules::node_catalog::domain::node_type::NodeType>,
            Vec<String>,
        ),
        WorkflowRepositoryError,
    > {
        use crate::modules::workflow::domain::validator::WorkflowValidator;
        if complete {
            WorkflowValidator::validate(workflow)
        } else {
            WorkflowValidator::validate_draft(workflow)
        }
        .map_err(WorkflowRepositoryError::InvalidGraph)?;
        let mut credential_ids = Vec::new();
        use crate::modules::node_catalog::domain::node_type::{NodeType, validate_nodes};
        let collection = self.database.collection::<NodeType>("node_types");
        let mut types = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for node in &workflow.nodes {
            if seen.insert((&node.node_type, node.node_type_version)) {
                if let Some(definition) = collection.find_one(doc! { "node_type": &node.node_type, "version": i64::from(node.node_type_version), "status": "published", "$or": [{ "workspace_id": null, "builtin": true }, { "workspace_id": workflow.workspace_id.to_string(), "builtin": false }] }).session(&mut *session).await.map_err(storage)? {
                        types.push(definition);
                    }
            }
        }
        for definition in &types {
            definition
                .validate_definition(true)
                .map_err(WorkflowRepositoryError::DefinitionInvalid)?;
        }
        let ids = crate::modules::credential::domain::references(workflow, &types)
            .map_err(WorkflowRepositoryError::NodeSettings)?;
        let mut previous = None;
        if credential_policy != SnapshotCredentialPolicy::CheckAtExecution
            && !ids.is_empty()
            && !workspace.can(actor, WorkspacePermission::UseCredentials)
        {
            let retained = if credential_policy == SnapshotCredentialPolicy::RetainDraftBindings {
                // Compare with the exact draft revision inside the write transaction.
                let previous = previous.insert(self.previous_draft(workflow, session).await?);
                workflow.nodes.iter().all(|node| {
                    crate::modules::credential::domain::credential_field(node, &types)
                        .filter(|field| node.setting.contains_key(*field))
                        .is_none_or(|field| {
                            retains_credential_binding(&previous.nodes, node, field)
                        })
                })
            } else {
                false
            };
            if !retained {
                return Err(if complete {
                    WorkflowRepositoryError::CredentialUseRequired
                } else {
                    WorkflowRepositoryError::CredentialPermissionRequired
                });
            }
        }
        for id in ids {
            let credential = self.database.collection::<CredentialDocument>("credentials").find_one(doc! {"id": id.to_string(), "workspace_id": workflow.workspace_id.to_string(), "deleted": false})
                    .projection(doc! {"encrypted_secret": 0}).session(&mut *session).await.map(|record| record.map(CredentialDocument::into_domain)).map_err(storage)?
                    .ok_or(WorkflowRepositoryError::InvalidGraph("Credential is unavailable in this workspace"))?;
            if !crate::modules::credential::domain::compatible(
                workflow,
                &types,
                id,
                credential.kind,
            ) {
                // Let editors replace old Trello bindings one node at a time.
                // Complete snapshots still require a valid connection on every node.
                let retained = if !complete
                    && credential_policy == SnapshotCredentialPolicy::RetainDraftBindings
                    && credential.kind == crate::modules::credential::domain::CredentialKind::BearerToken
                {
                    if previous.is_none() {
                        previous = Some(self.previous_draft(workflow, session).await?);
                    }
                    crate::modules::credential::domain::compatible_or_retain(
                        workflow,
                        &types,
                        id,
                        credential.kind,
                        |node, field| {
                            previous.as_ref().is_some_and(|draft| {
                                retains_credential_binding(&draft.nodes, node, field)
                            })
                        },
                    )
                } else {
                    false
                };
                if !retained {
                    return Err(WorkflowRepositoryError::InvalidGraph(
                        "Credential type does not match HTTP injection",
                    ));
                }
            }
            credential_ids.push(id.to_string());
        }
        let issues = validate_nodes(workflow, &types, complete);
        if !issues.is_empty() {
            return Err(WorkflowRepositoryError::NodeSettings(issues));
        }
        credential_ids.sort();
        Ok((types, credential_ids))
    }

    async fn write_in_transaction(
        &self,
        workflow: &Workflow,
        actor: UserId,
        permission: WorkspacePermission,
        event: &AuditEvent,
        write: WorkflowWrite,
        session: &mut ClientSession,
    ) -> Result<Workflow, WorkflowRepositoryError> {
        let creating = write == WorkflowWrite::Create;
        let restoring = write == WorkflowWrite::Restore;
        let moves_nodes = write == WorkflowWrite::CanvasPositions;
        let changes_parameters = matches!(&write, WorkflowWrite::CanvasParameters(_));
        let updates_canvas = (creating
            && (!workflow.nodes.is_empty() || !workflow.edges.is_empty()))
            || restoring
            || write == WorkflowWrite::Canvas || changes_parameters;
        let workspaces = self.database.collection::<WorkspaceDocument>("workspaces");
        let filter = doc! { "id": Self::value(&workflow.workspace_id)?, "deleted": false, "members": Self::value(&actor)? };
        let workspace = workspaces
            .find_one(filter.clone())
            .session(&mut *session)
            .await
            .map(|record| record.map(WorkspaceDocument::into_domain))
            .map_err(storage)?
            .ok_or(WorkflowRepositoryError::NotFound)?;
        if !workspace.can(actor, permission) {
            return Err(WorkflowRepositoryError::PermissionRequired(
                permission.as_str(),
            ));
        }
        if (updates_canvas || moves_nodes) && !workspace.can(actor, WorkspacePermission::ReadWorkflows) {
            return Err(WorkflowRepositoryError::PermissionRequired(
                WorkspacePermission::ReadWorkflows.as_str(),
            ));
        }
        let locked = workspaces
            .update_one(filter, doc! { "$inc": { "workflow_write_version": 1_i64 } })
            .session(&mut *session)
            .await
            .map_err(storage)?;
        if locked.matched_count != 1 {
            return Err(WorkflowRepositoryError::Conflict);
        }
        let mut credential_ids = Vec::<String>::new();
        if updates_canvas {
            let (_, ids) = self
                .validate_snapshot(
                    workflow,
                    actor,
                    &workspace,
                    restoring,
                    if write == WorkflowWrite::Canvas || changes_parameters {
                        SnapshotCredentialPolicy::RetainDraftBindings
                    } else {
                        SnapshotCredentialPolicy::Require
                    },
                    session,
                )
                .await?;
            credential_ids = ids;
        }
        if creating {
            if let Some(folder) = workflow.folder_id {
                let exists = self.database.collection::<WorkflowFolder>("workflow_folders")
                    .find_one(doc! {"workspace_id": Self::value(&workflow.workspace_id)?, "id": Self::value(&folder)?})
                    .session(&mut *session).await.map_err(storage)?.is_some();
                if !exists {
                    return Err(WorkflowRepositoryError::FolderNotFound);
                }
            }
            if self
                .collection
                .find_one(doc! {"id": Self::value(&workflow.id)?})
                .session(&mut *session)
                .await
                .map_err(storage)?
                .is_some()
            {
                return Err(WorkflowRepositoryError::Conflict);
            }
            let mut document = bson::serialize_to_document(&WorkflowDocument::from(workflow))
                .map_err(|_| WorkflowRepositoryError::Storage)?;
            document.insert("credential_ids", credential_ids.clone());
            document.insert(
                "_audit_outbox",
                vec![audit_outbox::entry(event).map_err(storage)?],
            );
            self.collection
                .clone_with_type::<Document>()
                .insert_one(document)
                .session(&mut *session)
                .await
                .map_err(storage)?;
            return Ok(workflow.clone());
        }
        let mut filter = doc! { "id": Self::value(&workflow.id)?, "workspace_id": Self::value(&workflow.workspace_id)?, "deleted": false,
        "revision": workflow.revision };
        if updates_canvas || moves_nodes || write == WorkflowWrite::Inputs {
            filter.insert("status", "draft");
        }
        if workflow.deleted {
            filter.insert("active_execution_count", doc! {"$not": {"$gt": 0_i64}});
            filter.insert("active_task_count", doc! {"$not": {"$gt": 0_i64}});
        }
        let revision = workflow.revision.checked_add(1).ok_or(WorkflowRepositoryError::Conflict)?;
        let mut fields = doc! {
            "updated_at": bson::DateTime::now(),
            "revision": revision,
        };
        if write == WorkflowWrite::Delete {
            fields.insert("deleted", workflow.deleted);
        } else {
            fields.insert("name", &workflow.name);
            fields.insert("description", Self::value(&workflow.description)?);
            fields.insert("logo_style", Self::value(&workflow.logo_style)?);
        }
        if updates_canvas {
            fields.insert("credential_ids", credential_ids);
        }
        if updates_canvas && !changes_parameters {
            fields.insert("nodes", Self::value(&workflow.nodes)?);
            fields.insert("edges", Self::value(&workflow.edges)?);
        }
        if moves_nodes {
            fields.insert("nodes", Self::value(&workflow.nodes)?);
        }
        if moves_nodes || write == WorkflowWrite::Canvas || changes_parameters {
            use crate::modules::audit::application::audit::{CanvasNodePosition, CanvasUpdate};
            fields.insert("canvas_update_revision", revision);
            fields.insert("canvas_update", Self::value(&CanvasUpdate {
                workflow_id: workflow.id,
                revision,
                positions: moves_nodes.then(|| workflow.nodes.iter().map(|node| CanvasNodePosition {
                    id: node.id,
                    position: node.position.clone(),
                }).collect()),
            })?);
        }
        if restoring {
            fields.insert("variables", Self::value(&workflow.variables)?);
        }
        if restoring || write == WorkflowWrite::Inputs {
            fields.insert("inputs", Self::value(&workflow.inputs)?);
        }
        let mut unset = Document::new();
        if let WorkflowWrite::CanvasParameters(paths) = &write {
            for (index, key) in paths {
                let prefix = format!("nodes.{index}");
                let node = workflow.nodes.get(*index).ok_or(WorkflowRepositoryError::NodeNotFound)?;
                let setting = format!("{prefix}.setting.{key}");
                let binding = format!("{prefix}.bindings.{key}");
                if let Some(value) = node.setting.get(key) {
                    fields.insert(setting, Self::value(value)?);
                } else {
                    unset.insert(setting, "");
                }
                if let Some(value) = node.bindings.get(key) {
                    fields.insert(binding, Self::value(value)?);
                } else {
                    unset.insert(binding, "");
                }
            }
        }
        let mut update = doc! {"$set": fields};
        if !unset.is_empty() {
            update.insert("$unset", unset);
        }
        let update = audit_outbox::append(update, event, false).map_err(storage)?;
        self.collection
            .find_one_and_update(audit_outbox::bounded(filter), update)
            .return_document(ReturnDocument::After)
            .session(&mut *session)
            .await
            .map(|record| record.map(WorkflowDocument::into_domain))
            .map_err(storage)?
            .ok_or(WorkflowRepositoryError::Conflict)
    }
}

#[async_trait]
impl WorkflowRepository for MongoWorkflowRepository {
    async fn list_folders(
        &self,
        workspace: WorkspaceId,
        after: Option<WorkflowFolderId>,
        limit: u32,
    ) -> Result<Vec<WorkflowFolder>, WorkflowRepositoryError> {
        let mut filter = doc! {"workspace_id": Self::value(&workspace)?};
        if let Some(after) = after {
            filter.insert("id", doc! {"$gt": Self::value(&after)?});
        }
        let mut cursor = self
            .database
            .collection::<WorkflowFolder>("workflow_folders")
            .find(filter)
            .sort(doc! {"id": 1})
            .limit(i64::from(limit))
            .await
            .map_err(storage)?;
        let mut folders = Vec::new();
        while cursor.advance().await.map_err(storage)? {
            folders.push(cursor.deserialize_current().map_err(storage)?);
        }
        Ok(folders)
    }

    async fn create_folder(
        &self,
        folder: &WorkflowFolder,
        actor: UserId,
        event: AuditEvent,
    ) -> Result<(), WorkflowRepositoryError> {
        let tx = WorkspaceTransaction::new(self.database.clone());
        let mut session = tx.begin().await?;
        tx.workspace(
            folder.workspace_id,
            actor,
            WorkspacePermission::CreateWorkflows,
            &mut session,
        )
        .await?;
        let collection = self.database.collection::<Document>("workflow_folders");
        let name_key = folder.name.to_lowercase();
        if collection
            .find_one(
                doc! {"workspace_id": Self::value(&folder.workspace_id)?, "name_key": &name_key},
            )
            .session(&mut session)
            .await
            .map_err(storage)?
            .is_some()
        {
            return Err(WorkflowRepositoryError::FolderNameTaken);
        }
        let mut document =
            bson::serialize_to_document(folder).map_err(|_| WorkflowRepositoryError::Storage)?;
        document.insert("name_key", name_key);
        document.insert(
            "_audit_outbox",
            vec![audit_outbox::entry(&event).map_err(storage)?],
        );
        collection
            .insert_one(document)
            .session(&mut session)
            .await
            .map_err(storage)?;
        WorkspaceTransaction::commit(&mut session).await?;
        Ok(())
    }

    async fn rename_folder(
        &self,
        folder: &WorkflowFolder,
        actor: UserId,
        event: AuditEvent,
    ) -> Result<(), WorkflowRepositoryError> {
        let tx = WorkspaceTransaction::new(self.database.clone());
        let mut session = tx.begin().await?;
        tx.workspace(
            folder.workspace_id,
            actor,
            WorkspacePermission::UpdateWorkflows,
            &mut session,
        )
        .await?;
        let collection = self.database.collection::<Document>("workflow_folders");
        let workspace = Self::value(&folder.workspace_id)?;
        let id = Self::value(&folder.id)?;
        let name_key = folder.name.to_lowercase();
        if collection
            .find_one(doc! {"workspace_id": &workspace, "id": {"$ne": &id}, "name_key": &name_key})
            .session(&mut session)
            .await
            .map_err(storage)?
            .is_some()
        {
            return Err(WorkflowRepositoryError::FolderNameTaken);
        }
        let filter = doc! {"workspace_id": workspace, "id": id};
        let update = audit_outbox::append(
            doc! {"$set": {"name": &folder.name, "name_key": name_key}},
            &event,
            false,
        )
        .map_err(storage)?;
        let result = collection
            .update_one(audit_outbox::bounded(filter.clone()), update)
            .session(&mut session)
            .await
            .map_err(storage)?;
        if result.matched_count == 0 {
            return Err(
                if collection
                    .find_one(filter)
                    .session(&mut session)
                    .await
                    .map_err(storage)?
                    .is_some()
                {
                    WorkflowRepositoryError::Conflict
                } else {
                    WorkflowRepositoryError::FolderNotFound
                },
            );
        }
        WorkspaceTransaction::commit(&mut session).await?;
        Ok(())
    }

    async fn delete_folder(
        &self,
        workspace: WorkspaceId,
        folder: WorkflowFolderId,
        actor: UserId,
        mut event: AuditEvent,
    ) -> Result<(), WorkflowRepositoryError> {
        let tx = WorkspaceTransaction::new(self.database.clone());
        let mut session = tx.begin().await?;
        tx.workspace(
            workspace,
            actor,
            WorkspacePermission::UpdateWorkflows,
            &mut session,
        )
        .await?;
        let workspace = Self::value(&workspace)?;
        let folder = Self::value(&folder)?;
        let deleted = self
            .database
            .collection::<Document>("workflow_folders")
            .find_one_and_delete(doc! {"workspace_id": &workspace, "id": &folder})
            .session(&mut session)
            .await
            .map_err(storage)?
            .ok_or(WorkflowRepositoryError::FolderNotFound)?;
        self.collection
            .update_many(
                doc! {"workspace_id": workspace, "folder_id": folder},
                doc! {"$set": {"folder_id": Bson::Null}},
            )
            .session(&mut session)
            .await
            .map_err(storage)?;

        let mut pending = deleted
            .get_array("_audit_outbox")
            .cloned()
            .unwrap_or_default();
        event.metadata.resource_name = deleted.get_str("name").ok().map(str::to_owned);
        pending.push(Bson::Document(
            audit_outbox::entry(&event).map_err(storage)?,
        ));
        self.database
            .collection::<Document>("audit_outbox")
            .insert_one(doc! {"id": &event.id, "_audit_outbox": pending})
            .session(&mut session)
            .await
            .map_err(storage)?;
        WorkspaceTransaction::commit(&mut session).await?;
        Ok(())
    }

    async fn move_to_folder(
        &self,
        workflow: &Workflow,
        folder: Option<WorkflowFolderId>,
        actor: UserId,
        event: AuditEvent,
    ) -> Result<Workflow, WorkflowRepositoryError> {
        let tx = WorkspaceTransaction::new(self.database.clone());
        let mut session = tx.begin().await?;
        tx.workspace(
            workflow.workspace_id,
            actor,
            WorkspacePermission::UpdateWorkflows,
            &mut session,
        )
        .await?;
        if let Some(folder) = folder {
            let exists = self.database.collection::<WorkflowFolder>("workflow_folders")
                .find_one(doc! {"workspace_id": Self::value(&workflow.workspace_id)?, "id": Self::value(&folder)?})
                .session(&mut session).await.map_err(storage)?.is_some();
            if !exists {
                return Err(WorkflowRepositoryError::FolderNotFound);
            }
        }
        let filter = doc! {"workspace_id": Self::value(&workflow.workspace_id)?, "id": Self::value(&workflow.id)?, "deleted": false};
        let current = self
            .collection
            .find_one(filter.clone())
            .session(&mut session)
            .await
            .map_err(storage)?
            .ok_or(WorkflowRepositoryError::NotFound)?;
        let updated = if current.folder_id == folder {
            current
        } else {
            let update = audit_outbox::append(
                doc! {"$set": {"folder_id": Self::value(&folder)?}},
                &event,
                false,
            )
            .map_err(storage)?;
            self.collection
                .find_one_and_update(audit_outbox::bounded(filter), update)
                .return_document(ReturnDocument::After)
                .session(&mut session)
                .await
                .map_err(storage)?
                .ok_or(WorkflowRepositoryError::Conflict)?
        };
        WorkspaceTransaction::commit(&mut session).await?;
        Ok(updated.into_domain())
    }

    async fn publish(
        &self,
        workflow: WorkflowId,
        actor: UserId,
        revision: i64,
        note: Option<String>,
        event: AuditEvent,
    ) -> Result<crate::modules::workflow::domain::version::WorkflowVersion, WorkflowRepositoryError>
    {
        self.publish_version(workflow, actor, revision, note, event)
            .await
    }
    async fn versions(
        &self,
        workflow: WorkflowId,
        before: Option<u32>,
        limit: u32,
    ) -> Result<
        Vec<crate::modules::workflow::domain::version::WorkflowVersionSummary>,
        WorkflowRepositoryError,
    > {
        self.list_versions(workflow, before, limit).await
    }
    async fn version(
        &self,
        workflow: WorkflowId,
        version: u32,
    ) -> Result<
        Option<crate::modules::workflow::domain::version::WorkflowVersion>,
        WorkflowRepositoryError,
    > {
        self.database
            .collection::<WorkflowVersionDocument>("workflow_versions")
            .find_one(doc! {"workflow_id": workflow.to_string(), "version": i64::from(version)})
            .await
            .map(|record| record.map(Into::into))
            .map_err(storage)
    }

    async fn create(
        &self,
        workflow: &Workflow,
        actor: UserId,
        event: AuditEvent,
    ) -> Result<Workflow, WorkflowRepositoryError> {
        self.write(
            workflow,
            actor,
            WorkspacePermission::CreateWorkflows,
            event,
            WorkflowWrite::Create,
        )
        .await
    }

    async fn find_by_id(
        &self,
        id: WorkflowId,
    ) -> Result<Option<Workflow>, WorkflowRepositoryError> {
        self.collection
            .find_one(doc! { "id": Self::value(&id)?, "deleted": false })
            .await
            .map(|record| record.map(WorkflowDocument::into_domain))
            .map_err(storage)
    }

    async fn list(
        &self,
        workspace: WorkspaceId,
        after: Option<WorkflowId>,
        limit: u32,
        options: crate::modules::workflow::application::workflow_repository::WorkflowListFilter,
    ) -> Result<(Vec<(Workflow, WorkflowTriggerStatus)>, Option<u64>), WorkflowRepositoryError> {
        let mut filter = doc! { "workspace_id": Self::value(&workspace)?, "deleted": false };
        if let Some(after) = after {
            filter.insert("id", doc! { "$gt": Self::value(&after)? });
        }
        if let Some(folder) = options.folder_id {
            filter.insert("folder_id", folder.to_string());
        }
        if let Some(search) = options.search.filter(|value| !value.is_empty()) {
            let literal = search.chars().fold(String::new(), |mut escaped, character| {
                if r"\.^$|?*+()[]{}".contains(character) {
                    escaped.push('\\');
                }
                escaped.push(character);
                escaped
            });
            filter.insert("$expr", doc! {"$regexMatch": {
                "input": {"$concat": ["$name", " ", {"$ifNull": ["$description", ""]}]},
                "regex": {"$literal": literal}, "options": "i"
            }});
        }
        let total = match options.page {
            Some(_) => Some(self.collection.count_documents(filter.clone()).await.map_err(storage)?),
            None => None,
        };
        let mut pipeline = vec![doc! {"$match": filter}, doc! {"$sort": {"id": 1}}];
        if let Some(page) = options.page.filter(|page| *page > 1) {
            pipeline.push(doc! {"$skip": i64::from(page - 1) * i64::from(limit)});
        }
        pipeline.extend([
            doc! {"$limit": i64::from(limit)},
            // The list response uses workflow metadata only.
            doc! {"$set": {"nodes": [], "edges": [], "variables": {"$literal": {}}, "inputs": "$$REMOVE"}},
            doc! {"$lookup": {
                "from": "workflow_versions", "localField": "id", "foreignField": "workflow_id",
                "let": {"published": "$published_version"},
                "pipeline": [
                    {"$match": {"workspace_id": workspace.to_string(), "$expr": {"$eq": ["$version", "$$published"]}}},
                    {"$project": {"_id": 0, "kinds": {"$ifNull": ["$node_definitions.execution.trigger", []]}}}
                ], "as": "_runtime_version"
            }},
            doc! {"$lookup": {
                "from": "workflow_triggers", "localField": "id", "foreignField": "_id",
                "pipeline": [{"$project": {"_id": 0, "enabled": 1}}], "as": "_runtime_activation"
            }},
        ]);
        let mut cursor = self.collection.aggregate(pipeline).await.map_err(storage)?;
        let mut items = Vec::new();
        while cursor.advance().await.map_err(storage)? {
            let document = cursor.deserialize_current().map_err(storage)?;
            let first = |field| document.get_array(field).ok()?.first()?.as_document();
            let kinds =
                first("_runtime_version").and_then(|version| version.get_array("kinds").ok());
            let enabled = first("_runtime_activation")
                .and_then(|activation| activation.get_bool("enabled").ok())
                .unwrap_or(false);
            let published = document
                .get("published_version")
                .is_some_and(|value| *value != Bson::Null);
            let status = workflow_trigger_status(published, kinds.map(Vec::as_slice), enabled);
            let workflow: WorkflowDocument = bson::deserialize_from_document(document)
                .map_err(|_| WorkflowRepositoryError::Storage)?;
            items.push((workflow.into(), status));
        }
        Ok((items, total))
    }

    async fn overview(
        &self,
        workspace: WorkspaceId,
        include_recent: bool,
    ) -> Result<crate::modules::workflow::application::workflow_repository::WorkflowOverview, WorkflowRepositoryError> {
        use crate::modules::workflow::application::workflow_repository::{RecentWorkflow, WorkflowOverview};
        #[derive(serde::Deserialize)]
        struct FolderTotals {
            #[serde(rename = "_id")]
            folder: Option<String>,
            total: u64,
            published: u64,
        }
        let filter = doc! {"workspace_id": workspace.to_string(), "deleted": false};
        let counts = async {
            self.collection.aggregate([
                doc! {"$match": filter.clone()},
                doc! {"$group": {"_id": "$folder_id", "total": {"$sum": 1_i64},
                    "published": {"$sum": {"$cond": [
                        {"$ne": [{"$ifNull": ["$published_version", null]}, null]}, 1_i64, 0_i64
                    ]}}}},
            ]).await?.with_type::<FolderTotals>().try_collect::<Vec<_>>().await
        };
        let recent = async {
            if !include_recent { return Ok(Vec::new()); }
            self.collection.clone_with_type::<RecentWorkflow>().find(filter.clone())
                .sort(doc! {"updated_at": -1, "id": 1})
                .projection(doc! {"id": 1, "name": 1, "published_version": 1})
                .limit(5).await?.try_collect::<Vec<_>>().await
        };
        let (counts, recent) = tokio::try_join!(counts, recent).map_err(storage)?;
        Ok(WorkflowOverview {
            total: counts.iter().map(|row| row.total).sum(),
            published: counts.iter().map(|row| row.published).sum(),
            folder_counts: counts.into_iter().filter_map(|row| row.folder.map(|id| (id, row.total))).collect(),
            recent,
        })
    }

    async fn count_by_workspace(
        &self,
        workspaces: &[WorkspaceId],
    ) -> Result<std::collections::HashMap<WorkspaceId, u64>, WorkflowRepositoryError> {
        use std::collections::HashMap;

        #[derive(serde::Deserialize)]
        struct CountRow {
            #[serde(rename = "_id")]
            workspace_id: WorkspaceId,
            count: u64,
        }

        if workspaces.is_empty() {
            return Ok(HashMap::new());
        }
        let ids = workspaces.iter().map(ToString::to_string).collect::<Vec<_>>();
        let rows = self.collection.aggregate([
            doc! {"$match": {"workspace_id": {"$in": ids}, "deleted": false}},
            doc! {"$group": {"_id": "$workspace_id", "count": {"$sum": 1_i64}}},
        ]).await.map_err(storage)?
            .with_type::<CountRow>()
            .try_collect::<Vec<_>>()
            .await.map_err(storage)?;
        Ok(rows.into_iter().map(|row| (row.workspace_id, row.count)).collect())
    }

    async fn canvas_presence_scope(
        &self,
        workflow: WorkflowId,
        node: Option<NodeId>,
    ) -> Result<Option<crate::modules::workflow::application::workflow_repository::CanvasPresenceScope>, WorkflowRepositoryError> {
        let selection = node.map_or_else(
            || doc! {"$literal": null},
            |node| doc! {"$arrayElemAt": [{"$map": {
                "input": {"$filter": {"input": {"$ifNull": ["$nodes", []]}, "cond": {"$eq": ["$$this.id", node.to_string()]}}},
                "in": {"node_type": "$$this.node_type", "node_type_version": "$$this.node_type_version"}
            }}, 0]},
        );
        self.collection.clone_with_type()
            .find_one(doc! {"id": workflow.to_string(), "deleted": false})
            .projection(doc! {"_id": 0, "workspace_id": 1, "status": 1, "revision": 1, "node": selection})
            .await
            .map_err(storage)
    }

    async fn update_canvas_presence(
        &self,
        workflow: WorkflowId,
        actor: UserId,
        node_id: Option<NodeId>,
    ) -> Result<Vec<CanvasPresence>, WorkflowRepositoryError> {
        let now = chrono::Utc::now();
        let collection = self
            .database
            .collection::<CanvasPresence>("workflow_canvas_presence");
        collection
            .update_one(
                doc! {"_id": format!("{workflow}:{actor}")},
                doc! {"$set": {
                    "workflow_id": workflow.to_string(),
                    "actor": actor.to_string(),
                    "node_id": node_id.map(|id| id.to_string()),
                    "expires_at": bson::DateTime::from_chrono(now + chrono::Duration::seconds(24)),
                }},
            )
            .upsert(true)
            .await
            .map_err(storage)?;
        collection
            .find(doc! {
                "workflow_id": workflow.to_string(),
                "expires_at": {"$gt": bson::DateTime::from_chrono(now)},
            })
            .sort(doc! {"expires_at": -1})
            .limit(100)
            .await
            .map_err(storage)?
            .try_collect()
            .await
            .map_err(storage)
    }

    async fn save(
        &self,
        workflow: &Workflow,
        actor: UserId,
        permission: WorkspacePermission,
        write: WorkflowWrite,
        event: AuditEvent,
    ) -> Result<Workflow, WorkflowRepositoryError> {
        self.write(workflow, actor, permission, event, write).await
    }
}
