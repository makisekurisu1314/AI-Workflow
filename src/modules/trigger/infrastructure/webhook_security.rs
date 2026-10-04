use crate::{
    modules::{credential::domain::EncryptedSecret, trigger::domain::webhook::WebhookProvider},
    shared::types::id::{NodeId, WorkflowId},
};
use ring::{
    aead::{self, Aad, LessSafeKey, Nonce, UnboundKey},
    hmac,
};
use sha2::{Digest, Sha256};

pub struct WebhookSecurity(LessSafeKey);

impl WebhookSecurity {
    pub fn new(key: &[u8; 32]) -> Result<Self, &'static str> {
        UnboundKey::new(&aead::AES_256_GCM, key)
            .map(LessSafeKey::new)
            .map(Self)
            .map_err(|_| "Invalid webhook encryption key")
    }

    pub fn seal(
        &self,
        workflow: WorkflowId,
        node: NodeId,
        secret: &str,
    ) -> Result<EncryptedSecret, &'static str> {
        let mut nonce = [0; 12];
        getrandom::fill(&mut nonce).map_err(|_| "Webhook encryption unavailable")?;
        let mut ciphertext = secret.as_bytes().to_vec();
        self.0
            .seal_in_place_append_tag(
                Nonce::assume_unique_for_key(nonce),
                Aad::from(format!("webhook:v1:{workflow}:{node}")),
                &mut ciphertext,
            )
            .map_err(|_| "Webhook encryption unavailable")?;
        Ok(EncryptedSecret {
            version: 1,
            nonce: hex::encode(nonce),
            ciphertext: hex::encode(ciphertext),
        })
    }

    pub fn verify_github(
        &self,
        workflow: WorkflowId,
        node: NodeId,
        encrypted: &EncryptedSecret,
        signature: &str,
        body: &[u8],
    ) -> Result<(), &'static str> {
        if encrypted.version != 1 {
            return Err("Invalid encrypted webhook secret");
        }
        let mut nonce = [0; 12];
        hex::decode_to_slice(&encrypted.nonce, &mut nonce)
            .map_err(|_| "Invalid encrypted webhook secret")?;
        let mut ciphertext =
            hex::decode(&encrypted.ciphertext).map_err(|_| "Invalid encrypted webhook secret")?;
        let secret = self
            .0
            .open_in_place(
                Nonce::assume_unique_for_key(nonce),
                Aad::from(format!("webhook:v1:{workflow}:{node}")),
                &mut ciphertext,
            )
            .map_err(|_| "Webhook decryption failed")?;
        let mut expected = [0; 32];
        hex::decode_to_slice(
            signature
                .strip_prefix("sha256=")
                .ok_or("Invalid signature")?,
            &mut expected,
        )
        .map_err(|_| "Invalid signature")?;
        hmac::verify(&hmac::Key::new(hmac::HMAC_SHA256, secret), body, &expected)
            .map_err(|_| "Invalid signature")
    }
}

pub fn token_header(provider: WebhookProvider) -> &'static str {
    match provider {
        WebhookProvider::Gitlab => "x-gitlab-token",
        _ => "x-webhook-secret",
    }
}

pub fn token_matches(token: &str, expected: &str) -> bool {
    token.len() == 64 && hex::encode(Sha256::digest(token.as_bytes())) == expected
}
