use crate::{
    api::routes::{
        request_auth::user,
        response::{ApiError, ApiJson, success},
    },
    app::state::AppState,
    modules::credential::{
        api::dto::credential_response::CredentialResponse,
        application::{oauth_service::OAuthService, oauth_store::OAuthError as Error},
    },
    shared::types::id::{CredentialId, UserId, WorkspaceId},
};
use axum::{
    Router,
    extract::{ConnectInfo, DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::Deserialize;

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route("/api/oauth/providers", get(providers))
        .route("/api/oauth/github/callback", get(callback))
        .route(
            "/api/workspaces/{workspace_id}/oauth/github/authorizations",
            post(begin),
        )
        .route(
            "/api/workspaces/{workspace_id}/oauth/authorizations/{authorization_id}",
            get(status),
        )
        .route(
            "/api/workspaces/{workspace_id}/oauth/authorizations/{authorization_id}/complete",
            post(complete),
        )
        .route(
            "/api/workspaces/{workspace_id}/credentials/{credential_id}/oauth/refresh",
            post(refresh),
        )
        .route(
            "/api/workspaces/{workspace_id}/credentials/{credential_id}/oauth/disconnect",
            post(disconnect),
        )
        .layer(DefaultBodyLimit::max(16 * 1024))
        .layer(axum::middleware::from_fn(
            crate::api::routes::no_store::no_store,
        ))
}
fn service(s: &AppState) -> Result<&OAuthService, Error> {
    s.oauth.as_deref().ok_or(Error::Unavailable)
}
fn limit(s: &AppState, actor: UserId) -> Result<(), ApiError> {
    if !s
        .rate_limiter
        .allow_with_limit(format!("oauth:{actor}"), 30)
    {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "OAUTH_RATE_LIMITED",
            "Too many OAuth requests",
        ));
    }
    Ok(())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BeginRequest {
    name: String,
    credential_id: Option<CredentialId>,
    revision: Option<i64>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RevisionRequest {
    revision: i64,
}
#[derive(Deserialize)]
struct CallbackQuery {
    state: String,
    code: Option<String>,
    error: Option<String>,
}
async fn providers(State(s): State<AppState>, headers: HeaderMap) -> Result<Response, ApiError> {
    user(&s, &headers).await?;
    Ok(success(serde_json::json!([{"id":"github","enabled":s.oauth.as_ref().is_some_and(|service| service.enabled())}])).into_response())
}
async fn begin(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(workspace): Path<String>,
    ApiJson(body): ApiJson<BeginRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    limit(&s, actor)?;
    let workspace = workspace.parse().map_err(|_| Error::InvalidInput)?;
    Ok((
        StatusCode::CREATED,
        success(
            service(&s)?
                .begin(
                    workspace,
                    actor,
                    body.name,
                    body.credential_id,
                    body.revision,
                )
                .await?,
        ),
    )
        .into_response())
}
async fn callback(
    ConnectInfo(peer): ConnectInfo<std::net::SocketAddr>,
    State(s): State<AppState>,
    query: Result<Query<CallbackQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    if !s
        .rate_limiter
        .allow_with_limit(format!("oauth-callback:{}", peer.ip()), 60)
    {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "OAUTH_RATE_LIMITED",
            "Too many OAuth requests",
        ));
    }
    let Query(query) = query.map_err(|_| Error::InvalidInput)?;
    let (id, status) = service(&s)?
        .callback(query.state, query.code, query.error.is_some())
        .await?;
    let mut response = success(serde_json::json!({"id":id,"status":status})).into_response();
    response.headers_mut().insert(
        "referrer-policy",
        axum::http::HeaderValue::from_static("no-referrer"),
    );
    Ok(response)
}
async fn status(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((workspace, id)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let value = service(&s)?
        .status(
            workspace.parse().map_err(|_| Error::InvalidInput)?,
            actor,
            id.parse().map_err(|_| Error::InvalidInput)?,
        )
        .await?;
    Ok(success(serde_json::json!({"id":value.id,"status":value.state,"credential_id":value.credential_id,"expires_at":value.expires_at})).into_response())
}
async fn complete(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((workspace, id)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    limit(&s, actor)?;
    let value = service(&s)?
        .complete(
            workspace.parse().map_err(|_| Error::InvalidInput)?,
            actor,
            id.parse().map_err(|_| Error::InvalidInput)?,
        )
        .await?;
    Ok(success(CredentialResponse::from(value)).into_response())
}
async fn refresh(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((workspace, id)): Path<(String, String)>,
    ApiJson(body): ApiJson<RevisionRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    limit(&s, actor)?;
    let workspace: WorkspaceId = workspace.parse().map_err(|_| Error::InvalidInput)?;
    let value = service(&s)?
        .refresh_connection(
            workspace,
            actor,
            id.parse().map_err(|_| Error::InvalidInput)?,
            body.revision,
        )
        .await?;
    Ok(success(CredentialResponse::from(value)).into_response())
}
async fn disconnect(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((workspace, id)): Path<(String, String)>,
    ApiJson(body): ApiJson<RevisionRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let value = service(&s)?
        .disconnect(
            workspace.parse().map_err(|_| Error::InvalidInput)?,
            actor,
            id.parse().map_err(|_| Error::InvalidInput)?,
            body.revision,
        )
        .await?;
    Ok(success(CredentialResponse::from(value)).into_response())
}
impl From<Error> for ApiError {
    fn from(error: Error) -> Self {
        let (status, code, message) = match error {
            Error::InvalidInput => (
                StatusCode::BAD_REQUEST,
                "INVALID_OAUTH_INPUT",
                "Invalid or expired OAuth request",
            ),
            Error::NotFound => (
                StatusCode::NOT_FOUND,
                "OAUTH_NOT_FOUND",
                "OAuth resource not found",
            ),
            Error::Forbidden => (
                StatusCode::FORBIDDEN,
                "OAUTH_FORBIDDEN",
                "OAuth permission denied",
            ),
            Error::Conflict => (
                StatusCode::CONFLICT,
                "OAUTH_CONFLICT",
                "OAuth state or revision changed",
            ),
            Error::Capacity => (
                StatusCode::CONFLICT,
                "OAUTH_CAPACITY",
                "OAuth authorization or credential limit reached",
            ),
            Error::ReauthRequired => (
                StatusCode::CONFLICT,
                "OAUTH_REAUTH_REQUIRED",
                "Authorize this connection again",
            ),
            Error::Provider => (
                StatusCode::BAD_GATEWAY,
                "OAUTH_PROVIDER_UNAVAILABLE",
                "OAuth provider request failed",
            ),
            Error::TransactionsRequired => (
                StatusCode::SERVICE_UNAVAILABLE,
                "TRANSACTIONS_REQUIRED",
                "MongoDB transactions are required",
            ),
            Error::Storage => (
                StatusCode::SERVICE_UNAVAILABLE,
                "OAUTH_STORAGE_UNAVAILABLE",
                "OAuth storage unavailable",
            ),
            Error::Unavailable => (
                StatusCode::SERVICE_UNAVAILABLE,
                "OAUTH_UNAVAILABLE",
                "OAuth provider is not configured",
            ),
        };
        ApiError::new(status, code, message)
    }
}
