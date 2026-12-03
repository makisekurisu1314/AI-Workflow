use crate::{
    api::routes::{
        request_auth::user,
        response::{ApiError, ApiJson, success},
    },
    app::state::AppState,
    modules::{
        workflow::{
            api::{dto::canvas_response::CanvasResponse, workflows::workflow_id},
            application::{
                canvas_service::{CanvasChange, CanvasService},
                workflow_repository::WorkflowRepositoryError as Error,
                workflow_service::WorkflowService,
            },
            domain::{Edge, Node, Position, validator::WorkflowValidator},
        },
        workspace::domain::WorkspacePermission,
    },
    shared::types::id::{EdgeId, NodeId, UserId, WorkflowId, WorkspaceId},
};
use axum::{
    Router,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post, put},
};
use serde::Deserialize;
use serde_json::{Map, Value};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/workflows/{workflow_id}/validate", post(validate))
        .route(
            "/api/workflows/{workflow_id}/canvas/presence",
            put(canvas_presence),
        )
        .route("/api/workflows/{workflow_id}/canvas/parameter-preview", post(parameter_preview))
        .route("/api/workflows/{workflow_id}/canvas/parameters", axum::routing::patch(update_parameters))
        .route("/api/workflows/{workflow_id}/nodes", post(add_node))
        .route(
            "/api/workflows/{workflow_id}/nodes/{node_id}",
            put(update_node).delete(delete_node),
        )
        .route("/api/workflows/{workflow_id}/edges", post(add_edge))
        .route(
            "/api/workflows/{workflow_id}/edges/{edge_id}",
            put(update_edge).delete(delete_edge),
        )
        .layer(DefaultBodyLimit::max(16 * 1024))
        .merge(
            Router::new()
                .route(
                    "/api/workflows/{workflow_id}/canvas",
                    get(canvas).put(replace_canvas),
                )
                .layer(DefaultBodyLimit::max(4 * 1024 * 1024)),
        )
        .layer(axum::middleware::from_fn(
            crate::api::routes::no_store::no_store,
        ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NodeRequest {
    revision: i64,
    node_type: String,
    node_type_version: u32,
    name: String,
    position: Position,
    setting: Map<String, Value>,
    #[serde(default)]
    bindings: std::collections::BTreeMap<
        String,
        crate::modules::workflow::domain::data_binding::DataBinding,
    >,
}

impl NodeRequest {
    fn node(self, id: NodeId) -> Node {
        Node {
            id,
            node_type: self.node_type,
            node_type_version: self.node_type_version,
            name: self.name.trim().to_owned(),
            position: self.position,
            setting: self.setting,
            bindings: self.bindings,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EdgeRequest {
    revision: i64,
    source_node_id: NodeId,
    target_node_id: NodeId,
    source_port: String,
    target_port: String,
}

impl EdgeRequest {
    fn edge(self, id: EdgeId) -> Edge {
        Edge {
            id,
            source_node_id: self.source_node_id,
            target_node_id: self.target_node_id,
            source_port: self.source_port,
            target_port: self.target_port,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RevisionRequest {
    revision: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CanvasRequest {
    revision: i64,
    nodes: Vec<Node>,
    edges: Vec<Edge>,
}

async fn canvas(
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
    Ok(success(CanvasResponse::for_actor(workflow, &s, actor).await).into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CanvasPresenceRequest {
    node_id: Option<NodeId>,
}

async fn canvas_presence(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(body): ApiJson<CanvasPresenceRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let id = workflow_id(&value)?;
    let workflow = s
        .workflow_repository
        .canvas_presence_scope(id, body.node_id)
        .await?
        .ok_or(Error::NotFound)?;
    let workspace = WorkflowService::authorize(
        &s.workflow_service(),
        workflow.workspace_id,
        actor,
        WorkspacePermission::ReadWorkflows,
    )
    .await?;
    if !workspace.can(actor, WorkspacePermission::UpdateWorkflows) {
        return Err(
            Error::PermissionRequired(WorkspacePermission::UpdateWorkflows.as_str()).into(),
        );
    }
    if workflow.status != crate::modules::workflow::domain::WorkflowStatus::Draft {
        return Err(Error::NotDraft.into());
    }
    let node_id = body.node_id.filter(|_| workflow.node.is_some());
    let presence = s
        .workflow_repository
        .update_canvas_presence(id, actor, node_id)
        .await?;
    let actors: Vec<_> = presence
        .iter()
        .filter(|entry| {
            workspace.can(entry.actor, WorkspacePermission::ReadWorkflows)
                && workspace.can(entry.actor, WorkspacePermission::UpdateWorkflows)
        })
        .collect();
    let ids: Vec<_> = actors.iter().map(|entry| entry.actor).collect();
    let users: std::collections::HashMap<_, _> = s
        .user_repository
        .find_by_ids(&ids)
        .await
        .map_err(|_| Error::Storage)?
        .into_iter()
        .map(|user| (user.id, user))
        .collect();
    let editors: Vec<_> = actors.into_iter().filter_map(|entry| {
        let user = users.get(&entry.actor)?;
        Some(serde_json::json!({
            "user_id": entry.actor, "name": user.name, "avatar": user.avatar, "node_id": entry.node_id, "self": entry.actor == actor,
        }))
    }).collect();
    Ok(
        success(serde_json::json!({"revision": workflow.revision, "editors": editors}))
            .into_response(),
    )
}

#[derive(Clone, serde::Serialize)]
pub struct ParameterPreview {
    #[serde(skip)]
    pub workspace_id: WorkspaceId,
    pub workflow_id: WorkflowId,
    pub actor_id: UserId,
    pub node_id: NodeId,
    pub field: String,
    pub text: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ParameterPreviewRequest {
    node_id: NodeId,
    field: String,
    text: Option<String>,
}

async fn parameter_preview(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(body): ApiJson<ParameterPreviewRequest>,
) -> Result<StatusCode, ApiError> {
    use crate::modules::node_catalog::domain::node_type::SettingKind;
    let actor = user(&s, &headers).await?;
    if body.field.is_empty() || body.field.len() > 64
        || body.text.as_ref().is_some_and(|text| text.len() > 8192)
    {
        return Err(Error::InvalidInput.into());
    }
    if !s.rate_limiter.allow_with_limit(format!("parameter-preview:{actor}"), 7200) {
        return Ok(StatusCode::TOO_MANY_REQUESTS);
    }
    let id = workflow_id(&value)?;
    let scope = s.workflow_repository.canvas_presence_scope(id, Some(body.node_id))
        .await?.ok_or(Error::NotFound)?;
    let workspace = WorkflowService::authorize(&s.workflow_service(), scope.workspace_id, actor, WorkspacePermission::UpdateWorkflows).await?;
    if !workspace.can(actor, WorkspacePermission::ReadWorkflows) {
        return Err(Error::PermissionRequired(WorkspacePermission::ReadWorkflows.as_str()).into());
    }
    if scope.status != crate::modules::workflow::domain::WorkflowStatus::Draft {
        return Err(Error::NotDraft.into());
    }
    let node = scope.node.ok_or(Error::NodeNotFound)?;
    let definition = s.node_type_repository.get(scope.workspace_id, &node.node_type, node.node_type_version)
        .await?.ok_or(Error::InvalidInput)?;
    let field_key = body.field.to_ascii_lowercase();
    let sensitive = ["credential", "connection", "secret", "password", "token", "api_key", "private_key", "authorization"]
        .iter().any(|key| field_key.contains(*key));
    let credential_field = match &definition.execution {
        Some(crate::modules::node_catalog::domain::node_type::ExecutionDefinition::Http { credential_field, .. }) => credential_field.as_deref(),
        _ => None,
    };
    if sensitive || credential_field == Some(body.field.as_str())
        || !definition.fields.iter().any(|field| field.key == body.field && field.kind == SettingKind::String)
    {
        return Err(Error::InvalidInput.into());
    }
    let _ = s.parameter_previews.send(ParameterPreview {
        workspace_id: scope.workspace_id, workflow_id: id, actor_id: actor,
        node_id: body.node_id, field: body.field, text: body.text,
    });
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ParametersRequest {
    revision: i64,
    fields: Vec<crate::modules::workflow::application::canvas_service::ParameterChange>,
}

async fn update_parameters(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(body): ApiJson<ParametersRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workflow = CanvasService::change(
        &s.canvas_service(), workflow_id(&value)?, actor, body.revision,
        CanvasChange::Parameters(body.fields),
    ).await?;
    Ok(success(CanvasResponse::for_actor(workflow, &s, actor).await).into_response())
}

async fn replace_canvas(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(body): ApiJson<CanvasRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workflow = CanvasService::change(
        &s.canvas_service(),
        workflow_id(&value)?,
        actor,
        body.revision,
        CanvasChange::Replace {
            nodes: body.nodes,
            edges: body.edges,
        },
    )
    .await?;
    Ok(success(CanvasResponse::for_actor(workflow, &s, actor).await).into_response())
}

async fn validate(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workflow = s
        .workflow_repository
        .find_by_id(workflow_id(&value)?)
        .await?
        .ok_or(Error::NotFound)?;
    let workspace = WorkflowService::authorize(
        &s.workflow_service(),
        workflow.workspace_id,
        actor,
        WorkspacePermission::ReadWorkflows,
    )
    .await?;
    let definitions = s
        .node_type_repository
        .list(workflow.workspace_id, false)
        .await?;
    // Configuration checks need no access to stored credential values.
    let mut node_errors = crate::modules::node_catalog::domain::node_type::validate_nodes(
        &workflow,
        &definitions,
        true,
    );
    if let Err(issues) = crate::modules::credential::domain::references(&workflow, &definitions) {
        node_errors.extend(issues);
    }
    let approved_test_targets = workspace.test_delivery_targets;
    let errors = WorkflowValidator::validate(&workflow)
        .err()
        .into_iter()
        .collect::<Vec<_>>();
    Ok(success(serde_json::json!({"revision": workflow.revision, "valid": errors.is_empty() && node_errors.is_empty(), "errors": errors, "node_errors": node_errors, "approved_test_targets": approved_test_targets, "scope": "graph_and_node_settings"})).into_response())
}

async fn add_node(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(body): ApiJson<NodeRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workflow = CanvasService::change(
        &s.canvas_service(),
        workflow_id(&value)?,
        actor,
        body.revision,
        CanvasChange::AddNode(body.node(NodeId::new())),
    )
    .await?;
    Ok((
        StatusCode::CREATED,
        success(CanvasResponse::for_actor(workflow, &s, actor).await),
    )
        .into_response())
}

async fn update_node(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((value, node)): Path<(String, String)>,
    ApiJson(body): ApiJson<NodeRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let node = node.parse().map_err(|_| Error::InvalidInput)?;
    let workflow = CanvasService::change(
        &s.canvas_service(),
        workflow_id(&value)?,
        actor,
        body.revision,
        CanvasChange::UpdateNode(body.node(node)),
    )
    .await?;
    Ok(success(CanvasResponse::for_actor(workflow, &s, actor).await).into_response())
}

async fn delete_node(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((value, node)): Path<(String, String)>,
    ApiJson(body): ApiJson<RevisionRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let node = node.parse().map_err(|_| Error::InvalidInput)?;
    let workflow = CanvasService::change(
        &s.canvas_service(),
        workflow_id(&value)?,
        actor,
        body.revision,
        CanvasChange::DeleteNode(node),
    )
    .await?;
    Ok(success(CanvasResponse::for_actor(workflow, &s, actor).await).into_response())
}

async fn add_edge(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
    ApiJson(body): ApiJson<EdgeRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let workflow = CanvasService::change(
        &s.canvas_service(),
        workflow_id(&value)?,
        actor,
        body.revision,
        CanvasChange::AddEdge(body.edge(EdgeId::new())),
    )
    .await?;
    Ok((
        StatusCode::CREATED,
        success(CanvasResponse::for_actor(workflow, &s, actor).await),
    )
        .into_response())
}

async fn update_edge(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((value, edge)): Path<(String, String)>,
    ApiJson(body): ApiJson<EdgeRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let edge = edge.parse().map_err(|_| Error::InvalidInput)?;
    let workflow = CanvasService::change(
        &s.canvas_service(),
        workflow_id(&value)?,
        actor,
        body.revision,
        CanvasChange::UpdateEdge(body.edge(edge)),
    )
    .await?;
    Ok(success(CanvasResponse::for_actor(workflow, &s, actor).await).into_response())
}

async fn delete_edge(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((value, edge)): Path<(String, String)>,
    ApiJson(body): ApiJson<RevisionRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let edge = edge.parse().map_err(|_| Error::InvalidInput)?;
    let workflow = CanvasService::change(
        &s.canvas_service(),
        workflow_id(&value)?,
        actor,
        body.revision,
        CanvasChange::DeleteEdge(edge),
    )
    .await?;
    Ok(success(CanvasResponse::for_actor(workflow, &s, actor).await).into_response())
}
