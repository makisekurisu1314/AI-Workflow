use crate::modules::credential::domain::{CredentialKind, EncryptedSecret};
use crate::shared::types::id::{CredentialId, WorkspaceId};
use ring::aead::{self, Aad, LessSafeKey, Nonce, UnboundKey};

pub struct CredentialCipher(LessSafeKey);

impl CredentialCipher {
    pub fn new(key: &[u8; 32]) -> Result<Self, &'static str> {
        UnboundKey::new(&aead::AES_256_GCM, key)
            .map(LessSafeKey::new)
            .map(Self)
            .map_err(|_| "Invalid credential encryption key")
    }

    fn context(workspace: WorkspaceId, id: CredentialId, kind: CredentialKind) -> String {
        let kind = match kind {
            CredentialKind::BearerToken => "bearer_token",
            CredentialKind::ApiKey => "api_key",
            CredentialKind::Trello => "trello",
        };
        format!("credential:v1:{workspace}:{id}:{kind}")
    }

    pub fn seal(
        &self,
        workspace: WorkspaceId,
        id: CredentialId,
        kind: CredentialKind,
        secret: &str,
    ) -> Result<EncryptedSecret, &'static str> {
        let mut nonce = [0_u8; 12];
        getrandom::fill(&mut nonce).map_err(|_| "Credential encryption unavailable")?;
        let mut ciphertext = secret.as_bytes().to_vec();
        self.0
            .seal_in_place_append_tag(
                Nonce::assume_unique_for_key(nonce),
                Aad::from(Self::context(workspace, id, kind)),
                &mut ciphertext,
            )
            .map_err(|_| "Credential encryption unavailable")?;
        Ok(EncryptedSecret {
            version: 1,
            nonce: hex::encode(nonce),
            ciphertext: hex::encode(ciphertext),
        })
    }

    pub fn open(
        &self,
        workspace: WorkspaceId,
        id: CredentialId,
        kind: CredentialKind,
        secret: &EncryptedSecret,
    ) -> Result<String, &'static str> {
        if secret.version != 1 {
            return Err("Unsupported credential encryption version");
        }
        let mut nonce = [0_u8; 12];
        hex::decode_to_slice(&secret.nonce, &mut nonce)
            .map_err(|_| "Invalid encrypted credential")?;
        let mut ciphertext =
            hex::decode(&secret.ciphertext).map_err(|_| "Invalid encrypted credential")?;
        let plaintext = self
            .0
            .open_in_place(
                Nonce::assume_unique_for_key(nonce),
                Aad::from(Self::context(workspace, id, kind)),
                &mut ciphertext,
            )
            .map_err(|_| "Credential decryption failed")?;
        String::from_utf8(plaintext.to_vec()).map_err(|_| "Invalid credential plaintext")
    }
}
