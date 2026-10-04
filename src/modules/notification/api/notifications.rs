use crate::{
    api::routes::{
        request_auth::user,
        response::{ApiError, ApiJson, message, success},
    },
    modules::notification::api::dto::notification_response::NotificationResponse,
};
use crate::{
    app::state::AppState,
    modules::notification::{
        application::{
            notification_repository::NotificationError as Error,
            notification_service::NotificationService,
        },
        domain::NotificationQuery,
    },
    shared::types::id::NotificationId,
};
use axum::{
    Router,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, put},
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/notifications", get(list))
        .route(
            "/api/notifications/preferences",
            get(preferences).put(update_preferences),
        )
        .route("/api/notifications/stream", get(stream))
        .route("/api/notifications/unread-count", get(count))
        .route("/api/notifications/read-all", put(read_all))
        .route(
            "/api/notifications/{notification_id}",
            get(detail).delete(delete),
        )
        .route("/api/notifications/{notification_id}/read", put(read))
        .layer(DefaultBodyLimit::max(16 * 1024))
        .layer(axum::middleware::from_fn(
            crate::api::routes::no_store::no_store,
        ))
}
fn id(value: &str) -> Result<NotificationId, Error> {
    value.parse().map_err(|_| Error::InvalidInput)
}
async fn list(
    State(s): State<AppState>,
    headers: HeaderMap,
    query: Result<Query<NotificationQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let Query(query) = query.map_err(|_| Error::InvalidInput)?;
    let items = NotificationService {
        repository: s.notification_repository.as_ref(),
    }
    .list(actor, query)
    .await?;
    Ok(success(
        items
            .into_iter()
            .map(NotificationResponse::from)
            .collect::<Vec<_>>(),
    )
    .into_response())
}
async fn detail(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    Ok(success(NotificationResponse::from(
        s.notification_repository.get(actor, id(&value)?).await?,
    ))
    .into_response())
}
async fn count(State(s): State<AppState>, headers: HeaderMap) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    Ok(success(
        serde_json::json!({"unread_count":s.notification_repository.unread_count(actor).await?}),
    )
    .into_response())
}
async fn read(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    NotificationService {
        repository: s.notification_repository.as_ref(),
    }
    .change(actor, id(&value)?, false)
    .await?;
    Ok(message("Notification marked as read").into_response())
}
async fn delete(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    NotificationService {
        repository: s.notification_repository.as_ref(),
    }
    .change(actor, id(&value)?, true)
    .await?;
    Ok(message("Notification deleted").into_response())
}
async fn read_all(State(s): State<AppState>, headers: HeaderMap) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let count = NotificationService {
        repository: s.notification_repository.as_ref(),
    }
    .read_all(actor)
    .await?;
    Ok(success(serde_json::json!({"updated_count":count})).into_response())
}
impl From<Error> for ApiError {
    fn from(error: Error) -> Self {
        match error {
            Error::InvalidInput => Self::new(
                StatusCode::BAD_REQUEST,
                "INVALID_NOTIFICATION_INPUT",
                "Invalid notification input",
            ),
            Error::NotFound => Self::new(
                StatusCode::NOT_FOUND,
                "NOTIFICATION_NOT_FOUND",
                "Notification not found",
            ),
            Error::Conflict => Self::new(
                StatusCode::CONFLICT,
                "NOTIFICATION_CONFLICT",
                "Notification changed concurrently; retry the request",
            ),
            Error::Storage => Self::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "NOTIFICATION_STORAGE_ERROR",
                "Notification storage unavailable",
            ),
            Error::TransactionsRequired => Self::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "TRANSACTIONS_REQUIRED",
                "MongoDB transactions required",
            ),
        }
    }
}

async fn preferences(State(s): State<AppState>, headers: HeaderMap) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    Ok(success(s.notification_repository.preferences(actor).await?).into_response())
}
async fn update_preferences(
    State(s): State<AppState>,
    headers: HeaderMap,
    ApiJson(value): ApiJson<crate::modules::notification::domain::NotificationPreferences>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    if value.disabled_kinds.len() > 100
        || value
            .disabled_kinds
            .iter()
            .enumerate()
            .any(|(i, kind)| value.disabled_kinds[..i].contains(kind))
    {
        return Err(Error::InvalidInput.into());
    }
    let event = crate::modules::audit::application::audit::prepare(
        crate::modules::audit::domain::AuditEvent::new(
            crate::modules::audit::domain::action::NOTIFICATION_PREFERENCES_UPDATED,
            crate::modules::audit::domain::AuditOutcome::Success,
        )
        .target("notification_preferences", actor),
    );
    s.notification_repository
        .set_preferences(actor, value.clone(), event)
        .await?;
    Ok(success(value).into_response())
}
async fn stream(State(s): State<AppState>, headers: HeaderMap) -> Result<Response, ApiError> {
    use axum::response::{
        Sse,
        sse::{Event, KeepAlive},
    };
    user(&s, &headers).await?;
    let permit = s
        .notification_stream_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| {
            ApiError::new(
                StatusCode::TOO_MANY_REQUESTS,
                "NOTIFICATION_STREAM_LIMIT",
                "Notification stream capacity reached",
            )
        })?;
    let events = futures_util::stream::unfold(
        (s, headers, 0_u32, permit),
        |(state, headers, tick, permit)| async move {
            if tick >= 60 {
                return None;
            }
            if tick > 0 {
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            }
            let actor = match user(&state, &headers).await {
                Ok(actor) => actor,
                Err(_) => {
                    return Some((
                        Ok::<_, std::convert::Infallible>(
                            Event::default().event("reauthenticate").data("{}"),
                        ),
                        (state, headers, 60, permit),
                    ));
                }
            };
            let event = match state.notification_repository.unread_count(actor).await {
                Ok(count) => Event::default()
                    .event("inbox")
                    .data(serde_json::json!({"unread_count":count,"refresh":true}).to_string()),
                Err(_) => {
                    return Some((
                        Ok(Event::default().event("unavailable").data("{}")),
                        (state, headers, 60, permit),
                    ));
                }
            };
            Some((Ok(event), (state, headers, tick + 1, permit)))
        },
    );
    let mut response = Sse::new(events)
        .keep_alive(KeepAlive::default())
        .into_response();
    response.headers_mut().insert(
        "x-accel-buffering",
        axum::http::HeaderValue::from_static("no"),
    );
    Ok(response)
}
