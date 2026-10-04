#[derive(Clone, Copy, Debug, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RetentionMode {
    Off,
    Preview,
    Archive,
}

#[derive(Clone)]
pub struct RetentionConfig {
    pub mode: RetentionMode,
    pub directory: std::path::PathBuf,
    pub execution_days: u64,
    pub audit_days: u64,
    pub batch_size: u64,
    pub interval_seconds: u64,
}

impl RetentionConfig {
    pub fn from_env() -> Self {
        let mode = match super::optional("RETENTION_MODE")
            .as_deref()
            .unwrap_or("off")
        {
            "off" => RetentionMode::Off,
            "preview" => RetentionMode::Preview,
            "archive" => RetentionMode::Archive,
            _ => panic!("RETENTION_MODE must be off, preview or archive"),
        };
        let execution_days = super::number("RETENTION_EXECUTION_DAYS", 180, 1, 3650);
        assert!(
            mode == RetentionMode::Off
                || execution_days >= super::number("PREDICTION_LOOKBACK_DAYS", 90, 1, 365),
            "Execution retention must cover the prediction lookback"
        );
        Self {
            mode,
            directory: super::optional("RETENTION_ARCHIVE_DIR")
                .unwrap_or_else(|| ".data-archive".into())
                .into(),
            execution_days,
            audit_days: super::number("RETENTION_AUDIT_DAYS", 365, 1, 3650),
            batch_size: super::number("RETENTION_BATCH_SIZE", 5, 1, 25),
            interval_seconds: super::number("RETENTION_INTERVAL_SECONDS", 3600, 60, 86400),
        }
    }
}
