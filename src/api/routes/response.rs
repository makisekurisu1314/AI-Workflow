use crate::modules::identity::application::auth_service::AuthError;

use axum::{
    Json,
    extract::{FromRequest, Request, rejection::JsonRejection},
    http::{HeaderValue, StatusCode, header::RETRY_AFTER},
    response::{IntoResponse, Response},
};

use serde::{Serialize, de::DeserializeOwned};

#[derive(Serialize)]
pub struct Success<T> {
    success: bool,
    data: T,
}

#[derive(Serialize)]
struct ErrorBody {
    success: bool,
    error: ErrorDetails,
}

#[derive(Serialize)]
struct ErrorDetails {
    code: &'static str,
    message: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    details: Option<serde_json::Value>,
}

pub fn success<T: Serialize>(data: T) -> Json<Success<T>> {
    Json(Success {
        success: true,
        data,
    })
}

pub fn message(value: &'static str) -> Json<Success<serde_json::Value>> {
    success(serde_json::json!({
        "message": value
    }))
}

#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: &'static str,
    pub details: Option<serde_json::Value>,
}

impl ApiError {
    pub const fn new(status: StatusCode, code: &'static str, message: &'static str) -> Self {
        Self {
            status,
            code,
            message,
            details: None,
        }
    }
}

impl ApiError {
    pub fn with_details(mut self, details: serde_json::Value) -> Self {
        self.details = Some(details);
        self
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut response = (
            self.status,
            Json(ErrorBody {
                success: false,
                error: ErrorDetails {
                    code: self.code,
                    message: self.message,
                    details: self.details,
                },
            }),
        )
            .into_response();

        if self.status == StatusCode::TOO_MANY_REQUESTS {
            response
                .headers_mut()
                .insert(RETRY_AFTER, HeaderValue::from_static("900"));
        }

        response
            .extensions_mut()
            .insert(crate::modules::audit::api::audit::FailureReason(self.code));

        response
    }
}

impl From<AuthError> for ApiError {
    fn from(error: AuthError) -> Self {
        match error {
            AuthError::InvalidEmailChangeToken => Self::new(
                StatusCode::BAD_REQUEST,
                "INVALID_EMAIL_CHANGE_TOKEN",
                "Invalid or expired email change token",
            ),

            AuthError::GoogleAlreadyLinked => Self::new(
                StatusCode::CONFLICT,
                "GOOGLE_ALREADY_LINKED",
                "A Google account is already linked to this user or another user",
            ),

            AuthError::GoogleEmailMismatch => Self::new(
                StatusCode::BAD_REQUEST,
                "GOOGLE_EMAIL_MISMATCH",
                "Google email must match the current account email",
            ),

            AuthError::SessionNotFound => Self::new(
                StatusCode::NOT_FOUND,
                "SESSION_NOT_FOUND",
                "Session not found",
            ),

            AuthError::EmailNotVerified => Self::new(
                StatusCode::FORBIDDEN,
                "EMAIL_NOT_VERIFIED",
                "Verify your email before logging in",
            ),

            AuthError::InvalidInput => {
                Self::new(StatusCode::BAD_REQUEST, "INVALID_INPUT", "Invalid input")
            }

            AuthError::EmailAlreadyRegistered => Self::new(
                StatusCode::CONFLICT,
                "EMAIL_ALREADY_REGISTERED",
                "Email already registered",
            ),

            AuthError::InvalidCredentials => Self::new(
                StatusCode::UNAUTHORIZED,
                "INVALID_CREDENTIALS",
                "Invalid or expired credentials",
            ),

            AuthError::InvalidVerificationToken => Self::new(
                StatusCode::BAD_REQUEST,
                "INVALID_VERIFICATION_TOKEN",
                "Invalid or expired verification token",
            ),

            AuthError::InvalidResetToken => Self::new(
                StatusCode::BAD_REQUEST,
                "INVALID_RESET_TOKEN",
                "Invalid or expired reset token",
            ),

            AuthError::GoogleUnavailable => Self::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "GOOGLE_AUTH_UNAVAILABLE",
                "Google authentication is not configured or temporarily unavailable",
            ),
            AuthError::AccountLinkRequired => Self::new(
                StatusCode::CONFLICT,
                "ACCOUNT_LINK_REQUIRED",
                "Email already registered; sign in using the existing account method",
            ),
            AuthError::RateLimited => Self::new(
                StatusCode::TOO_MANY_REQUESTS,
                "RATE_LIMITED",
                "Too many attempts; retry later",
            ),

            AuthError::Storage | AuthError::Token => Self::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "INTERNAL_ERROR",
                "Authentication service unavailable",
            ),
        }
    }
}

pub struct ApiJson<T>(pub T);

impl<S, T> FromRequest<S> for ApiJson<T>
where
    S: Send + Sync,
    T: DeserializeOwned,
{
    type Rejection = ApiError;

    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        Json::<T>::from_request(req, state)
            .await
            .map(|Json(value)| Self(value))
            .map_err(|error: JsonRejection| {
                let status = error.status();

                let (code, message) = match status {
                    StatusCode::PAYLOAD_TOO_LARGE => {
                        ("PAYLOAD_TOO_LARGE", "Request body too large")
                    }

                    StatusCode::UNSUPPORTED_MEDIA_TYPE => (
                        "UNSUPPORTED_MEDIA_TYPE",
                        "Content-Type must be application/json",
                    ),

                    StatusCode::UNPROCESSABLE_ENTITY => ("VALIDATION_ERROR", "Invalid JSON fields"),

                    _ => ("INVALID_INPUT", "Malformed JSON"),
                };

                ApiError::new(status, code, message)
            })
    }
}
