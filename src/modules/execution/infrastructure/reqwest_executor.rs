use super::http_mapping::{self as http, CredentialMaterial};
use crate::platform::network::public_ipv4;
use crate::{
    app::config::ExecutionConfig,
    modules::{
        credential::infrastructure::credential_cipher::CredentialCipher,
        execution::application::{
            execution_repository::ExecutionJob, http_executor::HttpNodeExecutor,
        },
    },
};
use async_trait::async_trait;
use serde_json::{Map, Value};
use std::{
    net::{IpAddr, SocketAddr},
    sync::Arc,
    time::Duration,
};

pub struct ReqwestNodeExecutor {
    cipher: Arc<CredentialCipher>,
    oauth: Option<Arc<crate::modules::credential::application::oauth_service::OAuthService>>,
}

impl ReqwestNodeExecutor {
    pub fn new(
        cipher: Arc<CredentialCipher>,
        oauth: Option<Arc<crate::modules::credential::application::oauth_service::OAuthService>>,
    ) -> Self {
        Self { cipher, oauth }
    }
}

#[async_trait]
impl HttpNodeExecutor for ReqwestNodeExecutor {
    async fn execute(
        &self,
        config: &ExecutionConfig,
        job: &ExecutionJob,
    ) -> Result<Map<String, Value>, &'static str> {
        let mut oauth_revision = None;
        let grant = if job.delegated_credential {
            use crate::modules::node_catalog::domain::node_type::ExecutionDefinition;
            let Some(ExecutionDefinition::Http {
                credential_field: Some(field),
                ..
            }) = &job.definition.execution
            else {
                return Err("CREDENTIAL_ACCESS_DENIED");
            };
            Some(
                crate::modules::credential::application::oauth_store::CredentialExecutionGrant {
                    execution_id: job.execution.id,
                    node_id: job.execution.nodes[job.index].node_id,
                    lease_id: &job.lease_id,
                    credential_field: field,
                },
            )
        } else {
            None
        };
        let credential = if let Some(credential) = &job.credential {
            let secret = if credential.oauth.is_some() {
                let resolved = self.oauth.as_ref().ok_or("OAUTH_UNAVAILABLE")?.access_for_execution(credential.workspace_id,job.execution.started_by,credential.id,None,grant).await.map_err(|error| match error {
                    crate::modules::credential::application::oauth_store::OAuthError::ReauthRequired => "OAUTH_REAUTH_REQUIRED",
                    crate::modules::credential::application::oauth_store::OAuthError::Conflict => "OAUTH_REFRESH_BUSY",
                    _ => "OAUTH_TOKEN_UNAVAILABLE",
                })?;
                oauth_revision = Some(resolved.revision);
                resolved.secret
            } else {
                self.cipher
                    .open(
                        credential.workspace_id,
                        credential.id,
                        credential.kind,
                        credential
                            .encrypted_secret
                            .as_ref()
                            .ok_or("CREDENTIAL_UNAVAILABLE")?,
                    )
                    .map_err(|_| "CREDENTIAL_DECRYPTION_FAILED")?
            };
            Some(CredentialMaterial {
                id: credential.id,
                kind: credential.kind,
                secret,
            })
        } else {
            None
        };
        let prepared = http::prepare(&job.definition, &job.settings, credential.as_ref())
            .map_err(|_| "HTTP_PREPARATION_FAILED")?;
        let url = prepared.request.url();
        let host = match url.host() {
            Some(url::Host::Domain(host)) => host,
            _ => return Err("HTTP_DESTINATION_DENIED"),
        };
        if let Some(provider) = job
            .credential
            .as_ref()
            .and_then(|credential| credential.oauth.as_ref())
            .filter(|_| oauth_revision.is_some())
            .map(|metadata| metadata.provider.as_str())
        {
            let permitted_host = match provider {
                "github" => "api.github.com",
                "google" => "sheets.googleapis.com",
                "microsoft" => "graph.microsoft.com",
                _ => return Err("OAUTH_DESTINATION_DENIED"),
            };
            if host != permitted_host {
                return Err("OAUTH_DESTINATION_DENIED");
            }
        }
        if url.scheme() != "https"
            || url.port_or_known_default() != Some(443)
            || !config.allowed_hosts.iter().any(|item| item == host)
        {
            return Err("HTTP_DESTINATION_DENIED");
        }
        let resolved =
            tokio::time::timeout(Duration::from_secs(5), tokio::net::lookup_host((host, 443)))
                .await
                .map_err(|_| "HTTP_DNS_FAILED")?
                .map_err(|_| "HTTP_DNS_FAILED")?;
        let mut addresses = Vec::new();
        for address in resolved {
            if let IpAddr::V4(ip) = address.ip() {
                if !public_ipv4(ip) {
                    return Err("HTTP_DESTINATION_DENIED");
                }
                addresses.push(SocketAddr::new(IpAddr::V4(ip), 443));
            }
        }
        if addresses.is_empty() {
            return Err("HTTP_DNS_FAILED");
        }
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .resolve_to_addrs(host, &addresses)
            .connect_timeout(Duration::from_secs(10))
            .build()
            .map_err(|_| "HTTP_CLIENT_UNAVAILABLE")?;
        let attempts = if prepared.request.method() == reqwest::Method::GET {
            prepared.max_retries + 1
        } else {
            1
        };
        for attempt in 0..attempts {
            let request = prepared
                .request
                .try_clone()
                .ok_or("HTTP_PREPARATION_FAILED")?;
            let response = client.execute(request).await;
            let mut response = match response {
                Ok(response) => response,
                Err(_) if attempt + 1 < attempts => {
                    tokio::time::sleep(Duration::from_millis(250 * u64::from(attempt + 1))).await;
                    continue;
                }
                Err(_) => return Err("HTTP_TRANSPORT_FAILED"),
            };
            if response
                .content_length()
                .is_some_and(|length| length > prepared.max_response_bytes as u64)
            {
                return Err("HTTP_RESPONSE_TOO_LARGE");
            }
            let status = response.status().as_u16();
            if status == 401 {
                if let (Some(oauth), Some(revision), Some(credential)) =
                    (&self.oauth, oauth_revision, &job.credential)
                {
                    let _ = oauth
                        .reject_for_execution(
                            credential.workspace_id,
                            job.execution.started_by,
                            credential.id,
                            revision,
                            "provider_rejected",
                            grant,
                        )
                        .await;
                    return Err("OAUTH_REAUTH_REQUIRED");
                }
            }

            let headers = response.headers().clone();
            let mut body = Vec::new();
            while let Some(chunk) = response.chunk().await.map_err(|_| "HTTP_RESPONSE_FAILED")? {
                if chunk.len() > prepared.max_response_bytes.saturating_sub(body.len()) {
                    return Err("HTTP_RESPONSE_TOO_LARGE");
                }
                body.extend_from_slice(&chunk);
            }
            let outputs =
                http::map_response(&job.definition, status, &headers, &body).map_err(|error| {
                    match error {
                        "HTTP response status is not accepted" => match status {
                            400 => "HTTP_RESPONSE_STATUS_400",
                            401 => "HTTP_RESPONSE_STATUS_401",
                            403 => "HTTP_RESPONSE_STATUS_403",
                            404 => "HTTP_RESPONSE_STATUS_404",
                            429 => "HTTP_RESPONSE_STATUS_429",
                            500..=599 => "HTTP_RESPONSE_SERVER_ERROR",
                            _ => "HTTP_RESPONSE_STATUS_REJECTED",
                        },
                        "Response is not valid JSON" => "HTTP_RESPONSE_INVALID_JSON",
                        "Mapped response field is missing" => "HTTP_RESPONSE_FIELD_MISSING",
                        "Mapped response header is missing" => "HTTP_RESPONSE_HEADER_MISSING",
                        "Response header is not text" => "HTTP_RESPONSE_HEADER_INVALID",
                        "Mapped response does not satisfy output type" => {
                            "HTTP_RESPONSE_OUTPUT_TYPE_MISMATCH"
                        }
                        "Unknown response output" => "HTTP_RESPONSE_OUTPUT_UNKNOWN",
                        "HTTP response exceeds limit" => "HTTP_RESPONSE_TOO_LARGE",
                        _ => "HTTP_RESPONSE_MAPPING_FAILED",
                    }
                })?;
            if let Some(credential) = &credential {
                if outputs.values().any(|value| {
                    value
                        .as_str()
                        .is_some_and(|value| value.contains(&credential.secret))
                }) {
                    return Err("HTTP_RESPONSE_CONTAINS_CREDENTIAL");
                }
            }
            return Ok(outputs);
        }
        Err("HTTP_TRANSPORT_FAILED")
    }
}
