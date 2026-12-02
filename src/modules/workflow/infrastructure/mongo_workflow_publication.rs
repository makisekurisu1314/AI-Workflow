use super::mongo_workflow_repository::SnapshotCredentialPolicy;
use crate::modules::workflow::infrastructure::bson_models::WorkflowDocument;
use crate::modules::workflow::infrastructure::bson_models::WorkflowVersionDocument;
use crate::modules::workflow::infrastructure::bson_models::WorkflowVersionSummaryDocument;
use crate::modules::workspace::infrastructure::bson_models::WorkspaceDocument;
use crate::modules::{
    audit::infrastructure::audit_outbox,
    workflow::infrastructure::mongo_workflow_repository::{MongoWorkflowRepository, storage},
};
use crate::{
    modules::{
        audit::domain::AuditEvent,
        workflow::{
            application::workflow_repository::WorkflowRepositoryError as Error,
            domain::{
                WorkflowStatus,
                version::{WorkflowVersion, WorkflowVersionSummary},
            },
        },
        workspace::domain::WorkspacePermission,
    },
    shared::types::id::{UserId, WorkflowId},
};
use mongodb::{
    ClientSession, IndexModel,
    bson::{self, doc},
    options::{Acknowledgment, IndexOptions, ReadConcern, WriteConcern},
};

impl MongoWorkflowRepository {
    pub(super) async fn ensure_version_indexes(&self) -> mongodb::error::Result<()> {
        self.database
            .collection::<WorkflowVersionDocument>("workflow_versions")
            .create_index(
                IndexModel::builder()
                    .keys(doc! {"workflow_id": 1, "version": 1})
                    .options(IndexOptions::builder().unique(true).build())
                    .build(),
            )
            .await?;
        Ok(())
    }

    pub(super) async fn list_versions(
        &self,
        workflow: WorkflowId,
        before: Option<u32>,
        limit: u32,
    ) -> Result<Vec<WorkflowVersionSummary>, Error> {
        let mut filter = doc! {"workflow_id": workflow.to_string()};
        if let Some(before) = before {
            filter.insert("version", doc! {"$lt": i64::from(before)});
        }
        let mut cursor = self.database.collection::<WorkflowVersionSummaryDocument>("workflow_versions").find(filter)
            .projection(doc! {"workflow_id": 1, "workspace_id": 1, "version": 1, "source_revision": 1, "published_revision": 1, "published_by": 1, "published_at": 1, "version_note": 1, "name": 1, "description": 1})
            .sort(doc! {"version": -1}).limit(i64::from(limit)).await.map_err(storage)?;
        let mut versions = Vec::new();
        while cursor.advance().await.map_err(storage)? {
            versions.push(cursor.deserialize_current().map_err(storage)?.into());
        }
        Ok(versions)
    }

    pub(super) async fn publish_version(
        &self,
        id: WorkflowId,
        actor: UserId,
        revision: i64,
        note: Option<String>,
        event: AuditEvent,
    ) -> Result<WorkflowVersion, Error> {
        self.ensure_indexes().await.map_err(storage)?;
        let topology = self
            .database
            .run_command(doc! {"hello": 1})
            .await
            .map_err(storage)?;
        if topology.get_str("setName").is_err() && topology.get_str("msg").ok() != Some("isdbgrid")
        {
            return Err(Error::TransactionsRequired);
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
        let saved = match self
            .publish_in_transaction(id, actor, revision, note, &event, &mut session)
            .await
        {
            Ok(value) => value,
            Err(error) => {
                let _ = session.abort_transaction().await;
                return Err(error);
            }
        };
        for _ in 0..3 {
            match session.commit_transaction().await {
                Ok(()) => return Ok(saved),
                Err(error) if error.contains_label("UnknownTransactionCommitResult") => continue,
                Err(error) => return Err(storage(error)),
            }
        }
        Err(Error::Storage)
    }

    async fn publish_in_transaction(
        &self,
        id: WorkflowId,
        actor: UserId,
        revision: i64,
        note: Option<String>,
        event: &AuditEvent,
        session: &mut ClientSession,
    ) -> Result<WorkflowVersion, Error> {
        let workflow = self
            .collection
            .find_one(doc! {"id": id.to_string(), "deleted": false})
            .session(&mut *session)
            .await
            .map(|record| record.map(WorkflowDocument::into_domain))
            .map_err(storage)?
            .ok_or(Error::NotFound)?;
        if revision < 1 || note.as_ref().is_some_and(|note| note.chars().count() > 500) {
            return Err(Error::InvalidInput);
        }
        let filter = doc! {"id": workflow.workspace_id.to_string(), "deleted": false, "members": actor.to_string()};
        let workspaces = self.database.collection::<WorkspaceDocument>("workspaces");
        let workspace = workspaces
            .find_one(filter.clone())
            .session(&mut *session)
            .await
            .map(|record| record.map(WorkspaceDocument::into_domain))
            .map_err(storage)?
            .ok_or(Error::NotFound)?;
        for permission in [
            WorkspacePermission::ReadWorkflows,
            WorkspacePermission::PublishWorkflows,
        ] {
            if !workspace.can(actor, permission) {
                return Err(Error::PermissionRequired(permission.as_str()));
            }
        }
        if workflow.revision != revision {
            return Err(Error::Conflict);
        }
        if workflow.status != WorkflowStatus::Draft {
            return Err(Error::NotDraft);
        }
        let locked = workspaces
            .update_one(filter, doc! {"$inc": {"workflow_write_version": 1_i64}})
            .session(&mut *session)
            .await
            .map_err(storage)?;
        if locked.matched_count != 1 {
            return Err(Error::Conflict);
        }
        let versions = self
            .database
            .collection::<WorkflowVersionDocument>("workflow_versions");
        if let Some(version) = workflow.published_version {
            let last = self.database.collection::<WorkflowVersionSummaryDocument>("workflow_versions").find_one(doc! {"workflow_id": id.to_string(), "version": i64::from(version)})
                .projection(doc! {"nodes": 0, "edges": 0, "variables": 0, "inputs": 0, "trigger": 0, "node_definitions": 0, "credential_ids": 0})
                .session(&mut *session).await.map_err(storage)?.ok_or(Error::Storage)?;
            if last.published_revision == revision {
                return Err(Error::AlreadyPublished);
            }
        }
        let version = workflow
            .published_version
            .unwrap_or(0)
            .checked_add(1)
            .ok_or(Error::VersionCapacity)?;
        if version > 1000 {
            return Err(Error::VersionCapacity);
        }
        let published_revision = revision.checked_add(1).ok_or(Error::Conflict)?;
        let (definitions, credentials) = self
            .validate_snapshot(
                &workflow,
                actor,
                &workspace,
                true,
                SnapshotCredentialPolicy::Require,
                session,
            )
            .await?;
        let now = bson::DateTime::now().to_chrono();
        let snapshot = WorkflowVersion {
            summary: WorkflowVersionSummary {
                workflow_id: id,
                workspace_id: workflow.workspace_id,
                version,
                source_revision: revision,
                published_revision,
                published_by: actor,
                published_at: now,
                version_note: note,
                name: workflow.name,
                description: workflow.description,
            },
            nodes: workflow.nodes,
            edges: workflow.edges,
            variables: workflow.variables,
            inputs: workflow.inputs,

            node_definitions: definitions,
            credential_ids: credentials
                .iter()
                .map(|id| id.parse().map_err(|_| Error::Storage))
                .collect::<Result<Vec<_>, _>>()?,
        };
        for node in &snapshot.nodes {
            if crate::modules::workflow::domain::entry::is_trigger(node, &snapshot.node_definitions)
            {
                crate::modules::workflow::domain::entry::select(&snapshot, Some(node.id))
                    .map_err(Error::InvalidGraph)?;
            }
        }
        let document = bson::serialize_to_document(&WorkflowVersionDocument::from(&snapshot))
            .map_err(|_| Error::Storage)?;
        if document.to_vec().map_err(|_| Error::Storage)?.len() > 8 * 1024 * 1024 {
            return Err(Error::InvalidGraph("Workflow snapshot exceeds 8 MiB"));
        }
        versions
            .clone_with_type::<bson::Document>()
            .insert_one(document)
            .session(&mut *session)
            .await
            .map_err(storage)?;
        let mut update = doc! {"$set": {"published_version": i64::from(version), "revision": published_revision, "updated_at": bson::DateTime::from_chrono(now)}};
        if !credentials.is_empty() {
            update.insert(
                "$addToSet",
                doc! {"published_credential_ids": {"$each": credentials}},
            );
        }
        let mut event = event.clone();
        event.metadata.workflow_version = Some(version);
        event.metadata.source_revision = Some(revision);
        let update = audit_outbox::append(update, &event, false).map_err(storage)?;
        let changed = self.collection.update_one(audit_outbox::bounded(doc! {"id": id.to_string(), "workspace_id": workflow.workspace_id.to_string(), "deleted": false, "revision": revision}), update)
            .session(&mut *session).await.map_err(storage)?;
        if changed.matched_count != 1 {
            return Err(Error::Conflict);
        }
        Ok(snapshot)
    }
}
