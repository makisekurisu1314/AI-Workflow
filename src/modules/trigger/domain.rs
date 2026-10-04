pub mod delivery;
pub mod webhook;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::str::FromStr;

use crate::shared::types::id::{NodeId, UserId, WorkflowId};

pub fn next_schedule(
    settings: &Map<String, Value>,
    after: DateTime<Utc>,
) -> Result<DateTime<Utc>, &'static str> {
    let expression = settings
        .get("cron")
        .and_then(Value::as_str)
        .ok_or("Cron is required")?;
    if expression.len() > 100 || expression.split_whitespace().count() != 5 {
        return Err("Use five-field cron: minute hour day month weekday");
    }
    let timezone = settings
        .get("timezone")
        .and_then(Value::as_str)
        .ok_or("Timezone is required")?
        .parse::<chrono_tz::Tz>()
        .map_err(|_| "Invalid IANA timezone")?;
    let schedule = cron::Schedule::from_str(&format!("0 {expression}"))
        .map_err(|_| "Invalid cron expression")?;
    schedule
        .after(&after.with_timezone(&timezone))
        .next()
        .map(|date| date.with_timezone(&Utc))
        .ok_or("Schedule has no future occurrence")
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ActivationRequest {
    pub revision: i64,
    pub version: u32,
    pub enabled: bool,
}

#[derive(Serialize)]
pub struct Activation {
    pub workflow_id: WorkflowId,
    pub revision: i64,
    pub version: u32,
    pub enabled: bool,
    pub disabled_reason: Option<String>,
    pub run_as: UserId,
    pub nodes: Vec<TriggerStatus>,
}

#[derive(Serialize)]
pub struct TriggerStatus {
    pub disabled_reason: Option<String>,
    pub revision: i64,
    pub enabled: bool,
    pub effective_enabled: bool,
    pub run_as: UserId,
    pub webhook: Option<webhook::WebhookConfig>,
    pub node_id: NodeId,
    pub kind: crate::modules::node_catalog::domain::node_type::TriggerKind,
    pub next_run_at: Option<DateTime<Utc>>,
    pub webhook_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub webhook_secret: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TriggerRequest {
    pub revision: i64,
    pub enabled: bool,
    #[serde(default)]
    pub rotate_secret: bool,
    pub webhook: Option<webhook::WebhookConfig>,
}
