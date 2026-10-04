use crate::app::config::NotificationConfig;
use std::time::Duration;

pub fn start(
    state: NotificationWorkerDependencies,
    config: NotificationConfig,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let reminders = async {
            loop {
                if let Err(error) = state
                    .notification_repository
                    .remind_due_tasks(&config)
                    .await
                {
                    eprintln!("notification reminder worker failed: {error:?}");
                }
                if let Err(error) = state.notification_repository.cleanup(&config).await {
                    eprintln!("notification cleanup failed: {error:?}");
                }
                tokio::time::sleep(Duration::from_secs(config.poll_interval_seconds)).await;
            }
        };
        let email = async {
            loop {
                for _ in 0..config.batch_size {
                    let job = match state
                        .notification_repository
                        .claim_email(config.email_max_attempts)
                        .await
                    {
                        Ok(Some(job)) => job,
                        Ok(None) => break,
                        Err(error) => {
                            eprintln!("notification email claim failed: {error:?}");
                            break;
                        }
                    };
                    let outcome =
                        match tokio::time::timeout(Duration::from_secs(45), deliver(&state, &job))
                            .await
                        {
                            Ok(Ok(true)) => "sent",
                            Ok(Ok(false)) => "skipped",
                            _ => "failed",
                        };
                    if outcome == "failed" {
                        eprintln!(
                            "notification email delivery failed id={} attempt={}",
                            job.notification.id, job.attempts
                        );
                    }
                    if let Err(error) = state
                        .notification_repository
                        .finish_email(&job, outcome, config.email_max_attempts)
                        .await
                    {
                        eprintln!("notification email persistence failed: {error:?}");
                    }
                }
                tokio::time::sleep(Duration::from_secs(config.delivery_poll_seconds)).await;
            }
        };
        tokio::join!(reminders, email);
    })
}

async fn deliver(
    state: &NotificationWorkerDependencies,
    job: &crate::modules::notification::domain::NotificationEmailJob,
) -> Result<bool, ()> {
    if job.notification.deleted {
        return Ok(false);
    }
    let preferences = state
        .notification_repository
        .preferences(job.notification.recipient_id)
        .await
        .map_err(|_| ())?;
    if !preferences.email || preferences.disabled_kinds.contains(&job.notification.kind) {
        return Ok(false);
    }
    let Some(user) = state
        .user_repository
        .find_by_id(job.notification.recipient_id)
        .await
        .map_err(|_| ())?
    else {
        return Ok(false);
    };
    if !user.email_verified {
        return Ok(false);
    }
    if !state
        .notification_repository
        .email_pending(job)
        .await
        .map_err(|_| ())?
    {
        return Ok(false);
    }
    state
        .mailer
        .send_notification(&user.email, &job.notification)
        .await
        .map_err(|_| ())?;
    Ok(true)
}

#[derive(Clone)]
pub struct NotificationWorkerDependencies {
    pub(crate) mailer: std::sync::Arc<dyn crate::platform::mail::Mailer>,
    pub(crate) notification_repository: std::sync::Arc<dyn crate::modules::notification::application::notification_repository::NotificationRepository>,
    pub(crate) user_repository: std::sync::Arc<dyn crate::modules::identity::application::user_repository::UserRepository>,
}
