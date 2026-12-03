use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogoStyle {
    icon: String,
    border_color: String,
    background_color: String,
}

impl LogoStyle {
    pub fn is_valid(&self) -> bool {
        !self.icon.is_empty()
            && self.icon.len() <= 40
            && self
                .icon
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
            && [&self.border_color, &self.background_color]
                .into_iter()
                .all(|color| {
                    color.len() == 7
                        && color.starts_with('#')
                        && color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
                })
    }
}
