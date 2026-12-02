use super::mongo_trigger_repository::{MongoTriggerRepository, decode, storage};
use crate::{
    modules::{
        execution::application::execution_repository::ExecutionError as Error,
        trigger::domain::{
            delivery::{DeliveryPage, DeliveryRecord, DeliveryStatus},
            webhook::{WebhookDelivery, WebhookOutcome},
        },
        workflow::infrastructure::bson_models::WorkflowDocument,
        workspace::domain::WorkspacePermission,
    },
    platform::workspace_transaction::WorkspaceTransaction,
    shared::types::id::{ExecutionId, NodeId, UserId, WebhookDeliveryId, WorkflowId, WorkspaceId},
};
use chrono::{DateTime, Utc};
use mongodb::{
    IndexModel,
    bson::{self, Document, doc},
    options::IndexOptions,
};
use serde_with::serde_as;

#[serde_as]
#[derive(serde::Serialize, serde::Deserialize)]
struct DeliveryDocument {
    id: WebhookDeliveryId,
    workflow_id: WorkflowId,
    #[serde(default)]
    workspace_id: Option<WorkspaceId>,
    node_id: NodeId,
    provider: crate::modules::trigger::domain::webhook::WebhookProvider,
    activation_revision: i64,
    node_revision: i64,
    version: u32,
    status: DeliveryStatus,
    reason: Option<String>,
    execution_id: Option<ExecutionId>,
    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    received_at: DateTime<Utc>,
    #[serde_as(as = "Option<mongodb::bson::serde_helpers::datetime::FromChrono04DateTime>")]
    finished_at: Option<DateTime<Utc>>,
    #[serde_as(as = "mongodb::bson::serde_helpers::datetime::FromChrono04DateTime")]
    expires_at: DateTime<Utc>,
}

impl From<DeliveryDocument> for DeliveryRecord {
    fn from(value: DeliveryDocument) -> Self {
        Self {
            id: value.id,
            workflow_id: value.workflow_id,
            node_id: value.node_id,
            provider: value.provider,
            activation_revision: value.activation_revision,
            node_revision: value.node_revision,
            version: value.version,
            status: value.status,
            reason: value.reason,
            execution_id: value.execution_id,
            received_at: value.received_at,
            finished_at: value.finished_at,
            expires_at: value.expires_at,
        }
    }
}

impl MongoTriggerRepository {
    pub(super) async fn delivery_indexes(&self) -> mongodb::error::Result<()> {
        self.database
            .collection::<Document>("webhook_deliveries")
            .create_indexes([
                IndexModel::builder()
                    .keys(doc! {"id":1})
                    .options(IndexOptions::builder().unique(true).build())
                    .build(),
                IndexModel::builder()
                    .keys(doc! {"workflow_id":1,"node_id":1,"id":-1})
                    .build(),
                IndexModel::builder()
                    .keys(doc! {"workflow_id":1,"node_id":1,"status":1,"id":-1})
                    .build(),
                IndexModel::builder()
                    .keys(doc! {"workflow_id":1,"id":-1})
                    .build(),
                IndexModel::builder()
                    .keys(doc! {"workflow_id":1,"status":1,"id":-1})
                    .build(),
                IndexModel::builder()
                    .keys(doc! {"status":1,"received_at":1})
                    .build(),
                IndexModel::builder()
                    .keys(doc! {"expires_at":1})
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

    pub(super) async fn fail_stale_deliveries(&self, limit: u64) -> Result<(), Error> {
        let now = Utc::now();
        let cutoff = bson::DateTime::from_chrono(now - chrono::Duration::minutes(5));
        let collection = self.database.collection::<Document>("webhook_deliveries");
        let mut filter = doc! {"status":"processing","received_at":{"$lte":cutoff}};
        let mut cursor = collection
            .find(filter.clone())
            .projection(doc! {"_id":1})
            .sort(doc! {"received_at":1})
            .limit(limit as i64)
            .await
            .map_err(storage)?;
        let mut ids = Vec::new();
        while cursor.advance().await.map_err(storage)? {
            let document = cursor.deserialize_current().map_err(storage)?;
            ids.push(document.get("_id").cloned().ok_or(Error::Storage)?);
        }
        if ids.is_empty() {
            return Ok(());
        }
        filter.insert("_id", doc! {"$in":ids});
        // The execution transaction can only commit while the delivery is still Processing.
        collection
            .update_many(
                filter,
                doc! {"$set":{
                    "status":"failed",
                    "reason":"dispatch_interrupted",
                    "finished_at":bson::DateTime::from_chrono(now),
                }},
            )
            .await
            .map_err(storage)?;
        Ok(())
    }

    pub(super) async fn receive_recorded(
        &self,
        workflow: WorkflowId,
        node: NodeId,
        delivery: WebhookDelivery,
    ) -> Result<(WebhookDeliveryId, WebhookOutcome), Error> {
        let document = self.database.collection::<Document>("workflow_triggers").find_one(doc! {"_id":workflow.to_string(),"nodes":{"$elemMatch":{"node_id":node.to_string(),"kind":"webhook"}}}).await.map_err(storage)?.ok_or(Error::Forbidden)?;
        let activation = decode(&document)?;
        let status = activation
            .nodes
            .iter()
            .find(|value| value.node_id == node)
            .ok_or(Error::Storage)?;
        let provider = status.webhook.as_ref().ok_or(Error::Storage)?.provider;
        let id = WebhookDeliveryId::new();
        let now = Utc::now();
        let collection = self
            .database
            .collection::<DeliveryDocument>("webhook_deliveries");
        collection
            .insert_one(DeliveryDocument {
                id,
                workflow_id: workflow,
                workspace_id: Some(
                    document
                        .get_str("workspace_id")
                        .map_err(|_| Error::Storage)?
                        .parse()
                        .map_err(|_| Error::Storage)?,
                ),
                node_id: node,
                provider,
                activation_revision: activation.revision,
                node_revision: status.revision,
                version: activation.version,
                status: DeliveryStatus::Processing,
                reason: None,
                execution_id: None,
                received_at: now,
                finished_at: None,
                expires_at: now + chrono::Duration::days(self.delivery_retention_days as i64),
            })
            .await
            .map_err(storage)?;
        let mut reason = "trigger_unavailable";
        let result = self
            .receive(workflow, node, delivery, document, id, &mut reason)
            .await;
        let (status, reason) = match &result {
            Ok(WebhookOutcome::Execution(_)) => return result.map(|outcome| (id, outcome)),
            Ok(WebhookOutcome::Ignored(reason)) => (DeliveryStatus::Ignored, *reason),
            Err(Error::InvalidInput | Error::Forbidden) => (DeliveryStatus::Rejected, reason),
            Err(Error::Conflict) => (DeliveryStatus::Failed, "dispatch_conflict"),
            Err(Error::Capacity) => (DeliveryStatus::Failed, "execution_capacity"),
            Err(Error::NotFound) => (DeliveryStatus::Failed, "resource_unavailable"),
            Err(Error::InputContract(_)) => (DeliveryStatus::Failed, "input_contract_mismatch"),
            Err(_) => (DeliveryStatus::Failed, "storage_or_executor_unavailable"),
        };
        collection.update_one(doc! {"id":id.to_string(),"status":"processing"}, doc! {"$set":{"status":bson::serialize_to_bson(&status).map_err(|_| Error::Storage)?,"reason":reason,"finished_at":bson::DateTime::now()}}).await.map_err(storage)?;
        result.map(|outcome| (id, outcome))
    }

    async fn delivery_access(
        &self,
        workflow: WorkflowId,
        actor: UserId,
        session: &mut mongodb::ClientSession,
    ) -> Result<(), Error> {
        let parent = self
            .database
            .collection::<WorkflowDocument>("workflows")
            .find_one(doc! {"id":workflow.to_string(),"deleted":false})
            .session(&mut *session)
            .await
            .map_err(storage)?
            .ok_or(Error::NotFound)?;
        WorkspaceTransaction::new(self.database.clone())
            .workspace(
                parent.workspace_id,
                actor,
                WorkspacePermission::PublishWorkflows,
                session,
            )
            .await?;
        Ok(())
    }

    pub(super) async fn list_deliveries(
        &self,
        workflow: WorkflowId,
        node: Option<NodeId>,
        actor: UserId,
        before: Option<WebhookDeliveryId>,
        status: Option<DeliveryStatus>,
        limit: u32,
    ) -> Result<DeliveryPage, Error> {
        if !(1..=100).contains(&limit) {
            return Err(Error::InvalidInput);
        }
        let tx = WorkspaceTransaction::new(self.database.clone());
        let mut session = tx.begin().await?;
        self.delivery_access(workflow, actor, &mut session).await?;
        let mut filter =
            doc! {"workflow_id":workflow.to_string(),"expires_at":{"$gt":bson::DateTime::now()}};
        if let Some(node) = node {
            filter.insert("node_id", node.to_string());
        }
        if let Some(before) = before {
            filter.insert("id", doc! {"$lt":before.to_string()});
        }
        if let Some(status) = status {
            filter.insert(
                "status",
                bson::serialize_to_bson(&status).map_err(|_| Error::Storage)?,
            );
        }
        let mut cursor = self
            .database
            .collection::<DeliveryDocument>("webhook_deliveries")
            .find(filter)
            .sort(doc! {"id":-1})
            .limit(i64::from(limit) + 1)
            .session(&mut session)
            .await
            .map_err(storage)?;
        let mut items = Vec::<DeliveryRecord>::new();
        while cursor.advance(&mut session).await.map_err(storage)? {
            items.push(cursor.deserialize_current().map_err(storage)?.into());
        }
        let next_cursor = if items.len() > limit as usize {
            items.pop();
            items.last().map(|item| item.id)
        } else {
            None
        };
        WorkspaceTransaction::commit(&mut session).await?;
        Ok(DeliveryPage { items, next_cursor })
    }

    pub(super) async fn get_delivery(
        &self,
        workflow: WorkflowId,
        node: NodeId,
        actor: UserId,
        id: WebhookDeliveryId,
    ) -> Result<DeliveryRecord, Error> {
        let tx = WorkspaceTransaction::new(self.database.clone());
        let mut session = tx.begin().await?;
        self.delivery_access(workflow, actor, &mut session).await?;
        let record = self.database.collection::<DeliveryDocument>("webhook_deliveries").find_one(doc! {"id":id.to_string(),"workflow_id":workflow.to_string(),"node_id":node.to_string(),"expires_at":{"$gt":bson::DateTime::now()}}).session(&mut session).await.map_err(storage)?.ok_or(Error::NotFound)?;
        WorkspaceTransaction::commit(&mut session).await?;
        Ok(record.into())
    }
}
