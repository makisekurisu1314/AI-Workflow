use super::execution_repository::ExecutionJob;
use crate::app::config::ExecutionConfig;
use async_trait::async_trait;
use serde_json::{Map, Value};

#[async_trait]
pub trait HttpNodeExecutor: Send + Sync {
    async fn execute(
        &self,
        config: &ExecutionConfig,
        job: &ExecutionJob,
    ) -> Result<Map<String, Value>, &'static str>;
}
