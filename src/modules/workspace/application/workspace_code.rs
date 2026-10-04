use crate::modules::workspace::application::workspace_repository::WorkspaceError;

const ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

pub fn generate() -> Result<String, WorkspaceError> {
    let mut bytes = [0_u8; 8];
    getrandom::fill(&mut bytes).map_err(|_| WorkspaceError::Storage)?;
    Ok(bytes
        .iter()
        .map(|byte| ALPHABET[(byte & 31) as usize] as char)
        .collect())
}

pub fn normalize(value: &str) -> Result<String, WorkspaceError> {
    let value = value.trim();
    let value = value.to_ascii_uppercase();
    if value.len() != 8 || !value.bytes().all(|byte| ALPHABET.contains(&byte)) {
        return Err(WorkspaceError::InvalidCode);
    }
    Ok(value)
}
