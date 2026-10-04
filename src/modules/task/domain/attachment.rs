use chrono::{DateTime, Utc};

use crate::shared::types::id::{AttachmentId, UserId, WorkspaceId};

pub const MAX_ATTACHMENTS: usize = 20;
pub const MAX_ATTACHMENT_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct TaskAttachment {
    pub id: AttachmentId,
    pub filename: String,
    pub size: u64,
    pub sha256: String,
    pub uploaded_by: UserId,
    pub uploaded_at: DateTime<Utc>,
}

pub struct AttachmentDownload {
    pub workspace_id: WorkspaceId,
    pub attachment: TaskAttachment,
    pub bytes: Vec<u8>,
}
