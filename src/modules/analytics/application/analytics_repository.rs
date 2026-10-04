use crate::{
    modules::analytics::domain::{AnalyticsAggregate, AnalyticsInterval, AnalyticsRange},
    shared::types::id::{UserId, WorkflowId, WorkspaceId},
};
#[derive(Debug)]
pub enum AnalyticsError {
    InvalidInput,
    NotFound,
    Forbidden,
    Storage,
}
#[async_trait::async_trait]
pub trait AnalyticsRepository: Send + Sync {
    async fn nodes(
        &self,
        actor: UserId,
        workflow: WorkflowId,
        range: &AnalyticsRange,
    ) -> Result<crate::modules::analytics::domain::NodePerformanceReport, AnalyticsError>;

    async fn aggregate(
        &self,
        actor: UserId,
        workspace: Option<WorkspaceId>,
        workflow: Option<WorkflowId>,
        range: &AnalyticsRange,
        interval: Option<AnalyticsInterval>,
    ) -> Result<AnalyticsAggregate, AnalyticsError>;
}
