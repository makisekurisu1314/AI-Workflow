use super::webhook_security::WebhookSecurity;
use crate::modules::trigger::domain::{
    TriggerRequest,
    webhook::{WebhookConfig, WebhookDelivery, WebhookOutcome, WebhookProvider},
};
use mongodb::{
    Database, IndexModel,
    bson::{self, Document, doc},
};
use sha2::{Digest, Sha256};
use std::sync::Arc;

use crate::modules::workspace::domain::WorkspacePermission as Permission;
use crate::{
    modules::{
        audit::{
            domain::{AuditEvent, AuditOutcome, action},
            infrastructure::audit_outbox,
        },
        execution::{
            application::execution_repository::{ExecutionError as Error, ExecutionRepository},
            domain::execution::{Execution, ExecutionSource},
        },
        node_catalog::domain::node_type::{ExecutionDefinition, TriggerKind},
        trigger::{
            application::trigger_repository::TriggerRepository,
            domain::{Activation, ActivationRequest, TriggerStatus, next_schedule},
        },
        workflow::infrastructure::bson_models::{WorkflowDocument, WorkflowVersionDocument},
    },
    platform::workspace_transaction::WorkspaceTransaction,
    shared::types::id::{NodeId, UserId, WorkflowId},
};

pub struct MongoTriggerRepository {
    pub(super) security: WebhookSecurity,
    pub(super) delivery_retention_days: u64,
    pub(super) database: Database,
    execution: Arc<dyn ExecutionRepository>,
}

pub(super) fn storage(error: mongodb::error::Error) -> Error {
    if matches!(*error.kind, mongodb::error::ErrorKind::Command(ref value) if value.code == 11000)
        || error.contains_label("TransientTransactionError")
        || matches!(*error.kind, mongodb::error::ErrorKind::Write(ref failure) if matches!(failure, mongodb::error::WriteFailure::WriteError(error) if error.code == 11000))
    {
        Error::Conflict
    } else {
        Error::Storage
    }
}

pub(super) fn decode(document: &Document) -> Result<Activation, Error> {
    let workflow_id: WorkflowId = document
        .get_str("_id")
        .map_err(|_| Error::Storage)?
        .parse()
        .map_err(|_| Error::Storage)?;
    let mut nodes = Vec::new();
    for value in document.get_array("nodes").map_err(|_| Error::Storage)? {
        let node = value.as_document().ok_or(Error::Storage)?;
        let node_id: NodeId = node
            .get_str("node_id")
            .map_err(|_| Error::Storage)?
            .parse()
            .map_err(|_| Error::Storage)?;
        let kind = match node.get_str("kind").map_err(|_| Error::Storage)? {
            "schedule" => TriggerKind::Schedule,
            "webhook" => TriggerKind::Webhook,
            "manual" => TriggerKind::Manual,
            _ => return Err(Error::Storage),
        };
        nodes.push(TriggerStatus {
            disabled_reason: node.get_str("disabled_reason").ok().map(str::to_owned),
            node_id,
            revision: node.get_i64("revision").map_err(|_| Error::Storage)?,
            enabled: node.get_bool("enabled").map_err(|_| Error::Storage)?,
            effective_enabled: document.get_bool("enabled").map_err(|_| Error::Storage)?
                && node.get_bool("enabled").map_err(|_| Error::Storage)?,
            run_as: node
                .get_str("run_as")
                .map_err(|_| Error::Storage)?
                .parse()
                .map_err(|_| Error::Storage)?,
            webhook: if kind == TriggerKind::Webhook {
                Some(
                    bson::deserialize_from_document(
                        node.get_document("webhook")
                            .map_err(|_| Error::Storage)?
                            .clone(),
                    )
                    .map_err(|_| Error::Storage)?,
                )
            } else {
                None
            },
            kind,
            next_run_at: node
                .get_datetime("next_run_at")
                .ok()
                .map(|date| date.to_chrono()),
            webhook_path: (kind == TriggerKind::Webhook)
                .then(|| format!("/api/hooks/{workflow_id}/{node_id}")),
            webhook_secret: None,
        });
    }
    Ok(Activation {
        workflow_id,
        nodes,
        revision: document.get_i64("revision").map_err(|_| Error::Storage)?,
        version: u32::try_from(document.get_i64("version").map_err(|_| Error::Storage)?)
            .map_err(|_| Error::Storage)?,
        disabled_reason: document.get_str("disabled_reason").ok().map(str::to_owned),
        enabled: document.get_bool("enabled").map_err(|_| Error::Storage)?,
        run_as: document
            .get_str("run_as")
            .map_err(|_| Error::Storage)?
            .parse()
            .map_err(|_| Error::Storage)?,
    })
}

impl MongoTriggerRepository {
    pub fn new(
        database: Database,
        execution: Arc<dyn ExecutionRepository>,
        key: &[u8; 32],
        delivery_retention_days: u64,
    ) -> Result<Self, &'static str> {
        Ok(Self {
            security: WebhookSecurity::new(key)?,
            delivery_retention_days,
            database,
            execution,
        })
    }

    fn rotate(
        &self,
        workflow: WorkflowId,
        node: NodeId,
        record: &mut Document,
        provider: WebhookProvider,
    ) -> Result<String, Error> {
        let mut bytes = [0u8; 32];
        getrandom::fill(&mut bytes).map_err(|_| Error::Storage)?;
        let secret = hex::encode(bytes);
        record.insert(
            "secret_hash",
            hex::encode(Sha256::digest(secret.as_bytes())),
        );
        record.remove("encrypted_secret");
        if provider == WebhookProvider::Github {
            record.insert(
                "encrypted_secret",
                bson::serialize_to_bson(
                    &self
                        .security
                        .seal(workflow, node, &secret)
                        .map_err(|_| Error::Storage)?,
                )
                .map_err(|_| Error::Storage)?,
            );
        }
        Ok(secret)
    }

    pub async fn ensure_indexes(&self) -> mongodb::error::Result<()> {
        self.delivery_indexes().await?;
        self.database
            .collection::<Document>("workflow_triggers")
            .create_index(
                IndexModel::builder()
                    .keys(doc! {"enabled":1,"nodes.next_run_at":1})
                    .build(),
            )
            .await?;
        Ok(())
    }

    pub(super) async fn dispatch(
        &self,
        activation: &Activation,
        node: NodeId,
        body_hash: Option<[u8; 32]>,
        delivery_id: Option<crate::shared::types::id::WebhookDeliveryId>,
        due: Option<chrono::DateTime<chrono::Utc>>,
        key: String,
        input: serde_json::Map<String, serde_json::Value>,
    ) -> Result<Execution, Error> {
        let status = activation
            .nodes
            .iter()
            .find(|item| item.node_id == node)
            .ok_or(Error::InvalidInput)?;
        let mut event = AuditEvent::new(action::EXECUTION_STARTED, AuditOutcome::Success)
            .target("workflow", activation.workflow_id);
        event = crate::modules::audit::application::audit::prepare(event);
        event.actor = crate::modules::audit::domain::AuditActor {
            kind: crate::modules::audit::domain::ActorKind::System,
            id: None,
        };
        event.metadata.initiator = Some(crate::modules::audit::domain::AuditActor {
            kind: crate::modules::audit::domain::ActorKind::User,
            id: Some(status.run_as.to_string()),
        });
        self.execution
            .start_with_conflict_retry(
                activation.workflow_id,
                status.run_as,
                ExecutionSource::Triggered {
                    version: activation.version,
                    activation_revision: activation.revision,
                    revision: status.revision,
                    body_hash,
                    delivery_id,
                    due,
                },
                None,
                key,
                Some(node),
                input,
                event,
            )
            .await
    }
}

#[async_trait::async_trait]
impl TriggerRepository for MongoTriggerRepository {
    async fn get(&self, workflow: WorkflowId, actor: UserId) -> Result<Activation, Error> {
        let tx = WorkspaceTransaction::new(self.database.clone());
        let mut session = tx.begin().await?;
        let parent = self
            .database
            .collection::<WorkflowDocument>("workflows")
            .find_one(doc! {"id":workflow.to_string(),"deleted":false})
            .session(&mut session)
            .await
            .map_err(storage)?
            .ok_or(Error::NotFound)?;
        tx.workspace(
            parent.workspace_id,
            actor,
            Permission::PublishWorkflows,
            &mut session,
        )
        .await?;
        let document = self
            .database
            .collection::<Document>("workflow_triggers")
            .find_one(doc! {"_id":workflow.to_string()})
            .session(&mut session)
            .await
            .map_err(storage)?
            .ok_or(Error::NotFound)?;
        let result = decode(&document)?;
        WorkspaceTransaction::commit(&mut session).await?;
        Ok(result)
    }

    async fn configure(
        &self,
        workflow: WorkflowId,
        actor: UserId,
        request: ActivationRequest,
        mut event: AuditEvent,
    ) -> Result<Activation, Error> {
        if request.version == 0 || request.revision < 0 {
            return Err(Error::InvalidInput);
        }
        let tx = WorkspaceTransaction::new(self.database.clone());
        let mut session = tx.begin().await?;
        let parent = self
            .database
            .collection::<WorkflowDocument>("workflows")
            .find_one(doc! {"id":workflow.to_string(),"deleted":false})
            .session(&mut session)
            .await
            .map_err(storage)?
            .ok_or(Error::NotFound)?;
        let workspace = tx
            .workspace(
                parent.workspace_id,
                actor,
                Permission::PublishWorkflows,
                &mut session,
            )
            .await?;
        if request.enabled && !workspace.can(actor, Permission::ExecuteWorkflows) {
            return Err(Error::Forbidden);
        }
        let snapshot = self.database.collection::<WorkflowVersionDocument>("workflow_versions").find_one(doc! {"workflow_id":workflow.to_string(),"workspace_id":parent.workspace_id.to_string(),"version":i64::from(request.version)}).session(&mut session).await.map_err(storage)?.ok_or(Error::NotFound)?.into_domain();
        if request.enabled
            && !snapshot.credential_ids.is_empty()
            && !workspace.can(actor, Permission::UseCredentials)
        {
            return Err(Error::Forbidden);
        }
        let collection = self.database.collection::<Document>("workflow_triggers");
        let previous = collection
            .find_one(doc! {"_id":workflow.to_string()})
            .session(&mut session)
            .await
            .map_err(storage)?;
        if previous
            .as_ref()
            .map(|value| value.get_i64("revision").unwrap_or(-1))
            .unwrap_or(0)
            != request.revision
        {
            return Err(Error::Conflict);
        }
        let revision = request.revision.checked_add(1).ok_or(Error::Conflict)?;
        let now = chrono::Utc::now();
        let mut nodes = Vec::new();
        let previous_version_matches = previous
            .as_ref()
            .is_some_and(|value| value.get_i64("version").ok() == Some(i64::from(request.version)));
        for node in &snapshot.nodes {
            let Some(kind) = snapshot.node_definitions.iter().find_map(|definition| {
                if definition.node_type != node.node_type
                    || definition.version != node.node_type_version
                {
                    return None;
                }
                match definition.execution {
                    Some(ExecutionDefinition::Trigger { trigger }) => Some(trigger),
                    _ => None,
                }
            }) else {
                continue;
            };
            crate::modules::workflow::domain::entry::select(&snapshot, Some(node.id))
                .map_err(|_| Error::InvalidInput)?;
            let old = previous
                .as_ref()
                .and_then(|value| value.get_array("nodes").ok())
                .and_then(|nodes| {
                    nodes
                        .iter()
                        .filter_map(|value| value.as_document())
                        .find(|value| {
                            value.get_str("node_id").ok() == Some(node.id.to_string().as_str())
                        })
                });
            if let Some(old) = old.filter(|_| previous_version_matches) {
                let mut record = old.clone();
                record.insert("next_run_at", bson::Bson::Null);
                if kind == TriggerKind::Schedule
                    && request.enabled
                    && record.get_bool("enabled").map_err(|_| Error::Storage)?
                {
                    record.insert(
                        "next_run_at",
                        bson::DateTime::from_chrono(
                            next_schedule(&node.setting, now).map_err(|_| Error::InvalidInput)?,
                        ),
                    );
                }
                nodes.push(record);
                continue;
            }
            let kind_value = bson::serialize_to_bson(&kind).map_err(|_| Error::Storage)?;
            let previous_same_kind =
                old.filter(|old| old.get_str("kind").ok() == kind_value.as_str());
            let mut record = match previous_same_kind {
                Some(previous_node) => previous_node.clone(),
                None => doc! {
                    "revision":revision,
                    "enabled":kind != TriggerKind::Webhook,
                    "run_as":actor.to_string(),
                    "node_id":node.id.to_string(),
                    "kind":kind_value.clone(),
                    "next_run_at":null
                },
            };
            record.insert("revision", revision);
            record.insert("node_id", node.id.to_string());
            record.insert("kind", kind_value);
            record.insert("next_run_at", bson::Bson::Null);
            if kind == TriggerKind::Schedule
                && request.enabled
                && record.get_bool("enabled").map_err(|_| Error::Storage)?
            {
                record.insert(
                    "next_run_at",
                    bson::DateTime::from_chrono(
                        next_schedule(&node.setting, now).map_err(|_| Error::InvalidInput)?,
                    ),
                );
            }
            if kind == TriggerKind::Webhook {
                let config = previous_same_kind
                    .and_then(|old| old.get_document("webhook").ok())
                    .cloned()
                    .map(bson::deserialize_from_document::<WebhookConfig>)
                    .transpose()
                    .map_err(|_| Error::Storage)?
                    .unwrap_or_default();
                record.insert(
                    "webhook",
                    bson::serialize_to_bson(&config).map_err(|_| Error::Storage)?,
                );
            }
            nodes.push(record);
        }
        if nodes.is_empty() && previous.is_none() {
            return Err(Error::InvalidInput);
        }
        event.workspace_id = Some(parent.workspace_id.to_string());
        event.metadata.workflow_id = Some(workflow.to_string());
        event.metadata.workflow_version = Some(request.version);
        event.metadata.operation = Some(if request.enabled { "enable" } else { "pause" }.into());
        let document = doc! {"_id":workflow.to_string(),"workspace_id":parent.workspace_id.to_string(),"revision":revision,"version":i64::from(request.version),"disabled_reason":null,"enabled":request.enabled,"run_as":actor.to_string(),"nodes":nodes,"updated_at":bson::DateTime::from_chrono(now)};
        if previous.is_some() {
            let mut fields = document.clone();
            fields.remove("_id");
            let update =
                audit_outbox::append(doc! {"$set":fields}, &event, false).map_err(storage)?;
            let changed = collection
                .update_one(
                    audit_outbox::bounded(
                        doc! {"_id":workflow.to_string(),"revision":request.revision},
                    ),
                    update,
                )
                .session(&mut session)
                .await
                .map_err(storage)?;
            if changed.matched_count != 1 {
                return Err(Error::Conflict);
            }
        } else {
            let mut inserted = document.clone();
            inserted.insert(
                "_audit_outbox",
                vec![audit_outbox::entry(&event).map_err(storage)?],
            );
            collection
                .insert_one(inserted)
                .session(&mut session)
                .await
                .map_err(storage)?;
        }
        WorkspaceTransaction::commit(&mut session).await?;
        decode(&document)
    }

    async fn configure_node(
        &self,
        workflow: WorkflowId,
        node: NodeId,
        actor: UserId,
        request: TriggerRequest,
        mut event: AuditEvent,
    ) -> Result<Activation, Error> {
        if request.revision < 1
            || request
                .webhook
                .as_ref()
                .is_some_and(|config| !config.valid())
        {
            return Err(Error::InvalidInput);
        }
        let tx = WorkspaceTransaction::new(self.database.clone());
        let mut session = tx.begin().await?;
        let parent = self
            .database
            .collection::<WorkflowDocument>("workflows")
            .find_one(doc! {"id":workflow.to_string(),"deleted":false})
            .session(&mut session)
            .await
            .map_err(storage)?
            .ok_or(Error::NotFound)?;
        let workspace = tx
            .workspace(
                parent.workspace_id,
                actor,
                Permission::PublishWorkflows,
                &mut session,
            )
            .await?;
        let collection = self.database.collection::<Document>("workflow_triggers");
        let mut document = collection
            .find_one(doc! {"_id":workflow.to_string()})
            .session(&mut session)
            .await
            .map_err(storage)?
            .ok_or(Error::NotFound)?;
        let activation = decode(&document)?;
        let snapshot = self
            .database
            .collection::<WorkflowVersionDocument>("workflow_versions")
            .find_one(
                doc! {"workflow_id":workflow.to_string(),"version":i64::from(activation.version)},
            )
            .session(&mut session)
            .await
            .map_err(storage)?
            .ok_or(Error::NotFound)?
            .into_domain();
        let (path, _) = crate::modules::workflow::domain::entry::select(&snapshot, Some(node))
            .map_err(|_| Error::InvalidInput)?;
        if request.enabled
            && (!workspace.can(actor, Permission::ExecuteWorkflows)
                || (!path.credential_ids.is_empty()
                    && !workspace.can(actor, Permission::UseCredentials)))
        {
            return Err(Error::Forbidden);
        }
        let record = document
            .get_array_mut("nodes")
            .map_err(|_| Error::Storage)?
            .iter_mut()
            .filter_map(|value| value.as_document_mut())
            .find(|record| record.get_str("node_id").ok() == Some(node.to_string().as_str()))
            .ok_or(Error::NotFound)?;
        if record.get_i64("revision").map_err(|_| Error::Storage)? != request.revision {
            return Err(Error::Conflict);
        }
        let kind = record
            .get_str("kind")
            .map_err(|_| Error::Storage)?
            .to_owned();
        if kind != "webhook" && (request.webhook.is_some() || request.rotate_secret) {
            return Err(Error::InvalidInput);
        }
        let mut secret = None;
        if kind == "webhook" {
            let old: WebhookConfig = bson::deserialize_from_document(
                record
                    .get_document("webhook")
                    .map_err(|_| Error::Storage)?
                    .clone(),
            )
            .map_err(|_| Error::Storage)?;
            let config = request.webhook.unwrap_or_else(|| old.clone());
            if request.rotate_secret
                || config.provider != old.provider
                || (request.enabled && !record.contains_key("secret_hash"))
            {
                secret = Some(self.rotate(workflow, node, record, config.provider)?);
            }
            record.insert(
                "webhook",
                bson::serialize_to_bson(&config).map_err(|_| Error::Storage)?,
            );
        }
        record.insert("enabled", request.enabled);
        record.remove("disabled_reason");
        record.insert(
            "revision",
            request.revision.checked_add(1).ok_or(Error::Conflict)?,
        );
        record.insert("run_as", actor.to_string());
        record.insert("next_run_at", bson::Bson::Null);
        if kind == "schedule" && request.enabled && activation.enabled {
            let definition = snapshot
                .nodes
                .iter()
                .find(|item| item.id == node)
                .ok_or(Error::InvalidInput)?;
            record.insert(
                "next_run_at",
                bson::DateTime::from_chrono(
                    next_schedule(&definition.setting, chrono::Utc::now())
                        .map_err(|_| Error::InvalidInput)?,
                ),
            );
        }
        document.insert(
            "revision",
            activation.revision.checked_add(1).ok_or(Error::Conflict)?,
        );
        document.insert("updated_at", bson::DateTime::now());
        event.workspace_id = Some(parent.workspace_id.to_string());
        event.metadata.workflow_id = Some(workflow.to_string());
        event.metadata.entry_node_id = Some(node.to_string());
        event.metadata.operation = Some("configure_node".into());
        let mut fields = document.clone();
        fields.remove("_id");
        fields.remove("_audit_outbox");
        let update = audit_outbox::append(doc! {"$set":fields}, &event, false).map_err(storage)?;
        let changed = collection
            .update_one(
                audit_outbox::bounded(
                    doc! {"_id":workflow.to_string(),"revision":activation.revision},
                ),
                update,
            )
            .session(&mut session)
            .await
            .map_err(storage)?;
        if changed.matched_count != 1 {
            return Err(Error::Conflict);
        }
        WorkspaceTransaction::commit(&mut session).await?;
        let mut result = decode(&document)?;
        if let Some(status) = result.nodes.iter_mut().find(|item| item.node_id == node) {
            status.webhook_secret = secret;
        }
        Ok(result)
    }

    async fn webhook(
        &self,
        workflow: WorkflowId,
        node: NodeId,
        delivery: WebhookDelivery,
    ) -> Result<(crate::shared::types::id::WebhookDeliveryId, WebhookOutcome), Error> {
        self.receive_recorded(workflow, node, delivery).await
    }
    async fn deliveries(
        &self,
        workflow: WorkflowId,
        node: Option<NodeId>,
        actor: UserId,
        before: Option<crate::shared::types::id::WebhookDeliveryId>,
        status: Option<crate::modules::trigger::domain::delivery::DeliveryStatus>,
        limit: u32,
    ) -> Result<crate::modules::trigger::domain::delivery::DeliveryPage, Error> {
        self.list_deliveries(workflow, node, actor, before, status, limit)
            .await
    }
    async fn delivery(
        &self,
        workflow: WorkflowId,
        node: NodeId,
        actor: UserId,
        id: crate::shared::types::id::WebhookDeliveryId,
    ) -> Result<crate::modules::trigger::domain::delivery::DeliveryRecord, Error> {
        self.get_delivery(workflow, node, actor, id).await
    }

    async fn reconcile_interrupted_deliveries(&self, limit: u64) -> Result<(), Error> {
        self.fail_stale_deliveries(limit).await
    }

    async fn dispatch_due(&self, limit: u64) -> Result<(), Error> {
        let now = bson::DateTime::now();
        let mut cursor = self
            .database
            .collection::<Document>("workflow_triggers")
            .find(doc! {"enabled":true,"nodes":{"$elemMatch":{"kind":"schedule","enabled":true,"next_run_at":{"$type":"date","$lte":now}}}})
            .sort(doc! {"nodes.next_run_at":1,"_id":1})
            .limit(limit as i64)
            .await
            .map_err(storage)?;
        let mut dispatched = 0;
        while cursor.advance().await.map_err(storage)? {
            let document = cursor.deserialize_current().map_err(storage)?;
            let activation = decode(&document)?;
            for node in &activation.nodes {
                if !node.effective_enabled {
                    continue;
                }
                if let Some(due) = node.next_run_at.filter(|date| *date <= now.to_chrono()) {
                    if dispatched >= limit {
                        return Ok(());
                    }
                    dispatched += 1;
                    let key = format!(
                        "schedule_{}_{}_{}",
                        node.node_id,
                        node.revision,
                        due.timestamp()
                    );
                    match self
                        .dispatch(
                            &activation,
                            node.node_id,
                            None,
                            None,
                            Some(due),
                            key,
                            serde_json::Map::new(),
                        )
                        .await
                    {
                        Ok(_) | Err(Error::Conflict) => {}
                        Err(Error::NotFound | Error::Forbidden) => {
                            let mut event = AuditEvent::new(
                                action::WORKFLOW_TRIGGERS_CONFIGURED,
                                AuditOutcome::Success,
                            )
                            .target("workflow", activation.workflow_id);
                            event.actor.kind = crate::modules::audit::domain::ActorKind::System;
                            event.workspace_id =
                                document.get_str("workspace_id").ok().map(str::to_owned);
                            event.reason_code = Some("authorization_unavailable".into());
                            event.metadata.operation = Some("auto_pause".into());
                            event.metadata.entry_node_id = Some(node.node_id.to_string());
                            let update = audit_outbox::append(doc! {"$set":{"nodes.$.enabled":false,"nodes.$.next_run_at":bson::Bson::Null,"nodes.$.disabled_reason":"authorization_unavailable","updated_at":bson::DateTime::now()},"$inc":{"revision":1_i64,"nodes.$.revision":1_i64}}, &event, false).map_err(storage)?;
                            self.database.collection::<Document>("workflow_triggers").update_one(audit_outbox::bounded(doc! {"_id":activation.workflow_id.to_string(),"revision":activation.revision,"nodes":{"$elemMatch":{"node_id":node.node_id.to_string(),"revision":node.revision}}}), update).await.map_err(storage)?;
                            eprintln!("workflow trigger paused: authorization unavailable");
                            break;
                        }
                        Err(error) => eprintln!(
                            "scheduled execution could not be enqueued: workflow={} node={} error={error:?}",
                            activation.workflow_id, node.node_id,
                        ),
                    }
                }
            }
        }
        Ok(())
    }
}
