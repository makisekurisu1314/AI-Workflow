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
    shared::types::id::{EdgeId, NodeId},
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
        .route("/api/workflows/{workflow_id}/canvas", get(canvas))
        .route("/api/workflows/{workflow_id}/validate", post(validate))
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
    Ok(success(CanvasResponse::from(workflow)).into_response())
}

async fn validate(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(value): Path<String>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let mut workflow = WorkflowService::get(
        &s.workflow_service(),
        workflow_id(&value)?,
        actor,
        WorkspacePermission::ReadWorkflows,
    )
    .await?;
    let node_errors =
        crate::modules::node_catalog::application::node_type_service::NodeTypeService::validate(
            &s.node_type_service(),
            &mut workflow,
            actor,
            true,
            false,
        )
        .await?;
    let errors = WorkflowValidator::validate(&workflow)
        .err()
        .into_iter()
        .collect::<Vec<_>>();
    Ok(success(serde_json::json!({"revision": workflow.revision, "valid": errors.is_empty() && node_errors.is_empty(), "errors": errors, "node_errors": node_errors, "scope": "graph_and_node_settings"})).into_response())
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
    Ok((StatusCode::CREATED, success(CanvasResponse::from(workflow))).into_response())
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
    Ok(success(CanvasResponse::from(workflow)).into_response())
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
    Ok(success(CanvasResponse::from(workflow)).into_response())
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
    Ok((StatusCode::CREATED, success(CanvasResponse::from(workflow))).into_response())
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
    Ok(success(CanvasResponse::from(workflow)).into_response())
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
    Ok(success(CanvasResponse::from(workflow)).into_response())
}
