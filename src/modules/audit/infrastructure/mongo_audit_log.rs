use crate::modules::audit::infrastructure::bson_models::AuditEventDocument;
use std::{
    fs,
    io::Write,
    path::PathBuf,
    sync::{Arc, atomic::Ordering},
    time::Duration,
};

use async_trait::async_trait;
use futures_util::TryStreamExt;
use mongodb::{
    Collection, Database, IndexModel,
    bson::{self, Bson, DateTime, Document, doc},
    options::IndexOptions,
};
use sha2::{Digest, Sha256};

use crate::{
    app::config::AuditConfig,
    modules::audit::{
        application::{
            audit::{AuditLog, UpdateStream, UpdateTopic},
            audit_monitor::{AuditMonitor, QueueStats},
        },
        domain::AuditEvent,
    },
};

use crate::modules::audit::infrastructure::audit_outbox;

pub struct MongoAuditLog {
    database: Database,
    collection: Collection<Document>,
    config: AuditConfig,
    pub monitor: Arc<AuditMonitor>,
    http: reqwest::Client,
}

impl MongoAuditLog {
    pub fn new(database: Database, mut config: AuditConfig) -> std::io::Result<Self> {
        fs::create_dir_all(&config.spool_dir)?;
        config.spool_dir = fs::canonicalize(&config.spool_dir)?;
        let http = reqwest::Client::builder()
            .timeout(Duration::from_millis(config.operation_timeout_ms))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(std::io::Error::other)?;
        Ok(Self {
            collection: database.collection("audit_events"),
            database,
            monitor: Arc::new(AuditMonitor::new(config.clone())),
            config,
            http,
        })
    }

    pub async fn ensure_indexes(&self) -> mongodb::error::Result<()> {
        self.collection
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "id": 1 })
                    .options(IndexOptions::builder().unique(true).build())
                    .build(),
            )
            .await?;
        for keys in [
            doc! { "context.correlation_id": 1, "occurred_at": -1 },
            doc! { "context.request_id": 1, "occurred_at": -1 },
            doc! { "actor.id": 1, "occurred_at": -1 },
            doc! { "target.resource_type": 1, "target.id": 1, "occurred_at": -1 },
            doc! { "workspace_id": 1, "occurred_at": -1, "id": -1 },
            doc! { "workspace_id": 1, "metadata.workflow_id": 1, "occurred_at": -1, "id": -1 },
            doc! { "action": 1, "occurred_at": -1 },
        ] {
            self.collection
                .create_index(IndexModel::builder().keys(keys).build())
                .await?;
        }
        for source in audit_outbox::SOURCES {
            self.database
                .collection::<Document>(source)
                .create_index(
                    IndexModel::builder()
                        .keys(doc! { "_audit_outbox.next_attempt_at": 1 })
                        .options(IndexOptions::builder().sparse(true).build())
                        .build(),
                )
                .await?;
        }
        self.database
            .collection::<Document>("audit_worker_status")
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "expires_at": 1 })
                    .options(IndexOptions::builder().expire_after(Duration::ZERO).build())
                    .build(),
            )
            .await?;
        Ok(())
    }

    pub fn start(self: &Arc<Self>) -> tokio::task::JoinHandle<()> {
        let service = self.clone();
        tokio::spawn(async move {
            loop {
                let worker = service.clone();
                if tokio::spawn(async move { worker.run().await })
                    .await
                    .is_err()
                {
                    service
                        .monitor
                        .worker_errors
                        .fetch_add(1, Ordering::Relaxed);
                    eprintln!("audit_alert severity=critical reason=WORKER_PANIC");
                }
                tokio::time::sleep(Duration::from_millis(service.config.poll_interval_ms)).await;
            }
        })
    }

    async fn run(&self) {
        let mut was_unhealthy = false;
        let mut last_alert = 0_i64;
        loop {
            let (files, corrupt, oldest_spool) = match self.spool_files().await {
                Ok(result) => result,
                Err(_) => {
                    self.monitor.worker_errors.fetch_add(1, Ordering::Relaxed);
                    (Vec::new(), 1, None)
                }
            };
            let indexes_ready = matches!(
                tokio::time::timeout(self.timeout(), self.ensure_indexes()).await,
                Ok(Ok(()))
            );
            let mut scan_ok = indexes_ready && self.import_spool(&files).await.is_ok();
            for source in audit_outbox::SOURCES {
                if !indexes_ready {
                    break;
                }
                if self.deliver_source(source).await.is_err() {
                    scan_ok = false;
                    self.monitor.worker_errors.fetch_add(1, Ordering::Relaxed);
                    break;
                }
            }
            let (files, corrupt, oldest_spool) = match self.spool_files().await {
                Ok(result) => result,
                Err(_) => {
                    scan_ok = false;
                    (files, corrupt, oldest_spool)
                }
            };
            self.monitor.update(
                self.queue_stats(files.len() as u64, corrupt, oldest_spool, scan_ok)
                    .await,
            );
            let status = self.monitor.status();
            if let Ok(mut document) = bson::serialize_to_document(&status) {
                document.insert(
                    "expires_at",
                    DateTime::from_millis((chrono::Utc::now().timestamp() + 86400) * 1000),
                );
                let result = tokio::time::timeout(
                    self.timeout(),
                    self.database
                        .collection::<Document>("audit_worker_status")
                        .replace_one(doc! { "_id": &self.monitor.instance_id }, document)
                        .upsert(true),
                )
                .await;
                if !matches!(result, Ok(Ok(_))) {
                    self.monitor.worker_errors.fetch_add(1, Ordering::Relaxed);
                }
            }
            let now = chrono::Utc::now().timestamp();
            if (!status.healthy
                && (!was_unhealthy
                    || now - last_alert >= self.config.alert_interval_seconds as i64))
                || (status.healthy && was_unhealthy)
            {
                eprintln!(
                    "audit_alert healthy={} reasons={} pending={} spool_pending={} instance_id={}",
                    status.healthy,
                    status.reasons.join(","),
                    status
                        .queue
                        .database_pending
                        .map(|value| value.to_string())
                        .unwrap_or_else(|| "unknown".to_owned()),
                    status.queue.spool_pending,
                    self.monitor.instance_id
                );
                if let Some(url) = &self.config.alert_webhook_url {
                    if !self
                        .http
                        .post(url.clone())
                        .json(&status)
                        .send()
                        .await
                        .is_ok_and(|response| response.status().is_success())
                    {
                        self.monitor
                            .webhook_failures
                            .fetch_add(1, Ordering::Relaxed);
                        eprintln!(
                            "audit_alert reason=WEBHOOK_DELIVERY_FAILED instance_id={}",
                            self.monitor.instance_id
                        );
                    }
                }
                last_alert = now;
            }
            was_unhealthy = !status.healthy;
            tokio::time::sleep(Duration::from_millis(self.config.poll_interval_ms)).await;
        }
    }

    fn timeout(&self) -> Duration {
        Duration::from_millis(self.config.operation_timeout_ms)
    }

    async fn spool_files(&self) -> Result<(Vec<PathBuf>, u64, Option<i64>), ()> {
        let dir = self.config.spool_dir.clone();
        tokio::task::spawn_blocking(move || {
            let mut files = Vec::new();
            let mut corrupt = 0;
            let mut oldest = None;
            for entry in fs::read_dir(dir).map_err(|_| ())? {
                let entry = entry.map_err(|_| ())?;
                if !entry.file_type().map_err(|_| ())?.is_file() {
                    continue;
                }
                let path = entry.path();
                let pending = path.extension().is_some_and(|ext| ext == "pending");
                if !pending && !path.extension().is_some_and(|ext| ext == "bson") {
                    continue;
                }
                if pending
                    && entry
                        .metadata()
                        .map_err(|_| ())?
                        .modified()
                        .map_err(|_| ())?
                        .elapsed()
                        .unwrap_or_default()
                        < Duration::from_secs(60)
                {
                    continue;
                }
                let bytes = match fs::read(&path) {
                    Ok(bytes) => bytes,
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                    Err(_) => {
                        corrupt += 1;
                        continue;
                    }
                };
                match Some(bytes).and_then(|bytes| {
                    bson::deserialize_from_slice::<AuditEventDocument>(&bytes)
                        .map(AuditEvent::from)
                        .ok()
                }) {
                    Some(event) => {
                        oldest = Some(oldest.map_or(event.occurred_at.timestamp(), |at: i64| {
                            at.min(event.occurred_at.timestamp())
                        }));
                        files.push((event.occurred_at.timestamp(), path));
                    }
                    None => corrupt += 1,
                }
            }
            files.sort();
            Ok((
                files.into_iter().map(|(_, path)| path).collect(),
                corrupt,
                oldest,
            ))
        })
        .await
        .map_err(|_| ())?
    }

    async fn import_spool(&self, files: &[PathBuf]) -> Result<(), ()> {
        let outbox = self.database.collection::<Document>("audit_outbox");
        for path in files.iter().take(self.config.batch_size as usize) {
            let path = path.clone();
            let read_path = path.clone();
            let event = tokio::task::spawn_blocking(move || {
                fs::read(read_path).ok().and_then(|bytes| {
                    bson::deserialize_from_slice::<AuditEventDocument>(&bytes)
                        .map(AuditEvent::from)
                        .ok()
                })
            })
            .await
            .map_err(|_| ())?;
            let Some(event) = event else {
                continue;
            };
            let entry = audit_outbox::entry(&event).map_err(|_| ())?;
            tokio::time::timeout(
                self.timeout(),
                outbox
                    .update_one(
                        doc! { "_id": &event.id },
                        doc! { "$setOnInsert": { "_audit_outbox": [entry] } },
                    )
                    .upsert(true),
            )
            .await
            .map_err(|_| ())?
            .map_err(|_| ())?;
            tokio::task::spawn_blocking(move || match fs::remove_file(path) {
                Ok(()) => Ok(()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(_) => Err(()),
            })
            .await
            .map_err(|_| ())??;
        }
        Ok(())
    }

    async fn deliver_source(&self, source: &str) -> Result<(), ()> {
        let collection = self.database.collection::<Document>(source);
        let mut cursor = tokio::time::timeout(
            self.timeout(),
            collection
                .find(doc! { "_audit_outbox.next_attempt_at": { "$lte": DateTime::now() } })
                .sort(doc! { "_audit_outbox.next_attempt_at": 1 })
                .limit(self.config.batch_size as i64),
        )
        .await
        .map_err(|_| ())?
        .map_err(|_| ())?;
        let mut processed = 0;
        while tokio::time::timeout(self.timeout(), cursor.advance())
            .await
            .map_err(|_| ())?
            .map_err(|_| ())?
        {
            let document = cursor.deserialize_current().map_err(|_| ())?;
            let source_id = document.get("_id").ok_or(())?.clone();
            for value in document.get_array("_audit_outbox").map_err(|_| ())? {
                let entry = value.as_document().ok_or(())?;
                if entry.get_datetime("next_attempt_at").map_err(|_| ())? > &DateTime::now() {
                    continue;
                }
                let mut event = entry.get_document("event").map_err(|_| ())?.clone();
                let id = event.get_str("id").map_err(|_| ())?.to_owned();
                event.insert("recorded_at", DateTime::now());
                let result = tokio::time::timeout(
                    self.timeout(),
                    self.collection
                        .update_one(doc! { "id": &id }, doc! { "$setOnInsert": event })
                        .upsert(true),
                )
                .await;
                if !matches!(result, Ok(Ok(_))) {
                    self.monitor
                        .delivery_failures
                        .fetch_add(1, Ordering::Relaxed);
                    self.retry(
                        &collection,
                        &source_id,
                        &id,
                        entry.get_i64("attempts").unwrap_or(0),
                        "DELIVERY_FAILED",
                    )
                    .await?;
                    return Err(());
                }
                let acknowledged = tokio::time::timeout(
                    self.timeout(),
                    collection.update_one(
                        doc! { "_id": source_id.clone() },
                        doc! { "$pull": { "_audit_outbox": { "event.id": &id } } },
                    ),
                )
                .await;
                if !matches!(acknowledged, Ok(Ok(_))) {
                    self.monitor
                        .delivery_failures
                        .fetch_add(1, Ordering::Relaxed);
                    self.retry(
                        &collection,
                        &source_id,
                        &id,
                        entry.get_i64("attempts").unwrap_or(0),
                        "ACKNOWLEDGEMENT_FAILED",
                    )
                    .await?;
                    return Err(());
                }
                self.monitor.delivered.fetch_add(1, Ordering::Relaxed);
                self.monitor
                    .last_delivery_at
                    .store(chrono::Utc::now().timestamp() as u64, Ordering::Relaxed);
                processed += 1;
                if processed >= self.config.batch_size {
                    break;
                }
            }
            if processed >= self.config.batch_size {
                break;
            }
        }
        if source == "refresh_sessions" {
            tokio::time::timeout(self.timeout(), collection.update_many(doc! { "_audit_outbox.0": { "$exists": false }, "purge_at": { "$exists": false } },
                vec![doc! { "$set": { "purge_at": { "$toDate": { "$multiply": ["$expires_at", 1000] } } } }])).await.map_err(|_| ())?.map_err(|_| ())?;
        } else if source == "audit_outbox" {
            tokio::time::timeout(
                self.timeout(),
                collection.delete_many(doc! { "_audit_outbox": { "$size": 0 } }),
            )
            .await
            .map_err(|_| ())?
            .map_err(|_| ())?;
        }
        Ok(())
    }

    async fn retry(
        &self,
        collection: &Collection<Document>,
        source_id: &Bson,
        id: &str,
        previous_attempts: i64,
        reason: &str,
    ) -> Result<(), ()> {
        let attempts = previous_attempts.max(0).saturating_add(1);
        let delay = self
            .config
            .retry_base_ms
            .saturating_mul(1_u64 << (attempts - 1).min(20) as u32)
            .min(self.config.retry_max_ms);
        let jitter = u64::from(Sha256::digest(id.as_bytes())[0]) * delay / 1024;
        let delay = (delay + jitter).min(self.config.retry_max_ms);
        let next = DateTime::from_millis(
            DateTime::now()
                .timestamp_millis()
                .saturating_add(delay as i64),
        );
        tokio::time::timeout(self.timeout(), collection.update_one(doc! { "_id": source_id.clone(), "_audit_outbox.event.id": id }, doc! {
            "$inc": { "_audit_outbox.$.attempts": 1_i64 },
            "$set": { "_audit_outbox.$.next_attempt_at": next, "_audit_outbox.$.last_error": reason }
        })).await.map_err(|_| ())?.map_err(|_| ())?;
        Ok(())
    }

    async fn queue_stats(
        &self,
        spool_pending: u64,
        corrupt: u64,
        oldest_spool: Option<i64>,
        mut scan_ok: bool,
    ) -> QueueStats {
        let mut pending = 0_u64;
        let mut max_attempts = 0_u64;
        let mut max_document_pending = 0_u64;
        let mut oldest = oldest_spool;
        let mut known = true;
        for source in audit_outbox::SOURCES {
            let result = tokio::time::timeout(self.timeout(), async {
                let mut cursor = self.database.collection::<Document>(source).aggregate(vec![
                    doc! { "$match": { "_audit_outbox.0": { "$exists": true } } },
                    doc! { "$set": { "pending_count": { "$size": "$_audit_outbox" } } },
                    doc! { "$unwind": "$_audit_outbox" },
                    doc! { "$group": { "_id": null, "pending": { "$sum": 1_i64 }, "oldest": { "$min": "$_audit_outbox.created_at" },
                        "attempts": { "$max": "$_audit_outbox.attempts" }, "max_document_pending": { "$max": "$pending_count" } } }
                ]).await?;
                if cursor.advance().await? { cursor.deserialize_current().map(Some).map_err(mongodb::error::Error::custom) } else { Ok(None) }
            }).await;
            match result {
                Ok(Ok(Some(row))) => {
                    pending += integer(&row, "pending");
                    max_attempts = max_attempts.max(integer(&row, "attempts"));
                    max_document_pending =
                        max_document_pending.max(integer(&row, "max_document_pending"));
                    if let Ok(at) = row.get_datetime("oldest") {
                        let at = at.timestamp_millis() / 1000;
                        oldest = Some(oldest.map_or(at, |value| value.min(at)));
                    }
                }
                Ok(Ok(None)) => (),
                _ => {
                    known = false;
                    scan_ok = false;
                    break;
                }
            }
        }
        QueueStats {
            spool_pending,
            database_pending: known.then_some(pending),
            oldest_pending_seconds: oldest
                .map(|at| chrono::Utc::now().timestamp().saturating_sub(at).max(0) as u64),
            max_attempts,
            max_document_pending,
            corrupt_spool_files: corrupt,
            scan_ok,
            scanned_at: Some(chrono::Utc::now().timestamp()),
        }
    }
}

fn integer(document: &Document, key: &str) -> u64 {
    match document.get(key) {
        Some(Bson::Int64(value)) => (*value).max(0) as u64,
        Some(Bson::Int32(value)) => (*value).max(0) as u64,
        _ => 0,
    }
}

fn workspace_filter(workspace_id: &str, action_prefix: Option<&str>) -> Document {
    let mut actions = doc! {
            "$nin": [
                "workspace.access",
                "workflow.access",
                "execution.access",
                "task.access",
                "credential.access",
                "analytics.access",
                "api.request"
            ],
            "$not": {"$regex": r"^notification\."}
    };
    if let Some(prefix) = action_prefix {
        actions.insert("$regex", format!(r"^{prefix}\."));
    }
    doc! {"workspace_id": workspace_id, "action": actions}
}

#[async_trait]
impl AuditLog for MongoAuditLog {
    async fn watch_updates(
        &self,
        actor: crate::shared::types::id::UserId,
        workspace: Option<crate::shared::types::id::WorkspaceId>,
        workflow: Option<crate::shared::types::id::WorkflowId>,
    ) -> Result<UpdateStream, String> {
        use crate::modules::audit::domain::action;
        use mongodb::options::FullDocumentType;
        let canvas_workflow = workflow.map(|workflow| workflow.to_string());

        let mut collections = vec!["notifications"];
        let mut sources = vec![doc! {
            "ns.coll": "notifications",
            "fullDocument.recipient_id": actor.to_string(),
            "fullDocument.in_app": {"$ne": false},
            "$or": [
                {"operationType": {"$in": ["insert", "replace"]}},
                {"updateDescription.updatedFields.read_at": {"$exists": true}},
                {"updateDescription.updatedFields.deleted": {"$exists": true}},
            ],
        }];
        if let Some(workspace) = workspace {
            let id = workspace.to_string();
            if let Some(workflow) = workflow {
                collections.push("workflows");
                sources.push(doc! {
                    "ns.coll": "workflows",
                    "fullDocument.workspace_id": &id,
                    "fullDocument.id": workflow.to_string(),
                    "fullDocument.deleted": false,
                    "updateDescription.updatedFields.canvas_update_revision": {"$exists": true},
                });
            }
            collections.extend(["audit_events", "executions", "tasks", "webhook_deliveries"]);
            sources.extend([
                doc! {
                    "ns.coll": "audit_events", "operationType": "insert",
                    "fullDocument.workspace_id": &id,
                    "fullDocument.action": {
                        "$nin": ["api.request", "workspace.access", "workflow.access", "execution.access", "task.access", "credential.access", "analytics.access"],
                        "$not": {"$regex": r"^notification\."},
                    },
                },
                doc! {
                    "ns.coll": {"$in": ["executions", "tasks"]},
                    "fullDocument.workspace_id": &id,
                    "$or": [
                        {"operationType": {"$in": ["insert", "replace"]}},
                        {"updateDescription.updatedFields.revision": {"$exists": true}},
                        {"updateDescription.updatedFields.active_execution_count": {"$exists": true}},
                    ],
                },
                doc! {
                    "ns.coll": "webhook_deliveries", "fullDocument.workspace_id": &id,
                },
            ]);
        }
        let cursor = self.database.watch().pipeline([
            doc! {"$match": {"ns.coll": {"$in": collections}, "operationType": {"$in": ["insert", "update", "replace"]}}},
            doc! {"$match": {"$or": sources}},
            doc! {"$project": {"operationType": 1, "ns": 1, "fullDocument.action": 1,
                "fullDocument.metadata.workflow_id": 1, "fullDocument.canvas_update": 1}},
        ])
        .full_document(FullDocumentType::UpdateLookup)
        .max_await_time(Duration::from_secs(10))
        .await.map_err(|_| "UPDATE_STREAM_UNAVAILABLE".to_owned())?;

        Ok(Box::pin(futures_util::stream::unfold(
            (cursor, canvas_workflow),
            |(mut cursor, canvas_workflow)| async move {
                if !cursor.is_alive() {
                    return None;
                }
                let update = cursor
                    .next_if_any()
                    .await
                    .map(|event| {
                        event.and_then(|event| {
                            let namespace = event.ns?.coll?;
                            Some(match namespace.as_str() {
                                "notifications" => UpdateTopic::Inbox,
                                "executions" => UpdateTopic::Executions,
                                "tasks" => UpdateTopic::Tasks,
                                "webhook_deliveries" => UpdateTopic::Webhooks,
                                "workflows" => UpdateTopic::CanvasUpdated(bson::deserialize_from_document(
                                    event.full_document?
                                        .get_document("canvas_update").ok()?.clone(),
                                ).ok()?),
                                "audit_events" if event.full_document.as_ref().is_some_and(|document| {
                                    let Some(metadata) = document.get_document("metadata").ok() else { return false };
                                    canvas_workflow.as_deref().is_some_and(|id| {
                                        metadata.get_str("workflow_id").ok() == Some(id)
                                            && document.get_str("action").ok() == Some(action::WORKFLOW_CANVAS_UPDATED)
                                    })
                                }) => UpdateTopic::Activity,
                                "audit_events" => match event
                                    .full_document
                                    .as_ref()
                                    .and_then(|item| item.get_str("action").ok())
                                {
                                    Some(
                                        action::EXECUTION_COMPLETED
                                        | action::EXECUTION_FAILED
                                        | action::EXECUTION_CANCELLED,
                                    ) => UpdateTopic::ExecutionFinished,
                                    Some(value)
                                        if value.starts_with("workflow.")
                                            || value.starts_with("workspace.folder_") =>
                                    {
                                        UpdateTopic::Workflows
                                    }
                                    Some(value)
                                        if value.starts_with("workspace.member_")
                                            || value.starts_with("workspace.role_")
                                            || value == action::WORKSPACE_OWNERSHIP_TRANSFERRED =>
                                    {
                                        UpdateTopic::Members
                                    }
                                    Some(value) if value.starts_with("credential.") => {
                                        UpdateTopic::Credentials
                                    }
                                    _ => UpdateTopic::Activity,
                                },
                                _ => return None,
                            })
                        })
                    })
                    .map_err(|_| "UPDATE_STREAM_UNAVAILABLE".to_owned());
                Some((update, (cursor, canvas_workflow)))
            },
        )))
    }

    async fn list_workspace(
        &self,
        workspace_id: &str,
        workflow_id: Option<&str>,
        actions: Option<&[&str]>,
        limit: u32,
    ) -> Result<Vec<AuditEvent>, String> {
        let mut filter = workspace_filter(workspace_id, None);
        if let Some(workflow_id) = workflow_id {
            filter.insert(
                "$or",
                [
                    doc! { "target.resource_type": "workflow", "target.id": workflow_id },
                    doc! { "metadata.workflow_id": workflow_id },
                ],
            );
        }
        if let Some(actions) = actions {
            filter.insert("action", doc! { "$in": actions });
        }
        let mut cursor = self
            .collection
            .find(filter)
            .sort(doc! { "occurred_at": -1, "id": -1 })
            .limit(i64::from(limit.clamp(1, 100)))
            .await
            .map_err(|_| "AUDIT_STORAGE_UNAVAILABLE".to_owned())?;
        let mut events = Vec::new();
        while let Some(document) = cursor
            .try_next()
            .await
            .map_err(|_| "AUDIT_STORAGE_UNAVAILABLE".to_owned())?
        {
            let event: AuditEventDocument = bson::deserialize_from_document(document)
                .map_err(|_| "AUDIT_STORAGE_UNAVAILABLE".to_owned())?;
            events.push(event.into());
        }
        Ok(events)
    }

    async fn workspace_activity_page(
        &self,
        workspace_ids: &[String],
        action_prefix: Option<&str>,
        page: Option<u32>,
        limit: u32,
    ) -> Result<(Vec<AuditEvent>, u64), String> {
        let mut filter = workspace_filter("", action_prefix);
        if let [workspace_id] = workspace_ids {
            filter.insert("workspace_id", workspace_id);
        } else {
            filter.insert("workspace_id", doc! {"$in": workspace_ids});
        }
        let timeout = Duration::from_secs(5);
        let offset = page.map_or(0, |page| u64::from(page - 1) * u64::from(limit));
        let records = async {
            self.collection.clone_with_type::<AuditEventDocument>()
                .find(filter.clone())
                .sort(doc! {"occurred_at": -1, "id": -1})
                .skip(offset)
                .limit(i64::from(limit))
                .max_time(timeout)
                .await?
                .try_collect::<Vec<_>>()
                .await
        };
        let count = async {
            match page {
                Some(_) => self.collection.count_documents(filter.clone()).max_time(timeout).await,
                None => Ok(0),
            }
        };
        let (records, total) = tokio::try_join!(records, count)
            .map_err(|_| "AUDIT_STORAGE_UNAVAILABLE".to_owned())?;
        Ok((records.into_iter().map(Into::into).collect(), total))
    }

    async fn record(&self, event: &AuditEvent) -> Result<(), String> {
        let dir = self.config.spool_dir.clone();
        let event = event.clone();
        let result = tokio::task::spawn_blocking(move || -> std::io::Result<()> {
            let name = hex::encode(Sha256::digest(event.id.as_bytes()));
            let destination = dir.join(format!("{name}.bson"));
            let temporary = dir.join(format!("{name}-{}.pending", ulid::Ulid::generate()));
            let bytes = bson::serialize_to_vec(&AuditEventDocument::from(&event))
                .map_err(std::io::Error::other)?;
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temporary)?;
            file.write_all(&bytes)?;
            file.sync_all()?;
            drop(file);
            if destination.exists() {
                fs::remove_file(&temporary)?;
            } else {
                fs::rename(&temporary, &destination)?;
            }
            #[cfg(unix)]
            fs::File::open(&dir)?.sync_all()?;
            Ok(())
        })
        .await;
        if !matches!(result, Ok(Ok(()))) {
            self.monitor
                .enqueue_failures
                .fetch_add(1, Ordering::Relaxed);
            self.monitor
                .last_enqueue_failure_at
                .store(chrono::Utc::now().timestamp() as u64, Ordering::Relaxed);
            return Err("AUDIT_SPOOL_WRITE_FAILED".to_owned());
        }
        Ok(())
    }
}
