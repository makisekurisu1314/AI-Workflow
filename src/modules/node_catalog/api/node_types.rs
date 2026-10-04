use crate::{
    api::routes::{
        request_auth::user,
        response::{ApiError, ApiJson, success},
    },
    app::state::AppState,
    modules::{
        node_catalog::{
            api::dto::node_type_response::NodeTypeResponse,
            application::node_type_service::NodeTypeService, domain::node_type::NodeTypeDraft,
        },
        workflow::{
            api::workflows::workflow_id,
            application::{
                workflow_repository::WorkflowRepositoryError as Error,
                workflow_service::WorkflowService,
            },
        },
        workspace::domain::WorkspacePermission,
    },
    shared::types::id::WorkspaceId,
};
use axum::{
    Router,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/api/workspaces/{workspace_id}/node-types",
            get(workspace_types).post(create),
        )
        .route(
            "/api/workflows/{workflow_id}/node-types",
            get(workflow_types),
        )
        .route(
            "/api/workspaces/{workspace_id}/node-types/{node_type}/versions/{version}",
            get(detail).put(update),
        )
        .route(
            "/api/workspaces/{workspace_id}/node-types/{node_type}/versions/{version}/publish",
            post(publish),
        )
        .route(
            "/api/workspaces/{workspace_id}/node-types/{node_type}/versions/{version}/disable",
            post(disable),
        )
        .layer(DefaultBodyLimit::max(64 * 1024))
        .layer(axum::middleware::from_fn(
            crate::api::routes::no_store::no_store,
        ))
}

async fn workspace_types(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    query: Result<Query<RegistryQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workspace = value
        .parse::<WorkspaceId>()
        .map_err(|_| Error::InvalidInput)?;
    crate::modules::audit::application::audit::target("workspace", workspace);
    let Query(query) = query.map_err(|_| Error::InvalidInput)?;
    let items = if query.include_unpublished.unwrap_or(false) {
        NodeTypeService::management_list(&s.node_type_service(), workspace, actor).await?
    } else {
        NodeTypeService::list(&s.node_type_service(), workspace, actor).await?
    };
    Ok(success(
        items
            .into_iter()
            .map(NodeTypeResponse::from)
            .collect::<Vec<_>>(),
    )
    .into_response())
}

async fn workflow_types(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workflow = WorkflowService::get(
        &s.workflow_service(),
        workflow_id(&value)?,
        actor,
        WorkspacePermission::ReadWorkflows,
    )
    .await?;
    let items = NodeTypeService::list(&s.node_type_service(), workflow.workspace_id, actor).await?;
    Ok(success(
        items
            .into_iter()
            .map(NodeTypeResponse::from)
            .collect::<Vec<_>>(),
    )
    .into_response())
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct RegistryQuery {
    include_unpublished: Option<bool>,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateRequest {
    node_type: String,
    version: u32,
    definition: NodeTypeDraft,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdateRequest {
    revision: i64,
    definition: NodeTypeDraft,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct RevisionRequest {
    revision: i64,
}

fn registry_path(
    workspace: &str,
    name: &str,
    version: &str,
) -> Result<(WorkspaceId, u32), ApiError> {
    let workspace = workspace.parse().map_err(|_| Error::InvalidInput)?;
    let version = version.parse::<u32>().map_err(|_| Error::InvalidInput)?;
    if version == 0 || !crate::modules::node_catalog::domain::node_type::identifier(name) {
        return Err(Error::InvalidInput.into());
    }
    crate::modules::audit::application::audit::target("node_type", format!("{name}:{version}"));
    Ok((workspace, version))
}

async fn create(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(body): ApiJson<CreateRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let (workspace, _) = registry_path(&value, &body.node_type, &body.version.to_string())?;
    let item = NodeTypeService::create(
        &s.node_type_service(),
        workspace,
        actor,
        body.node_type,
        body.version,
        body.definition,
    )
    .await?;
    Ok((StatusCode::CREATED, success(NodeTypeResponse::from(item))).into_response())
}

async fn detail(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((workspace, name, version)): Path<(String, String, String)>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let (workspace, version) = registry_path(&workspace, &name, &version)?;
    let item =
        NodeTypeService::detail(&s.node_type_service(), workspace, actor, &name, version).await?;
    Ok(success(NodeTypeResponse::from(item)).into_response())
}

async fn update(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((workspace, name, version)): Path<(String, String, String)>,
    ApiJson(body): ApiJson<UpdateRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let (workspace, version) = registry_path(&workspace, &name, &version)?;
    let item = NodeTypeService::update(
        &s.node_type_service(),
        workspace,
        actor,
        &name,
        version,
        body.revision,
        body.definition,
    )
    .await?;
    Ok(success(NodeTypeResponse::from(item)).into_response())
}

async fn publish(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((workspace, name, version)): Path<(String, String, String)>,
    ApiJson(body): ApiJson<RevisionRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let (workspace, version) = registry_path(&workspace, &name, &version)?;
    let item = NodeTypeService::transition(
        &s.node_type_service(),
        workspace,
        actor,
        &name,
        version,
        body.revision,
        true,
    )
    .await?;
    Ok(success(NodeTypeResponse::from(item)).into_response())
}

async fn disable(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((workspace, name, version)): Path<(String, String, String)>,
    ApiJson(body): ApiJson<RevisionRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let (workspace, version) = registry_path(&workspace, &name, &version)?;
    let item = NodeTypeService::transition(
        &s.node_type_service(),
        workspace,
        actor,
        &name,
        version,
        body.revision,
        false,
    )
    .await?;
    Ok(success(NodeTypeResponse::from(item)).into_response())
}
