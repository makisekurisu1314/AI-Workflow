use crate::{
    modules::{
        analytics::{application::analytics_repository::AnalyticsError as Error, domain::*},
        audit::{
            application::audit,
            domain::{AuditEvent, AuditOutcome, action},
        },
    },
    shared::types::id::{UserId, WorkflowId, WorkspaceId},
};
use chrono::{DateTime, Datelike, Duration, Utc};

pub struct AnalyticsService;
impl AnalyticsService {
    pub async fn report(
        s: &AnalyticsServiceDependencies,
        actor: UserId,
        workflow: WorkflowId,
        range: AnalyticsRange,
        interval: AnalyticsInterval,
    ) -> Result<crate::modules::analytics::domain::WorkflowAnalyticsReport, Error> {
        let points = Self::trend_buckets(&range, interval)?;
        let (aggregate, nodes) = tokio::try_join!(
            s.analytics_repository
                .aggregate(actor, None, Some(workflow), &range, Some(interval)),
            s.analytics_repository.nodes(actor, workflow, &range),
        )?;
        let workspace = aggregate.workspace_id;
        let statistics = Self::summarize(workflow, &range, &aggregate);
        let trend = Self::build_trend(Some(workflow), range, interval, points, aggregate)?;
        let recommendations = Self::recommendations(&nodes);
        let mut event = AuditEvent::new(action::ANALYTICS_ACCESS, AuditOutcome::Success)
            .target("workflow", workflow);
        event.workspace_id = Some(workspace.to_string());
        event.metadata.operation = Some("report_export".into());
        audit::record(&s.audit, event).await;
        Ok(crate::modules::analytics::domain::WorkflowAnalyticsReport {
            generated_at: Utc::now(),
            statistics,
            trend,
            nodes,
            recommendations,
        })
    }

    fn recommendations(
        report: &crate::modules::analytics::domain::NodePerformanceReport,
    ) -> Vec<crate::modules::analytics::domain::AnalyticsRecommendation> {
        use crate::modules::analytics::domain::AnalyticsRecommendation;
        let mut recommendations = Vec::new();
        if let Some(node) = report
            .nodes
            .iter()
            .filter(|node| node.duration_samples >= 5)
            .filter(|node| {
                node.average_duration_ms
                    .is_some_and(|duration| duration > 0.0)
            })
            .max_by(|left, right| {
                left.average_duration_ms
                    .unwrap_or_default()
                    .total_cmp(&right.average_duration_ms.unwrap_or_default())
            })
        {
            recommendations.push(AnalyticsRecommendation {
                kind: "slowest_observed_node".to_owned(),
                node_id: Some(node.node_id),
                message: "This node has the highest average duration among nodes with at least five measured runs.".to_owned(),
                suggestion: "Review external service latency, response size, and repeated requests before changing the workflow.".to_owned(),
            });
        }
        for node in &report.nodes {
            let samples = node.completed_runs + node.failed_runs;
            if samples >= 5 && node.failure_rate.is_some_and(|rate| rate >= 0.2) {
                recommendations.push(AnalyticsRecommendation {
                    kind: "frequent_failures".to_owned(),
                    node_id: Some(node.node_id),
                    message: format!(
                        "This node failed in {:.0}% of completed or failed runs.",
                        node.failure_rate.unwrap_or_default() * 100.0
                    ),
                    suggestion: "Review this node's settings, credentials, and recent execution error codes.".to_owned(),
                });
            }
        }
        recommendations.truncate(20);
        recommendations
    }

    pub async fn nodes(
        s: &AnalyticsServiceDependencies,
        actor: UserId,
        workflow: WorkflowId,
        range: AnalyticsRange,
    ) -> Result<NodePerformanceReport, Error> {
        let report = s
            .analytics_repository
            .nodes(actor, workflow, &range)
            .await?;
        let mut event = AuditEvent::new(action::ANALYTICS_ACCESS, AuditOutcome::Success)
            .target("workflow", workflow);
        event.workspace_id = Some(report.workspace_id.to_string());
        event.metadata.operation = Some("node_performance".into());
        audit::record(&s.audit, event).await;
        Ok(report)
    }

    pub fn range(
        from: Option<DateTime<Utc>>,
        to: Option<DateTime<Utc>>,
        period: AnalyticsPeriod,
        version: Option<u32>,
        mode: crate::modules::execution::domain::execution::ExecutionMode,
    ) -> Result<AnalyticsRange, Error> {
        let to = to.unwrap_or_else(Utc::now);
        if !(1970..=9998).contains(&to.year()) {
            return Err(Error::InvalidInput);
        }
        let from = match from {
            Some(from) => from,
            None => to
                .checked_sub_signed(Duration::days(period.days()))
                .ok_or(Error::InvalidInput)?,
        };
        if (mode == crate::modules::execution::domain::execution::ExecutionMode::Draft
            && version.is_some())
            || from >= to
            || to - from > Duration::days(366)
            || from.year() < 1970
            || to.year() > 9998
            || version == Some(0)
        {
            return Err(Error::InvalidInput);
        }
        let from =
            DateTime::from_timestamp_millis(from.timestamp_millis()).ok_or(Error::InvalidInput)?;
        let to =
            DateTime::from_timestamp_millis(to.timestamp_millis()).ok_or(Error::InvalidInput)?;
        if from >= to {
            return Err(Error::InvalidInput);
        }
        Ok(AnalyticsRange {
            entry_node_id: None,
            from,
            to,
            version,
            mode,
        })
    }
    pub async fn statistics(
        s: &AnalyticsServiceDependencies,
        actor: UserId,
        workflow: WorkflowId,
        range: AnalyticsRange,
    ) -> Result<WorkflowStatistics, Error> {
        let result = s
            .analytics_repository
            .aggregate(actor, None, Some(workflow), &range, None)
            .await?;
        let statistics = Self::summarize(workflow, &range, &result);
        let mut event = AuditEvent::new(action::ANALYTICS_ACCESS, AuditOutcome::Success)
            .target("workflow", workflow);
        event.workspace_id = Some(result.workspace_id.to_string());
        event.metadata.operation = Some("statistics".into());
        audit::record(&s.audit, event).await;
        Ok(statistics)
    }

    fn summarize(
        workflow: WorkflowId,
        range: &AnalyticsRange,
        result: &AnalyticsAggregate,
    ) -> WorkflowStatistics {
        let mut counts = ExecutionCounts::default();
        let mut duration_sum = 0.0;
        let mut duration_samples = 0;
        for row in &result.rows {
            counts.add(&row.status, row.count);
            duration_sum += row.duration_sum_ms;
            duration_samples += row.duration_samples;
        }
        let denominator = counts.completed_executions + counts.failed_executions;
        let success_rate =
            (denominator > 0).then(|| counts.completed_executions as f64 / denominator as f64);
        WorkflowStatistics {
            mode: range.mode,
            workspace_id: result.workspace_id,
            workflow_id: workflow,
            entry_node_id: range.entry_node_id,
            version: range.version,
            from: range.from,
            to: range.to,
            counts,
            success_rate,
            average_turnaround_ms: (duration_samples > 0)
                .then(|| duration_sum / duration_samples as f64),
            duration_samples,
        }
    }
    pub async fn trend(
        s: &AnalyticsServiceDependencies,
        actor: UserId,
        workspace: WorkspaceId,
        workflow: Option<WorkflowId>,
        range: AnalyticsRange,
        interval: AnalyticsInterval,
    ) -> Result<ExecutionTrend, Error> {
        if (range.version.is_some() || range.entry_node_id.is_some()) && workflow.is_none() {
            return Err(Error::InvalidInput);
        }
        let points = Self::trend_buckets(&range, interval)?;
        let result = s
            .analytics_repository
            .aggregate(actor, Some(workspace), workflow, &range, Some(interval))
            .await?;
        let trend = Self::build_trend(workflow, range, interval, points, result)?;
        let mut event = AuditEvent::new(action::ANALYTICS_ACCESS, AuditOutcome::Success)
            .target("workspace", workspace);
        event.workspace_id = Some(workspace.to_string());
        event.metadata.operation = Some("execution_trend".into());
        audit::record(&s.audit, event).await;
        Ok(trend)
    }

    fn trend_buckets(
        range: &AnalyticsRange,
        interval: AnalyticsInterval,
    ) -> Result<Vec<TrendPoint>, Error> {
        let mut points = Vec::new();
        let mut bucket = interval.floor(range.from);
        while bucket < range.to {
            if points.len() >= 1000 {
                return Err(Error::InvalidInput);
            }
            points.push(TrendPoint {
                bucket_start: bucket,
                counts: Default::default(),
            });
            bucket = interval.next(bucket);
        }
        Ok(points)
    }

    fn build_trend(
        workflow: Option<WorkflowId>,
        range: AnalyticsRange,
        interval: AnalyticsInterval,
        mut points: Vec<TrendPoint>,
        result: AnalyticsAggregate,
    ) -> Result<ExecutionTrend, Error> {
        for row in result.rows {
            let bucket = row.bucket.ok_or(Error::Storage)?;
            if let Ok(index) = points.binary_search_by_key(&bucket, |point| point.bucket_start) {
                points[index].counts.add(&row.status, row.count);
            } else {
                return Err(Error::Storage);
            }
        }
        Ok(ExecutionTrend {
            mode: range.mode,
            workspace_id: result.workspace_id,
            workflow_id: workflow,
            entry_node_id: range.entry_node_id,
            version: range.version,
            from: range.from,
            to: range.to,
            interval,
            points,
        })
    }
}

#[derive(Clone)]
pub struct AnalyticsServiceDependencies {
    pub(crate) analytics_repository: std::sync::Arc<
        dyn crate::modules::analytics::application::analytics_repository::AnalyticsRepository,
    >,
    pub(crate) audit: std::sync::Arc<dyn crate::modules::audit::application::audit::AuditLog>,
}
