use std::sync::{Arc, Mutex};

use async_trait::async_trait;

use crate::{
    modules::audit::domain::{ActorKind, AuditActor, AuditContext, AuditEvent, AuditTarget},
    shared::types::id::{UserId, WorkspaceId},
};

pub type UpdateStream =
    std::pin::Pin<Box<dyn futures_util::Stream<Item = Result<Option<UpdateTopic>, String>> + Send>>;

#[derive(Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum UpdateTopic {
    Inbox,
    Activity,
    Executions,
    ExecutionFinished,
    Tasks,
    Workflows,
    Members,
    Credentials,
    Webhooks,
}

#[async_trait]
pub trait AuditLog: Send + Sync {
    async fn record(&self, event: &AuditEvent) -> Result<(), String>;
    async fn list_workspace(
        &self,
        workspace_id: &str,
        workflow_id: Option<&str>,
        actions: Option<&[&str]>,
        limit: u32,
    ) -> Result<Vec<AuditEvent>, String>;
    async fn workspace_activity_page(
        &self,
        workspace_id: &str,
        action_prefix: Option<&str>,
        page: u32,
        limit: u32,
    ) -> Result<(Vec<AuditEvent>, u64), String>;
    async fn watch_updates(
        &self,
        actor: UserId,
        workspace: Option<WorkspaceId>,
    ) -> Result<UpdateStream, String>;
}

#[derive(Clone)]
pub struct AuditScope {
    pub actor: AuditActor,
    pub target: Option<AuditTarget>,
    pub context: AuditContext,
}

tokio::task_local! {
    pub static AUDIT_SCOPE: Arc<Mutex<AuditScope>>;
}

pub fn current_scope() -> AuditScope {
    AUDIT_SCOPE
        .try_with(|scope| {
            scope
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .clone()
        })
        .unwrap_or_else(|_| AuditScope {
            actor: AuditActor {
                kind: ActorKind::System,
                id: None,
            },
            target: None,
            context: AuditContext::default(),
        })
}

pub fn identify(user: UserId, session_id: Option<&str>) {
    let _ = AUDIT_SCOPE.try_with(|scope| {
        let mut scope = scope.lock().unwrap_or_else(|error| error.into_inner());
        scope.actor = AuditActor {
            kind: ActorKind::User,
            id: Some(user.to_string()),
        };
        if let Some(session_id) = session_id {
            scope.context.session_id = Some(session_id.to_owned());
        }
    });
}

pub fn correlate(id: Option<&str>) {
    let _ = AUDIT_SCOPE.try_with(|scope| {
        scope
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .context
            .correlation_id = id.map(str::to_owned);
    });
}

pub fn target(resource_type: &str, id: impl ToString) {
    let _ = AUDIT_SCOPE.try_with(|scope| {
        scope
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .target = Some(AuditTarget {
            resource_type: resource_type.to_owned(),
            id: id.to_string(),
        });
    });
}

pub async fn record(audit: &Arc<dyn AuditLog>, mut event: AuditEvent) {
    event = prepare(event);
    write(audit, event).await;
}

pub fn prepare(mut event: AuditEvent) -> AuditEvent {
    let scope = current_scope();
    event.actor = scope.actor;
    event.context = scope.context;
    if event.target.is_none() {
        event.target = scope.target;
    }
    event
}

pub async fn write(audit: &Arc<dyn AuditLog>, event: AuditEvent) {
    let result = audit.record(&event).await;

    if result.is_err() {
        eprintln!(
            "audit_write_failed event_id={} action={} request_id={}",
            event.id,
            event.action,
            event.context.request_id.as_deref().unwrap_or("none")
        );
    }
}
