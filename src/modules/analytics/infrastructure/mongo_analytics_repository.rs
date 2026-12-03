use crate::modules::workspace::infrastructure::bson_models::WorkspaceDocument;
use crate::{
    modules::{
        analytics::{
            application::analytics_repository::{AnalyticsError as Error, AnalyticsRepository},
            domain::{AnalyticsAggregate, AnalyticsInterval, AnalyticsRange, AnalyticsRow},
        },
        workspace::domain::WorkspacePermission as Permission,
    },
    shared::types::id::{UserId, WorkflowId, WorkspaceId},
};
use mongodb::{
    Database, IndexModel,
    bson::{self, Bson, Document, doc},
};

pub struct MongoAnalyticsRepository {
    database: Database,
}
fn storage(_: mongodb::error::Error) -> Error {
    Error::Storage
}
impl MongoAnalyticsRepository {
    pub fn from_database(database: Database) -> Self {
        Self { database }
    }
    pub async fn ensure_indexes(&self) -> mongodb::error::Result<()> {
        for keys in [
            doc! {"workspace_id":1,"created_at":1},
            doc! {"workspace_id":1,"workflow_id":1,"created_at":1},
            doc! {"workspace_id":1,"workflow_id":1,"entry_node_id":1,"created_at":1},
            doc! {"workspace_id":1,"workflow_id":1,"version":1,"created_at":1},
        ] {
            self.database
                .collection::<Document>("executions")
                .create_index(IndexModel::builder().keys(keys).build())
                .await?;
        }
        Ok(())
    }
    async fn scoped_pipeline(
        &self,
        actor: UserId,
        workspace: Option<WorkspaceId>,
        workflow: Option<WorkflowId>,
        range: &AnalyticsRange,
        include_nodes: bool,
    ) -> Result<(WorkspaceId, Vec<Document>), Error> {
        let workspace_id = if let Some(workflow) = workflow {
            #[derive(serde::Deserialize)]
            struct WorkflowScope {
                workspace_id: WorkspaceId,
            }
            let parent = self
                .database
                .collection::<WorkflowScope>("workflows")
                .find_one(doc! {"id":workflow.to_string(),"deleted":false})
                .projection(doc! {"workspace_id": 1, "_id": 0})
                .await
                .map_err(storage)?
                .ok_or(Error::NotFound)?;
            if workspace.is_some_and(|id| id != parent.workspace_id) {
                return Err(Error::NotFound);
            }
            parent.workspace_id
        } else {
            workspace.ok_or(Error::InvalidInput)?
        };
        let scope = self
            .database
            .collection::<WorkspaceDocument>("workspaces")
            .find_one(
                doc! {"id":workspace_id.to_string(),"deleted":false,"members":actor.to_string()},
            )
            .await
            .map(|record| record.map(WorkspaceDocument::into_domain))
            .map_err(storage)?
            .ok_or(Error::NotFound)?;
        if !scope.can(actor, Permission::ReadWorkflows) {
            return Err(Error::Forbidden);
        }
        if range.mode == crate::modules::execution::domain::execution::ExecutionMode::Draft
            && !scope.can(actor, Permission::UpdateWorkflows)
        {
            return Err(Error::Forbidden);
        }
        let mut filter = doc! {"mode":bson::serialize_to_bson(&range.mode).map_err(|_|Error::Storage)?,"workspace_id":workspace_id.to_string(),"created_at":{"$gte":bson::DateTime::from_chrono(range.from),"$lt":bson::DateTime::from_chrono(range.to)}};
        if let Some(workflow) = workflow {
            filter.insert("workflow_id", workflow.to_string());
        }
        if let Some(entry) = range.entry_node_id {
            filter.insert("entry_node_id", entry.to_string());
        }
        if let Some(version) = range.version {
            filter.insert("version", i64::from(version));
        }
        let mut task_filter = doc! {"workspace_id":workspace_id.to_string(),"$expr":{"$eq":["$workflow_id","$$workflow"]}};
        if !scope.can(actor, Permission::ManageTasks) {
            let mut allowed = Vec::new();
            if scope.can(actor, Permission::WorkTasks) {
                allowed.push(doc! {"assigned_to":actor.to_string()});
            }
            if scope.can(actor, Permission::ReviewTasks) {
                allowed.push(doc! {"reviewer_id":actor.to_string()});
            }
            if allowed.is_empty() {
                task_filter.insert("id", Bson::Null);
            } else {
                task_filter.insert("$or", allowed);
            }
        }
        let mut projection = doc! {"workflow_id":1,"task_id":1,"created_at":1,"finished_at":1,"status":1,"version":1,"source_revision":1};
        if include_nodes {
            for field in [
                "nodes.node_id",
                "nodes.status",
                "nodes.started_at",
                "nodes.finished_at",
                "nodes.reused_from",
            ] {
                projection.insert(field, 1);
            }
        }
        let pipeline = vec![
            doc! {"$match":filter},
            doc! {"$project":projection},
            doc! {"$lookup":{"from":"workflows","localField":"workflow_id","foreignField":"id","pipeline":[{"$match":{"workspace_id":workspace_id.to_string(),"deleted":false}},{"$project":{"_id":1}}],"as":"_workflow"}},
            doc! {"$match":{"_workflow.0":{"$exists":true}}},
            doc! {"$lookup":{"from":"tasks","localField":"task_id","foreignField":"id","let":{"workflow":"$workflow_id"},"pipeline":[{"$match":task_filter},{"$project":{"_id":1}}],"as":"_task"}},
            doc! {"$match":{"$or":[{"task_id":null},{"_task.0":{"$exists":true}}]}},
        ];
        Ok((workspace_id, pipeline))
    }
}
#[async_trait::async_trait]
impl AnalyticsRepository for MongoAnalyticsRepository {
    async fn nodes(
        &self,
        actor: UserId,
        workflow: WorkflowId,
        range: &AnalyticsRange,
    ) -> Result<crate::modules::analytics::domain::NodePerformanceReport, Error> {
        use crate::modules::analytics::domain::{NodePerformance, NodePerformanceReport};
        let (workspace_id, mut pipeline) = self
            .scoped_pipeline(actor, None, Some(workflow), range, true)
            .await?;
        let duration = doc! {"$cond":[{"$and":[{"$in":["$nodes.status",["completed","failed","cancelled"]]},{"$eq":[{"$type":"$nodes.started_at"},"date"]},{"$eq":[{"$type":"$nodes.finished_at"},"date"]},{"$gte":["$nodes.finished_at","$nodes.started_at"]}]},{"$toDouble":{"$subtract":["$nodes.finished_at","$nodes.started_at"]}},null]};
        let mut group = doc! {"_id":{"version":"$version","source_revision":"$source_revision","node_id":"$nodes.node_id"},"total_runs":{"$sum":1_i64},"started_runs":{"$sum":{"$cond":[{"$eq":[{"$type":"$nodes.started_at"},"date"]},1_i64,0_i64]}},"duration_samples":{"$sum":{"$cond":[{"$ne":["$_duration",null]},1_i64,0_i64]}},"average_duration_ms":{"$avg":"$_duration"},"min_duration_ms":{"$min":"$_duration"},"max_duration_ms":{"$max":"$_duration"}};
        for status in [
            "pending",
            "running",
            "completed",
            "failed",
            "skipped",
            "cancelled",
        ] {
            group.insert(
                format!("{status}_runs"),
                doc! {"$sum":{"$cond":[{"$eq":["$nodes.status",status]},1_i64,0_i64]}},
            );
        }
        let draft =
            range.mode == crate::modules::execution::domain::execution::ExecutionMode::Draft;
        let definitions = if draft {
            "execution_snapshots"
        } else {
            "workflow_versions"
        };
        let field = if draft {
            "$source_revision"
        } else {
            "$version"
        };
        let value = if draft {
            "$_id.source_revision"
        } else {
            "$_id.version"
        };
        pipeline.extend([
            doc! {"$unwind":"$nodes"},
            doc! {"$match":{"nodes.reused_from":bson::Bson::Null}},
            doc! {"$set":{"_duration":duration}},
            doc! {"$group":group},
            doc! {"$sort":{"_id.version":1,"_id.source_revision":1,"_id.node_id":1}},
            doc! {"$limit":1001_i64},
            doc! {"$lookup":{
                "from":definitions,"let":{"version":value,"node":"$_id.node_id"},
                "pipeline":[
                    {"$match":{"workspace_id":workspace_id.to_string(),"workflow_id":workflow.to_string(),
                        "$expr":{"$and":[{"$eq":[field,"$$version"]},{"$in":["$$node","$nodes.id"]}]}}},
                    {"$limit":1},
                    {"$project":{"_id":0,"node":{"$arrayElemAt":["$nodes",{"$indexOfArray":["$nodes.id","$$node"]}]}}},
                    {"$project":{"name":"$node.name","node_type":"$node.node_type","node_type_version":"$node.node_type_version"}}
                ],"as":"_definition"
            }},
            doc! {"$set":{"version":"$_id.version","source_revision":"$_id.source_revision","node_id":"$_id.node_id","node_name":{"$ifNull":[{"$arrayElemAt":["$_definition.name",0]},null]},"node_type":{"$ifNull":[{"$arrayElemAt":["$_definition.node_type",0]},null]},"node_type_version":{"$ifNull":[{"$arrayElemAt":["$_definition.node_type_version",0]},null]},"failure_rate":{"$cond":[{"$gt":[{"$add":["$completed_runs","$failed_runs"]},0]},{"$divide":["$failed_runs",{"$add":["$completed_runs","$failed_runs"]}]},null]}}},
            doc! {"$unset":["_id","_definition"]},
        ]);
        let mut cursor = self
            .database
            .collection::<NodePerformance>("executions")
            .aggregate(pipeline)
            .max_time(std::time::Duration::from_secs(10))
            .await
            .map_err(storage)?;
        let mut nodes = Vec::new();
        while cursor.advance().await.map_err(storage)? {
            if nodes.len() >= 1000 {
                return Err(Error::InvalidInput);
            }
            nodes.push(
                bson::deserialize_from_document(cursor.deserialize_current().map_err(storage)?)
                    .map_err(|_| Error::Storage)?,
            );
        }
        Ok(NodePerformanceReport {
            entry_node_id: range.entry_node_id,
            mode: range.mode,
            workspace_id,
            workflow_id: workflow,
            version: range.version,
            from: range.from,
            to: range.to,
            nodes,
        })
    }

    async fn aggregate(
        &self,
        actor: UserId,
        workspace: Option<WorkspaceId>,
        workflow: Option<WorkflowId>,
        range: &AnalyticsRange,
        interval: Option<AnalyticsInterval>,
    ) -> Result<AnalyticsAggregate, Error> {
        let (workspace_id, mut pipeline) = self
            .scoped_pipeline(actor, workspace, workflow, range, false)
            .await?;
        let bucket = match interval {
            None => Bson::Null,
            Some(interval) => {
                let mut truncate =
                    doc! {"date":"$created_at","unit":interval.name(),"timezone":"UTC"};
                if matches!(interval, AnalyticsInterval::Week) {
                    truncate.insert("startOfWeek", "monday");
                }
                Bson::Document(doc! {"$dateTrunc":truncate})
            }
        };
        let duration = doc! {"$cond":[{"$and":[{"$in":["$status",["completed","failed","cancelled"]]},{"$eq":[{"$type":"$finished_at"},"date"]},{"$gte":["$finished_at","$created_at"]}]},{"$subtract":["$finished_at","$created_at"]},null]};
        pipeline.extend([
            doc! {"$set":{"_duration":duration}},
            doc! {"$group":{"_id":{"bucket":bucket,"status":"$status"},"count":{"$sum":1_i64},"duration_sum_ms":{"$sum":{"$ifNull":["$_duration",0]}},"duration_samples":{"$sum":{"$cond":[{"$ne":["$_duration",null]},1_i64,0_i64]}}}},
        ]);
        let mut cursor = self
            .database
            .collection::<Document>("executions")
            .aggregate(pipeline)
            .max_time(std::time::Duration::from_secs(10))
            .await
            .map_err(storage)?;
        let mut rows = Vec::new();
        while cursor.advance().await.map_err(storage)? {
            let row = cursor.deserialize_current().map_err(storage)?;
            let key = row.get_document("_id").map_err(|_| Error::Storage)?;
            let bucket = key.get_datetime("bucket").ok().map(|date| date.to_chrono());
            let duration_sum_ms = match row.get("duration_sum_ms") {
                Some(Bson::Int64(value)) => *value as f64,
                Some(Bson::Int32(value)) => f64::from(*value),
                Some(Bson::Double(value)) => *value,
                _ => return Err(Error::Storage),
            };
            rows.push(AnalyticsRow {
                bucket,
                status: key.get_str("status").map_err(|_| Error::Storage)?.into(),
                count: row.get_i64("count").map_err(|_| Error::Storage)?,
                duration_sum_ms,
                duration_samples: row
                    .get_i64("duration_samples")
                    .map_err(|_| Error::Storage)?,
            });
        }
        Ok(AnalyticsAggregate { workspace_id, rows })
    }
}
