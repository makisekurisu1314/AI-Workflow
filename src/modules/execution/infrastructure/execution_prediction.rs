use crate::modules::task::infrastructure::bson_models::TaskDocument;
use crate::modules::workflow::infrastructure::bson_models::WorkflowDocument;
use crate::modules::workflow::infrastructure::bson_models::WorkflowVersionDocument;
use crate::modules::workspace::infrastructure::bson_models::WorkspaceDocument;
use std::collections::HashMap;

use chrono::{DateTime, Utc};
use mongodb::{
    ClientSession,
    bson::{self, doc, serde_helpers::datetime},
};
use serde::Deserialize;
use serde_json::{Map, Value};
use serde_with::serde_as;

use crate::{
    modules::execution::infrastructure::mongo_execution_repository::{
        MongoExecutionRepository, storage,
    },
    platform::workspace_transaction::WorkspaceTransaction,
};
use crate::{
    modules::{
        execution::{
            application::execution_repository::ExecutionError as Error,
            domain::{
                execution::{ExecutionStatus, NodeStatus},
                prediction::{DurationEstimate, NodeEstimate, WorkflowEstimate, fingerprints},
            },
        },
        workflow::domain::version::WorkflowVersion,
        workspace::domain::WorkspacePermission as Permission,
    },
    shared::types::id::{ExecutionId, NodeId, TaskId, UserId, WorkflowId},
};

#[derive(Clone, Copy)]
pub(super) enum PredictionScope {
    Draft,
    Published,
    Task(TaskId, UserId),
}

impl PredictionScope {
    fn name(self) -> &'static str {
        match self {
            Self::Draft => "draft_workflow",
            Self::Published => "published_version",
            Self::Task(_, _) => "task_assignee",
        }
    }
}

#[serde_as]
#[derive(Deserialize)]
struct Sample {
    id: ExecutionId,
    source_revision: i64,
    input: Map<String, Value>,
    status: ExecutionStatus,
    #[serde_as(as = "datetime::FromChrono04DateTime")]
    created_at: DateTime<Utc>,
    #[serde_as(as = "Option<datetime::FromChrono04DateTime>")]
    finished_at: Option<DateTime<Utc>>,
    nodes: Vec<NodeSample>,
}

#[serde_as]
#[derive(Deserialize)]
struct NodeSample {
    node_id: NodeId,
    status: NodeStatus,
    error_code: Option<String>,
    #[serde_as(as = "Option<datetime::FromChrono04DateTime>")]
    started_at: Option<DateTime<Utc>>,
    #[serde_as(as = "Option<datetime::FromChrono04DateTime>")]
    finished_at: Option<DateTime<Utc>>,
}

#[derive(Default)]
struct NodeSamples {
    durations: Vec<i64>,
    failures: usize,
    timeouts: usize,
}

impl NodeSamples {
    fn add(&mut self, node: &NodeSample) {
        if node.status == NodeStatus::Completed {
            if let Some(duration) = node
                .started_at
                .zip(node.finished_at)
                .map(|(start, end)| (end - start).num_milliseconds())
                .filter(|duration| *duration >= 0)
            {
                self.durations.push(duration);
            }
        } else if node.status == NodeStatus::Failed {
            self.failures += 1;
            if node.error_code.as_deref() == Some("NODE_TIMEOUT") {
                self.timeouts += 1;
            }
        }
    }
}

impl MongoExecutionRepository {
    pub(super) async fn preview_published(
        &self,
        workflow: WorkflowId,
        actor: UserId,
        version: u32,
        task: Option<(TaskId, i64)>,
        entry_node_id: Option<crate::shared::types::id::NodeId>,
        input: Map<String, Value>,
    ) -> Result<WorkflowEstimate, Error> {
        let mut session = self.transaction.begin().await?;
        let parent = self
            .database
            .collection::<WorkflowDocument>("workflows")
            .find_one(doc! {"id":workflow.to_string(),"deleted":false})
            .session(&mut session)
            .await
            .map(|record| record.map(WorkflowDocument::into_domain))
            .map_err(storage)?
            .ok_or(Error::NotFound)?;
        let workspace = self.database.collection::<WorkspaceDocument>("workspaces")
            .find_one(doc! {"id":parent.workspace_id.to_string(),"deleted":false,"members":actor.to_string()})
            .session(&mut session).await.map(|record| record.map(WorkspaceDocument::into_domain)).map_err(storage)?.ok_or(Error::NotFound)?;
        let permission = if task.is_some() {
            Permission::WorkTasks
        } else {
            Permission::ExecuteWorkflows
        };
        if !workspace.can(actor, Permission::ReadWorkflows) || !workspace.can(actor, permission) {
            return Err(Error::Forbidden);
        }
        let scope = if let Some((id, revision)) = task {
            let assignment = self.database.collection::<TaskDocument>("tasks")
                .find_one(doc! {"id":id.to_string(),"workspace_id":parent.workspace_id.to_string(),"workflow_id":workflow.to_string(),"workflow_version":i64::from(version)})
                .session(&mut session).await.map(|record| record.map(TaskDocument::into_domain)).map_err(storage)?.ok_or(Error::NotFound)?;
            if assignment.assigned_to != actor {
                return Err(Error::Forbidden);
            }
            if assignment.revision != revision
                || !assignment.status.runnable()
                || assignment.active_execution_count != 0
            {
                return Err(Error::Conflict);
            }
            PredictionScope::Task(id, actor)
        } else {
            PredictionScope::Published
        };
        let snapshot = self.database.collection::<WorkflowVersionDocument>("workflow_versions")
            .find_one(doc! {"workflow_id":workflow.to_string(),"workspace_id":parent.workspace_id.to_string(),"version":i64::from(version)})
            .session(&mut session).await.map(|record| record.map(WorkflowVersionDocument::into_domain)).map_err(storage)?.ok_or(Error::NotFound)?;
        let (snapshot, _) =
            crate::modules::workflow::domain::entry::select(&snapshot, entry_node_id)
                .map_err(|_| Error::InvalidInput)?;
        if snapshot.nodes.is_empty()
            || snapshot
                .node_definitions
                .iter()
                .any(|definition| definition.execution.is_none())
        {
            return Err(Error::Unsupported);
        }
        if !snapshot.credential_ids.is_empty() && !workspace.can(actor, Permission::UseCredentials)
        {
            return Err(Error::Forbidden);
        }
        let result = self.predict(&snapshot, &input, &mut session, scope).await?;
        WorkspaceTransaction::commit(&mut session).await?;
        Ok(result)
    }
    pub(super) async fn predict_canvas(
        &self,
        workspace_id: crate::shared::types::id::WorkspaceId,
        actor: UserId,
        request: &crate::modules::execution::domain::canvas_estimate::CanvasEstimateRequest,
        types: &[crate::modules::node_catalog::domain::node_type::NodeType],
    ) -> Result<WorkflowEstimate, Error> {
        let workflow_id = request.workflow_id.ok_or(Error::InvalidInput)?;
        let mut session = self.transaction.begin().await?;
        let workspace = self
            .database
            .collection::<WorkspaceDocument>("workspaces")
            .find_one(
                doc! {"id":workspace_id.to_string(),"deleted":false,"members":actor.to_string()},
            )
            .session(&mut session)
            .await
            .map(|record| record.map(WorkspaceDocument::into_domain))
            .map_err(storage)?
            .ok_or(Error::NotFound)?;
        if !workspace.can(actor, Permission::ReadWorkflows)
            || !workspace.can(actor, Permission::UpdateWorkflows)
        {
            return Err(Error::Forbidden);
        }
        let parent = self.database.collection::<WorkflowDocument>("workflows")
            .find_one(doc! {"id":workflow_id.to_string(),"workspace_id":workspace_id.to_string(),"deleted":false})
            .session(&mut session).await.map(|record| record.map(WorkflowDocument::into_domain)).map_err(storage)?.ok_or(Error::NotFound)?;
        let canvas = request.workflow(workspace_id, actor, types);
        let snapshot = WorkflowVersion {
            summary: crate::modules::workflow::domain::version::WorkflowVersionSummary {
                workflow_id,
                workspace_id,
                version: 0,
                source_revision: parent.revision,
                published_revision: parent.revision,
                published_by: actor,
                published_at: bson::DateTime::now().to_chrono(),
                version_note: None,
                name: parent.name,
                description: parent.description,
            },
            nodes: canvas.nodes,
            edges: canvas.edges,
            variables: canvas.variables,
            inputs: canvas.inputs,

            node_definitions: types.to_vec(),
            credential_ids: vec![],
        };
        let result = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            self.predict_bounded(
                &snapshot,
                &request.input,
                &mut session,
                false,
                PredictionScope::Draft,
            ),
        )
        .await
        .map_err(|_| Error::Storage)??;
        WorkspaceTransaction::commit(&mut session).await?;
        Ok(result)
    }

    pub(super) async fn estimate_draft(
        &self,
        workflow: WorkflowId,
        actor: UserId,
        revision: i64,
        entry_node_id: Option<crate::shared::types::id::NodeId>,
        input: Map<String, Value>,
    ) -> Result<WorkflowEstimate, Error> {
        let mut session = self.transaction.begin().await?;
        let parent = self
            .database
            .collection::<WorkflowDocument>("workflows")
            .find_one(doc! {"id":workflow.to_string(),"deleted":false})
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
                Permission::ExecuteWorkflows,
                &mut session,
            )
            .await?;
        if !workspace.can(actor, Permission::UpdateWorkflows) {
            return Err(Error::Forbidden);
        }
        let snapshot = self
            .draft_snapshot(&parent, actor, revision, &workspace, &mut session)
            .await?;
        let (snapshot, _) =
            crate::modules::workflow::domain::entry::select(&snapshot, entry_node_id)
                .map_err(|_| Error::InvalidInput)?;
        if snapshot.nodes.is_empty()
            || snapshot
                .node_definitions
                .iter()
                .any(|definition| definition.execution.is_none())
        {
            return Err(Error::Unsupported);
        }
        let estimate = self
            .predict(&snapshot, &input, &mut session, PredictionScope::Draft)
            .await?;
        WorkspaceTransaction::commit(&mut session).await?;
        Ok(estimate)
    }

    pub(super) async fn predict(
        &self,
        snapshot: &WorkflowVersion,
        input: &Map<String, Value>,
        session: &mut ClientSession,
        scope: PredictionScope,
    ) -> Result<WorkflowEstimate, Error> {
        tokio::time::timeout(
            std::time::Duration::from_secs(10),
            self.predict_bounded(snapshot, input, session, true, scope),
        )
        .await
        .map_err(|_| Error::Storage)?
    }

    async fn predict_bounded(
        &self,
        snapshot: &WorkflowVersion,
        input: &Map<String, Value>,
        session: &mut ClientSession,
        exact_revision: bool,
        scope: PredictionScope,
    ) -> Result<WorkflowEstimate, Error> {
        let now = bson::DateTime::now().to_chrono();
        let from = now - chrono::Duration::days(self.prediction.lookback_days as i64);
        let minimum = self.prediction.minimum_samples as usize;
        let revision = snapshot.summary.source_revision;
        let current = fingerprints(snapshot, input);
        let mut cached = HashMap::new();

        let mut exact: HashMap<NodeId, NodeSamples> = HashMap::new();
        let mut compatible: HashMap<NodeId, NodeSamples> = HashMap::new();
        let mut exact_durations = Vec::new();
        let mut compatible_durations = Vec::new();
        let mut scanned = 0;
        let mut filter = doc! {
            "archived":{"$ne":true},
            "workspace_id":snapshot.summary.workspace_id.to_string(),
            "workflow_id":snapshot.summary.workflow_id.to_string(),"mode":"draft","task_id":null,
            "status":{"$in":["completed","failed"]},
            "created_at":{"$gte":bson::DateTime::from_chrono(from),"$lt":bson::DateTime::from_chrono(now)},
            "finished_at":{"$lte":bson::DateTime::from_chrono(now)}
        };
        filter.insert("nodes.node_id", doc! {"$all": snapshot.nodes.iter().map(|node| node.id.to_string()).collect::<Vec<_>>()});
        filter.insert("nodes", doc! {"$size": snapshot.nodes.len() as i64});
        if !matches!(scope, PredictionScope::Draft) {
            filter.insert("mode", "published");
            filter.insert("version", i64::from(snapshot.summary.version));
        }
        if let PredictionScope::Task(task, actor) = scope {
            filter.insert("task_id", task.to_string());
            filter.insert("started_by", actor.to_string());
        }
        let mut cursor = self.database.collection::<Sample>("executions").find(filter)
            .projection(doc! {"id":1,"source_revision":1,"input":1,"status":1,"created_at":1,"finished_at":1,"nodes.node_id":1,"nodes.status":1,"nodes.started_at":1,"nodes.finished_at":1,"nodes.error_code":1})
            .sort(doc! {"created_at":-1,"id":-1}).limit(self.prediction.sample_limit as i64 + 1)
            .max_time(std::time::Duration::from_secs(10)).session(&mut *session).await.map_err(storage)?;
        while let Some(sample) = cursor
            .next(&mut *session)
            .await
            .transpose()
            .map_err(storage)?
        {
            scanned += 1;
            if scanned > self.prediction.sample_limit as usize {
                break;
            }
            if sample.input != *input {
                continue;
            }
            if !cached.contains_key(&sample.source_revision) {
                if matches!(scope, PredictionScope::Draft) {
                    let historical = self.database.collection::<WorkflowVersionDocument>("execution_snapshots")
                    .find_one(doc! {"execution_id":sample.id.to_string(),"workspace_id":snapshot.summary.workspace_id.to_string(),"workflow_id":snapshot.summary.workflow_id.to_string()})
                    .session(&mut *session).await.map(|record| record.map(WorkflowVersionDocument::into_domain)).map_err(storage)?;
                    let hashes = historical
                        .map(|value| fingerprints(&value, input))
                        .unwrap_or_default();
                    cached.insert(sample.source_revision, hashes);
                } else {
                    cached.insert(sample.source_revision, current.clone());
                }
            }
            let hashes = &cached[&sample.source_revision];
            if *hashes == current && sample.status == ExecutionStatus::Completed {
                if let Some(duration) = sample
                    .finished_at
                    .map(|end| (end - sample.created_at).num_milliseconds())
                    .filter(|duration| *duration >= 0)
                {
                    compatible_durations.push(duration);
                    if exact_revision && sample.source_revision == revision {
                        exact_durations.push(duration);
                    }
                }
            }
            for node in &sample.nodes {
                if current
                    .get(&node.node_id)
                    .is_some_and(|hash| hashes.get(&node.node_id) == Some(hash))
                {
                    compatible.entry(node.node_id).or_default().add(node);
                    if exact_revision && sample.source_revision == revision {
                        exact.entry(node.node_id).or_default().add(node);
                    }
                }
            }
        }
        let (basis, durations) = if exact_durations.len() >= minimum {
            (
                if matches!(scope, PredictionScope::Draft) {
                    "same_revision"
                } else {
                    "same_version"
                },
                exact_durations,
            )
        } else {
            (
                if matches!(scope, PredictionScope::Draft) {
                    "unchanged_graph"
                } else {
                    "same_version"
                },
                compatible_durations,
            )
        };
        let matching_successful_runs = durations.len();
        let turnaround = DurationEstimate::from_samples(durations, minimum);
        let mut nodes = Vec::new();
        for node in &snapshot.nodes {
            let same = exact.remove(&node.id).unwrap_or_default();
            let (basis, samples) = if same.durations.len() >= minimum {
                (
                    if matches!(scope, PredictionScope::Draft) {
                        "same_revision"
                    } else {
                        "same_version"
                    },
                    same,
                )
            } else {
                (
                    if matches!(scope, PredictionScope::Draft) {
                        "unchanged_dependencies"
                    } else {
                        "same_version"
                    },
                    compatible.remove(&node.id).unwrap_or_default(),
                )
            };
            let successes = samples.durations.len();
            let duration = DurationEstimate::from_samples(samples.durations, minimum);
            let mut suggestions = Vec::new();
            if duration
                .as_ref()
                .is_some_and(|value| value.p90_ms >= value.median_ms.max(1.0) * 2.0)
            {
                suggestions.push("high_duration_variability".into());
            }
            let total = successes + samples.failures;
            if total >= minimum && samples.failures as f64 / total as f64 >= 0.2 {
                suggestions.push("frequent_failures".into());
            }
            if total >= minimum && samples.timeouts as f64 / total as f64 >= 0.2 {
                suggestions.push("frequent_timeouts".into());
            }
            nodes.push(NodeEstimate {
                prediction: None,
                node_id: node.id,
                history_basis: Some(basis.into()),
                basis: "unavailable".into(),
                successful_samples: successes,
                failed_samples: samples.failures,
                timeout_samples: samples.timeouts,
                duration,
                suggestions,
            });
        }
        let longest = nodes
            .iter()
            .filter_map(|node| node.duration.as_ref().map(|duration| duration.median_ms))
            .reduce(f64::max);
        for node in &mut nodes {
            if node.duration.as_ref().is_some_and(|duration| {
                Some(duration.median_ms) == longest && duration.median_ms > 0.0
            }) {
                node.suggestions.push("slowest_observed_node".into());
            }
        }
        let mut result = WorkflowEstimate {
            entry_node_id: snapshot
                .nodes
                .iter()
                .find(|node| {
                    crate::modules::workflow::domain::entry::is_trigger(
                        node,
                        &snapshot.node_definitions,
                    )
                })
                .map(|node| node.id),
            history_scope: Some(scope.name().into()),
            queue: None,
            unadjusted_prediction: None,
            prediction: None,
            workflow_id: snapshot.summary.workflow_id,
            workspace_id: snapshot.summary.workspace_id,
            source_revision: revision,
            generated_at: now,
            lookback_days: self.prediction.lookback_days,
            minimum_samples: minimum,
            scanned_runs: scanned.min(self.prediction.sample_limit as usize),
            sample_limit_reached: scanned > self.prediction.sample_limit as usize,
            matching_successful_runs,
            basis: "unavailable".into(),
            history_basis: Some(
                if turnaround.is_some() {
                    basis
                } else {
                    "insufficient_data"
                }
                .into(),
            ),
            turnaround,
            nodes,
        };
        let mut selected =
            crate::modules::execution::domain::canvas_estimate::CanvasEstimateRequest::from_snapshot(
                snapshot, input,
            )
            .estimate(
                snapshot.summary.workspace_id,
                snapshot.summary.published_by,
                &snapshot.node_definitions,
                Some(&result),
            );
        result.unadjusted_prediction = selected.total.clone();
        let request = crate::modules::execution::domain::canvas_estimate::CanvasEstimateRequest::from_snapshot(
            snapshot, input,
        );
        self.adjust_queue(&request, &mut selected, session).await?;
        result.queue = selected.queue;
        result.prediction = selected.total;
        result.basis = selected.basis.into();
        for node in &mut result.nodes {
            node.prediction = selected
                .nodes
                .iter()
                .find(|candidate| candidate.node_id == node.node_id)
                .and_then(|candidate| candidate.prediction.clone());
            node.basis = selected
                .nodes
                .iter()
                .find(|candidate| candidate.node_id == node.node_id)
                .map(|candidate| candidate.basis)
                .unwrap_or("unknown")
                .into();
        }
        Ok(result)
    }
}
