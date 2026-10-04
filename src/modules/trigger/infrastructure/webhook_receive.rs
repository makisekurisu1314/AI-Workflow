use super::{
    mongo_trigger_repository::{MongoTriggerRepository, decode},
    webhook_security::{token_header, token_matches},
};
use crate::{
    modules::{
        execution::application::execution_repository::ExecutionError as Error,
        trigger::domain::webhook::{WebhookDelivery, WebhookOutcome, WebhookProvider},
    },
    shared::types::id::{NodeId, WebhookDeliveryId, WorkflowId},
};
use mongodb::bson::{self, Document};
use sha2::{Digest, Sha256};

impl MongoTriggerRepository {
    pub(super) async fn receive(
        &self,
        workflow: WorkflowId,
        node: NodeId,
        delivery: WebhookDelivery,
        document: Document,
        delivery_id: WebhookDeliveryId,
        reason: &mut &'static str,
    ) -> Result<WebhookOutcome, Error> {
        let activation = decode(&document)?;
        let status = activation
            .nodes
            .iter()
            .find(|item| item.node_id == node)
            .ok_or(Error::Storage)?;
        if !status.effective_enabled {
            return Err(Error::Forbidden);
        }
        let config = status.webhook.as_ref().ok_or(Error::Storage)?;
        let record = document
            .get_array("nodes")
            .map_err(|_| Error::Storage)?
            .iter()
            .filter_map(|value| value.as_document())
            .find(|record| record.get_str("node_id").ok() == Some(node.to_string().as_str()))
            .ok_or(Error::Storage)?;
        *reason = "authentication_failed";
        let header = |name: &str| delivery.headers.get(name).map(String::as_str);
        if config.provider == WebhookProvider::Github {
            let encrypted = bson::deserialize_from_document(
                record
                    .get_document("encrypted_secret")
                    .map_err(|_| Error::Storage)?
                    .clone(),
            )
            .map_err(|_| Error::Storage)?;
            self.security
                .verify_github(
                    workflow,
                    node,
                    &encrypted,
                    header("x-hub-signature-256").ok_or(Error::Forbidden)?,
                    &delivery.body,
                )
                .map_err(|_| Error::Forbidden)?;
        } else if !token_matches(
            header(token_header(config.provider)).ok_or(Error::Forbidden)?,
            record.get_str("secret_hash").map_err(|_| Error::Storage)?,
        ) {
            return Err(Error::Forbidden);
        }
        *reason = "invalid_json";
        let body: serde_json::Value =
            serde_json::from_slice(&delivery.body).map_err(|_| Error::InvalidInput)?;
        *reason = "invalid_event_header";
        let event = match config.provider {
            WebhookProvider::Github => Some(header("x-github-event").ok_or(Error::InvalidInput)?),
            WebhookProvider::Gitlab => Some(header("x-gitlab-event").ok_or(Error::InvalidInput)?),
            WebhookProvider::Json => None,
        };
        if config.provider == WebhookProvider::Github && event == Some("ping") {
            return Ok(WebhookOutcome::Ignored("ping"));
        }
        if !config.events.is_empty()
            && !event.is_some_and(|value| config.events.iter().any(|allowed| allowed == value))
        {
            return Ok(WebhookOutcome::Ignored("event_filtered"));
        }
        *reason = "invalid_delivery_id";
        let request_key = match config.provider {
            WebhookProvider::Github => header("x-github-delivery"),
            WebhookProvider::Gitlab => header("webhook-id").or_else(|| header("idempotency-key")),
            WebhookProvider::Json => match &config.delivery_id_pointer {
                Some(pointer) => body.pointer(pointer).and_then(serde_json::Value::as_str),
                None => header("idempotency-key"),
            },
        }
        .ok_or(Error::InvalidInput)?;
        crate::modules::execution::application::execution_service::ExecutionService::validate_input(request_key, &serde_json::Map::new())?;
        *reason = "invalid_input_mapping";
        let input = config.map_input(&body).map_err(|_| Error::InvalidInput)?;
        crate::modules::execution::application::execution_service::ExecutionService::validate_input(request_key, &input)?;
        let key = format!(
            "hook_{}",
            hex::encode(Sha256::digest(format!(
                "{node}:{}:{request_key}",
                status.revision
            )))
        );
        *reason = "dispatch_failed";
        let execution = self
            .dispatch(
                &activation,
                node,
                Some(Sha256::digest(&delivery.body).into()),
                Some(delivery_id),
                None,
                key,
                input,
            )
            .await?;
        Ok(WebhookOutcome::Execution(Box::new(execution)))
    }
}
