use std::sync::Arc;

use tokio::sync::mpsc::Sender;

use crate::{
    modules::{
        audit::application::{audit::AuditLog, audit_monitor::AuditMonitor},
        identity::{
            application::{
                refresh_session_repository::RefreshSessionRepository,
                user_repository::UserRepository,
            },
            infrastructure::jwt_service::JwtService,
        },
        workflow::application::workflow_repository::WorkflowRepository,
    },
    platform::{
        mail::{EmailJob, Mailer, start_email_worker},
        rate_limit::RateLimiter,
    },
};

#[derive(Clone)]
pub struct AppState {
    pub ai: Option<Arc<crate::modules::ai::application::AiService>>,
    pub ai_executor: Option<Arc<dyn crate::modules::execution::application::ai_executor::AiNodeExecutor>>,
    pub retention: Option<Arc<crate::modules::retention::application::RetentionService>>,
    pub oauth: Option<Arc<crate::modules::credential::application::oauth_service::OAuthService>>,
    pub trigger_config: crate::app::config::TriggerConfig,
    pub trigger_repository: Arc<dyn crate::modules::trigger::application::trigger_repository::TriggerRepository>,
    pub http_executor: Arc<dyn crate::modules::execution::application::http_executor::HttpNodeExecutor>,
    pub analytics_repository:
        Arc<dyn crate::modules::analytics::application::analytics_repository::AnalyticsRepository>,
    pub update_stream_slots: Arc<tokio::sync::Semaphore>,
    pub parameter_previews: tokio::sync::broadcast::Sender<crate::modules::workflow::api::canvas::ParameterPreview>,
    pub mailer: Arc<dyn Mailer>,
    pub notification_repository:
        Arc<dyn crate::modules::notification::application::notification_repository::NotificationRepository>,
    pub task_config: crate::app::config::TaskConfig,
    pub task_repository: Arc<dyn crate::modules::task::application::task_repository::TaskRepository>,
    pub execution_repository:
        Arc<dyn crate::modules::execution::application::execution_repository::ExecutionRepository>,
    pub credential_repository:
        Arc<dyn crate::modules::credential::application::credential_repository::CredentialRepository>,
    pub credential_cipher: Arc<crate::modules::credential::infrastructure::credential_cipher::CredentialCipher>,
    pub workspace_repository:
        Arc<dyn crate::modules::workspace::application::workspace_repository::WorkspaceRepository>,
    pub node_type_repository:
        Arc<dyn crate::modules::node_catalog::application::node_type_repository::NodeTypeRepository>,
    pub workflow_repository: Arc<dyn WorkflowRepository>,
    pub user_repository: Arc<dyn UserRepository>,
    pub refresh_sessions: Arc<dyn RefreshSessionRepository>,
    pub jwt_service: JwtService,
    pub email_jobs: Sender<EmailJob>,
    pub audit: Arc<dyn AuditLog>,
    pub audit_monitor: Arc<AuditMonitor>,
    pub rate_limiter: Arc<RateLimiter>,
    pub cookie_secure: bool,
    pub google_verifier: Option<Arc<crate::modules::identity::infrastructure::google::GoogleVerifier>>,
}

impl AppState {
    pub fn new(
        trigger_config: crate::app::config::TriggerConfig,
        trigger_repository: Arc<
            dyn crate::modules::trigger::application::trigger_repository::TriggerRepository,
        >,
        http_executor: Arc<
            dyn crate::modules::execution::application::http_executor::HttpNodeExecutor,
        >,
        analytics_repository: Arc<
            dyn crate::modules::analytics::application::analytics_repository::AnalyticsRepository,
        >,
        notification_repository: Arc<
            dyn crate::modules::notification::application::notification_repository::NotificationRepository,
        >,
        task_repository: Arc<
            dyn crate::modules::task::application::task_repository::TaskRepository,
        >,
        execution_repository: Arc<
            dyn crate::modules::execution::application::execution_repository::ExecutionRepository,
        >,
        credential_repository: Arc<
            dyn crate::modules::credential::application::credential_repository::CredentialRepository,
        >,
        credential_cipher: Arc<
            crate::modules::credential::infrastructure::credential_cipher::CredentialCipher,
        >,
        workspace_repository: Arc<
            dyn crate::modules::workspace::application::workspace_repository::WorkspaceRepository,
        >,
        workflow_repository: Arc<dyn WorkflowRepository>,
        node_type_repository: Arc<
            dyn crate::modules::node_catalog::application::node_type_repository::NodeTypeRepository,
        >,
        user_repository: Arc<dyn UserRepository>,
        refresh_sessions: Arc<dyn RefreshSessionRepository>,
        jwt_service: JwtService,
        mailer: Arc<dyn Mailer>,
        audit: Arc<dyn AuditLog>,
        cookie_secure: bool,
        audit_monitor: Arc<AuditMonitor>,
    ) -> Self {
        let email_jobs = start_email_worker(user_repository.clone(), mailer.clone(), audit.clone());

        Self {
            ai: None,
            ai_executor: None,
            retention: None,
            oauth: None,
            trigger_config,
            trigger_repository,
            http_executor,
            analytics_repository,
            update_stream_slots: Arc::new(tokio::sync::Semaphore::new(128)),
            parameter_previews: tokio::sync::broadcast::channel(128).0,
            mailer,
            notification_repository,
            task_config: crate::app::config::TaskConfig::default(),
            task_repository,
            execution_repository,
            credential_repository,
            credential_cipher,
            workspace_repository,
            workflow_repository,
            node_type_repository,
            user_repository,
            refresh_sessions,
            jwt_service,
            email_jobs,
            audit,
            audit_monitor,
            rate_limiter: Arc::new(RateLimiter::default()),
            cookie_secure,
            google_verifier: None,
        }
    }
}
