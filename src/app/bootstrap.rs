use std::sync::Arc;

use crate::{
    app::{config::AppConfig, startup, state::AppState},
    modules::{
        audit::infrastructure::mongo_audit_log::MongoAuditLog,
        identity::infrastructure::{
            jwt_service::JwtService,
            mongo_refresh_session_repository::MongoRefreshSessionRepository,
            mongo_user_repository::MongoUserRepository,
        },
        node_catalog::infrastructure::mongo_node_type_repository::MongoNodeTypeRepository,
        workflow::infrastructure::mongo_workflow_repository::MongoWorkflowRepository,
        workspace::infrastructure::mongo_workspace_repository::MongoWorkspaceRepository,
    },
    platform::mail::SmtpMailer,
};

pub async fn run() -> std::io::Result<()> {
    let config = AppConfig::from_env();
    let credential_cipher =
        crate::modules::credential::infrastructure::credential_cipher::CredentialCipher::new(
            &config.credential_encryption_key,
        )
        .map_err(std::io::Error::other)?;
    let node_definitions =
        crate::modules::node_catalog::infrastructure::node_type_installation::load(
            &config.node_types_dir,
        )?;

    let client = mongodb::Client::with_uri_str(&config.mongodb_uri)
        .await
        .map_err(std::io::Error::other)?;

    let database = client.database_with_options(
        &config.mongodb_database,
        mongodb::options::DatabaseOptions::builder()
            .write_concern(
                mongodb::options::WriteConcern::builder()
                    .w(mongodb::options::Acknowledgment::Majority)
                    .journal(true)
                    .build(),
            )
            .build(),
    );

    let analytics_repository = crate::modules::analytics::infrastructure::mongo_analytics_repository::MongoAnalyticsRepository::from_database(database.clone());
    analytics_repository
        .ensure_indexes()
        .await
        .map_err(std::io::Error::other)?;
    let notification_repository = crate::modules::notification::infrastructure::mongo_notification_repository::MongoNotificationRepository::from_database(database.clone());
    notification_repository
        .ensure_indexes()
        .await
        .map_err(std::io::Error::other)?;

    let task_repository = crate::modules::task::infrastructure::mongo_task_repository::MongoTaskRepository::from_database(database.clone());
    task_repository
        .ensure_indexes()
        .await
        .map_err(std::io::Error::other)?;

    let workspace_repository = MongoWorkspaceRepository::from_database(database.clone());
    workspace_repository
        .ensure_indexes()
        .await
        .map_err(std::io::Error::other)?;

    let workflow_repository = Arc::new(MongoWorkflowRepository::from_database(database.clone()));
    workflow_repository
        .ensure_indexes()
        .await
        .map_err(std::io::Error::other)?;
    workflow_repository
        .ensure_folder_indexes()
        .await
        .map_err(std::io::Error::other)?;
    workflow_repository
        .ensure_canvas_presence_indexes()
        .await
        .map_err(std::io::Error::other)?;

    let node_type_repository = MongoNodeTypeRepository::from_database(database.clone());
    node_type_repository
        .initialize(&node_definitions)
        .await
        .map_err(std::io::Error::other)?;

    let credential_repository = crate::modules::credential::infrastructure::mongo_credential_repository::MongoCredentialRepository::from_database(database.clone());
    let execution_repository = crate::modules::execution::infrastructure::mongo_execution_repository::MongoExecutionRepository::from_database(database.clone(), config.prediction.clone(), config.execution.poll_interval_ms, config.execution.max_parallel_nodes, workflow_repository.clone());
    execution_repository
        .ensure_indexes()
        .await
        .map_err(std::io::Error::other)?;
    credential_repository
        .ensure_indexes()
        .await
        .map_err(std::io::Error::other)?;
    let user_repository = MongoUserRepository::from_database(database.clone());

    user_repository
        .ensure_indexes()
        .await
        .map_err(std::io::Error::other)?;

    let refresh_sessions = MongoRefreshSessionRepository::from_database(database.clone());

    refresh_sessions
        .ensure_indexes()
        .await
        .map_err(std::io::Error::other)?;

    let jwt_service = JwtService::new(config.jwt_secret);

    let mailer =
        SmtpMailer::new(&config.smtp, &config.public_app_url).map_err(std::io::Error::other)?;

    let audit = Arc::new(MongoAuditLog::new(database.clone(), config.audit.clone())?);
    audit
        .ensure_indexes()
        .await
        .map_err(std::io::Error::other)?;

    let _audit_worker = audit.start();

    let credential_cipher = Arc::new(credential_cipher);
    let oauth_store =
        crate::modules::credential::infrastructure::mongo_oauth_store::MongoOAuthStore::new(
            database.clone(),
        );
    oauth_store
        .ensure_indexes()
        .await
        .map_err(std::io::Error::other)?;
    let mut oauth_providers = std::collections::HashMap::new();
    if let Some(config) = config.github_oauth.clone() {
        let provider =
            crate::modules::credential::infrastructure::github_oauth::GitHubOAuth::new(config)
                .map_err(std::io::Error::other)?;
        oauth_providers.insert(
            "github".to_owned(),
            Arc::new(provider)
                as Arc<dyn crate::modules::credential::application::oauth_provider::OAuthProvider>,
        );
    }
    for config in config.oauth_providers.clone() {
        let id = config.provider.clone();
        let provider =
            crate::modules::credential::infrastructure::oauth2_provider::OAuth2Provider::new(
                config,
            )
            .map_err(std::io::Error::other)?;
        oauth_providers.insert(
            id,
            Arc::new(provider)
                as Arc<dyn crate::modules::credential::application::oauth_provider::OAuthProvider>,
        );
    }
    let oauth = Some(Arc::new(
        crate::modules::credential::application::oauth_service::OAuthService::new(
            Arc::new(oauth_store),
            oauth_providers,
            credential_cipher.clone(),
        ),
    ));
    let http_executor = Arc::new(
        crate::modules::execution::infrastructure::reqwest_executor::ReqwestNodeExecutor::new(
            credential_cipher.clone(),
            oauth.clone(),
        ),
    );
    let execution_repository = Arc::new(execution_repository);
    let trigger_repository = Arc::new(crate::modules::trigger::infrastructure::mongo_trigger_repository::MongoTriggerRepository::new(database.clone(), execution_repository.clone(), &config.credential_encryption_key, config.trigger.delivery_retention_days).map_err(std::io::Error::other)?);
    trigger_repository
        .ensure_indexes()
        .await
        .map_err(std::io::Error::other)?;
    let mut state = AppState::new(
        config.trigger.clone(),
        trigger_repository,
        http_executor,
        Arc::new(analytics_repository),
        Arc::new(notification_repository),
        Arc::new(task_repository),
        execution_repository,
        Arc::new(credential_repository),
        credential_cipher,
        Arc::new(workspace_repository),
        workflow_repository,
        Arc::new(node_type_repository),
        Arc::new(user_repository),
        Arc::new(refresh_sessions),
        jwt_service,
        Arc::new(mailer),
        audit.clone(),
        config.cookie_secure,
        audit.monitor.clone(),
    );

    state.oauth = oauth;
    let ai_store =
        crate::modules::ai::infrastructure::mongo_ai_store::MongoAiStore::new(database.clone());
    ai_store
        .ensure_indexes()
        .await
        .map_err(std::io::Error::other)?;
    let ai = Arc::new(crate::modules::ai::application::AiService::new(
        config.ai.clone(),
        Arc::new(ai_store),
        Arc::new(crate::modules::ai::infrastructure::compatible_provider::CompatibleProvider),
        Arc::new(
            crate::modules::ai::infrastructure::credential_adapter::AiCredentialAdapter(
                state.credential_cipher.clone(),
            ),
        ),
    ));
    state.ai_executor = Some(Arc::new(
        crate::modules::ai::infrastructure::execution_adapter::AiExecutionAdapter(ai.clone()),
    ));
    state.ai = Some(ai);
    let retention_store =
        crate::modules::retention::infrastructure::mongo_retention_store::MongoRetentionStore::new(
            database.clone(),
        );
    if config.retention.mode != crate::app::config::retention::RetentionMode::Off {
        retention_store
            .ensure_indexes()
            .await
            .map_err(std::io::Error::other)?;
    }
    let retention = Arc::new(
        crate::modules::retention::application::RetentionService::new(
            config.retention.clone(),
            Arc::new(retention_store),
            Arc::new(
                crate::modules::retention::infrastructure::file_archive::FileArchive::new(
                    config.retention.directory.clone(),
                ),
            ),
        ),
    );
    state.retention = Some(retention.clone());
    state.update_stream_slots = Arc::new(tokio::sync::Semaphore::new(
        config.notification.stream_max_connections as usize,
    ));
    state.task_config = config.task;
    state.google_verifier = config
        .google_client_id
        .map(crate::modules::identity::infrastructure::google::GoogleVerifier::new)
        .transpose()
        .map_err(std::io::Error::other)?
        .map(Arc::new);

    let listener = tokio::net::TcpListener::bind(config.bind_addr).await?;
    let _retention_worker = retention.start();
    let _notification_worker =
        crate::modules::notification::application::notification_worker::start(
            state.notification_worker(),
            config.notification,
        );
    let _trigger_worker = crate::modules::trigger::application::trigger_worker::start(
        state.trigger_repository.clone(),
        config.trigger,
    );
    let _execution_worker = crate::modules::execution::application::execution_worker::start(
        state.execution_worker(),
        config.execution,
    );

    println!("Workflow API listening on http://{}", config.bind_addr);

    axum::serve(
        listener,
        startup::build_router(state).into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .await
}
