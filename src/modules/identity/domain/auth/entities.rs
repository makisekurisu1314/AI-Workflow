#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenPurpose {
    EmailVerification,
    PasswordReset,
    EmailChange,
}

impl TokenPurpose {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::EmailVerification => "verification",
            Self::PasswordReset => "reset",
            Self::EmailChange => "email_change",
        }
    }

    pub const fn ttl_minutes(self) -> i64 {
        match self {
            Self::EmailVerification => 24 * 60,
            Self::PasswordReset => 30,
            Self::EmailChange => 30,
        }
    }
}
