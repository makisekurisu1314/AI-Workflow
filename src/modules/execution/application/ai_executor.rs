use super::execution_repository::ExecutionJob;
use serde_json::{Map, Value};

#[async_trait::async_trait]
pub trait AiNodeExecutor: Send + Sync {
    async fn execute(&self, job: &ExecutionJob) -> Result<Map<String, Value>, &'static str>;
}
