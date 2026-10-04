use crate::modules::{
    ai::application::AiSecrets,
    credential::{domain::Credential, infrastructure::credential_cipher::CredentialCipher},
};
use std::sync::Arc;

pub struct AiCredentialAdapter(pub Arc<CredentialCipher>);

impl AiSecrets for AiCredentialAdapter {
    fn open(&self, credential: &Credential) -> Result<String, &'static str> {
        self.0
            .open(
                credential.workspace_id,
                credential.id,
                credential.kind,
                credential
                    .encrypted_secret
                    .as_ref()
                    .ok_or("AI_CREDENTIAL_UNAVAILABLE")?,
            )
            .map_err(|_| "AI_CREDENTIAL_UNAVAILABLE")
    }
}
