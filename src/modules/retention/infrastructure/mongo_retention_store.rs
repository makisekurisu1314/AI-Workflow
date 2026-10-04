use crate::modules::retention::{
    application::RetentionStore,
    domain::{ArchiveCandidate, ArchiveReceipt, ArchiveSource},
};
use crate::{
    app::config::retention::RetentionConfig, platform::workspace_transaction::WorkspaceTransaction,
};
use mongodb::{
    Database, IndexModel,
    bson::{self, Document, doc},
};

pub struct MongoRetentionStore {
    database: Database,
}

impl MongoRetentionStore {
    pub fn new(database: Database) -> Self {
        Self { database }
    }

    pub async fn ensure_indexes(&self) -> mongodb::error::Result<()> {
        for (collection, keys) in [
            (
                "executions",
                doc! {"archived":1,"status":1,"task_id":1,"finished_at":1,"id":1},
            ),
            ("audit_events", doc! {"archived":1,"occurred_at":1,"id":1}),
        ] {
            self.database
                .collection::<Document>(collection)
                .create_index(IndexModel::builder().keys(keys).build())
                .await?;
        }
        Ok(())
    }

    fn filter(source: ArchiveSource, config: &RetentionConfig) -> Document {
        let now = chrono::Utc::now();
        let mut filter = doc! {"archived":{"$ne":true},"_audit_outbox.0":{"$exists":false}};
        match source {
            ArchiveSource::Execution => {
                filter.insert("status", doc! {"$in":["completed","failed","cancelled"]});
                filter.insert("task_id", bson::Bson::Null);
                filter.insert("finished_at", doc! {"$type":"date","$lt":bson::DateTime::from_chrono(now-chrono::Duration::days(config.execution_days as i64))});
            }
            ArchiveSource::Audit => {
                filter.insert("occurred_at", doc! {"$type":"date","$lt":bson::DateTime::from_chrono(now-chrono::Duration::days(config.audit_days as i64))});
            }
        }
        filter
    }

    fn payload(
        source: ArchiveSource,
        record: Document,
        snapshot: Option<Document>,
    ) -> Result<Vec<u8>, &'static str> {
        doc! {"schema_version":1,"source":source.collection(),"record":record,"snapshot":snapshot}
            .to_vec()
            .map_err(|_| "RETENTION_SERIALIZATION_FAILED")
    }
}

#[async_trait::async_trait]
impl RetentionStore for MongoRetentionStore {
    async fn candidates(
        &self,
        config: &RetentionConfig,
    ) -> Result<Vec<ArchiveCandidate>, &'static str> {
        let mut candidates = Vec::new();
        for source in [ArchiveSource::Execution, ArchiveSource::Audit] {
            let mut cursor = self
                .database
                .collection::<Document>(source.collection())
                .find(Self::filter(source, config))
                .sort(doc! {"id":1})
                .limit(config.batch_size as i64)
                .max_time(std::time::Duration::from_secs(10))
                .await
                .map_err(|_| "RETENTION_SCAN_FAILED")?;
            while cursor
                .advance()
                .await
                .map_err(|_| "RETENTION_SCAN_FAILED")?
            {
                let record = cursor
                    .deserialize_current()
                    .map_err(|_| "RETENTION_SCAN_FAILED")?;
                let id = record
                    .get_str("id")
                    .map_err(|_| "RETENTION_INVALID_RECORD")?
                    .to_owned();
                let snapshot = if matches!(source, ArchiveSource::Execution) {
                    Some(self.database.collection::<Document>("execution_snapshots")
                        .find_one(doc! {"execution_id":&id,"workflow_id":record.get_str("workflow_id").map_err(|_| "RETENTION_INVALID_RECORD")?,"workspace_id":record.get_str("workspace_id").map_err(|_| "RETENTION_INVALID_RECORD")?})
                        .await.map_err(|_| "RETENTION_SCAN_FAILED")?.ok_or("RETENTION_SNAPSHOT_MISSING")?)
                } else {
                    None
                };
                candidates.push(ArchiveCandidate {
                    source,
                    id,
                    bytes: Self::payload(source, record, snapshot)?,
                });
            }
        }
        Ok(candidates)
    }

    async fn compact(
        &self,
        candidate: &ArchiveCandidate,
        receipt: &ArchiveReceipt,
    ) -> Result<bool, &'static str> {
        let mut session = WorkspaceTransaction::new(self.database.clone())
            .begin()
            .await
            .map_err(|_| "RETENTION_TRANSACTION_FAILED")?;
        let collection = self
            .database
            .collection::<Document>(candidate.source.collection());
        let filter =
            doc! {"id":&candidate.id,"archived":{"$ne":true},"_audit_outbox.0":{"$exists":false}};
        let Some(mut record) = collection
            .find_one(filter.clone())
            .session(&mut session)
            .await
            .map_err(|_| "RETENTION_STORAGE_FAILED")?
        else {
            return Ok(false);
        };
        let snapshot = if matches!(candidate.source, ArchiveSource::Execution) {
            if !matches!(
                record.get_str("status").ok(),
                Some("completed" | "failed" | "cancelled")
            ) || !matches!(record.get("task_id"), None | Some(bson::Bson::Null))
            {
                return Ok(false);
            }
            self.database
                .collection::<Document>("execution_snapshots")
                .find_one(doc! {"execution_id":&candidate.id})
                .session(&mut session)
                .await
                .map_err(|_| "RETENTION_STORAGE_FAILED")?
        } else {
            None
        };
        if Self::payload(candidate.source, record.clone(), snapshot.clone())? != candidate.bytes {
            return Ok(false);
        }
        match candidate.source {
            ArchiveSource::Execution => {
                if let Some(bson::Bson::Array(nodes)) = record.get_mut("nodes") {
                    for node in nodes {
                        if let bson::Bson::Document(node) = node {
                            node.insert("outputs", doc! {});
                        }
                    }
                }
                record.insert("estimate", bson::Bson::Null);
                record.insert("input", doc! {});
                let snapshot = snapshot.ok_or("RETENTION_SNAPSHOT_MISSING")?;
                let deleted = self.database.collection::<Document>("execution_snapshots").delete_one(doc! {"_id":snapshot.get("_id").ok_or("RETENTION_INVALID_RECORD")?.clone(),"execution_id":&candidate.id}).session(&mut session).await.map_err(|_| "RETENTION_STORAGE_FAILED")?;
                if deleted.deleted_count != 1 {
                    return Ok(false);
                }
            }
            ArchiveSource::Audit => {
                record = doc! {"_id":record.get("_id").ok_or("RETENTION_INVALID_RECORD")?.clone(),"id":&candidate.id,"occurred_at":record.get("occurred_at").ok_or("RETENTION_INVALID_RECORD")?.clone()};
            }
        }
        record.insert("archived", true);
        record.insert("archived_at", bson::DateTime::now());
        record.insert(
            "archive",
            bson::serialize_to_bson(receipt).map_err(|_| "RETENTION_SERIALIZATION_FAILED")?,
        );
        let changed = collection
            .replace_one(filter, record)
            .session(&mut session)
            .await
            .map_err(|_| "RETENTION_STORAGE_FAILED")?;
        if changed.matched_count != 1 {
            return Ok(false);
        }
        WorkspaceTransaction::commit(&mut session)
            .await
            .map_err(|_| "RETENTION_COMMIT_FAILED")?;
        Ok(true)
    }
}
