pub fn start(
    repository: std::sync::Arc<dyn super::trigger_repository::TriggerRepository>,
    config: crate::app::config::TriggerConfig,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        loop {
            if let Err(error) = repository.reconcile_interrupted_deliveries(config.batch_size).await {
                eprintln!("webhook delivery reconciliation unavailable: {error:?}");
            }
            if let Err(error) = repository.dispatch_due(config.batch_size).await {
                eprintln!("trigger scheduler dispatch unavailable: {error:?}");
            }
            tokio::time::sleep(std::time::Duration::from_secs(config.poll_interval_seconds)).await;
        }
    })
}
