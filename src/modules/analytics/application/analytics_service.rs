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
        let mut counts = ExecutionCounts::default();
        let mut duration_sum = 0.0;
        let mut duration_samples = 0;
        for row in result.rows {
            counts.add(&row.status, row.count);
            duration_sum += row.duration_sum_ms;
            duration_samples += row.duration_samples;
        }
        let denominator = counts.completed_executions + counts.failed_executions;
        let success_rate =
            (denominator > 0).then(|| counts.completed_executions as f64 / denominator as f64);
        let mut event = AuditEvent::new(action::ANALYTICS_ACCESS, AuditOutcome::Success)
            .target("workflow", workflow);
        event.workspace_id = Some(result.workspace_id.to_string());
        event.metadata.operation = Some("statistics".into());
        audit::record(&s.audit, event).await;
        Ok(WorkflowStatistics {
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
        })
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
        let result = s
            .analytics_repository
            .aggregate(actor, Some(workspace), workflow, &range, Some(interval))
            .await?;
        for row in result.rows {
            let bucket = row.bucket.ok_or(Error::Storage)?;
            if let Ok(index) = points.binary_search_by_key(&bucket, |point| point.bucket_start) {
                points[index].counts.add(&row.status, row.count);
            } else {
                return Err(Error::Storage);
            }
        }
        let mut event = AuditEvent::new(action::ANALYTICS_ACCESS, AuditOutcome::Success)
            .target("workspace", workspace);
        event.workspace_id = Some(workspace.to_string());
        event.metadata.operation = Some("execution_trend".into());
        audit::record(&s.audit, event).await;
        Ok(ExecutionTrend {
            mode: range.mode,
            workspace_id: workspace,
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
