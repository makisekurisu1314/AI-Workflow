#[derive(Clone, Copy, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ArchiveSource {
    Execution,
    Audit,
}

impl ArchiveSource {
    pub fn collection(self) -> &'static str {
        match self {
            Self::Execution => "executions",
            Self::Audit => "audit_events",
        }
    }
}

pub struct ArchiveCandidate {
    pub source: ArchiveSource,
    pub id: String,
    pub bytes: Vec<u8>,
}

#[derive(Clone, serde::Serialize)]
pub struct ArchiveReceipt {
    pub path: String,
    pub sha256: String,
    pub bytes: u64,
}

#[derive(Clone, Default, serde::Serialize)]
pub struct RetentionStatus {
    pub last_started_at: Option<chrono::DateTime<chrono::Utc>>,
    pub last_finished_at: Option<chrono::DateTime<chrono::Utc>>,
    pub candidates: usize,
    pub archived: usize,
    pub conflicts: usize,
    pub archived_bytes: u64,
    pub error_code: Option<&'static str>,
}
