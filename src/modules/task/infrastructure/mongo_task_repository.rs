use super::bson_models::TaskAttachmentBlob;
use crate::modules::execution::infrastructure::bson_models::ExecutionDocument;
use crate::modules::task::domain::attachment::{
    AttachmentDownload, MAX_ATTACHMENTS, TaskAttachment,
};
use crate::modules::task::infrastructure::bson_models::TaskDocument;
use crate::modules::task::infrastructure::bson_models::TaskSummaryDocument;
use crate::modules::workflow::infrastructure::bson_models::WorkflowDocument;
use crate::modules::workflow::infrastructure::bson_models::WorkflowVersionDocument;
use crate::modules::workspace::infrastructure::bson_models::WorkspaceDocument;
use crate::{
    modules::audit::infrastructure::audit_outbox,
    platform::workspace_transaction::WorkspaceTransaction,
};
use crate::{
    modules::{
        audit::domain::{AuditEvent, AuditTarget},
        execution::domain::execution::ExecutionStatus,
        task::{
            application::task_repository::{TaskError as Error, TaskRepository},
            domain::{
                Approval, ApprovalDecision, InputRequest, NewTask, NewTaskBatch, Task, TaskChange, TaskListQuery, TaskRole, TaskSort,
                TaskStatus, TaskSubmission, TaskSummary,
            },
        },
        workspace::domain::{Workspace, WorkspacePermission as Permission},
    },
    shared::types::id::{AttachmentId, TaskId, UserId, WorkspaceId},
};
use mongodb::{
    ClientSession, Database, IndexModel,
    bson::{self, Document, doc},
    options::IndexOptions,
};

pub struct MongoTaskRepository {
    database: Database,
    transactions: WorkspaceTransaction,
}

fn storage_serialization<T>(_: T) -> Error { Error::Storage }

fn storage(error: mongodb::error::Error) -> Error {
    if error.contains_label("TransientTransactionError")
        || matches!(*error.kind, mongodb::error::ErrorKind::Command(ref value) if value.code == 11000)
        || matches!(*error.kind, mongodb::error::ErrorKind::Write(ref value) if matches!(value, mongodb::error::WriteFailure::WriteError(error) if error.code == 11000))
    {
        Error::Conflict
    } else {
        Error::Storage
    }
}

impl MongoTaskRepository {
    pub fn from_database(database: Database) -> Self {
        Self {
            transactions: WorkspaceTransaction::new(database.clone()),
            database,
        }
    }

    pub async fn ensure_indexes(&self) -> mongodb::error::Result<()> {
        for (keys, unique) in [
            (doc! {"status": 1, "due_at": 1}, false),
            (doc! {"source_execution_id": 1, "status": 1}, false),
            (doc! {"id": 1}, true),
            (doc! {"workspace_id": 1, "id": -1}, false),
            (doc! {"workspace_id": 1, "created_at": -1, "id": -1}, false),
            (doc! {"workspace_id": 1, "priority": 1, "id": -1}, false),
            (doc! {"workspace_id": 1, "due_at": 1}, false),
            (doc! {"assigned_to": 1, "id": -1}, false),
            (doc! {"reviewer_id": 1, "id": -1}, false),
            (doc! {"workspace_id": 1, "status": 1, "id": -1}, false),
            (doc! {"workspace_id": 1, "workflow_id": 1, "id": -1}, false),
            (doc! {"workspace_id": 1, "assigned_to": 1, "id": -1}, false),
            (doc! {"workspace_id": 1, "reviewer_id": 1, "id": -1}, false),
        ] {
            self.database
                .collection::<TaskDocument>("tasks")
                .create_index(
                    IndexModel::builder()
                        .keys(keys)
                        .options(IndexOptions::builder().unique(unique).build())
                        .build(),
                )
                .await?;
        }
        self.database
            .collection::<Document>("task_attachments")
            .create_index(
                IndexModel::builder()
                    .keys(doc! {"task_id": 1, "id": 1})
                    .options(IndexOptions::builder().unique(true).build())
                    .build(),
            )
            .await?;
        self.database
            .collection::<Document>("task_batches")
            .create_index(
                IndexModel::builder()
                    .keys(doc! {"workspace_id": 1, "created_by": 1, "request_key": 1})
                    .options(IndexOptions::builder().unique(true).build())
                    .build(),
            )
            .await?;
        Ok(())
    }

    async fn workspace(&self, id: WorkspaceId, actor: UserId) -> Result<Workspace, Error> {
        let workspace = self
            .database
            .collection::<WorkspaceDocument>("workspaces")
            .find_one(doc! {"id": id.to_string(), "deleted": false, "members": actor.to_string()})
            .await
            .map(|record| record.map(WorkspaceDocument::into_domain))
            .map_err(storage)?
            .ok_or(Error::NotFound)?;
        if !workspace.can(actor, Permission::ReadWorkflows) {
            return Err(Error::Forbidden);
        }
        Ok(workspace)
    }

    fn participants(
        workspace: &Workspace,
        assigned_to: UserId,
        reviewer_id: UserId,
    ) -> Result<(), Error> {
        if assigned_to == reviewer_id {
            return Err(Error::InvalidInput);
        }
        if !workspace.can(assigned_to, Permission::WorkTasks)
            || !workspace.can(reviewer_id, Permission::ReviewTasks)
            || !workspace.can(assigned_to, Permission::ReadWorkflows)
            || !workspace.can(reviewer_id, Permission::ReadWorkflows)
        {
            return Err(Error::Forbidden);
        }
        Ok(())
    }

    async fn count(
        &self,
        task: &Task,
        delta: i64,
        session: &mut ClientSession,
    ) -> Result<(), Error> {
        for (collection, id) in [
            ("workspaces", task.workspace_id.to_string()),
            ("workflows", task.workflow_id.to_string()),
        ] {
            let changed = self
                .database
                .collection::<Document>(collection)
                .update_one(
                    doc! {"id": id, "deleted": false},
                    doc! {"$inc": {"active_task_count": delta}},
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

    async fn insert_task(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        input: NewTask,
        event: AuditEvent,
        scope: &Workspace,
        session: &mut ClientSession,
    ) -> Result<Task, Error> {
        Self::participants(scope, input.assigned_to, input.reviewer_id)?;
        let workflow = self.database.collection::<WorkflowDocument>("workflows").find_one(doc! {"id": input.workflow_id.to_string(), "workspace_id": workspace.to_string(), "deleted": false}).session(&mut *session).await.map(|record| record.map(WorkflowDocument::into_domain)).map_err(storage)?.ok_or(Error::NotFound)?;
        let version = self.database.collection::<WorkflowVersionDocument>("workflow_versions").find_one(doc! {"workflow_id": workflow.id.to_string(), "workspace_id": workspace.to_string(), "version": i64::from(input.workflow_version)}).session(&mut *session).await.map(|record| record.map(WorkflowVersionDocument::into_domain)).map_err(storage)?.ok_or(Error::NotFound)?;
        if version.nodes.is_empty()
            || version
                .node_definitions
                .iter()
                .any(|node| node.execution.is_none())
        {
            return Err(Error::InvalidInput);
        }
        if !version.credential_ids.is_empty()
            && !scope.can(input.assigned_to, Permission::UseCredentials)
        {
            return Err(Error::Forbidden);
        }
        let now = bson::DateTime::now().to_chrono();
        let task = Task {
            task_type: input.task_type,
            id: TaskId::new(),
            workspace_id: workspace,
            workflow_id: input.workflow_id,
            workflow_version: input.workflow_version,
            source_execution_id: None,
            approval: None,
            input_request: None,
            title: input.title,
            priority: input.priority,
            due_at: input.due_at,
            description: input.description,
            completion_comment: None,
            decision_approved: None,
            assigned_to: input.assigned_to,
            reviewer_id: input.reviewer_id,
            created_by: actor,
            status: TaskStatus::Pending,
            revision: 1,
            active_execution_count: 0,
            current_execution_id: None,
            submissions: Vec::new(),
            attachments: Vec::new(),
            created_at: now,
            updated_at: now,
            finished_at: None,
        };
        self.persist_new_task(task, event, scope, session).await
    }

    async fn persist_new_task(
        &self,
        task: Task,
        event: AuditEvent,
        scope: &Workspace,
        session: &mut ClientSession,
    ) -> Result<Task, Error> {
        crate::modules::task::infrastructure::task_notifications::emit(
            &self.database,
            session,
            &task,
            None,
            task.created_by,
            scope,
            &event,
        )
        .await
        .map_err(storage)?;
        let mut document =
            bson::serialize_to_document(&TaskDocument::from(&task)).map_err(|_| Error::Storage)?;
        document.insert(
            "_audit_outbox",
            vec![audit_outbox::entry(&Self::event(&task, event)).map_err(storage)?],
        );
        self.database
            .collection::<Document>("tasks")
            .insert_one(document)
            .session(&mut *session)
            .await
            .map_err(storage)?;
        self.count(&task, 1, &mut *session).await?;
        Ok(task)
    }

    async fn save_task_execution(
        &self,
        execution: &mut crate::modules::execution::domain::execution::Execution,
        session: &mut ClientSession,
    ) -> Result<(), Error> {
        let revision = execution.revision;
        execution.revision = revision.checked_add(1).ok_or(Error::Conflict)?;
        execution.updated_at = bson::DateTime::now().to_chrono();
        let document = bson::serialize_to_document(&ExecutionDocument::from(&*execution))
            .map_err(storage_serialization)?;
        let changed = self.database.collection::<ExecutionDocument>("executions")
            .update_one(doc! {"id": execution.id.to_string(), "revision": revision}, doc! {"$set": document})
            .session(session).await.map_err(storage)?;
        if changed.matched_count != 1 { return Err(Error::Conflict); }
        Ok(())
    }

    async fn resolve_approval_execution(
        &self,
        task: &mut Task,
        decision: ApprovalDecision,
        now: chrono::DateTime<chrono::Utc>,
        session: &mut ClientSession,
    ) -> Result<(), Error> {
        let approval = task.approval.as_mut().ok_or(Error::InvalidInput)?;
        if task.status != TaskStatus::Pending || approval.decision.is_some() {
            return Err(Error::Conflict);
        }
        let execution_id = task.source_execution_id.ok_or(Error::Storage)?;
        let mut execution = self.database.collection::<ExecutionDocument>("executions")
            .find_one(doc! {"id": execution_id.to_string(), "workspace_id": task.workspace_id.to_string()})
            .session(&mut *session).await.map_err(storage)?
            .map(ExecutionDocument::into_domain).ok_or(Error::NotFound)?;
        if !execution.resolve_approval(task.id, decision.port(), now) {
            return Err(Error::Conflict);
        }
        self.save_task_execution(&mut execution, &mut *session).await?;
        approval.decision = Some(decision);
        task.status = TaskStatus::Completed;
        Ok(())
    }

    async fn resolve_input_execution(
        &self,
        task: &mut Task,
        values: Option<serde_json::Map<String, serde_json::Value>>,
        now: chrono::DateTime<chrono::Utc>,
        session: &mut ClientSession,
    ) -> Result<(), Error> {
        use crate::modules::workflow::domain::input_contract::{validate_input, with_defaults};
        let request = task.input_request.as_mut().ok_or(Error::InvalidInput)?;
        if task.status != TaskStatus::Pending || request.values.is_some() {
            return Err(Error::Conflict);
        }
        let values = values.map(|values| {
            validate_input(&request.fields, &values).map_err(Error::InvalidForm)?;
            let values = with_defaults(&request.fields, &values);
            if serde_json::to_vec(&values).map_err(storage_serialization)?.len() > 8000 {
                return Err(Error::InvalidForm("The submitted values exceed 8000 bytes.".into()));
            }
            Ok(values)
        }).transpose()?;
        let execution_id = task.source_execution_id.ok_or(Error::Storage)?;
        let mut execution = self.database.collection::<ExecutionDocument>("executions")
            .find_one(doc! {"id": execution_id.to_string(), "workspace_id": task.workspace_id.to_string()})
            .session(&mut *session).await.map_err(storage)?
            .map(ExecutionDocument::into_domain).ok_or(Error::NotFound)?;
        if !execution.resolve_task_input(task.id, values.clone(), now) {
            return Err(Error::Conflict);
        }
        self.save_task_execution(&mut execution, session).await?;
        request.values = values;
        task.status = TaskStatus::Completed;
        Ok(())
    }

    pub(crate) async fn cancel_execution_task_waits(
        &self,
        execution: crate::shared::types::id::ExecutionId,
        session: &mut ClientSession,
    ) -> Result<(), Error> {
        let filter = doc! {"source_execution_id": execution.to_string(), "status": "pending", "$or": [{"approval": {"$type": "object"}}, {"input_request": {"$type": "object"}}]};
        let collection = self.database.collection::<TaskDocument>("tasks");
        let mut cursor = collection.find(filter.clone()).session(&mut *session).await.map_err(storage)?;
        let mut tasks = Vec::new();
        while let Some(task) = cursor.next(&mut *session).await {
            tasks.push(task.map_err(storage)?.into_domain());
        }
        for task in tasks {
            let now = bson::DateTime::now();
            let mut event = AuditEvent::new(crate::modules::audit::domain::action::TASK_CANCELLED,
                crate::modules::audit::domain::AuditOutcome::Success);
            event.actor.kind = crate::modules::audit::domain::ActorKind::System;
            let update = audit_outbox::append(doc! {
                "$set": {"status": "cancelled", "finished_at": now, "updated_at": now},
                "$inc": {"revision": 1_i64},
            }, &Self::event(&task, event), false).map_err(storage_serialization)?;
            let changed = collection.update_one(doc! {"id": task.id.to_string(), "revision": task.revision}, update)
                .session(&mut *session).await.map_err(storage)?;
            if changed.matched_count != 1 { return Err(Error::Conflict); }
            self.count(&task, -1, &mut *session).await?;
        }
        Ok(())
    }

    fn event(task: &Task, mut event: AuditEvent) -> AuditEvent {
        event.target = Some(AuditTarget {
            resource_type: "task".into(),
            id: task.id.to_string(),
        });
        event.workspace_id = Some(task.workspace_id.to_string());
        event.metadata.workflow_id = Some(task.workflow_id.to_string());
        event.metadata.task_id = Some(task.id.to_string());
        event.metadata.workflow_version = Some(task.workflow_version);
        event
    }
}

#[async_trait::async_trait]
impl TaskRepository for MongoTaskRepository {
    async fn create(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        input: NewTask,
        event: AuditEvent,
    ) -> Result<Task, Error> {
        let mut session = self.transactions.begin().await?;
        let scope = self
            .transactions
            .workspace(workspace, actor, Permission::ManageTasks, &mut session)
            .await?;
        let task = self
            .insert_task(workspace, actor, input, event, &scope, &mut session)
            .await?;
        WorkspaceTransaction::commit(&mut session).await?;
        Ok(task)
    }

    async fn create_from_workflow(
        &self,
        actor: UserId,
        input: crate::modules::task::domain::WorkflowTask,
        mut event: AuditEvent,
    ) -> Result<TaskId, Error> {
        use sha2::{Digest, Sha256};
        let mut session = self.transactions.begin().await?;
        let scope = self.transactions
            .workspace(input.workspace_id, actor, Permission::ManageTasks, &mut session)
            .await?;

        let executions = self.database.collection::<ExecutionDocument>("executions");
        let mut origin = input.execution_id;
        let mut approval_execution = None;
        loop {
            let execution = executions.find_one(doc! {
                "id": origin.to_string(),
                "workspace_id": input.workspace_id.to_string(),
                "workflow_id": input.workflow_id.to_string(),
            })
            .session(&mut session)
            .await
            .map_err(storage)?
            .ok_or(Error::NotFound)?;
            if origin == input.execution_id
                && (execution.started_by != actor
                    || execution.status != ExecutionStatus::Running
                    || !execution.nodes.iter().any(|node| {
                        node.node_id == input.node_id
                            && node.status == crate::modules::execution::domain::execution::NodeStatus::Running
                            && node.lease_id.as_deref() == Some(input.lease_id.as_str())
                            && node.lease_until.is_some_and(|until| until > chrono::Utc::now())
                    }))
            {
                return Err(Error::Conflict);
            }
            if input.wait_timeout_minutes.is_some() {
                approval_execution = Some(execution.into_domain());
                break;
            }
            match execution.retry_of {
                Some(previous) => origin = previous,
                None => break,
            }
        }

        let digest = Sha256::digest(format!("workflow-task:{origin}:{}", input.node_id));
        let mut bytes = origin.0.to_bytes();
        bytes[6..].copy_from_slice(&digest[..10]);
        let id = TaskId::from(ulid::Ulid::from_bytes(bytes));
        if self.database.collection::<TaskDocument>("tasks")
            .find_one(doc! {"id": id.to_string(), "source_execution_id": origin.to_string()})
            .session(&mut session)
            .await
            .map_err(storage)?
            .is_some()
        {
            WorkspaceTransaction::commit(&mut session).await?;
            return Ok(id);
        }
        if !scope.can(input.assigned_to, Permission::WorkTasks)
            || !scope.can(input.assigned_to, Permission::ReadWorkflows)
        {
            return Err(Error::Forbidden);
        }

        let now = bson::DateTime::now().to_chrono();
        if let Some(mut execution) = approval_execution {
            let index = execution.nodes.iter().position(|node| node.node_id == input.node_id)
                .ok_or(Error::Conflict)?;
            execution.park_for_task(index, id, input.form_fields.is_some());
            self.save_task_execution(&mut execution, &mut session).await?;
        }
        event.actor = crate::modules::audit::domain::AuditActor {
            kind: crate::modules::audit::domain::ActorKind::User,
            id: Some(actor.to_string()),
        };
        event.metadata.execution_id = Some(input.execution_id.to_string());
        self.persist_new_task(Task {
            task_type: if input.form_fields.is_some() {
                crate::modules::task::domain::TaskType::InputRequired
            } else if input.wait_timeout_minutes.is_some() {
                crate::modules::task::domain::TaskType::Approval
            } else {
                crate::modules::task::domain::TaskType::GeneralTask
            },
            completion_comment: None,
            decision_approved: None,
            id,
            workspace_id: input.workspace_id,
            workflow_id: input.workflow_id,
            workflow_version: input.workflow_version,
            source_execution_id: Some(origin),
            approval: input.wait_timeout_minutes.filter(|_| input.form_fields.is_none()).map(|_| Approval { decision: None }),
            input_request: input.form_fields.map(|fields| InputRequest { fields, values: None }),
            title: input.title,
            description: input.description,
            assigned_to: input.assigned_to,
            reviewer_id: input.assigned_to,
            created_by: actor,
            priority: Default::default(),
            due_at: input.wait_timeout_minutes.map(|minutes| now + chrono::Duration::minutes(i64::from(minutes))),
            status: TaskStatus::Pending,
            revision: 1,
            active_execution_count: 0,
            current_execution_id: None,
            submissions: Vec::new(),
            attachments: Vec::new(),
            created_at: now,
            updated_at: now,
            finished_at: None,
        }, event, &scope, &mut session).await?;
        WorkspaceTransaction::commit(&mut session).await?;
        Ok(id)
    }

    async fn expire_task_wait(&self) -> Result<bool, Error> {
        let now = bson::DateTime::now();
        let filter = doc! {"status": "pending", "due_at": {"$lte": now}, "$or": [{"approval": {"$type": "object"}}, {"input_request": {"$type": "object"}}]};
        let collection = self.database.collection::<TaskDocument>("tasks");
        let Some(candidate) = collection.find_one(filter).sort(doc! {"due_at": 1}).await.map_err(storage)? else {
            return Ok(false);
        };
        let mut session = self.transactions.begin().await?;
        let Some(mut task) = collection.find_one(doc! {"id": candidate.id.to_string(), "revision": candidate.revision})
            .session(&mut session).await.map_err(storage)?.map(TaskDocument::into_domain) else { return Ok(true); };
        let now = now.to_chrono();
        let action = if task.input_request.is_some() {
            self.resolve_input_execution(&mut task, None, now, &mut session).await?;
            crate::modules::audit::domain::action::TASK_INPUT_TIMED_OUT
        } else {
            self.resolve_approval_execution(&mut task, ApprovalDecision::TimedOut, now, &mut session).await?;
            crate::modules::audit::domain::action::TASK_APPROVAL_TIMED_OUT
        };
        let revision = task.revision;
        task.revision = revision.checked_add(1).ok_or(Error::Conflict)?;
        task.finished_at = Some(now);
        task.updated_at = now;
        let mut event = AuditEvent::new(action,
            crate::modules::audit::domain::AuditOutcome::Success);
        event.actor.kind = crate::modules::audit::domain::ActorKind::System;
        let document = bson::serialize_to_document(&TaskDocument::from(&task)).map_err(storage_serialization)?;
        let update = audit_outbox::append(doc! {"$set": document}, &Self::event(&task, event), false)
            .map_err(storage_serialization)?;
        let changed = collection.update_one(doc! {"id": task.id.to_string(), "revision": revision}, update)
            .session(&mut session).await.map_err(storage)?;
        if changed.matched_count != 1 { return Err(Error::Conflict); }
        self.count(&task, -1, &mut session).await?;
        WorkspaceTransaction::commit(&mut session).await?;
        Ok(true)
    }

    async fn create_batch(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        input: NewTaskBatch,
        event: AuditEvent,
    ) -> Result<Vec<Task>, Error> {
        use sha2::{Digest, Sha256};
        let hash = hex::encode(Sha256::digest(
            serde_json::to_vec(&input).map_err(|_| Error::InvalidInput)?,
        ));
        let mut session = self.transactions.begin().await?;
        let scope = self
            .transactions
            .workspace(workspace, actor, Permission::ManageTasks, &mut session)
            .await?;
        let batches = self.database.collection::<Document>("task_batches");
        let filter = doc! {"workspace_id": workspace.to_string(), "created_by": actor.to_string(), "request_key": &input.request_key};
        if let Some(batch) = batches
            .find_one(filter.clone())
            .session(&mut session)
            .await
            .map_err(storage)?
        {
            if batch.get_str("input_hash").ok() != Some(hash.as_str()) {
                return Err(Error::Conflict);
            }
            let mut tasks = Vec::new();
            for id in batch.get_array("task_ids").map_err(|_| Error::Storage)? {
                let task = self
                    .database
                    .collection::<TaskDocument>("tasks")
                    .find_one(doc! {"id": id.as_str().ok_or(Error::Storage)?})
                    .session(&mut session)
                    .await
                    .map(|record| record.map(TaskDocument::into_domain))
                    .map_err(storage)?
                    .ok_or(Error::Storage)?;
                tasks.push(task);
            }
            WorkspaceTransaction::commit(&mut session).await?;
            return Ok(tasks);
        }
        let mut tasks = Vec::new();
        for assignee in &input.assignee_ids {
            let mut item_event = event.clone();
            item_event.id = ulid::Ulid::generate().to_string();
            item_event.metadata.operation = Some("batch_create".into());
            tasks.push(
                self.insert_task(
                    workspace,
                    actor,
                    input.for_assignee(*assignee),
                    item_event,
                    &scope,
                    &mut session,
                )
                .await?,
            );
        }
        let mut batch = filter;
        batch.insert("input_hash", hash);
        batch.insert(
            "task_ids",
            tasks
                .iter()
                .map(|task| task.id.to_string())
                .collect::<Vec<_>>(),
        );
        batch.insert("created_at", bson::DateTime::now());
        batches
            .insert_one(batch)
            .session(&mut session)
            .await
            .map_err(storage)?;
        WorkspaceTransaction::commit(&mut session).await?;
        Ok(tasks)
    }

    async fn download(
        &self,
        task: TaskId,
        attachment: AttachmentId,
        actor: UserId,
    ) -> Result<AttachmentDownload, Error> {
        let task = self.get(task, actor).await?;
        let metadata = task
            .attachments
            .iter()
            .find(|item| item.id == attachment)
            .ok_or(Error::NotFound)?
            .clone();
        let blob = self
            .database
            .collection::<TaskAttachmentBlob>("task_attachments")
            .find_one(doc! {"task_id": task.id.to_string(), "id": attachment.to_string()})
            .await
            .map_err(storage)?
            .ok_or(Error::NotFound)?;
        Ok(AttachmentDownload {
            workspace_id: task.workspace_id,
            attachment: metadata,
            bytes: blob.data.bytes,
        })
    }

    async fn get(&self, id: TaskId, actor: UserId) -> Result<Task, Error> {
        let task = self
            .database
            .collection::<TaskDocument>("tasks")
            .find_one(doc! {"id": id.to_string()})
            .await
            .map(|record| record.map(TaskDocument::into_domain))
            .map_err(storage)?
            .ok_or(Error::NotFound)?;
        let workspace = self.workspace(task.workspace_id, actor).await?;
        if !task.visible(&workspace, actor) {
            return Err(Error::Forbidden);
        }
        Ok(task)
    }

    async fn list(
        &self,
        actor: UserId,
        personal: bool,
        query: TaskListQuery,
    ) -> Result<(Vec<TaskSummary>, Option<u64>), Error> {
        if personal && query.needs_handoff.is_some() {
            return Err(Error::InvalidInput);
        }
        let mut conditions = Vec::new();
        if !personal || query.page.is_some() {
            let scope = match self
                .workspace(query.workspace_id.ok_or(Error::InvalidInput)?, actor)
                .await
            {
                Ok(scope) => scope,
                Err(Error::NotFound | Error::Forbidden) if personal => {
                    return Ok((vec![], Some(0)));
                }
                Err(error) => return Err(error),
            };
            if query.needs_handoff.is_some() && !scope.can(actor, Permission::ManageTasks) {
                return Err(Error::Forbidden);
            }
            if personal
                || (query.page.is_some() && query.role.is_some())
                || !scope.can(actor, Permission::ManageTasks)
            {
                let mut alternatives = Vec::new();
                if (query.page.is_none() || !matches!(query.role, Some(TaskRole::Reviewer)))
                    && scope.can(actor, Permission::WorkTasks)
                {
                    alternatives.push(doc! {"assigned_to": actor.to_string()});
                }
                if (query.page.is_none() || !matches!(query.role, Some(TaskRole::Assigned)))
                    && scope.can(actor, Permission::ReviewTasks)
                {
                    alternatives.push(doc! {"reviewer_id": actor.to_string(), "source_execution_id": null});
                }
                if alternatives.is_empty() {
                    return if personal {
                        Ok((vec![], query.page.map(|_| 0)))
                    } else {
                        Err(Error::Forbidden)
                    };
                }
                conditions.push(doc! {"$or": alternatives});
            }
        }
        if query.needs_handoff.is_some() || query.active_only == Some(true) {
            conditions.push(doc! {"status": {"$nin": ["completed", "cancelled"]}});
        }
        if let Some(workspace) = query.workspace_id {
            conditions.push(doc! {"workspace_id": workspace.to_string()});
        }
        if let Some(workflow) = query.workflow_id {
            conditions.push(doc! {"workflow_id": workflow.to_string()});
        }
        if let Some(priority) = query.priority {
            conditions.push(
                doc! {"priority": bson::serialize_to_bson(&priority).map_err(|_| Error::Storage)?},
            );
        }
        if let Some(before) = query.due_before {
            conditions.push(
                doc! {"due_at": {"$type": "date", "$lte": bson::DateTime::from_chrono(before)}},
            );
        }
        if let Some(after) = query.due_after {
            conditions.push(
                doc! {"due_at": {"$type": "date", "$gte": bson::DateTime::from_chrono(after)}},
            );
        }
        if let Some(overdue) = query.overdue {
            let now = bson::DateTime::now();
            if overdue {
                conditions.push(doc! {"due_at": {"$type": "date", "$lt": now}, "status": {"$nin": ["completed", "cancelled"]}});
            } else {
                conditions.push(doc! {"$or": [{"due_at": null}, {"due_at": {"$gte": now}}, {"status": {"$in": ["completed", "cancelled"]}}]});
            }
        }
        if let Some(status) = query.status {
            conditions.push(
                doc! {"status": bson::serialize_to_bson(&status).map_err(|_| Error::Storage)?},
            );
        }
        if let Some(user) = query.assigned_to {
            conditions.push(doc! {"assigned_to": user.to_string()});
        }
        if let Some(user) = query.reviewer_id {
            conditions.push(doc! {"reviewer_id": user.to_string()});
        }
        if let Some(before) = query.before {
            conditions.push(doc! {"id": {"$lt": before.to_string()}});
        }
        match query.role {
            Some(TaskRole::Assigned) => conditions.push(doc! {"assigned_to": actor.to_string()}),
            Some(TaskRole::Reviewer) => conditions.push(doc! {"reviewer_id": actor.to_string(), "source_execution_id": null}),
            None if personal => conditions.push(doc! {"$or": [{"assigned_to": actor.to_string()}, {"reviewer_id": actor.to_string(), "source_execution_id": null}]}),
            None => {}
        }
        if let Some(keyword) = query.q {
            let mut escaped = String::new();
            for ch in keyword.chars() {
                if "\\.^$|?*+()[]{}".contains(ch) {
                    escaped.push('\\');
                }
                escaped.push(ch);
            }
            conditions.push(doc! {"$or": [{"title": {"$regex": &escaped, "$options": "i"}}, {"description": {"$regex": &escaped, "$options": "i"}}]});
        }
        let filter = if conditions.is_empty() {
            doc! {}
        } else {
            doc! {"$and": conditions}
        };
        if let Some(page) = query.page {
            let limit = i64::from(query.limit.unwrap_or(20));
            let collection = self.database.collection::<TaskSummaryDocument>("tasks");
            let total = collection
                .count_documents(filter.clone())
                .await
                .map_err(storage)?;
            let offset = i64::from(page - 1) * limit;
            if offset as u64 >= total {
                return Ok((vec![], Some(total)));
            }
            let mut pipeline = vec![doc! {"$match": filter}];
            let sort = match query.sort.unwrap_or_default() {
                TaskSort::Created => doc! {"created_at": -1, "id": -1},
                TaskSort::Title => {
                    pipeline.push(doc! {"$set": {"_sort": {"$toLower": "$title"}}});
                    doc! {"_sort": 1, "id": -1}
                }
                TaskSort::Due => {
                    pipeline.push(doc! {"$set": {"_undated": {"$eq": [{"$ifNull": ["$due_at", null]}, null]}}});
                    doc! {"_undated": 1, "due_at": 1, "id": -1}
                }
                TaskSort::Priority => {
                    pipeline.push(doc! {"$set": {"_sort": {"$switch": {"branches": [
                        {"case": {"$eq": ["$priority", "urgent"]}, "then": 0},
                        {"case": {"$eq": ["$priority", "high"]}, "then": 1},
                        {"case": {"$eq": ["$priority", "low"]}, "then": 3}
                    ], "default": 2}}}});
                    doc! {"_sort": 1, "id": -1}
                }
            };
            pipeline.extend([
                doc! {"$sort": sort},
                doc! {"$skip": offset},
                doc! {"$limit": limit},
                doc! {"$project": {"submissions": 0, "attachments": 0, "description": 0, "_audit_outbox": 0}},
            ]);
            let mut cursor = collection.aggregate(pipeline).await.map_err(storage)?;
            let mut items = Vec::new();
            while cursor.advance().await.map_err(storage)? {
                let document = cursor.deserialize_current().map_err(storage)?;
                let item: TaskSummaryDocument =
                    bson::deserialize_from_document(document).map_err(|_| Error::Storage)?;
                items.push(item.into());
            }
            return Ok((items, Some(total)));
        }
        let pipeline = vec![
            doc! {"$match": filter},
            doc! {"$sort": {"id": -1}},
            doc! {"$project": {"submissions": 0, "attachments": 0, "description": 0, "_audit_outbox": 0}},
            doc! {"$lookup": {"from": "workspaces", "localField": "workspace_id", "foreignField": "id", "pipeline": [{"$match": {"deleted": false, "members": actor.to_string()}}, {"$project": {"_audit_outbox": 0}}], "as": "_workspace"}},
            doc! {"$unwind": "$_workspace"},
        ];
        let mut cursor = self
            .database
            .collection::<Document>("tasks")
            .aggregate(pipeline)
            .batch_size(100)
            .max_time(std::time::Duration::from_secs(5))
            .await
            .map_err(storage)?;
        let limit = query.limit.unwrap_or(20) as usize;
        let mut tasks = Vec::new();
        while tasks.len() < limit && cursor.advance().await.map_err(storage)? {
            let mut document = cursor.deserialize_current().map_err(storage)?;
            let workspace = document
                .remove("_workspace")
                .and_then(|value| value.as_document().cloned())
                .ok_or(Error::Storage)?;
            let workspace: Workspace =
                bson::deserialize_from_document::<WorkspaceDocument>(workspace)
                    .map(Into::into)
                    .map_err(|_| Error::Storage)?;
            let task: TaskSummary =
                bson::deserialize_from_document::<TaskSummaryDocument>(document)
                    .map(Into::into)
                    .map_err(|_| Error::Storage)?;
            if let Some(expected) = query.needs_handoff {
                if !workspace.can(actor, Permission::ManageTasks) {
                    return Err(Error::Forbidden);
                }
                let needs_handoff = if task.source_execution_id.is_some() {
                    !workspace.can(task.assigned_to, Permission::WorkTasks)
                        || !workspace.can(task.assigned_to, Permission::ReadWorkflows)
                } else {
                    Self::participants(&workspace, task.assigned_to, task.reviewer_id).is_err()
                };
                if needs_handoff != expected {
                    continue;
                }
            }
            let assigned = task.assigned_to == actor && workspace.can(actor, Permission::WorkTasks);
            let reviewer = task.source_execution_id.is_none()
                && task.reviewer_id == actor && workspace.can(actor, Permission::ReviewTasks);
            let visible = match query.role {
                Some(TaskRole::Assigned) => assigned,
                Some(TaskRole::Reviewer) => reviewer,
                None => {
                    assigned
                        || reviewer
                        || (!personal && workspace.can(actor, Permission::ManageTasks))
                }
            };
            if workspace.can(actor, Permission::ReadWorkflows) && visible {
                tasks.push(task);
            }
        }
        Ok((tasks, None))
    }

    async fn change(
        &self,
        id: TaskId,
        actor: UserId,
        revision: i64,
        change: TaskChange,
        mut event: AuditEvent,
    ) -> Result<Task, Error> {
        let mut session = self.transactions.begin().await?;
        let mut task = self
            .database
            .collection::<TaskDocument>("tasks")
            .find_one(doc! {"id": id.to_string()})
            .session(&mut session)
            .await
            .map(|record| record.map(TaskDocument::into_domain))
            .map_err(storage)?
            .ok_or(Error::NotFound)?;
        let previous = task.clone();
        let permission = match change {
            TaskChange::Details { .. } | TaskChange::Assign { .. } | TaskChange::Cancel => {
                Permission::ManageTasks
            }
            TaskChange::Complete { .. } => Permission::WorkTasks,
            TaskChange::Decide { .. } => Permission::WorkTasks,
            TaskChange::ReviewResult { .. } => Permission::WorkTasks,
            TaskChange::Attach { .. } | TaskChange::DeleteAttachment { .. } => {
                Permission::ReadWorkflows
            }
            TaskChange::Submit { .. } | TaskChange::DecideApproval { .. } | TaskChange::SubmitInput { .. } => Permission::WorkTasks,
            TaskChange::Review { .. } => Permission::ReviewTasks,
        };
        let scope = self
            .transactions
            .workspace(task.workspace_id, actor, permission, &mut session)
            .await?;
        if task.revision != revision
            || task.status.terminal()
            || (task.active_execution_count != 0 && !matches!(&change, TaskChange::Details { .. }))
        {
            return Err(Error::Conflict);
        }
        if task.approval.is_some() && !matches!(&change, TaskChange::DecideApproval { .. }) {
            return Err(Error::Forbidden);
        }
        if task.input_request.is_some() && !matches!(&change, TaskChange::SubmitInput { .. }) {
            return Err(Error::Forbidden);
        }
        let now = bson::DateTime::now().to_chrono();
        match change {
            TaskChange::Attach { filename, bytes } => {
                use sha2::{Digest, Sha256};
                if !crate::modules::task::domain::can_manage_execution(
                    &scope,
                    actor,
                    task.assigned_to,
                ) {
                    return Err(Error::Forbidden);
                }
                if !task.status.runnable() {
                    return Err(Error::Conflict);
                }
                if task.attachments.len() >= MAX_ATTACHMENTS {
                    return Err(Error::AttachmentCapacity);
                }
                let attachment = TaskAttachment {
                    id: AttachmentId::new(),
                    filename,
                    size: bytes.len() as u64,
                    sha256: hex::encode(Sha256::digest(&bytes)),
                    uploaded_by: actor,
                    uploaded_at: now,
                };
                event.metadata.attachment_id = Some(attachment.id.to_string());
                let blob = TaskAttachmentBlob {
                    id: attachment.id,
                    task_id: task.id,
                    data: bson::Binary {
                        subtype: bson::spec::BinarySubtype::Generic,
                        bytes,
                    },
                };
                self.database
                    .collection::<TaskAttachmentBlob>("task_attachments")
                    .insert_one(blob)
                    .session(&mut session)
                    .await
                    .map_err(storage)?;
                task.attachments.push(attachment);
            }
            TaskChange::DeleteAttachment { attachment_id } => {
                if !crate::modules::task::domain::can_manage_execution(
                    &scope,
                    actor,
                    task.assigned_to,
                ) {
                    return Err(Error::Forbidden);
                }
                if !task.status.runnable() {
                    return Err(Error::Conflict);
                }
                let attachment = task
                    .attachments
                    .iter()
                    .find(|item| item.id == attachment_id)
                    .ok_or(Error::NotFound)?;
                if attachment.uploaded_by != actor && !scope.can(actor, Permission::ManageTasks) {
                    return Err(Error::Forbidden);
                }
                if task
                    .submissions
                    .iter()
                    .any(|item| item.attachment_ids.contains(&attachment_id))
                {
                    return Err(Error::AttachmentInUse);
                }
                let removed = self
                    .database
                    .collection::<TaskAttachmentBlob>("task_attachments")
                    .delete_one(
                        doc! {"task_id": task.id.to_string(), "id": attachment_id.to_string()},
                    )
                    .session(&mut session)
                    .await
                    .map_err(storage)?;
                if removed.deleted_count != 1 {
                    return Err(Error::Conflict);
                }
                event.metadata.attachment_id = Some(attachment_id.to_string());
                task.attachments.retain(|item| item.id != attachment_id);
            }
            TaskChange::Details {
                title,
                description,
                priority,
                due_at,
            } => {
                task.title = title.trim().to_owned();
                task.description = description.trim().to_owned();
                task.priority = priority;
                task.due_at = due_at;
            }
            TaskChange::Complete { comment } => {
                if task.assigned_to != actor
                    || (task.source_execution_id.is_none() && !matches!(
                        task.task_type,
                        crate::modules::task::domain::TaskType::GeneralTask
                            | crate::modules::task::domain::TaskType::FileUpload
                    ))
                    || !task.status.runnable()
                    || comment.len() > 8192
                    || (task.task_type == crate::modules::task::domain::TaskType::FileUpload
                        && task.attachments.is_empty())
                {
                    return Err(Error::InvalidInput);
                }
                task.completion_comment =
                    (!comment.trim().is_empty()).then(|| comment.trim().to_owned());
                task.status = TaskStatus::Completed;
            }
            TaskChange::Decide { approved, comment } => {
                if task.assigned_to != actor
                    || task.task_type != crate::modules::task::domain::TaskType::Approval
                    || !task.status.runnable()
                    || comment.len() > 8192
                    || (!approved && comment.trim().is_empty())
                {
                    return Err(Error::InvalidInput);
                }
                task.decision_approved = Some(approved);
                task.completion_comment =
                    (!comment.trim().is_empty()).then(|| comment.trim().to_owned());
                task.status = TaskStatus::Completed;
            }
            TaskChange::ReviewResult { message } => {
                if task.assigned_to != actor
                    || task.task_type != crate::modules::task::domain::TaskType::Review
                    || !task.status.runnable()
                    || message.trim().is_empty()
                {
                    return Err(Error::InvalidInput);
                }
                task.completion_comment = Some(message.trim().to_owned());
                task.status = TaskStatus::Completed;
            }
            TaskChange::Assign {
                assigned_to,
                reviewer_id,
            } => {
                let assignee_changed = task.assigned_to != assigned_to;
                if task.source_execution_id.is_some() {
                    if !scope.can(assigned_to, Permission::WorkTasks) || !scope.can(assigned_to, Permission::ReadWorkflows) {
                        return Err(Error::Forbidden);
                    }
                    task.assigned_to = assigned_to;
                    task.reviewer_id = assigned_to;
                } else {
                    Self::participants(&scope, assigned_to, reviewer_id)?;
                    let version = self.database.collection::<WorkflowVersionDocument>("workflow_versions").find_one(doc! {"workflow_id": task.workflow_id.to_string(), "version": i64::from(task.workflow_version)}).session(&mut session).await.map(|record| record.map(WorkflowVersionDocument::into_domain)).map_err(storage)?.ok_or(Error::NotFound)?;
                    if !version.credential_ids.is_empty()
                        && !scope.can(assigned_to, Permission::UseCredentials)
                    {
                        return Err(Error::Forbidden);
                    }
                    task.assigned_to = assigned_to;
                    task.reviewer_id = reviewer_id;
                }
                if assignee_changed {
                    task.current_execution_id = None;
                    task.status = TaskStatus::Pending;
                }
            }
            TaskChange::Submit {
                execution_id,
                result,
                attachment_ids,
            } => {
                if task.assigned_to != actor {
                    return Err(Error::Forbidden);
                }
                if task.status != TaskStatus::InProgress
                    || task.current_execution_id != Some(execution_id)
                    || task.submissions.len() >= 100
                {
                    return Err(Error::Conflict);
                }
                Self::participants(&scope, task.assigned_to, task.reviewer_id)?;
                let execution = self.database.collection::<ExecutionDocument>("executions").find_one(doc! {"id": execution_id.to_string(), "task_id": task.id.to_string(), "workspace_id": task.workspace_id.to_string(), "workflow_id": task.workflow_id.to_string(), "version": i64::from(task.workflow_version), "started_by": actor.to_string()}).session(&mut session).await.map(|record| record.map(ExecutionDocument::into_domain)).map_err(storage)?.ok_or(Error::NotFound)?;
                if execution.status != ExecutionStatus::Completed {
                    return Err(Error::Conflict);
                }
                if attachment_ids
                    .iter()
                    .any(|id| !task.attachments.iter().any(|item| item.id == *id))
                {
                    return Err(Error::NotFound);
                }
                task.submissions.push(TaskSubmission {
                    attachment_ids,
                    execution_id,
                    submitted_by: actor,
                    result,
                    submitted_at: now,
                    reviewed_by: None,
                    approved: None,
                    feedback: None,
                    reviewed_at: None,
                });
                task.status = TaskStatus::PendingReview;
            }
            TaskChange::Review { approved, feedback } => {
                if task.reviewer_id != actor || task.assigned_to == actor {
                    return Err(Error::Forbidden);
                }
                if task.status != TaskStatus::PendingReview {
                    return Err(Error::Conflict);
                }
                let submission = task.submissions.last_mut().ok_or(Error::Conflict)?;
                if submission.submitted_by == actor {
                    return Err(Error::Forbidden);
                }
                if submission.reviewed_at.is_some() {
                    return Err(Error::Conflict);
                }
                submission.reviewed_by = Some(actor);
                submission.approved = Some(approved);
                submission.feedback = Some(feedback);
                submission.reviewed_at = Some(now);
                task.status = if approved {
                    TaskStatus::Completed
                } else {
                    TaskStatus::ChangesRequested
                };
                if !approved {
                    task.current_execution_id = None;
                }
            }
            TaskChange::SubmitInput { values } => {
                if task.assigned_to != actor { return Err(Error::Forbidden); }
                if task.due_at.is_none_or(|deadline| now >= deadline) { return Err(Error::Conflict); }
                self.resolve_input_execution(&mut task, Some(values), now, &mut session).await?;
            }
            TaskChange::DecideApproval { approved } => {
                if task.assigned_to != actor { return Err(Error::Forbidden); }
                if task.due_at.is_none_or(|deadline| now >= deadline) { return Err(Error::Conflict); }
                let decision = if approved { ApprovalDecision::Approved } else { ApprovalDecision::Rejected };
                self.resolve_approval_execution(&mut task, decision, now, &mut session).await?;
                event.metadata.operation = Some(decision.port().into());
            }
            TaskChange::Cancel => task.status = TaskStatus::Cancelled,
        }
        task.revision = revision.checked_add(1).ok_or(Error::Conflict)?;
        task.updated_at = now;
        if task.status.terminal() {
            task.finished_at = Some(now);
        }
        crate::modules::task::infrastructure::task_notifications::emit(
            &self.database,
            &mut session,
            &task,
            Some(&previous),
            actor,
            &scope,
            &event,
        )
        .await
        .map_err(storage)?;
        let document =
            bson::serialize_to_document(&TaskDocument::from(&task)).map_err(|_| Error::Storage)?;
        let update =
            audit_outbox::append(doc! {"$set": document}, &Self::event(&task, event), false)
                .map_err(storage)?;
        let changed = self
            .database
            .collection::<TaskDocument>("tasks")
            .update_one(
                audit_outbox::bounded(doc! {"id": task.id.to_string(), "revision": revision}),
                update,
            )
            .session(&mut session)
            .await
            .map_err(storage)?;
        if changed.matched_count != 1 {
            return Err(Error::Conflict);
        }
        if task.status.terminal() {
            self.count(&task, -1, &mut session).await?;
        }
        WorkspaceTransaction::commit(&mut session).await?;
        Ok(task)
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
