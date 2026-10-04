use std::time::{Duration, Instant};

use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header, jwk::JwkSet};
use serde::Deserialize;
use tokio::sync::Mutex;

use crate::modules::identity::application::auth_service::AuthError;

const GOOGLE_JWKS_URL: &str = "https://www.googleapis.com/oauth2/v3/certs";
const HTTP_TIMEOUT: Duration = Duration::from_secs(10);
const RETRY_DELAY: Duration = Duration::from_secs(30);
const DEFAULT_CACHE_TTL: Duration = Duration::from_secs(300);
const MAX_CACHE_TTL_SECS: u64 = 86_400;

pub struct GoogleVerifier {
    client_id: String,
    client: reqwest::Client,
    cache: Mutex<KeyCache>,
}

struct KeyCache {
    keys: Option<JwkSet>,
    expires_at: Instant,
    retry_at: Instant,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GoogleIdentity {
    pub sub: String,
    pub email: String,
    pub email_verified: bool,
    pub name: Option<String>,
    pub hd: Option<String>,

    azp: Option<String>,
    iat: i64,
}

impl GoogleVerifier {
    pub fn new(client_id: String) -> Result<Self, reqwest::Error> {
        let client = reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()?;

        Ok(Self {
            client_id,
            client,
            cache: Mutex::new(KeyCache {
                keys: None,
                expires_at: Instant::now(),
                retry_at: Instant::now(),
            }),
        })
    }

    pub async fn verify(&self, token: &str) -> Result<GoogleIdentity, AuthError> {
        let header = decode_header(token).map_err(|_| AuthError::InvalidCredentials)?;

        if header.alg != Algorithm::RS256 {
            return Err(AuthError::InvalidCredentials);
        }

        let kid = header.kid.ok_or(AuthError::InvalidCredentials)?;

        let key = self.decoding_key(&kid).await?;

        let mut validation = Validation::new(Algorithm::RS256);

        validation.set_audience(&[&self.client_id]);

        validation.set_issuer(&["https://accounts.google.com", "accounts.google.com"]);

        validation.set_required_spec_claims(&["exp", "iss", "aud", "sub", "iat"]);

        validation.leeway = 30;

        let identity = decode::<GoogleIdentity>(token, &key, &validation)
            .map_err(|_| AuthError::InvalidCredentials)?
            .claims;

        self.validate_identity(&identity)?;

        Ok(identity)
    }

    async fn decoding_key(&self, kid: &str) -> Result<DecodingKey, AuthError> {
        {
            let cache = self.cache.lock().await;

            if Instant::now() < cache.expires_at {
                if let Some(jwk) = cache.keys.as_ref().and_then(|keys| keys.find(kid)) {
                    return DecodingKey::from_jwk(jwk).map_err(|_| AuthError::GoogleUnavailable);
                }
            }
        }

        self.refresh_keys().await?;

        let cache = self.cache.lock().await;

        let jwk = cache
            .keys
            .as_ref()
            .and_then(|keys| keys.find(kid))
            .ok_or(AuthError::InvalidCredentials)?;

        DecodingKey::from_jwk(jwk).map_err(|_| AuthError::GoogleUnavailable)
    }

    async fn refresh_keys(&self) -> Result<(), AuthError> {
        {
            let mut cache = self.cache.lock().await;
            let now = Instant::now();

            if now < cache.retry_at {
                if now < cache.expires_at {
                    return Ok(());
                }

                return Err(AuthError::GoogleUnavailable);
            }

            cache.retry_at = now + RETRY_DELAY;
        }

        let response = self
            .client
            .get(GOOGLE_JWKS_URL)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|_| AuthError::GoogleUnavailable)?;

        let max_age = response
            .headers()
            .get(reqwest::header::CACHE_CONTROL)
            .and_then(|value| value.to_str().ok())
            .and_then(parse_max_age)
            .unwrap_or(DEFAULT_CACHE_TTL.as_secs())
            .min(MAX_CACHE_TTL_SECS);

        let keys = response
            .json::<JwkSet>()
            .await
            .map_err(|_| AuthError::GoogleUnavailable)?;

        let mut cache = self.cache.lock().await;

        cache.keys = Some(keys);
        cache.expires_at = Instant::now() + Duration::from_secs(max_age);

        Ok(())
    }

    fn validate_identity(&self, identity: &GoogleIdentity) -> Result<(), AuthError> {
        let now = chrono::Utc::now().timestamp();

        if identity.sub.is_empty()
            || identity.sub.len() > 255
            || identity.iat > now + 30
            || identity
                .azp
                .as_ref()
                .is_some_and(|azp| azp != &self.client_id)
            || identity.email.len() > 254
            || identity.email.parse::<lettre::Address>().is_err()
        {
            return Err(AuthError::InvalidCredentials);
        }

        if !identity.email_verified {
            return Err(AuthError::EmailNotVerified);
        }

        Ok(())
    }
}

fn parse_max_age(value: &str) -> Option<u64> {
    value
        .split(',')
        .find_map(|part| part.trim().strip_prefix("max-age=")?.parse().ok())
}
