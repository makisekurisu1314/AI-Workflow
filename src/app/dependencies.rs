use crate::modules::analytics::application::analytics_service::AnalyticsServiceDependencies;
use crate::modules::credential::application::credential_service::CredentialServiceDependencies;
use crate::modules::execution::application::canvas_estimate_service::CanvasEstimateServiceDependencies;
use crate::modules::execution::application::execution_service::ExecutionServiceDependencies;
use crate::modules::execution::application::execution_worker::ExecutionWorkerDependencies;
use crate::modules::identity::application::auth_service::AuthServiceDependencies;
use crate::modules::identity::application::user_service::UserServiceDependencies;
use crate::modules::node_catalog::application::node_type_service::NodeTypeServiceDependencies;
use crate::modules::notification::application::notification_worker::NotificationWorkerDependencies;
use crate::modules::task::application::task_service::TaskServiceDependencies;
use crate::modules::workflow::application::canvas_service::CanvasServiceDependencies;
use crate::modules::workflow::application::workflow_service::WorkflowServiceDependencies;
use crate::modules::workflow::application::workflow_version_service::WorkflowVersionServiceDependencies;
use crate::modules::workspace::application::membership_service::MembershipServiceDependencies;
use crate::modules::workspace::application::workspace_service::WorkspaceServiceDependencies;

use super::state::AppState;

impl AppState {
    pub fn analytics_service(&self) -> AnalyticsServiceDependencies {
        AnalyticsServiceDependencies {
            analytics_repository: self.analytics_repository.clone(),
            audit: self.audit.clone(),
        }
    }
    pub fn credential_service(&self) -> CredentialServiceDependencies {
        CredentialServiceDependencies {
            credential_cipher: self.credential_cipher.clone(),
            credential_repository: self.credential_repository.clone(),
            workspace_repository: self.workspace_repository.clone(),
        }
    }
    pub fn canvas_estimate_service(&self) -> CanvasEstimateServiceDependencies {
        CanvasEstimateServiceDependencies {
            audit: self.audit.clone(),
            credential_repository: self.credential_repository.clone(),
            execution_repository: self.execution_repository.clone(),
            node_type_repository: self.node_type_repository.clone(),
            workflow_repository: self.workflow_repository.clone(),
            workspace_repository: self.workspace_repository.clone(),
        }
    }
    pub fn execution_service(&self) -> ExecutionServiceDependencies {
        ExecutionServiceDependencies {
            audit: self.audit.clone(),
            execution_repository: self.execution_repository.clone(),
        }
    }
    pub fn execution_worker(&self) -> ExecutionWorkerDependencies {
        ExecutionWorkerDependencies {
            tasks: self.task_service(),
            ai_executor: self.ai_executor.clone(),
            http_executor: self.http_executor.clone(),
            mailer: self.mailer.clone(),
            execution_repository: self.execution_repository.clone(),
        }
    }
    pub fn auth_service(&self) -> AuthServiceDependencies {
        AuthServiceDependencies {
            audit: self.audit.clone(),
            email_jobs: self.email_jobs.clone(),
            google_verifier: self.google_verifier.clone(),
            jwt_service: self.jwt_service.clone(),
            rate_limiter: self.rate_limiter.clone(),
            refresh_sessions: self.refresh_sessions.clone(),
            user_repository: self.user_repository.clone(),
        }
    }
    pub fn user_service(&self) -> UserServiceDependencies {
        UserServiceDependencies {
            audit: self.audit.clone(),
            email_jobs: self.email_jobs.clone(),
            google_verifier: self.google_verifier.clone(),
            jwt_service: self.jwt_service.clone(),
            rate_limiter: self.rate_limiter.clone(),
            refresh_sessions: self.refresh_sessions.clone(),
            user_repository: self.user_repository.clone(),
        }
    }
    pub fn node_type_service(&self) -> NodeTypeServiceDependencies {
        NodeTypeServiceDependencies {
            credential_repository: self.credential_repository.clone(),
            node_type_repository: self.node_type_repository.clone(),
            workflow_repository: self.workflow_repository.clone(),
            workspace_repository: self.workspace_repository.clone(),
        }
    }
    pub fn notification_worker(&self) -> NotificationWorkerDependencies {
        NotificationWorkerDependencies {
            mailer: self.mailer.clone(),
            notification_repository: self.notification_repository.clone(),
            user_repository: self.user_repository.clone(),
        }
    }
    pub fn task_service(&self) -> TaskServiceDependencies {
        TaskServiceDependencies {
            audit: self.audit.clone(),
            task_config: self.task_config.clone(),
            task_repository: self.task_repository.clone(),
        }
    }
    pub fn canvas_service(&self) -> CanvasServiceDependencies {
        CanvasServiceDependencies {
            ai_service: self.ai.clone(),
            credential_repository: self.credential_repository.clone(),
            node_type_repository: self.node_type_repository.clone(),
            workflow_repository: self.workflow_repository.clone(),
            workspace_repository: self.workspace_repository.clone(),
        }
    }
    pub fn workflow_service(&self) -> WorkflowServiceDependencies {
        WorkflowServiceDependencies {
            workflow_repository: self.workflow_repository.clone(),
            workspace_repository: self.workspace_repository.clone(),
        }
    }
    pub fn workflow_version_service(&self) -> WorkflowVersionServiceDependencies {
        WorkflowVersionServiceDependencies {
            workflow_repository: self.workflow_repository.clone(),
            workspace_repository: self.workspace_repository.clone(),
        }
    }
    pub fn membership_service(&self) -> MembershipServiceDependencies {
        MembershipServiceDependencies {
            audit: self.audit.clone(),
            email_jobs: self.email_jobs.clone(),
            user_repository: self.user_repository.clone(),
            workspace_repository: self.workspace_repository.clone(),
        }
    }
    pub fn workspace_service(&self) -> WorkspaceServiceDependencies {
        WorkspaceServiceDependencies {
            workspace_repository: self.workspace_repository.clone(),
        }
    }
}
