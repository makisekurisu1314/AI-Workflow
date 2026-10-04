use crate::modules::credential::api::dto::credential_response::CredentialResponse;
use crate::{
    api::routes::{
        request_auth::user,
        response::{ApiError, ApiJson, message, success},
    },
    app::state::AppState,
    modules::credential::{
        application::{
            credential_repository::CredentialError as Error, credential_service::CredentialService,
        },
        domain::CredentialKind,
    },
    shared::types::id::{CredentialId, WorkspaceId},
};
use axum::{
    Router,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
};
use serde::Deserialize;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/api/workspaces/{workspace_id}/credentials",
            get(list).post(create),
        )
        .route(
            "/api/workspaces/{workspace_id}/credentials/{credential_id}",
            get(detail).put(update).delete(delete),
        )
        .layer(DefaultBodyLimit::max(16 * 1024))
        .layer(axum::middleware::from_fn(
            crate::api::routes::no_store::no_store,
        ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateRequest {
    name: String,
    kind: CredentialKind,
    secret: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdateRequest {
    revision: i64,
    name: String,
    secret: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DeleteRequest {
    revision: i64,
    confirmation: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListQuery {
    kind: Option<CredentialKind>,
    provider: Option<String>,
    state: Option<crate::modules::credential::domain::oauth::OAuthState>,
    search: Option<String>,
    after: Option<String>,
    limit: Option<u32>,
}

fn workspace(value: &str) -> Result<WorkspaceId, Error> {
    value.parse().map_err(|_| Error::InvalidInput)
}
fn credential(value: &str) -> Result<CredentialId, Error> {
    let id = value
        .parse::<CredentialId>()
        .map_err(|_| Error::InvalidInput)?;
    crate::modules::audit::application::audit::target("credential", id);
    Ok(id)
}

async fn list(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    query: Result<Query<ListQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let Query(query) = query.map_err(|_| Error::InvalidInput)?;
    let limit = query.limit.unwrap_or(50);
    if !(1..=100).contains(&limit) {
        return Err(Error::InvalidInput.into());
    }
    let after = query
        .after
        .map(|id| id.parse().map_err(|_| Error::InvalidInput))
        .transpose()?;
    let workspace = workspace(&value)?;
    crate::modules::audit::application::audit::target("workspace", workspace);
    Ok(success(
        CredentialService::list(
            &s.credential_service(),
            workspace,
            actor,
            after,
            limit,
            crate::modules::credential::domain::CredentialFilter {
                kind: query.kind,
                provider: query.provider,
                state: query.state,
                search: query.search,
            },
        )
        .await?
        .into_iter()
        .map(CredentialResponse::from)
        .collect::<Vec<_>>(),
    )
    .into_response())
}
async fn detail(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((value, id)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    Ok(success(CredentialResponse::from(
        CredentialService::get(
            &s.credential_service(),
            workspace(&value)?,
            actor,
            credential(&id)?,
        )
        .await?,
    ))
    .into_response())
}
async fn create(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(body): ApiJson<CreateRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workspace = workspace(&value)?;
    crate::modules::audit::application::audit::target("workspace", workspace);
    Ok((
        StatusCode::CREATED,
        success(CredentialResponse::from(
            CredentialService::create(
                &s.credential_service(),
                workspace,
                actor,
                body.name,
                body.kind,
                body.secret,
            )
            .await?,
        )),
    )
        .into_response())
}
async fn update(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((value, id)): Path<(String, String)>,
    ApiJson(body): ApiJson<UpdateRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    Ok(success(CredentialResponse::from(
        CredentialService::update(
            &s.credential_service(),
            workspace(&value)?,
            actor,
            credential(&id)?,
            body.revision,
            body.name,
            body.secret,
        )
        .await?,
    ))
    .into_response())
}
async fn delete(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((value, id)): Path<(String, String)>,
    ApiJson(body): ApiJson<DeleteRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    if body.confirmation != "DELETE" {
        return Err(Error::InvalidInput.into());
    }
    CredentialService::delete(
        &s.credential_service(),
        workspace(&value)?,
        actor,
        credential(&id)?,
        body.revision,
    )
    .await?;
    Ok(message("Credential deleted").into_response())
}

impl From<Error> for ApiError {
    fn from(error: Error) -> Self {
        let (status, code, message) = match error {
            Error::InvalidInput => (
                StatusCode::BAD_REQUEST,
                "INVALID_INPUT",
                "Invalid credential input",
            ),
            Error::NotFound => (
                StatusCode::NOT_FOUND,
                "CREDENTIAL_NOT_FOUND",
                "Credential or workspace not found",
            ),
            Error::Forbidden => (
                StatusCode::FORBIDDEN,
                "FORBIDDEN",
                "Insufficient credential permission",
            ),
            Error::Conflict => (
                StatusCode::CONFLICT,
                "CREDENTIAL_CONFLICT",
                "Credential or workspace changed; reload and retry",
            ),
            Error::InUse => (
                StatusCode::CONFLICT,
                "CREDENTIAL_IN_USE",
                "Credential is referenced by a workflow",
            ),
            Error::Capacity => (
                StatusCode::CONFLICT,
                "CREDENTIAL_CAPACITY",
                "Workspace credential capacity reached",
            ),
            Error::TransactionsRequired => (
                StatusCode::SERVICE_UNAVAILABLE,
                "CREDENTIAL_TRANSACTIONS_REQUIRED",
                "Credential writes require MongoDB transaction support",
            ),
            Error::Storage => (
                StatusCode::INTERNAL_SERVER_ERROR,
                "INTERNAL_ERROR",
                "Credential service unavailable",
            ),
        };
        Self::new(status, code, message)
    }
}
