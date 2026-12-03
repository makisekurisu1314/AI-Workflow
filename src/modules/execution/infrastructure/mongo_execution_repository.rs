use crate::modules::credential::infrastructure::bson_models::CredentialDocument;
use crate::modules::execution::infrastructure::bson_models::ExecutionDocument;
use crate::modules::execution::infrastructure::bson_models::ExecutionSummaryDocument;
use crate::modules::task::infrastructure::bson_models::TaskDocument;
use crate::modules::workflow::application::snapshot_validator::WorkflowSnapshotValidator;
use crate::modules::workflow::infrastructure::bson_models::WorkflowDocument;
use crate::modules::workflow::infrastructure::bson_models::WorkflowVersionDocument;
use crate::modules::workspace::infrastructure::bson_models::WorkspaceDocument;
use crate::{
    modules::audit::infrastructure::audit_outbox,
    platform::workspace_transaction::WorkspaceTransaction,
};
use crate::{
    modules::{
        audit::domain::{ActorKind, AuditEvent, AuditOutcome, action},
        execution::{
            application::execution_repository::{
                ExecutionClaim, ExecutionError as Error, ExecutionJob, ExecutionRepository,
                NodeResult,
            },
            domain::{
                execution::{
                    Execution, ExecutionMode, ExecutionSource, ExecutionStatus,
                    MAX_ACTIVE_EXECUTIONS, NODE_LEASE_SECONDS, NodeStatus,
                },
                execution_summary::ExecutionSummary,
            },
        },
        node_catalog::domain::node_type::ExecutionDefinition,
        task::domain::TaskStatus,
        workflow::domain::{Workflow, version::WorkflowVersion},
        workspace::domain::{Workspace, WorkspacePermission as Permission},
    },
    shared::types::id::{ExecutionId, TaskId, UserId, WorkflowId, WorkspaceId},
};
use futures_util::TryStreamExt;
use mongodb::{
    ClientSession, Database, IndexModel,
    bson::{self, Document, doc},
    options::IndexOptions,
};
use serde_json::{Map, Value};
use std::sync::Arc;

pub struct MongoExecutionRepository {
    snapshot_validator: Arc<dyn WorkflowSnapshotValidator<Transaction = ClientSession>>,
    pub(super) poll_interval_ms: u64,
    pub(super) max_parallel_nodes: usize,
    pub(super) database: Database,
    pub(super) transaction: WorkspaceTransaction,
    pub(super) prediction: crate::app::config::PredictionConfig,
}

pub(super) fn storage(error: mongodb::error::Error) -> Error {
    if error.contains_label("TransientTransactionError")
        || matches!(*error.kind, mongodb::error::ErrorKind::Command(ref value) if value.code == 11000)
        || matches!(*error.kind, mongodb::error::ErrorKind::Write(ref value) if matches!(value, mongodb::error::WriteFailure::WriteError(error) if error.code == 11000))
    {
        Error::Conflict
    } else {
        Error::Storage
    }
}

impl MongoExecutionRepository {
    pub(super) async fn draft_snapshot(
        &self,
        parent: &Workflow,
        actor: UserId,
        revision: i64,
        workspace: &Workspace,
        session: &mut ClientSession,
    ) -> Result<WorkflowVersion, Error> {
        use crate::modules::workflow::{
            application::workflow_repository::WorkflowRepositoryError as ValidationError,
            domain::{WorkflowStatus, version::WorkflowVersionSummary},
        };
        if parent.revision != revision {
            return Err(Error::Conflict);
        }
        if parent.status != WorkflowStatus::Draft {
            return Err(Error::Validation(ValidationError::NotDraft));
        }
        if !workspace.can(actor, Permission::ReadWorkflows) {
            return Err(Error::Forbidden);
        }
        let validated = self
            .snapshot_validator
            .validate(parent, actor, workspace, session)
            .await
            .map_err(|error| match error {
                ValidationError::Forbidden => Error::Forbidden,
                ValidationError::Storage => Error::Storage,
                ValidationError::Conflict => Error::Conflict,
                error => Error::Validation(error),
            })?;
        let snapshot = WorkflowVersion {
            summary: WorkflowVersionSummary {
                workflow_id: parent.id,
                workspace_id: parent.workspace_id,
                version: 0,
                source_revision: revision,
                published_revision: revision,
                published_by: actor,
                published_at: bson::DateTime::now().to_chrono(),
                version_note: None,
                name: parent.name.clone(),
                description: parent.description.clone(),
            },
            nodes: parent.nodes.clone(),
            edges: parent.edges.clone(),
            variables: parent.variables.clone(),
            inputs: parent.inputs.clone(),

            node_definitions: validated.node_definitions,
            credential_ids: validated.credential_ids,
        };
        let size = bson::serialize_to_document(&WorkflowVersionDocument::from(&snapshot))
            .map_err(|_| Error::Storage)?
            .to_vec()
            .map_err(|_| Error::Storage)?
            .len();
        if size > 8 * 1024 * 1024 {
            return Err(Error::InvalidInput);
        }
        let changed = self
            .database
            .collection::<Document>("workflows")
            .update_one(
                doc! {"id":parent.id.to_string(),"deleted":false,"revision":revision},
                doc! {"$inc":{"execution_write_version":1_i64}},
            )
            .session(&mut *session)
            .await
            .map_err(storage)?;
        if changed.matched_count != 1 {
            return Err(Error::Conflict);
        }
        Ok(snapshot)
    }

    pub fn from_database(
        database: Database,
        prediction: crate::app::config::PredictionConfig,
        poll_interval_ms: u64,
        max_parallel_nodes: usize,
        snapshot_validator: Arc<dyn WorkflowSnapshotValidator<Transaction = ClientSession>>,
    ) -> Self {
        Self {
            snapshot_validator,
            poll_interval_ms,
            max_parallel_nodes,
            prediction,
            transaction: WorkspaceTransaction::new(database.clone()),
            database,
        }
    }

    pub async fn ensure_indexes(&self) -> mongodb::error::Result<()> {
        for (keys, unique) in [
            (doc! {"id": 1}, true),
            (
                doc! {"workflow_id": 1, "started_by": 1, "request_key": 1},
                true,
            ),
            (doc! {"status": 1, "lease_until": 1, "id": 1}, false),
            (doc! {"status": 1, "updated_at": 1, "id": 1}, false),
            (doc! {"workflow_id": 1, "id": -1}, false),
            (doc! {"task_id": 1, "id": -1}, false),
            (
                doc! {"workspace_id":1,"workflow_id":1,"mode":1,"created_at":-1,"id":-1},
                false,
            ),
            (
                doc! {"workspace_id":1,"workflow_id":1,"mode":1,"version":1,"task_id":1,"started_by":1,"created_at":-1,"id":-1},
                false,
            ),
            (
                doc! {"workspace_id":1,"workflow_id":1,"mode":1,"version":1,"task_id":1,"created_at":-1,"id":-1},
                false,
            ),
        ] {
            self.database
                .collection::<ExecutionDocument>("executions")
                .create_index(
                    IndexModel::builder()
                        .keys(keys)
                        .options(IndexOptions::builder().unique(unique).build())
                        .build(),
                )
                .await?;
        }
        self.database
            .collection::<Document>("execution_snapshots")
            .create_index(
                IndexModel::builder()
                    .keys(doc! {"execution_id":1})
                    .options(IndexOptions::builder().unique(true).build())
                    .build(),
            )
            .await?;
        self.database
            .collection::<Document>("execution_snapshots")
            .create_index(
                IndexModel::builder()
                    .keys(doc! {"workspace_id":1,"workflow_id":1,"source_revision":1})
                    .build(),
            )
            .await?;
        Ok(())
    }

    async fn authorize_execution(
        &self,
        execution: &Execution,
        session: &mut ClientSession,
    ) -> Result<Workspace, Error> {
        let permission = if execution.task_id.is_some() {
            Permission::WorkTasks
        } else if execution.mode == ExecutionMode::Draft {
            Permission::UpdateWorkflows
        } else {
            Permission::ExecuteWorkflows
        };
        let workspace = self
            .transaction
            .workspace(
                execution.workspace_id,
                execution.started_by,
                permission,
                session,
            )
            .await?;
        if execution.mode == ExecutionMode::Draft
            && !workspace.can(execution.started_by, Permission::ReadWorkflows)
        {
            return Err(Error::Forbidden);
        }
        if let Some(id) = execution.task_id {
            let task = self
                .database
                .collection::<TaskDocument>("tasks")
                .find_one(doc! {"id": id.to_string()})
                .session(&mut *session)
                .await
                .map(|record| record.map(TaskDocument::into_domain))
                .map_err(storage)?
                .ok_or(Error::NotFound)?;
            if task.assigned_to != execution.started_by
                || task.current_execution_id != Some(execution.id)
                || task.status != TaskStatus::InProgress
            {
                return Err(Error::Forbidden);
            }
        }
        Ok(workspace)
    }

    async fn accept_webhook_delivery(
        &self,
        source: ExecutionSource,
        execution: &Execution,
        reason: &str,
        session: &mut ClientSession,
    ) -> Result<(), Error> {
        if let ExecutionSource::Triggered {
            delivery_id: Some(id),
            ..
        } = source
        {
            let changed = self.database.collection::<Document>("webhook_deliveries").update_one(doc! {"id":id.to_string(),"workflow_id":execution.workflow_id.to_string(),"node_id":execution.entry_node_id.map(|id| id.to_string()),"status":"processing"}, doc! {"$set":{"status":"accepted","reason":reason,"execution_id":execution.id.to_string(),"finished_at":bson::DateTime::now()}}).session(session).await.map_err(storage)?;
            if changed.matched_count != 1 {
                return Err(Error::Conflict);
            }
        }
        Ok(())
    }

    async fn snapshot(
        &self,
        execution: &Execution,
        session: &mut ClientSession,
    ) -> Result<(WorkflowVersion, bool), Error> {
        let record = self.database.collection::<Document>("execution_snapshots")
            .find_one(doc! {"execution_id":execution.id.to_string(),"workflow_id":execution.workflow_id.to_string(),"workspace_id":execution.workspace_id.to_string()})
            .session(session).await.map_err(storage)?.ok_or(Error::NotFound)?;
        let delegated = record
            .get_bool("delegated_draft_credentials")
            .unwrap_or(false)
            || record.get_bool("delegated_draft_ai").unwrap_or(false)
            || record
                .get_bool("restricted_draft_delivery")
                .unwrap_or(false);
        let snapshot = bson::deserialize_from_document::<WorkflowVersionDocument>(record)
            .map_err(|_| Error::Storage)?
            .into_domain();
        Ok((snapshot, delegated))
    }

    async fn load(&self, id: ExecutionId, session: &mut ClientSession) -> Result<Execution, Error> {
        self.database
            .collection::<ExecutionDocument>("executions")
            .find_one(doc! {"id": id.to_string()})
            .session(session)
            .await
            .map(|record| record.map(ExecutionDocument::into_domain))
            .map_err(storage)?
            .ok_or(Error::NotFound)
    }

    async fn count(
        &self,
        execution: &Execution,
        delta: i64,
        session: &mut ClientSession,
    ) -> Result<(), Error> {
        let mut targets = vec![
            ("workspaces", execution.workspace_id.to_string()),
            ("workflows", execution.workflow_id.to_string()),
        ];
        if let Some(task) = execution.task_id {
            targets.push(("tasks", task.to_string()));
        }
        for (collection, id) in targets {
            let changed = self
                .database
                .collection::<Document>(collection)
                .update_one(
                    doc! {"id": id},
                    doc! {"$inc": {"active_execution_count": delta}},
                )
                .session(&mut *session)
                .await
                .map_err(storage)?;
            if changed.matched_count != 1 {
                return Err(Error::Conflict);
            }
        }
        Ok(())
    }

    fn event(execution: &Execution, name: &str) -> AuditEvent {
        let mut event = AuditEvent::new(
            name,
            if execution.status == ExecutionStatus::Failed {
                AuditOutcome::Failure
            } else {
                AuditOutcome::Success
            },
        )
        .target("execution", execution.id);
        event.actor.kind = ActorKind::System;
        event.workspace_id = Some(execution.workspace_id.to_string());
        event.metadata.workflow_id = Some(execution.workflow_id.to_string());
        event.metadata.task_id = execution.task_id.map(|id| id.to_string());
        event.metadata.workflow_version = execution.version;
        event.metadata.source_revision = Some(execution.source_revision);
        event.reason_code = execution.error_code.clone();
        event
    }

    async fn save(
        &self,
        previous: &Execution,
        current: &mut Execution,
        event: Option<AuditEvent>,
        session: &mut ClientSession,
    ) -> Result<(), Error> {
        current.revision = previous.revision.checked_add(1).ok_or(Error::Conflict)?;
        current.updated_at = bson::DateTime::now().to_chrono();
        let document = bson::serialize_to_document(&ExecutionDocument::from(&*current))
            .map_err(|_| Error::Storage)?;
        if document.to_vec().map_err(|_| Error::Storage)?.len() > 8 * 1024 * 1024 {
            return Err(Error::InvalidInput);
        }
        let mut update = doc! {"$set": document};
        if let Some(mut event) = event {
            event.workspace_id = Some(current.workspace_id.to_string());
            event.metadata.workflow_id = Some(current.workflow_id.to_string());
            event.metadata.task_id = current.task_id.map(|id| id.to_string());
            event.metadata.workflow_version = current.version;
            event.metadata.source_revision = Some(current.source_revision);
            if current.status.terminal() && !previous.status.terminal() {
                crate::modules::execution::infrastructure::execution_notifications::emit(
                    &self.database,
                    session,
                    current,
                    &event,
                )
                .await
                .map_err(storage)?;
            }
            update = audit_outbox::append(update, &event, false).map_err(storage)?;
        }
        let changed = self
            .database
            .collection::<ExecutionDocument>("executions")
            .update_one(
                audit_outbox::bounded(
                    doc! {"id": current.id.to_string(), "revision": previous.revision},
                ),
                update,
            )
            .session(&mut *session)
            .await
            .map_err(storage)?;
        if changed.matched_count != 1 {
            return Err(Error::Conflict);
        }
        if previous.nodes.iter().zip(&current.nodes).any(|(old, new)| {
            matches!(old.status, NodeStatus::WaitingForApproval | NodeStatus::WaitingForInput)
                && matches!(new.status, NodeStatus::Cancelled | NodeStatus::Failed)
        }) {
            use crate::modules::task::{application::task_repository::TaskError, infrastructure::mongo_task_repository::MongoTaskRepository};
            MongoTaskRepository::from_database(self.database.clone())
                .cancel_execution_task_waits(current.id, session).await.map_err(|error| match error {
                    TaskError::Conflict => Error::Conflict,
                    _ => Error::Storage,
                })?;
        }
        if current.status.terminal() && !previous.status.terminal() {
            self.count(current, -1, session).await?;
        }
        Ok(())
    }
}

#[async_trait::async_trait]
impl ExecutionRepository for MongoExecutionRepository {
    async fn estimate_published(
        &self,
        workflow: WorkflowId,
        actor: UserId,
        version: u32,
        task: Option<(TaskId, i64)>,
        entry_node_id: Option<crate::shared::types::id::NodeId>,
        input: Map<String, Value>,
    ) -> Result<crate::modules::execution::domain::prediction::WorkflowEstimate, Error> {
        self.preview_published(workflow, actor, version, task, entry_node_id, input)
            .await
    }
    async fn adjust_canvas_queue(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        request: &crate::modules::execution::domain::canvas_estimate::CanvasEstimateRequest,
        estimate: &mut crate::modules::execution::domain::canvas_estimate::CanvasEstimate,
    ) -> Result<(), Error> {
        self.adjust_new_canvas_queue(workspace, actor, request, estimate)
            .await
    }
    async fn canvas_history(
        &self,
        workspace: crate::shared::types::id::WorkspaceId,
        actor: UserId,
        request: &crate::modules::execution::domain::canvas_estimate::CanvasEstimateRequest,
        types: &[crate::modules::node_catalog::domain::node_type::NodeType],
    ) -> Result<crate::modules::execution::domain::prediction::WorkflowEstimate, Error> {
        self.predict_canvas(workspace, actor, request, types).await
    }

    async fn estimate(
        &self,
        workflow: WorkflowId,
        actor: UserId,
        revision: i64,
        entry_node_id: Option<crate::shared::types::id::NodeId>,
        input: Map<String, Value>,
    ) -> Result<crate::modules::execution::domain::prediction::WorkflowEstimate, Error> {
        self.estimate_draft(workflow, actor, revision, entry_node_id, input)
            .await
    }

    async fn start(
        &self,
        workflow: WorkflowId,
        actor: UserId,
        source: ExecutionSource,
        task: Option<(TaskId, i64)>,
        request_key: String,
        entry_node_id: Option<crate::shared::types::id::NodeId>,
        input: Map<String, Value>,
        mut event: AuditEvent,
    ) -> Result<Execution, Error> {
        self.ensure_indexes().await.map_err(storage)?;
        let webhook_body_hash = match source {
            ExecutionSource::Triggered { body_hash, .. } => body_hash.map(hex::encode),
            _ => None,
        };
        let trigger_revision = match source {
            ExecutionSource::Triggered { revision, .. } => Some(revision),
            _ => None,
        };
        let preview = matches!(
            &source,
            ExecutionSource::Draft {
                delivery: crate::modules::execution::domain::draft_delivery::DraftDelivery::Preview,
                ..
            }
        );
        let mut session = self.transaction.begin().await?;
        let retry = if let ExecutionSource::Retry { id, revision } = source {
            let original = self.load(id, &mut session).await?;
            if original.mode == ExecutionMode::Draft {
                return Err(Error::DraftDelivery(
                    "Start a new test to review its delivery destinations.",
                ));
            }
            if original.revision != revision
                || !matches!(
                    original.status,
                    ExecutionStatus::Failed | ExecutionStatus::Cancelled
                )
            {
                return Err(Error::Conflict);
            }
            if original.workflow_id != workflow
                || original.input != input
                || original.entry_node_id != entry_node_id
                || original.task_id != task.map(|(id, _)| id)
            {
                return Err(Error::Conflict);
            }
            Some(original)
        } else {
            None
        };
        let retry_of = retry.as_ref().map(|original| original.id);
        let (mode, version, source_revision) = match source {
            ExecutionSource::Retry { .. } => {
                let original = retry.as_ref().ok_or(Error::InvalidInput)?;
                (
                    original.mode,
                    original.version,
                    Some(original.source_revision),
                )
            }

            ExecutionSource::Triggered {
                version, revision, ..
            } if version > 0 && revision > 0 && task.is_none() && entry_node_id.is_some() => {
                (ExecutionMode::Published, Some(version), None)
            }
            ExecutionSource::Published(version) if version > 0 => {
                (ExecutionMode::Published, Some(version), None)
            }
            ExecutionSource::Draft { revision, .. } if revision > 0 && task.is_none() => {
                (ExecutionMode::Draft, None, Some(revision))
            }
            _ => return Err(Error::InvalidInput),
        };
        let parent = self
            .database
            .collection::<WorkflowDocument>("workflows")
            .find_one(doc! {"id": workflow.to_string(), "deleted": false})
            .session(&mut session)
            .await
            .map(|record| record.map(WorkflowDocument::into_domain))
            .map_err(storage)?
            .ok_or(Error::NotFound)?;
        let workspace = self
            .transaction
            .workspace(
                parent.workspace_id,
                actor,
                if task.is_some() {
                    Permission::WorkTasks
                } else if mode == ExecutionMode::Draft {
                    Permission::UpdateWorkflows
                } else {
                    Permission::ExecuteWorkflows
                },
                &mut session,
            )
            .await?;
        if mode == ExecutionMode::Draft && !workspace.can(actor, Permission::ReadWorkflows) {
            return Err(Error::Forbidden);
        }
        let mut assignment = if let Some((id, _)) = task {
            let value = self.database.collection::<TaskDocument>("tasks").find_one(doc! {"id": id.to_string(), "workspace_id": parent.workspace_id.to_string(), "workflow_id": workflow.to_string(), "workflow_version": i64::from(version.ok_or(Error::InvalidInput)?)}).session(&mut session).await.map(|record| record.map(TaskDocument::into_domain)).map_err(storage)?.ok_or(Error::NotFound)?;
            if value.assigned_to != actor || value.source_execution_id.is_some() {
                return Err(Error::Forbidden);
            }
            Some(value)
        } else {
            None
        };
        let executions = self.database.collection::<ExecutionDocument>("executions");
        if let Some(existing) = executions.find_one(doc! {"workflow_id": workflow.to_string(), "started_by": actor.to_string(), "request_key": &request_key}).session(&mut session).await.map(|record| record.map(ExecutionDocument::into_domain)).map_err(storage)? {
            if existing.archived { return Err(Error::Archived); }
            if existing.retry_of != retry_of || existing.webhook_body_hash != webhook_body_hash || existing.trigger_revision != trigger_revision || existing.mode != mode || existing.preview != preview || existing.version != version || source_revision.is_some_and(|revision| existing.source_revision != revision) || existing.input != input || entry_node_id.is_some_and(|id| existing.entry_node_id != Some(id)) || existing.task_id != task.map(|(id, _)| id) { return Err(Error::Conflict); }
            self.accept_webhook_delivery(source, &existing, "duplicate_delivery", &mut session).await?;
            WorkspaceTransaction::commit(&mut session).await?;
            return Ok(existing);
        }
        if let Some(assignment) = &assignment {
            if Some(assignment.revision) != task.map(|(_, revision)| revision)
                || !assignment.status.runnable()
                || assignment.active_execution_count != 0
            {
                return Err(Error::Conflict);
            }
        }
        if retry.as_ref().is_some_and(|original| original.archived) {
            return Err(Error::Archived);
        }
        let snapshot = if let Some(original) = &retry {
            self.snapshot(original, &mut session).await?.0
        } else if let Some(revision) = source_revision {
            self.draft_snapshot(&parent, actor, revision, &workspace, &mut session)
                .await?
        } else {
            self.database.collection::<WorkflowVersionDocument>("workflow_versions").find_one(doc! {"workflow_id":workflow.to_string(),"workspace_id":parent.workspace_id.to_string(),"version":i64::from(version.ok_or(Error::InvalidInput)?)}).session(&mut session).await.map(|record| record.map(WorkflowVersionDocument::into_domain)).map_err(storage)?.ok_or(Error::NotFound)?
        };
        let (mut snapshot, entry_node_id) =
            crate::modules::workflow::domain::entry::select(&snapshot, entry_node_id)
                .map_err(|_| Error::InvalidInput)?;
        if let ExecutionSource::Draft { delivery, .. } = &source {
            delivery
                .apply(&mut snapshot)
                .map_err(Error::DraftDelivery)?;
        }
        crate::modules::workflow::domain::input_contract::validate_input(&snapshot.inputs, &input)
            .map_err(Error::InputContract)?;
        if snapshot.nodes.is_empty()
            || snapshot
                .node_definitions
                .iter()
                .any(|item| item.execution.is_none())
        {
            return Err(Error::Unsupported);
        }
        use crate::modules::execution::domain::draft_delivery::{
            DraftDelivery, delivery_field, is_ai_test_node, verify_delegated_delivery,
        };
        let use_credentials = workspace.can(actor, Permission::UseCredentials);
        let delegated_credentials =
            !preview && !snapshot.credential_ids.is_empty() && !use_credentials;
        let delegated_ai = !preview
            && mode == ExecutionMode::Draft
            && !use_credentials
            && snapshot.node_definitions.iter().any(is_ai_test_node);
        let restricted_delivery = !preview
            && mode == ExecutionMode::Draft
            && !use_credentials
            && snapshot
                .node_definitions
                .iter()
                .any(|definition| delivery_field(definition).is_some());
        if delegated_credentials || delegated_ai || restricted_delivery {
            if !matches!(
                &source,
                ExecutionSource::Draft {
                    delivery: DraftDelivery::Test { .. },
                    ..
                }
            ) {
                if mode == ExecutionMode::Draft {
                    return Err(Error::DraftDelivery(
                        "This test can use existing credentials only with approved test destinations.",
                    ));
                }
                return Err(Error::Forbidden);
            }
            if delegated_credentials || delegated_ai {
                let published_version = parent.published_version.ok_or(Error::DraftDelivery(
                    "Publish the workflow with these connections before using them in a restricted test.",
                ))?;
                let published = self
                    .database
                    .collection::<WorkflowVersionDocument>("workflow_versions")
                    .find_one(doc! {
                        "workflow_id": workflow.to_string(),
                        "workspace_id": parent.workspace_id.to_string(),
                        "version": i64::from(published_version),
                    })
                    .session(&mut session)
                    .await
                    .map_err(storage)?
                    .ok_or(Error::NotFound)?
                    .into_domain();
                verify_delegated_delivery(&snapshot, &published, &workspace.test_delivery_targets)
                    .map_err(Error::DraftDelivery)?;
            } else {
                workspace
                    .test_delivery_targets
                    .verify_snapshot(&snapshot)
                    .map_err(Error::DraftDelivery)?;
            }
        }
        if let ExecutionSource::Triggered {
            activation_revision,
            revision,
            due,
            ..
        } = source
        {
            let node_id = entry_node_id.ok_or(Error::InvalidInput)?;
            let node = snapshot
                .nodes
                .iter()
                .find(|node| node.id == node_id)
                .ok_or(Error::InvalidInput)?;
            let mut node_filter = doc! {"enabled":true,"revision":revision,"run_as":actor.to_string(),"node_id":node_id.to_string(),"kind":if due.is_some() {"schedule"} else {"webhook"}};
            let mut update = doc! {"$inc":{"dispatch_version":1_i64},"$set":{"last_dispatched_at":bson::DateTime::now()}};
            if let Some(due) = due {
                node_filter.insert("next_run_at", bson::DateTime::from_chrono(due));
                if due > chrono::Utc::now() {
                    return Err(Error::InvalidInput);
                }
                let next = crate::modules::trigger::domain::next_schedule(
                    &node.setting,
                    chrono::Utc::now(),
                )
                .map_err(|_| Error::InvalidInput)?;
                update
                    .get_document_mut("$set")
                    .map_err(|_| Error::Storage)?
                    .insert("nodes.$.next_run_at", bson::DateTime::from_chrono(next));
            }
            let changed = self.database.collection::<Document>("workflow_triggers").update_one(
                doc! {"_id":workflow.to_string(),"enabled":true,"revision":activation_revision,"version":version.map(i64::from),"nodes":{"$elemMatch":node_filter}}, update)
                .session(&mut session).await.map_err(storage)?;
            if changed.matched_count != 1 {
                return Err(Error::Conflict);
            }
        }
        let busy = self.database.collection::<Document>("workspaces").find_one(doc! {"id": parent.workspace_id.to_string(), "active_execution_count": {"$gte": MAX_ACTIVE_EXECUTIONS}}).session(&mut session).await.map_err(storage)?.is_some();
        if busy {
            return Err(Error::Capacity);
        }
        let mut execution = Execution::new(
            &snapshot,
            actor,
            request_key,
            input,
            bson::DateTime::now().to_chrono(),
        );
        execution.retry_of = retry_of;
        execution.trigger_revision = trigger_revision;
        execution.webhook_body_hash = webhook_body_hash;
        execution.entry_node_id = entry_node_id;
        execution.mode = mode;
        execution.preview = preview;
        execution.version = version;
        execution.task_id = task.map(|(id, _)| id);
        if let Some(original) = &retry {
            if executions
                .find_one(
                    doc! {"workflow_id": workflow.to_string(), "retry_of": original.id.to_string()},
                )
                .session(&mut session)
                .await
                .map_err(storage)?
                .is_some()
            {
                return Err(Error::AlreadyRetried);
            }
            if !execution.resume_from(original, &snapshot) {
                return Err(Error::DeliveryUncertain);
            }
        }
        let scope = match (mode, execution.task_id) {
            (ExecutionMode::Draft, _) => crate::modules::execution::infrastructure::execution_prediction::PredictionScope::Draft,
            (_, Some(id)) => crate::modules::execution::infrastructure::execution_prediction::PredictionScope::Task(id, actor),
            _ => crate::modules::execution::infrastructure::execution_prediction::PredictionScope::Published,
        };
        if !execution
            .nodes
            .iter()
            .any(|node| node.reused_from.is_some())
        {
            execution.estimate = Some(
                self.predict(
                    &snapshot,
                    &crate::modules::workflow::domain::input_contract::with_defaults(
                        &snapshot.inputs,
                        &execution.input,
                    ),
                    &mut session,
                    scope,
                )
                .await?,
            );
        }
        {
            let mut document =
                bson::serialize_to_document(&WorkflowVersionDocument::from(&snapshot))
                    .map_err(|_| Error::Storage)?;
            document.insert("execution_id", execution.id.to_string());
            if delegated_credentials {
                document.insert("delegated_draft_credentials", true);
            }
            if delegated_ai {
                document.insert("delegated_draft_ai", true);
            }
            if restricted_delivery {
                document.insert("restricted_draft_delivery", true);
            }
            self.database
                .collection::<Document>("execution_snapshots")
                .insert_one(document)
                .session(&mut session)
                .await
                .map_err(storage)?;
        }
        if let Some(assignment) = &mut assignment {
            let changed = self.database.collection::<TaskDocument>("tasks").update_one(doc! {"id": assignment.id.to_string(), "revision": assignment.revision}, doc! {"$set": {"status": "in_progress", "current_execution_id": execution.id.to_string(), "updated_at": bson::DateTime::now()}, "$inc": {"revision": 1_i64}}).session(&mut session).await.map_err(storage)?;
            if changed.matched_count != 1 {
                return Err(Error::Conflict);
            }
        }
        event.target = Some(crate::modules::audit::domain::AuditTarget {
            resource_type: "execution".into(),
            id: execution.id.to_string(),
        });
        event.workspace_id = Some(execution.workspace_id.to_string());
        event.metadata.retry_of = retry_of.map(|id| id.to_string());
        event.metadata.entry_node_id = entry_node_id.map(|id| id.to_string());
        event.metadata.workflow_id = Some(workflow.to_string());
        event.metadata.task_id = execution.task_id.map(|id| id.to_string());
        event.metadata.workflow_version = version;
        event.metadata.source_revision = Some(execution.source_revision);
        event.metadata.operation = Some(
            if retry_of.is_some() {
                "retry"
            } else if let ExecutionSource::Triggered { due, .. } = source {
                if due.is_some() { "schedule" } else { "webhook" }
            } else if mode == ExecutionMode::Draft {
                "draft"
            } else {
                "published"
            }
            .into(),
        );
        let mut document = bson::serialize_to_document(&ExecutionDocument::from(&execution))
            .map_err(|_| Error::Storage)?;
        document.insert(
            "_audit_outbox",
            vec![audit_outbox::entry(&event).map_err(storage)?],
        );
        executions
            .clone_with_type::<Document>()
            .insert_one(document)
            .session(&mut session)
            .await
            .map_err(storage)?;
        self.count(&execution, 1, &mut session).await?;
        self.accept_webhook_delivery(source, &execution, "execution_queued", &mut session)
            .await?;
        WorkspaceTransaction::commit(&mut session).await?;
        Ok(execution)
    }

    async fn get(&self, id: ExecutionId, actor: UserId) -> Result<Execution, Error> {
        let execution = self
            .database
            .collection::<ExecutionDocument>("executions")
            .find_one(doc! {"id": id.to_string()})
            .await
            .map(|record| record.map(ExecutionDocument::into_domain))
            .map_err(storage)?
            .ok_or(Error::NotFound)?;
        let workspace = self.database.collection::<WorkspaceDocument>("workspaces").find_one(doc! {"id": execution.workspace_id.to_string(), "deleted": false, "members": actor.to_string()}).await.map(|record| record.map(WorkspaceDocument::into_domain)).map_err(storage)?.ok_or(Error::NotFound)?;
        if !workspace.can(actor, Permission::ReadWorkflows) {
            return Err(Error::Forbidden);
        }
        if execution.mode == ExecutionMode::Draft
            && !workspace.can(actor, Permission::UpdateWorkflows)
        {
            return Err(Error::Forbidden);
        }
        if let Some(id) = execution.task_id {
            let task = self
                .database
                .collection::<TaskDocument>("tasks")
                .find_one(doc! {"id": id.to_string()})
                .await
                .map(|record| record.map(TaskDocument::into_domain))
                .map_err(storage)?
                .ok_or(Error::NotFound)?;
            if !task.visible(&workspace, actor) {
                return Err(Error::Forbidden);
            }
        }
        if execution.archived {
            return Err(Error::Archived);
        }
        Ok(execution)
    }

    async fn list(
        &self,
        workflow: WorkflowId,
        actor: UserId,
        task: Option<TaskId>,
        mode: ExecutionMode,
        before: Option<ExecutionId>,
        limit: u32,
    ) -> Result<Vec<ExecutionSummary>, Error> {
        let mut parent_filter = doc! {"id": workflow.to_string()};
        if task.is_none() {
            parent_filter.insert("deleted", false);
        }
        let parent = self
            .database
            .collection::<WorkflowDocument>("workflows")
            .find_one(parent_filter)
            .await
            .map(|record| record.map(WorkflowDocument::into_domain))
            .map_err(storage)?
            .ok_or(Error::NotFound)?;
        let workspace = self.database.collection::<WorkspaceDocument>("workspaces").find_one(doc! {"id": parent.workspace_id.to_string(), "deleted": false, "members": actor.to_string()}).await.map(|record| record.map(WorkspaceDocument::into_domain)).map_err(storage)?.ok_or(Error::NotFound)?;
        if !workspace.can(actor, Permission::ReadWorkflows) {
            return Err(Error::Forbidden);
        }
        if mode == ExecutionMode::Draft
            && (!workspace.can(actor, Permission::UpdateWorkflows) || task.is_some())
        {
            return Err(Error::Forbidden);
        }
        if let Some(id) = task {
            let assignment = self
                .database
                .collection::<TaskDocument>("tasks")
                .find_one(doc! {"id": id.to_string(), "workflow_id": workflow.to_string()})
                .await
                .map(|record| record.map(TaskDocument::into_domain))
                .map_err(storage)?
                .ok_or(Error::NotFound)?;
            if !assignment.visible(&workspace, actor) {
                return Err(Error::Forbidden);
            }
        }
        let mut filter =
            doc! {"workflow_id": workflow.to_string(), "task_id": task.map(|id| id.to_string())};
        filter.insert(
            "mode",
            bson::serialize_to_bson(&mode).map_err(|_| Error::Storage)?,
        );
        if let Some(before) = before {
            filter.insert("id", doc! {"$lt": before.to_string()});
        }
        let mut cursor = self
            .database
            .collection::<ExecutionSummaryDocument>("executions")
            .find(filter)
            .projection(doc! {"nodes": 0, "input": 0, "request_key": 0, "lease_until": 0, "_audit_outbox": 0, "estimate": 0})
            .sort(doc! {"id": -1})
            .limit(i64::from(limit))
            .await
            .map_err(storage)?;
        let mut result = Vec::new();
        while cursor.advance().await.map_err(storage)? {
            result.push(cursor.deserialize_current().map_err(storage)?.into());
        }
        Ok(result)
    }

    async fn cancel(
        &self,
        id: ExecutionId,
        actor: UserId,
        revision: i64,
        event: AuditEvent,
    ) -> Result<Execution, Error> {
        let mut session = self.transaction.begin().await?;
        let previous = self.load(id, &mut session).await?;
        if let Some(task_id) = previous.task_id {
            let scope = self
                .transaction
                .workspace(
                    previous.workspace_id,
                    actor,
                    Permission::ReadWorkflows,
                    &mut session,
                )
                .await?;
            let task = self
                .database
                .collection::<TaskDocument>("tasks")
                .find_one(doc! {"id": task_id.to_string()})
                .session(&mut session)
                .await
                .map(|record| record.map(TaskDocument::into_domain))
                .map_err(storage)?
                .ok_or(Error::NotFound)?;
            if !crate::modules::task::domain::can_manage_execution(&scope, actor, task.assigned_to)
            {
                return Err(Error::Forbidden);
            }
        } else {
            self.transaction
                .workspace(
                    previous.workspace_id,
                    actor,
                    if previous.mode == ExecutionMode::Draft {
                        Permission::UpdateWorkflows
                    } else {
                        Permission::ExecuteWorkflows
                    },
                    &mut session,
                )
                .await?;
        }
        if previous.archived {
            return Err(Error::Archived);
        }
        if previous.revision != revision || previous.status.terminal() {
            return Err(Error::Conflict);
        }
        let mut current = previous.clone();
        current.stop(
            ExecutionStatus::Cancelled,
            None,
            bson::DateTime::now().to_chrono(),
        );
        self.save(&previous, &mut current, Some(event), &mut session)
            .await?;
        WorkspaceTransaction::commit(&mut session).await?;
        Ok(current)
    }

    async fn claim(&self) -> Result<ExecutionClaim, Error> {
        let now = bson::DateTime::now().to_chrono();
        let now_bson = bson::DateTime::from_chrono(now);
        let collection = self.database.collection::<ExecutionDocument>("executions");
        let expired = collection
            .find_one(doc! {"status": "running", "nodes": {"$elemMatch": {"status": "running", "lease_until": {"$lte": now_bson}}}})
            .sort(doc! {"updated_at": 1, "id": 1})
            .await
            .map_err(storage)?;
        let candidates = if let Some(expired) = expired {
            vec![expired]
        } else if let Some(queued) = collection
            .find_one(doc! {"status": "queued"})
            .sort(doc! {"updated_at": 1, "id": 1})
            .await
            .map_err(storage)?
        {
            vec![queued]
        } else {
            let cursor = collection
                .find(doc! {"status": "running", "nodes": {"$elemMatch": {"status": "pending"}, "$not": {"$elemMatch": {"status": {"$in": ["waiting_for_approval", "waiting_for_input"]}}}}})
                .sort(doc! {"updated_at": 1, "id": 1})
                .limit(1000)
                .await
                .map_err(storage)?;
            cursor.try_collect().await.map_err(storage)?
        };
        for candidate in candidates {
            let candidate: Execution = candidate.into();
            let has_expired_lease = candidate.nodes.iter().any(|node| {
                node.status == NodeStatus::Running
                    && node.lease_until.is_none_or(|until| until <= now)
            });
            let running_count = candidate
                .nodes
                .iter()
                .filter(|node| node.status == NodeStatus::Running)
                .count();
            if candidate.status == ExecutionStatus::Running
                && !has_expired_lease
                && running_count >= self.max_parallel_nodes
            {
                continue;
            }
            let mut session = self.transaction.begin().await?;
            let previous = self.load(candidate.id, &mut session).await?;
            if previous.revision != candidate.revision {
                continue;
            }
            let mut current = previous.clone();
            if current.status == ExecutionStatus::Running && has_expired_lease {
                current.stop(ExecutionStatus::Failed, Some("EXECUTION_INTERRUPTED"), now);
                let event = Self::event(&current, action::EXECUTION_FAILED);
                self.save(&previous, &mut current, Some(event), &mut session)
                    .await?;
                WorkspaceTransaction::commit(&mut session).await?;
                return Ok(ExecutionClaim::Advanced);
            }
            let workspace = match self.authorize_execution(&current, &mut session).await {
                Ok(workspace) => workspace,
                Err(Error::Forbidden | Error::NotFound) => {
                    current.stop(
                        ExecutionStatus::Failed,
                        Some("EXECUTION_AUTHORIZATION_REVOKED"),
                        now,
                    );
                    let event = Self::event(&current, action::EXECUTION_FAILED);
                    self.save(&previous, &mut current, Some(event), &mut session)
                        .await?;
                    WorkspaceTransaction::commit(&mut session).await?;
                    return Ok(ExecutionClaim::Advanced);
                }
                Err(error) => return Err(error),
            };
            let (snapshot, delegated_test) = self.snapshot(&current, &mut session).await?;
            let scheduled_index = current.schedule(&snapshot, now);
            let Some(index) = scheduled_index else {
                let pending = current
                    .nodes
                    .iter()
                    .any(|node| node.status == NodeStatus::Pending);
                let running = current
                    .nodes
                    .iter()
                    .any(|node| node.status == NodeStatus::Running);
                if pending && running {
                    if current
                        .nodes
                        .iter()
                        .zip(&previous.nodes)
                        .any(|(current, previous)| current.status != previous.status)
                    {
                        current.revision += 1;
                        current.updated_at = now;
                        self.save(&previous, &mut current, None, &mut session)
                            .await?;
                        WorkspaceTransaction::commit(&mut session).await?;
                        return Ok(ExecutionClaim::Advanced);
                    }
                    continue;
                } else if pending {
                    current.stop(ExecutionStatus::Failed, Some("SCHEDULING_BLOCKED"), now);
                } else if current
                    .nodes
                    .iter()
                    .any(|node| node.status == NodeStatus::Failed)
                {
                    current.status = ExecutionStatus::Failed;
                    current.finished_at = Some(now);
                } else {
                    current.status = ExecutionStatus::Completed;
                    current.finished_at = Some(now);
                }
                let event = current.status.terminal().then(|| {
                    Self::event(
                        &current,
                        if current.status == ExecutionStatus::Completed {
                            action::EXECUTION_COMPLETED
                        } else {
                            action::EXECUTION_FAILED
                        },
                    )
                });
                self.save(&previous, &mut current, event, &mut session)
                    .await?;
                WorkspaceTransaction::commit(&mut session).await?;
                return Ok(ExecutionClaim::Advanced);
            };
            let now = bson::DateTime::now().to_chrono();
            current.nodes[index].started_at = Some(now);
            let (definition, settings) = match current.settings(&snapshot, index) {
                Ok(value) => value,
                Err(code) => {
                    current.nodes[index].status = NodeStatus::Running;
                    current.stop(
                        ExecutionStatus::Failed,
                        Some(code),
                        bson::DateTime::now().to_chrono(),
                    );
                    let event = Self::event(&current, action::EXECUTION_FAILED);
                    self.save(&previous, &mut current, Some(event), &mut session)
                        .await?;
                    WorkspaceTransaction::commit(&mut session).await?;
                    return Ok(ExecutionClaim::Advanced);
                }
            };
            let mut credential = None;
            let mut delegated_credential = false;
            let mut error = (current.mode == ExecutionMode::Draft
                && delegated_test
                && crate::modules::execution::domain::draft_delivery::delivery_field(&definition)
                    .is_some()
                && !workspace
                    .test_delivery_targets
                    .allows(&definition, &settings))
            .then_some("TEST_DESTINATION_UNAVAILABLE");
            if !current.preview
                && error.is_none()
                && let Some(ExecutionDefinition::Http {
                    credential_field: Some(field),
                    credential_injection: Some(injection),
                    ..
                }) = &definition.execution
            {
                let delegated = if current.mode == ExecutionMode::Draft
                    && !workspace.can(current.started_by, Permission::UseCredentials)
                    && workspace
                        .test_delivery_targets
                        .allows(&definition, &settings)
                    && snapshot.nodes.iter().any(|node| {
                        node.id == current.nodes[index].node_id
                            && !node.bindings.contains_key(field)
                            && node.setting.get(field) == settings.get(field)
                    }) {
                    self.database
                        .collection::<Document>("execution_snapshots")
                        .find_one(doc! {
                            "execution_id": current.id.to_string(),
                            "workflow_id": current.workflow_id.to_string(),
                            "workspace_id": current.workspace_id.to_string(),
                            "delegated_draft_credentials": true,
                        })
                        .projection(doc! { "_id": 1 })
                        .session(&mut session)
                        .await
                        .map_err(storage)?
                        .is_some()
                } else {
                    false
                };
                if !workspace.can(current.started_by, Permission::UseCredentials) && !delegated {
                    error = Some("CREDENTIAL_ACCESS_DENIED");
                } else {
                    delegated_credential = delegated;
                    credential = self.database.collection::<CredentialDocument>("credentials").find_one(doc! {"id": settings.get(field).and_then(Value::as_str).unwrap_or(""), "workspace_id": current.workspace_id.to_string(), "deleted": false}).session(&mut session).await.map(|record| record.map(CredentialDocument::into_domain)).map_err(storage)?;
                    if credential.as_ref().is_none_or(|item| {
                        item.kind != injection.kind() || item.encrypted_secret.is_none()
                    }) {
                        error = Some("CREDENTIAL_UNAVAILABLE");
                    }
                }
            }
            current.nodes[index].status = NodeStatus::Running;
            if let Some(error) = error {
                current.stop(
                    ExecutionStatus::Failed,
                    Some(error),
                    bson::DateTime::now().to_chrono(),
                );
                let event = Self::event(&current, action::EXECUTION_FAILED);
                self.save(&previous, &mut current, Some(event), &mut session)
                    .await?;
                WorkspaceTransaction::commit(&mut session).await?;
                return Ok(ExecutionClaim::Advanced);
            }
            let lease_id = ulid::Ulid::generate().to_string();
            let lease_until = now + chrono::Duration::seconds(NODE_LEASE_SECONDS);
            current.nodes[index].lease_id = Some(lease_id.clone());
            current.nodes[index].lease_until = Some(lease_until);
            current.status = ExecutionStatus::Running;
            current.active_node_id = current
                .nodes
                .iter()
                .find(|node| node.status == NodeStatus::Running)
                .map(|node| node.node_id);
            current.lease_until = current
                .nodes
                .iter()
                .filter(|node| node.status == NodeStatus::Running)
                .filter_map(|node| node.lease_until)
                .max();
            let event = credential.as_ref().map(|credential| {
                let mut event = Self::event(&current, action::CREDENTIAL_EXECUTION_AUTHORIZED)
                    .target("credential", credential.id);
                event.metadata.job_id = Some(current.id.to_string());
                event.metadata.initiator = Some(crate::modules::audit::domain::AuditActor {
                    kind: ActorKind::User,
                    id: Some(current.started_by.to_string()),
                });
                event
            });
            self.save(&previous, &mut current, event, &mut session)
                .await?;
            WorkspaceTransaction::commit(&mut session).await?;
            let mut variables: Map<_, _> = snapshot.variables.into_iter().collect();
            variables.extend(
                crate::modules::workflow::domain::input_contract::with_defaults(
                    &snapshot.inputs,
                    &current.input,
                ),
            );
            return Ok(ExecutionClaim::Job(Box::new(ExecutionJob {
                execution: current,
                index,
                definition,
                settings,
                variables,
                credential,
                delegated_credential,
                lease_id,
                lease_until,
            })));
        }
        Ok(ExecutionClaim::Idle)
    }

    async fn finish(&self, job: &ExecutionJob, result: NodeResult) -> Result<(), Error> {
        let finished_at = bson::DateTime::now().to_chrono();
        let result = match result {
            NodeResult::Completed { outputs, ports } => {
                if !crate::modules::execution::domain::execution::valid_outputs(
                    &job.definition,
                    &outputs,
                ) || ports
                    .iter()
                    .any(|port| !job.definition.outputs.iter().any(|item| &item.id == port))
                {
                    NodeResult::Failed("INVALID_NODE_OUTPUT")
                } else {
                    NodeResult::Completed { outputs, ports }
                }
            }
            result => result,
        };
        let mut session = self.transaction.begin().await?;
        let previous = self.load(job.execution.id, &mut session).await?;
        let Some(node_run) = previous.nodes.get(job.index) else {
            return Err(Error::Conflict);
        };
        if previous.status != ExecutionStatus::Running
            || node_run.status != NodeStatus::Running
            || node_run.lease_id.as_deref() != Some(job.lease_id.as_str())
            || node_run
                .lease_until
                .is_none_or(|until| until <= bson::DateTime::now().to_chrono())
        {
            return Err(Error::Conflict);
        }
        let mut current = previous.clone();
        let node = &mut current.nodes[job.index];
        match result {
            NodeResult::Completed { outputs, ports } => {
                node.status = NodeStatus::Completed;
                node.finished_at = Some(finished_at);
                node.outputs = outputs;
                node.selected_ports = ports;
                node.lease_id = None;
                node.lease_until = None;
            }
            NodeResult::Failed(code) => current.fail_node(job.index, code, finished_at),
            NodeResult::ParkedForTask => return Err(Error::Conflict),
        }
        if current.status == ExecutionStatus::Running {
            current.active_node_id = current
                .nodes
                .iter()
                .find(|node| node.status == NodeStatus::Running)
                .map(|node| node.node_id);
            current.lease_until = current
                .nodes
                .iter()
                .filter(|node| node.status == NodeStatus::Running)
                .filter_map(|node| node.lease_until)
                .max();
            current.status = if current.active_node_id.is_some() {
                ExecutionStatus::Running
            } else if current
                .nodes
                .iter()
                .any(|node| node.status == NodeStatus::Failed)
            {
                current.finished_at = Some(finished_at);
                ExecutionStatus::Failed
            } else if current.nodes.iter().any(|node| node.status == NodeStatus::WaitingForApproval) {
                ExecutionStatus::WaitingForApproval
            } else if current.nodes.iter().any(|node| node.status == NodeStatus::WaitingForInput) {
                ExecutionStatus::WaitingForInput
            } else {
                ExecutionStatus::Queued
            };
        }
        let event = current.status.terminal().then(|| {
            Self::event(
                &current,
                if current.status == ExecutionStatus::Completed {
                    action::EXECUTION_COMPLETED
                } else {
                    action::EXECUTION_FAILED
                },
            )
        });
        self.save(&previous, &mut current, event, &mut session)
            .await?;
        WorkspaceTransaction::commit(&mut session)
            .await
            .map_err(Into::into)
    }
}

impl From<crate::platform::workspace_transaction::TransactionError> for Error {
    fn from(error: crate::platform::workspace_transaction::TransactionError) -> Self {
        use crate::platform::workspace_transaction::TransactionError;
        match error {
            TransactionError::Storage => Self::Storage,
            TransactionError::Conflict => Self::Conflict,
            TransactionError::Forbidden => Self::Forbidden,
            TransactionError::NotFound => Self::NotFound,
            TransactionError::TransactionsRequired => Self::TransactionsRequired,
        }
    }
}
