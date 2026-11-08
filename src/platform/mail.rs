use std::sync::Arc;

use async_trait::async_trait;

use crate::{
    modules::{
        audit::{
            application::audit::{self, AuditLog},
            domain::{ActorKind, AuditActor, AuditContext, AuditEvent, AuditOutcome, action},
        },
        identity::{
            application::{
                auth_service::{hash_token, new_token, valid_token},
                user_repository::UserRepository,
            },
            domain::auth::TokenPurpose,
        },
    },
    shared::types::id::{UserId, WorkspaceId},
};

pub struct EmailJob {
    pub id: String,
    context: AuditContext,
    initiator: AuditActor,
    task: EmailTask,
}

impl EmailJob {
    pub fn new(task: EmailTask) -> Self {
        let mut scope = audit::current_scope();
        let id = ulid::Ulid::generate().to_string();
        if scope.context.correlation_id.is_none() {
            scope.context.correlation_id = Some(id.clone());
        }
        Self {
            id,
            context: scope.context,
            initiator: scope.actor,
            task,
        }
    }

    pub fn event(&self, action: &str, outcome: AuditOutcome) -> AuditEvent {
        let mut event = AuditEvent::new(action, outcome);
        event.actor = self.initiator.clone();
        event.context = self.context.clone();
        event.metadata.job_id = Some(self.id.clone());
        event.metadata.email_purpose = Some(
            match &self.task {
                EmailTask::Token { purpose, .. } => purpose.as_str(),
                EmailTask::WorkspaceInvitation { .. } => "workspace_invitation",
                EmailTask::EmailChange { .. } => "email_change",
                EmailTask::EmailChanged { .. } => "email_changed_notification",
            }
            .to_owned(),
        );
        event
    }
}

pub enum EmailTask {
    WorkspaceInvitation {
        email: String,
        token: String,
        workspace: WorkspaceId,
    },
    Token {
        email: String,
        purpose: TokenPurpose,
    },
    EmailChange {
        email: String,
        token: String,
        user: UserId,
    },
    EmailChanged {
        email: String,
        user: UserId,
    },
}

#[async_trait]
pub trait Mailer: Send + Sync {
    async fn send_workflow_email(
        &self,
        email: &str,
        subject: &str,
        body: &str,
    ) -> Result<(), String>;
    async fn send_notification(
        &self,
        email: &str,
        notification: &crate::modules::notification::domain::Notification,
    ) -> Result<(), String>;
    async fn send_invitation(&self, email: &str, token: &str) -> Result<(), String>;
    async fn send_email_changed(&self, email: &str) -> Result<(), String>;

    async fn send_token(
        &self,
        email: &str,
        purpose: TokenPurpose,
        token: &str,
    ) -> Result<(), String>;
}

pub struct SmtpMailer {
    transport: lettre::AsyncSmtpTransport<lettre::Tokio1Executor>,
    from: lettre::message::Mailbox,
    public_app_url: url::Url,
}

impl SmtpMailer {
    pub fn new(
        config: &crate::app::config::SmtpConfig,
        public_app_url: &url::Url,
    ) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        use crate::app::config::SmtpSecurity;
        use lettre::transport::smtp::authentication::Credentials;

        let builder = match config.security {
            SmtpSecurity::Tls => {
                lettre::AsyncSmtpTransport::<lettre::Tokio1Executor>::relay(&config.host)?
            }
            SmtpSecurity::Starttls => {
                lettre::AsyncSmtpTransport::<lettre::Tokio1Executor>::starttls_relay(&config.host)?
            }
        };

        let transport = builder
            .port(config.port)
            .credentials(Credentials::new(
                config.username.clone(),
                config.password.clone(),
            ))
            .build();

        Ok(Self {
            transport,
            from: config.from.clone(),
            public_app_url: public_app_url.clone(),
        })
    }
}

#[async_trait]
impl Mailer for SmtpMailer {
    async fn send_workflow_email(
        &self,
        email: &str,
        subject: &str,
        body: &str,
    ) -> Result<(), String> {
        use lettre::AsyncTransport;

        if subject.trim().is_empty()
            || subject.chars().count() > 200
            || body.is_empty()
            || body.chars().count() > 20000
        {
            return Err("Invalid workflow email content".to_owned());
        }
        let message = lettre::Message::builder()
            .from(self.from.clone())
            .to(email.parse().map_err(|_| "Invalid email")?)
            .subject(subject)
            .body(body.to_owned())
            .map_err(|_| "Invalid workflow email message")?;
        self.transport
            .send(message)
            .await
            .map(|_| ())
            .map_err(|error| {
                let category = if error.is_timeout() {
                    "timeout"
                } else if error.is_permanent() {
                    "permanent_rejection"
                } else if error.is_transient() {
                    "transient_rejection"
                } else if error.is_client() {
                    "client_error"
                } else if error.is_response() {
                    "response_error"
                } else if error.is_transport_shutdown() {
                    "transport_shutdown"
                } else {
                    "connection_or_tls_error"
                };
                let status = error
                    .status()
                    .map(u16::from)
                    .map(|code| format!(" status={code}"))
                    .unwrap_or_default();
                format!("SMTP delivery failed: {category}{status}")
            })
    }

    async fn send_notification(
        &self,
        email: &str,
        notification: &crate::modules::notification::domain::Notification,
    ) -> Result<(), String> {
        use lettre::AsyncTransport;
        let kind = serde_json::to_value(notification.kind).map_err(|_| "Invalid notification")?;
        let kind = kind.as_str().ok_or("Invalid notification")?;
        let message = lettre::Message::builder().from(self.from.clone())
            .to(email.parse().map_err(|_| "Invalid email")?)
            .message_id(Some(format!("<notification-{}@{}>", notification.id, self.public_app_url.host_str().ok_or("Invalid application host")?)))
            .subject(format!("AI Workflow: {}", kind.replace('_', " ")))
            .body(format!("You have a new AI Workflow notification: {}.\n\nSign in to your application to view the current details.\nWorkspace: {}\nResource: {} / {}\n\nManage email notifications in your notification preferences.", kind.replace('_', " "), notification.workspace_id, notification.resource_type, notification.resource_id))
            .map_err(|_| "Invalid notification message")?;
        self.transport
            .send(message)
            .await
            .map(|_| ())
            .map_err(|_| "SMTP delivery failed".to_owned())
    }

    async fn send_invitation(&self, email: &str, token: &str) -> Result<(), String> {
        use lettre::AsyncTransport;
        let mut link = self
            .public_app_url
            .join("/accept-invitation")
            .map_err(|_| "Invalid invitation URL")?;
        link.set_fragment(Some(&format!("token={token}")));
        let message = lettre::Message::builder().from(self.from.clone())
            .to(email.parse().map_err(|_| "Invalid email")?)
            .subject("You are invited to an AI Workflow workspace")
            .body(format!("Sign in with this email address to accept your workspace invitation:\n\n{link}\n\nIf you did not expect this invitation, you can ignore this email."))
            .map_err(|error| error.to_string())?;
        self.transport
            .send(message)
            .await
            .map(|_| ())
            .map_err(|error| error.to_string())
    }

    async fn send_email_changed(&self, email: &str) -> Result<(), String> {
        use lettre::AsyncTransport;

        let message = lettre::Message::builder()
            .from(self.from.clone())
            .to(email.parse().map_err(|_| "Invalid email")?)
            .subject("Your AI Workflow email address was changed")
            .body(String::from(
                "Your account email address was changed after verification of the new address.\n\n\
                 All previous sessions have been revoked. If you did not make this change, contact support immediately.",
            ))
            .map_err(|e| e.to_string())?;

        self.transport
            .send(message)
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    async fn send_token(
        &self,
        email: &str,
        purpose: TokenPurpose,
        token: &str,
    ) -> Result<(), String> {
        use lettre::AsyncTransport;

        let (subject, body) = email_content(&self.public_app_url, purpose, token)?;

        let message = lettre::Message::builder()
            .from(self.from.clone())
            .to(email.parse().map_err(|_| "Invalid email")?)
            .subject(subject)
            .body(body)
            .map_err(|e| e.to_string())?;

        self.transport
            .send(message)
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
}

pub fn start_email_worker(
    users: Arc<dyn UserRepository>,
    mailer: Arc<dyn Mailer>,
    audit: Arc<dyn AuditLog>,
) -> tokio::sync::mpsc::Sender<EmailJob> {
    let (tx, mut rx) = tokio::sync::mpsc::channel::<EmailJob>(256);

    tokio::spawn(async move {
        while let Some(job) = rx.recv().await {
            let mut failure = job
                .event(action::EMAIL_DELIVERY, AuditOutcome::Failure)
                .reason("EMAIL_JOB_FAILED");
            failure.metadata.initiator = Some(failure.actor.clone());
            failure.actor = AuditActor {
                kind: ActorKind::System,
                id: Some("email_worker".to_owned()),
            };

            let scope = std::sync::Arc::new(std::sync::Mutex::new(audit::AuditScope {
                actor: failure.actor.clone(),
                target: failure.target.clone(),
                context: failure.context.clone(),
            }));
            if audit::AUDIT_SCOPE
                .scope(scope, process_email_job(&users, &mailer, &audit, job))
                .await
                .is_err()
            {
                audit::write(&audit, failure).await;
            }
        }
    });

    tx
}

async fn process_email_job(
    users: &Arc<dyn UserRepository>,
    mailer: &Arc<dyn Mailer>,
    audit: &Arc<dyn AuditLog>,
    job: EmailJob,
) -> Result<(), ()> {
    let mut event = job.event(action::EMAIL_DELIVERY, AuditOutcome::Success);
    event.metadata.initiator = Some(event.actor.clone());
    event.actor = AuditActor {
        kind: ActorKind::System,
        id: Some("email_worker".to_owned()),
    };

    let (email, purpose) = match job.task {
        EmailTask::WorkspaceInvitation {
            email,
            token,
            workspace,
        } => {
            event.workspace_id = Some(workspace.to_string());
            let delivered = matches!(
                tokio::time::timeout(
                    std::time::Duration::from_secs(30),
                    mailer.send_invitation(&email, &token)
                )
                .await,
                Ok(Ok(()))
            );
            return record_delivery(audit, event.target("workspace", workspace), delivered).await;
        }
        EmailTask::Token { email, purpose } => (email, purpose),
        EmailTask::EmailChange { email, token, user } => {
            let delivered = matches!(
                tokio::time::timeout(
                    std::time::Duration::from_secs(30),
                    mailer.send_token(&email, TokenPurpose::EmailChange, &token),
                )
                .await,
                Ok(Ok(()))
            );

            return record_delivery(audit, event.target("user", user), delivered).await;
        }
        EmailTask::EmailChanged { email, user } => {
            let delivered = matches!(
                tokio::time::timeout(
                    std::time::Duration::from_secs(30),
                    mailer.send_email_changed(&email),
                )
                .await,
                Ok(Ok(()))
            );

            return record_delivery(audit, event.target("user", user), delivered).await;
        }
    };

    let user = users.find_by_email(&email).await.map_err(|_| ())?;

    let Some(user) = user else {
        event.outcome = AuditOutcome::Skipped;
        audit::write(audit, event.reason("ACCOUNT_NOT_FOUND")).await;
        return Ok(());
    };

    event = event.target("user", user.id);

    if matches!(purpose, TokenPurpose::EmailChange)
        || matches!(purpose, TokenPurpose::EmailVerification) && user.email_verified
    {
        event.outcome = AuditOutcome::Skipped;
        audit::write(audit, event.reason("ACCOUNT_NOT_ELIGIBLE")).await;
        return Ok(());
    }

    let token = new_token().map_err(|_| ())?;

    let stored = users
        .set_token(
            &user,
            purpose,
            &hash_token(&token),
            (chrono::Utc::now() + chrono::Duration::minutes(purpose.ttl_minutes())).timestamp(),
            event.context.correlation_id.as_deref().unwrap_or(&job.id),
        )
        .await
        .map_err(|_| ())?;

    if !stored {
        event.outcome = AuditOutcome::Skipped;
        audit::write(audit, event.reason("CREDENTIALS_CHANGED")).await;
        return Ok(());
    }

    let delivered = match tokio::time::timeout(
        std::time::Duration::from_secs(30),
        mailer.send_token(&email, purpose, &token),
    )
    .await
    {
        Ok(Ok(())) => true,
        Ok(Err(error)) => {
            eprintln!("verification email SMTP error: {error}");
            false
        }
        Err(_) => {
            eprintln!("verification email SMTP send timed out after 30 seconds");
            false
        }
    };

    record_delivery(audit, event, delivered).await
}

async fn record_delivery(
    audit: &Arc<dyn AuditLog>,
    mut event: AuditEvent,
    delivered: bool,
) -> Result<(), ()> {
    if !delivered {
        event.outcome = AuditOutcome::Failure;
        event.reason_code = Some("SMTP_DELIVERY_FAILED".to_owned());
    }

    audit::write(audit, event).await;
    Ok(())
}

fn email_content(
    base: &url::Url,
    purpose: TokenPurpose,
    token: &str,
) -> Result<(&'static str, String), String> {
    if !valid_token(token) {
        return Err("Invalid email token".into());
    }

    let (path, subject, action, lifetime) = match purpose {
        TokenPurpose::EmailVerification => (
            "verify-email",
            "Verify your AI Workflow email",
            "Confirm your email address",
            "24 hours",
        ),
        TokenPurpose::PasswordReset => (
            "reset-password",
            "Reset your AI Workflow password",
            "Choose a new password",
            "30 minutes",
        ),
        TokenPurpose::EmailChange => (
            "confirm-email-change",
            "Confirm your new AI Workflow email",
            "Confirm your new email address",
            "30 minutes",
        ),
    };

    let mut link = base.join(path).map_err(|_| "Invalid app URL")?;

    link.set_fragment(Some(&format!("token={token}")));

    Ok((
        subject,
        format!(
            "{action} by opening this link:\n\n\
             {link}\n\n\
             This link expires in {lifetime} and can only be used once. \
             Opening the page does not confirm the action; use the button on the page.\n\n\
             If you did not request this, ignore this email."
        ),
    ))
}
