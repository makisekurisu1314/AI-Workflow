#[tokio::main]
async fn main() -> std::io::Result<()> {
    ai_workflow::app::bootstrap::run().await
}
