use crate::api::routes::request_auth::user;
use axum::{
    Router,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::Deserialize;

use crate::{
    api::routes::response::{ApiError, ApiJson, message, success},
    app::state::AppState,
    modules::{
        audit::application::audit,
        workflow::{
            api::dto::workflow_response::WorkflowResponse,
            application::{
                workflow_repository::WorkflowRepositoryError, workflow_service::WorkflowService,
            },
        },
        workspace::domain::WorkspacePermission,
    },
    shared::types::id::{WorkflowFolderId, WorkflowId, WorkspaceId},
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/api/workspaces/{workspace_id}/workflows",
            post(create).get(list),
        )
        .route("/api/workspaces/{workspace_id}/workflow-overview", get(overview))
        .route(
            "/api/workflows/{workflow_id}",
            get(get_one).put(update).delete(delete),
        )
        .route(
            "/api/workspaces/{workspace_id}/workflow-folders",
            get(list_folders).post(create_folder),
        )
        .route(
            "/api/workspaces/{workspace_id}/workflow-folders/{folder_id}",
            axum::routing::put(rename_folder).delete(delete_folder),
        )
        .route(
            "/api/workflows/{workflow_id}/folder",
            axum::routing::put(move_to_folder),
        )
        .layer(DefaultBodyLimit::max(16 * 1024))
        .layer(axum::middleware::from_fn(
            crate::api::routes::no_store::no_store,
        ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateWorkflowRequest {
    name: String,
    description: Option<String>,
    logo_style: Option<crate::shared::logo_style::LogoStyle>,
    folder_id: Option<WorkflowFolderId>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdateWorkflowRequest {
    name: String,
    description: Option<String>,
    logo_style: Option<crate::shared::logo_style::LogoStyle>,
    revision: i64,
    inputs: Option<crate::modules::workflow::domain::input_contract::InputContract>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DeleteWorkflowRequest {
    confirmation: String,
    revision: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WorkflowQuery {
    after: Option<String>,
    limit: Option<u32>,
    page: Option<u32>,
    search: Option<String>,
    folder_id: Option<WorkflowFolderId>,
}

#[derive(Deserialize)]
struct OverviewQuery {
    #[serde(default)]
    counts_only: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateFolderRequest {
    name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MoveFolderRequest {
    #[serde(deserialize_with = "Option::deserialize")]
    folder_id: Option<WorkflowFolderId>,
}

#[cfg(test)]
mod folder_tests {
    use super::MoveFolderRequest;
    use crate::shared::types::id::WorkflowFolderId;
    use serde_json::{from_value, json};

    #[test]
    fn move_folder_requires_an_explicit_assignment() {
        let id = WorkflowFolderId::new();
        let assignment: MoveFolderRequest = from_value(json!({"folder_id": id})).unwrap();
        assert_eq!(assignment.folder_id, Some(id));
        let unassigned: MoveFolderRequest = from_value(json!({"folder_id": null})).unwrap();
        assert_eq!(unassigned.folder_id, None);
        assert!(from_value::<MoveFolderRequest>(json!({})).is_err());
        assert!(from_value::<MoveFolderRequest>(json!({"folder_id": "invalid"})).is_err());
    }
}

impl From<WorkflowRepositoryError> for ApiError {
    fn from(error: WorkflowRepositoryError) -> Self {
        match error {
            WorkflowRepositoryError::FolderNotFound => Self::new(
                StatusCode::NOT_FOUND,
                "WORKFLOW_FOLDER_NOT_FOUND",
                "Folder not found in this workspace",
            ),
            WorkflowRepositoryError::FolderNameTaken => Self::new(
                StatusCode::CONFLICT,
                "WORKFLOW_FOLDER_NAME_TAKEN",
                "A folder with that name already exists",
            ),
            WorkflowRepositoryError::AlreadyPublished => Self::new(
                StatusCode::CONFLICT,
                "WORKFLOW_ALREADY_PUBLISHED",
                "Current draft revision has already been published",
            ),
            WorkflowRepositoryError::VersionNotFound => Self::new(
                StatusCode::NOT_FOUND,
                "WORKFLOW_VERSION_NOT_FOUND",
                "Workflow version not found",
            ),
            WorkflowRepositoryError::VersionCapacity => Self::new(
                StatusCode::CONFLICT,
                "WORKFLOW_VERSION_CAPACITY",
                "Workflow version capacity reached",
            ),
            WorkflowRepositoryError::DefinitionInvalid(message) => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "INVALID_NODE_DEFINITION",
                message,
            ),
            WorkflowRepositoryError::DefinitionNotFound => Self::new(
                StatusCode::NOT_FOUND,
                "NODE_DEFINITION_NOT_FOUND",
                "Node definition not found",
            ),
            WorkflowRepositoryError::DefinitionState => Self::new(
                StatusCode::CONFLICT,
                "NODE_DEFINITION_STATE",
                "Operation is not allowed for this node definition state",
            ),
            WorkflowRepositoryError::NodeSettings(issues) => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "INVALID_NODE_SETTINGS",
                "Node configuration is invalid",
            )
            .with_details(serde_json::json!(issues)),
            WorkflowRepositoryError::InvalidGraph(message) => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "INVALID_WORKFLOW_GRAPH",
                message,
            ),
            WorkflowRepositoryError::NodeNotFound => Self::new(
                StatusCode::NOT_FOUND,
                "NODE_NOT_FOUND",
                "Node not found in workflow",
            ),
            WorkflowRepositoryError::EdgeNotFound => Self::new(
                StatusCode::NOT_FOUND,
                "EDGE_NOT_FOUND",
                "Edge not found in workflow",
            ),
            WorkflowRepositoryError::NotDraft => Self::new(
                StatusCode::CONFLICT,
                "WORKFLOW_NOT_DRAFT",
                "Workflow must be draft for this operation",
            ),
            WorkflowRepositoryError::InvalidInput => Self::new(
                StatusCode::BAD_REQUEST,
                "INVALID_INPUT",
                "Invalid workflow input",
            ),
            WorkflowRepositoryError::NotFound => Self::new(
                StatusCode::NOT_FOUND,
                "WORKFLOW_NOT_FOUND",
                "Workflow or workspace not found",
            ),
            WorkflowRepositoryError::Forbidden => Self::new(
                StatusCode::FORBIDDEN,
                "FORBIDDEN",
                "Insufficient workflow permission",
            ),
            WorkflowRepositoryError::PermissionRequired(permission) => Self::new(
                StatusCode::FORBIDDEN,
                "WORKFLOW_PERMISSION_REQUIRED",
                match permission {
                    "workflows.read" => "You need permission to view workflows in this workspace.",
                    "workflows.update" => {
                        "You need permission to edit workflows in this workspace."
                    }
                    "workflows.publish" => {
                        "You need permission to publish workflows in this workspace."
                    }
                    "workflows.delete" => {
                        "You need permission to delete workflows in this workspace."
                    }
                    "workflows.create" => {
                        "You need permission to create workflows in this workspace."
                    }
                    _ => "Your workspace role does not allow this workflow action.",
                },
            )
            .with_details(serde_json::json!({ "permission": permission })),
            WorkflowRepositoryError::CredentialPermissionRequired => Self::new(
                StatusCode::FORBIDDEN,
                "WORKFLOW_CREDENTIAL_PERMISSION_REQUIRED",
                "You need the Use credentials permission to add or change a credential on a workflow node.",
            ),
            WorkflowRepositoryError::CredentialUseRequired => Self::new(
                StatusCode::FORBIDDEN,
                "WORKFLOW_CREDENTIAL_USE_REQUIRED",
                "This workflow uses credentials. Your role needs Use credentials permission for this action.",
            ),
            WorkflowRepositoryError::Conflict => Self::new(
                StatusCode::CONFLICT,
                "WORKFLOW_CONFLICT",
                "Workflow or workspace changed; reload and retry",
            ),
            WorkflowRepositoryError::TransactionsRequired => Self::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "WORKFLOW_TRANSACTIONS_REQUIRED",
                "Workflow writes require MongoDB transaction support",
            ),
            WorkflowRepositoryError::Storage => Self::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "INTERNAL_ERROR",
                "Workflow service unavailable",
            ),
        }
    }
}

fn workspace_id(value: &str) -> Result<WorkspaceId, ApiError> {
    let id = value
        .parse()
        .map_err(|_| WorkflowRepositoryError::InvalidInput)?;
    audit::target("workspace", id);
    Ok(id)
}

pub(crate) fn workflow_id(value: &str) -> Result<WorkflowId, ApiError> {
    let id = value
        .parse()
        .map_err(|_| WorkflowRepositoryError::InvalidInput)?;
    audit::target("workflow", id);
    Ok(id)
}

async fn create(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(body): ApiJson<CreateWorkflowRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workflow = WorkflowService::create(
        &s.workflow_service(),
        workspace_id(&value)?,
        actor,
        body.name,
        body.description,
        body.logo_style,
        body.folder_id,
    )
    .await?;
    Ok((
        StatusCode::CREATED,
        success(WorkflowResponse::for_actor(workflow, &s, actor).await),
    )
        .into_response())
}

async fn list(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    query: Result<Query<WorkflowQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let Query(query) = query.map_err(|_| WorkflowRepositoryError::InvalidInput)?;
    let limit = query.limit.unwrap_or(100);
    if !(1..=100).contains(&limit) {
        return Err(WorkflowRepositoryError::InvalidInput.into());
    }
    let after = query
        .after
        .map(|value| {
            value
                .parse::<WorkflowId>()
                .map_err(|_| WorkflowRepositoryError::InvalidInput)
        })
        .transpose()?;
    if query.page == Some(0)
        || (query.page.is_some() && after.is_some())
        || query.search.as_ref().is_some_and(|value| value.chars().count() > 100)
    {
        return Err(WorkflowRepositoryError::InvalidInput.into());
    }
    let filter = crate::modules::workflow::application::workflow_repository::WorkflowListFilter {
        page: query.page,
        search: query.search,
        folder_id: query.folder_id,
    };
    let (workflows, total) = WorkflowService::list(
        &s.workflow_service(),
        workspace_id(&value)?,
        actor,
        after,
        limit,
        filter,
    )
    .await?;
    let mut context = crate::api::allowed_actions::ActionContext::new(&s, actor);
    let mut items = Vec::with_capacity(workflows.len());
    for (workflow, status) in workflows {
        let mut response = WorkflowResponse::from(workflow)
            .with_actions(&mut context, actor)
            .await;
        response.trigger_status = Some(status);
        items.push(response);
    }
    Ok(match total {
        Some(total) => success(serde_json::json!({"items": items, "total": total})).into_response(),
        None => success(items).into_response(),
    })
}

async fn overview(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    Query(query): Query<OverviewQuery>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    Ok(success(WorkflowService::overview(
        &s.workflow_service(), workspace_id(&value)?, actor, !query.counts_only,
    ).await?).into_response())
}

async fn list_folders(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    query: Result<Query<WorkflowQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let Query(query) = query.map_err(|_| WorkflowRepositoryError::InvalidInput)?;
    let limit = query.limit.unwrap_or(100);
    if !(1..=100).contains(&limit) {
        return Err(WorkflowRepositoryError::InvalidInput.into());
    }
    let after = query
        .after
        .as_deref()
        .map(str::parse)
        .transpose()
        .map_err(|_| WorkflowRepositoryError::InvalidInput)?;
    let folders = WorkflowService::list_folders(
        &s.workflow_service(),
        workspace_id(&value)?,
        actor,
        after,
        limit,
    )
    .await?;
    Ok(success(folders).into_response())
}

async fn create_folder(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(body): ApiJson<CreateFolderRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let folder = WorkflowService::create_folder(
        &s.workflow_service(),
        workspace_id(&value)?,
        actor,
        body.name,
    )
    .await?;
    Ok((StatusCode::CREATED, success(folder)).into_response())
}

async fn rename_folder(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((workspace, folder)): Path<(String, String)>,
    ApiJson(body): ApiJson<CreateFolderRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workspace = workspace_id(&workspace)?;
    let folder = folder
        .parse()
        .map_err(|_| WorkflowRepositoryError::InvalidInput)?;
    audit::target("workflow_folder", folder);
    let updated =
        WorkflowService::rename_folder(&s.workflow_service(), workspace, folder, actor, body.name)
            .await?;
    Ok(success(updated).into_response())
}

async fn delete_folder(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((workspace, folder)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workspace = workspace_id(&workspace)?;
    let folder = folder
        .parse()
        .map_err(|_| WorkflowRepositoryError::InvalidInput)?;
    audit::target("workflow_folder", folder);
    WorkflowService::delete_folder(&s.workflow_service(), workspace, folder, actor).await?;
    Ok(message("Folder deleted").into_response())
}

async fn move_to_folder(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(body): ApiJson<MoveFolderRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workflow = WorkflowService::move_to_folder(
        &s.workflow_service(),
        workflow_id(&value)?,
        actor,
        body.folder_id,
    )
    .await?;
    Ok(success(WorkflowResponse::for_actor(workflow, &s, actor).await).into_response())
}

async fn get_one(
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
    Ok(success(WorkflowResponse::for_actor(workflow, &s, actor).await).into_response())
}

async fn update(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(body): ApiJson<UpdateWorkflowRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workflow = WorkflowService::update(
        &s.workflow_service(),
        workflow_id(&value)?,
        actor,
        body.revision,
        body.name,
        body.description,
        body.logo_style,
        body.inputs,
    )
    .await?;
    Ok(success(WorkflowResponse::for_actor(workflow, &s, actor).await).into_response())
}

async fn delete(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(body): ApiJson<DeleteWorkflowRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let id = workflow_id(&value)?;
    if body.confirmation != "DELETE" {
        return Err(WorkflowRepositoryError::InvalidInput.into());
    }
    WorkflowService::delete(&s.workflow_service(), id, actor, body.revision).await?;
    Ok(message("Workflow deleted.").into_response())
}
