use crate::modules::workflow::infrastructure::bson_models::WorkflowVersionDocument;
use crate::modules::workspace::infrastructure::bson_models::WorkspaceDocument;
use std::collections::HashSet;

use mongodb::{
    ClientSession,
    bson::{self, doc},
};
use serde::Deserialize;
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
                canvas_estimate::{CanvasEstimate, CanvasEstimateRequest},
                execution::{ExecutionStatus, NodeStatus},
                prediction::{PredictionBasis, SelectedPrediction},
                queue_prediction::{self, QueueCost, QueueEstimate, QueuePlan},
            },
        },
        workspace::domain::WorkspacePermission as Permission,
    },
    shared::types::id::{ExecutionId, NodeId, UserId, WorkflowId, WorkspaceId},
};

#[derive(Deserialize)]
struct QueuedExecution {
    id: ExecutionId,
    workspace_id: WorkspaceId,
    workflow_id: WorkflowId,
    status: ExecutionStatus,
    nodes: Vec<QueuedNode>,
    input: serde_json::Map<String, serde_json::Value>,
    estimate: Option<QueueEvidence>,
}

#[serde_as]
#[derive(Deserialize)]
struct QueuedNode {
    node_id: NodeId,
    status: NodeStatus,
    #[serde_as(as = "Option<mongodb::bson::serde_helpers::datetime::FromChrono04DateTime>")]
    started_at: Option<chrono::DateTime<chrono::Utc>>,
}

#[derive(Deserialize)]
struct QueueEvidence {
    nodes: Vec<QueueNodeEvidence>,
}

#[derive(Deserialize)]
struct QueueNodeEvidence {
    node_id: NodeId,
    prediction: Option<SelectedPrediction>,
}

fn plan(
    request: &CanvasEstimateRequest,
    estimate: &CanvasEstimate,
    execution: Option<&QueuedExecution>,
    overhead: u64,
) -> Option<QueuePlan> {
    let mut ordered = Vec::new();
    let mut visited = HashSet::new();
    while visited.len() < request.nodes.len() {
        let node = request.nodes.iter().find(|node| {
            !visited.contains(&node.id)
                && request
                    .edges
                    .iter()
                    .filter(|edge| edge.target_node_id == node.id)
                    .all(|edge| visited.contains(&edge.source_node_id))
        })?;
        visited.insert(node.id);
        ordered.push(node.id);
    }
    let now = bson::DateTime::now().to_chrono();
    let mut running = None;
    let mut costs = Vec::new();
    let mut history_used = false;
    for id in ordered {
        let sample =
            execution.and_then(|execution| execution.nodes.iter().find(|node| node.node_id == id));
        if execution.is_some() && sample.is_none() {
            return None;
        }
        if sample
            .is_some_and(|node| !matches!(node.status, NodeStatus::Pending | NodeStatus::Running))
        {
            continue;
        }
        let estimate = estimate.nodes.iter().find(|node| node.node_id == id)?;
        if estimate.participation == "skipped"
            && !sample.is_some_and(|node| node.status == NodeStatus::Running)
        {
            continue;
        }
        let mut cost = QueueCost::node(
            estimate.prediction.as_ref()?,
            overhead,
            estimate.participation == "conditional",
        );
        history_used |= estimate
            .prediction
            .as_ref()
            .is_some_and(|prediction| prediction.basis != PredictionBasis::Baseline);
        if let Some(node) = sample.filter(|node| node.status == NodeStatus::Running) {
            let elapsed = (now - node.started_at?).num_milliseconds().max(0) as f64;
            cost.remaining(elapsed);
            if running.replace(cost).is_some() {
                return None;
            }
        } else {
            costs.push(cost);
        }
    }
    let is_running =
        execution.is_some_and(|execution| execution.status == ExecutionStatus::Running);
    if is_running != running.is_some() {
        return None;
    }
    if let Some(cost) = running {
        costs.insert(0, cost);
    }
    costs.push(QueueCost::finalize(overhead));
    Some(QueuePlan {
        running: is_running,
        history_used,
        costs,
    })
}

impl MongoExecutionRepository {
    pub(super) async fn adjust_new_canvas_queue(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        request: &CanvasEstimateRequest,
        estimate: &mut CanvasEstimate,
    ) -> Result<(), Error> {
        let mut session = self.transaction.begin().await?;
        let scope = self
            .database
            .collection::<WorkspaceDocument>("workspaces")
            .find_one(
                doc! {"id": workspace.to_string(), "deleted": false, "members": actor.to_string()},
            )
            .session(&mut session)
            .await
            .map(|record| record.map(WorkspaceDocument::into_domain))
            .map_err(storage)?
            .ok_or(Error::NotFound)?;
        if !scope.can(actor, Permission::ReadWorkflows)
            || !scope.can(actor, Permission::UpdateWorkflows)
        {
            return Err(Error::Forbidden);
        }
        tokio::time::timeout(
            std::time::Duration::from_secs(10),
            self.adjust_queue(request, estimate, &mut session),
        )
        .await
        .map_err(|_| Error::Storage)??;
        WorkspaceTransaction::commit(&mut session).await?;
        Ok(())
    }

    pub(super) async fn adjust_queue(
        &self,
        request: &CanvasEstimateRequest,
        estimate: &mut CanvasEstimate,
        session: &mut ClientSession,
    ) -> Result<(), Error> {
        let mut metadata = QueueEstimate {
            model_version: 1,
            status: "unavailable".into(),
            worker_count: self.prediction.worker_count as usize,
            scanned_executions: 0,
            scan_limit_reached: false,
            unknown_executions: 0,
            scheduling_overhead_ms: self.prediction.scheduling_overhead_ms,
            poll_interval_ms: self.poll_interval_ms,
            estimated_delay_ms: None,
            own_service_ms: None,
            warnings: vec![
                "worker_count_is_configured".into(),
                "scheduling_overhead_is_baseline".into(),
                "future_arrivals_not_included".into(),
                "queue_snapshot_may_change".into(),
            ],
        };
        let target = plan(
            request,
            estimate,
            None,
            self.prediction.scheduling_overhead_ms,
        );
        if estimate.node_execution.is_none() || target.is_none() || request.nodes.is_empty() {
            metadata.status = "not_applicable".into();
            estimate.queue = Some(metadata);
            return Ok(());
        }
        let mut cursor = self.database.collection::<QueuedExecution>("executions")
            .find(doc! {"status": {"$in": ["queued", "running"]}})
            .projection(doc! {"id":1,"workspace_id":1,"workflow_id":1,"source_revision":1,"mode":1,"version":1,"status":1,"nodes.node_id":1,"nodes.status":1,"nodes.started_at":1,"input":1,"estimate.nodes.node_id":1,"estimate.nodes.prediction":1})
            .sort(doc! {"updated_at":1,"id":1})
            .limit(self.prediction.queue_scan_limit as i64 + 1)
            .max_time(std::time::Duration::from_secs(10))
            .session(&mut *session).await.map_err(storage)?;
        let mut executions = Vec::new();
        while let Some(execution) = cursor
            .next(&mut *session)
            .await
            .transpose()
            .map_err(storage)?
        {
            if executions.len() == self.prediction.queue_scan_limit as usize {
                metadata.scan_limit_reached = true;
                break;
            }
            executions.push(execution);
        }
        metadata.scanned_executions = executions.len();
        let mut plans = Vec::new();
        if !metadata.scan_limit_reached {
            for execution in executions {
                let snapshot = self.database.collection::<WorkflowVersionDocument>("execution_snapshots")
                    .find_one(doc! {"execution_id":execution.id.to_string(), "workflow_id":execution.workflow_id.to_string(), "workspace_id":execution.workspace_id.to_string()})
                    .session(&mut *session).await.map(|record| record.map(WorkflowVersionDocument::into_domain)).map_err(storage)?;
                let Some(snapshot) = snapshot.as_ref() else {
                    metadata.unknown_executions += 1;
                    continue;
                };
                let candidate_request =
                    CanvasEstimateRequest::from_snapshot(snapshot, &execution.input);
                let mut candidate = candidate_request.clone().estimate(
                    snapshot.summary.workspace_id,
                    snapshot.summary.published_by,
                    &snapshot.node_definitions,
                    None,
                );
                if let Some(evidence) = &execution.estimate {
                    for node in &mut candidate.nodes {
                        if let Some(prediction) = evidence
                            .nodes
                            .iter()
                            .find(|item| item.node_id == node.node_id)
                            .and_then(|item| item.prediction.as_ref())
                        {
                            node.prediction = Some(prediction.clone());
                        }
                    }
                }
                if let Some(plan) = plan(
                    &candidate_request,
                    &candidate,
                    Some(&execution),
                    self.prediction.scheduling_overhead_ms,
                ) {
                    plans.push(plan);
                } else {
                    metadata.unknown_executions += 1;
                }
            }
        }
        if metadata.scan_limit_reached {
            metadata.warnings.push("queue_scan_limit_reached".into());
        }
        if metadata.unknown_executions > 0 {
            metadata.warnings.push("unknown_queue_work".into());
        }
        estimate.total = queue_prediction::adjust(
            &mut metadata,
            &plans,
            &target.unwrap(),
            estimate.node_execution.as_ref().unwrap(),
        )
        .or_else(|| estimate.node_execution.clone());
        estimate.basis = match estimate.total.as_ref().map(|prediction| prediction.basis) {
            Some(PredictionBasis::History) => "history",
            Some(PredictionBasis::Baseline) => "baseline",
            Some(PredictionBasis::Mixed) => "mixed",
            None => "unavailable",
        };
        if metadata.status == "adjusted" {
            estimate
                .warnings
                .retain(|warning| *warning != "queue_and_scheduling_time_excluded");
            estimate.warnings.push("queue_estimate_is_approximate");
        } else {
            estimate.warnings.push("queue_estimate_unavailable");
            if !estimate
                .warnings
                .contains(&"queue_and_scheduling_time_excluded")
            {
                estimate.warnings.push("queue_and_scheduling_time_excluded");
            }
        }
        estimate.queue = Some(metadata);
        Ok(())
    }
}
