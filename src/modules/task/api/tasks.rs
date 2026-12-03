use crate::api::allowed_actions::ActionContext;
use crate::{
    api::routes::{
        request_auth::user,
        response::{ApiError, ApiJson, success},
    },
    modules::{
        execution::api::dto::execution_response::{ExecutionResponse, ExecutionSummaryResponse},
        task::api::dto::task_response::{TaskResponse, TaskSummaryResponse},
    },
};
use crate::{
    app::state::AppState,
    modules::{
        execution::application::execution_service::ExecutionService,
        task::{
            application::{task_repository::TaskError as Error, task_service::TaskService},
            domain::{NewTask, NewTaskBatch, TaskChange, TaskListQuery, TaskPriority},
        },
    },
    shared::types::id::{AttachmentId, ExecutionId, TaskId, UserId, WorkspaceId},
};
use axum::{
    Router,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post, put},
};
use serde::Deserialize;
use serde_json::{Map, Value};

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/api/workspaces/{workspace_id}/tasks",
            post(create).get(list),
        )
        .route("/api/workspaces/{workspace_id}/tasks/batch", post(batch))
        .route("/api/tasks/my", get(my))
        .route("/api/tasks/{task_id}", get(detail).put(update))
        .route("/api/tasks/{task_id}/assignment", put(assign))
        .route("/api/tasks/{task_id}/estimate", post(estimate))
        .route(
            "/api/tasks/{task_id}/executions",
            post(execute).get(executions),
        )
        .route("/api/tasks/{task_id}/attachments", post(upload))
        .route(
            "/api/tasks/{task_id}/attachments/{attachment_id}",
            get(download).delete(delete_attachment),
        )
        .route("/api/tasks/{task_id}/submit", post(submit))
        .route("/api/tasks/{task_id}/complete", post(complete))
        .route("/api/tasks/{task_id}/decision", post(decide))
        .route(
            "/api/tasks/{task_id}/review-result",
            post(submit_review_result),
        )
        .route("/api/tasks/{task_id}/review", post(review))
        .route("/api/tasks/{task_id}/cancel", post(cancel))
        .route("/api/tasks/{task_id}/approval", post(decide_approval))
        .route("/api/tasks/{task_id}/input", post(submit_input))
        .layer(DefaultBodyLimit::max(16 * 1024))
        .layer(axum::middleware::from_fn(
            crate::api::routes::no_store::no_store,
        ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AssignRequest {
    revision: i64,
    assigned_to: UserId,
    reviewer_id: UserId,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ExecuteRequest {
    entry_node_id: Option<crate::shared::types::id::NodeId>,
    revision: i64,
    request_key: String,
    #[serde(default)]
    input: Map<String, Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EstimateRequest {
    entry_node_id: Option<crate::shared::types::id::NodeId>,
    revision: i64,
    #[serde(default)]
    input: Map<String, Value>,
}

async fn estimate(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(task): Path<String>,
    ApiJson(body): ApiJson<EstimateRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let task = TaskService::get(&s.task_service(), id(&task)?, actor).await?;
    if task.source_execution_id.is_some() { return Err(Error::InvalidInput.into()); }
    let result = ExecutionService::estimate_published(
        &s.execution_service(),
        task.workflow_id,
        actor,
        task.workflow_version,
        Some((task.id, body.revision)),
        body.entry_node_id,
        body.input,
    )
    .await?;
    Ok(success(result).into_response())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SubmitRequest {
    #[serde(default)]
    attachment_ids: Vec<AttachmentId>,
    revision: i64,
    execution_id: ExecutionId,
    result: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReviewRequest {
    revision: i64,
    approved: bool,
    feedback: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RevisionRequest {
    revision: i64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CompleteRequest {
    revision: i64,
    #[serde(default)]
    comment: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DecideRequest {
    revision: i64,
    approved: bool,
    #[serde(default)]
    comment: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReviewResultRequest {
    revision: i64,
    message: String,
}

fn id(value: &str) -> Result<TaskId, Error> {
    value.parse().map_err(|_| Error::InvalidInput)
}
fn workspace_id(value: &str) -> Result<WorkspaceId, Error> {
    value.parse().map_err(|_| Error::InvalidInput)
}

async fn create(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(workspace): Path<String>,
    ApiJson(body): ApiJson<NewTask>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let task =
        TaskService::create(&s.task_service(), workspace_id(&workspace)?, actor, body).await?;
    Ok((
        StatusCode::CREATED,
        success(TaskResponse::for_actor(task, &s, actor).await),
    )
        .into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DetailsRequest {
    revision: i64,
    title: String,
    description: String,
    priority: TaskPriority,
    due_at: Option<chrono::DateTime<chrono::Utc>>,
}

async fn update(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(task): Path<String>,
    ApiJson(body): ApiJson<DetailsRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let task = TaskService::change(
        &s.task_service(),
        id(&task)?,
        actor,
        body.revision,
        TaskChange::Details {
            title: body.title,
            description: body.description,
            priority: body.priority,
            due_at: body.due_at,
        },
    )
    .await?;
    Ok(success(TaskResponse::for_actor(task, &s, actor).await).into_response())
}

async fn batch(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(workspace): Path<String>,
    ApiJson(body): ApiJson<NewTaskBatch>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let tasks =
        TaskService::create_batch(&s.task_service(), workspace_id(&workspace)?, actor, body)
            .await?;
    let mut context = ActionContext::new(&s, actor);
    let mut items = Vec::with_capacity(tasks.len());
    for task in tasks {
        items.push(
            TaskResponse::from(task)
                .with_actions(&mut context, actor)
                .await,
        );
    }
    Ok((StatusCode::CREATED, success(items)).into_response())
}

async fn list(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(workspace): Path<String>,
    query: Result<Query<TaskListQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let Query(query) = query.map_err(|_| Error::InvalidInput)?;
    let tasks = TaskService::list(
        &s.task_service(),
        Some(workspace_id(&workspace)?),
        actor,
        query,
    )
    .await?;
    Ok(task_list_response(tasks, &s, actor).await)
}

async fn my(
    State(s): State<AppState>,
    headers: HeaderMap,
    query: Result<Query<TaskListQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let Query(query) = query.map_err(|_| Error::InvalidInput)?;
    let tasks = TaskService::list(&s.task_service(), None, actor, query).await?;
    Ok(task_list_response(tasks, &s, actor).await)
}

async fn task_list_response(
    (tasks, total): (Vec<crate::modules::task::domain::TaskSummary>, Option<u64>),
    state: &AppState,
    actor: crate::shared::types::id::UserId,
) -> Response {
    let mut context = ActionContext::new(state, actor);
    let mut items = Vec::with_capacity(tasks.len());
    for task in tasks {
        items.push(
            TaskSummaryResponse::from(task)
                .with_actions(&mut context, actor)
                .await,
        );
    }
    match total {
        Some(total) => success(serde_json::json!({"items": items, "total": total})).into_response(),
        None => success(items).into_response(),
    }
}

async fn detail(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(task): Path<String>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let task = TaskService::get(&s.task_service(), id(&task)?, actor).await?;
    Ok(success(TaskResponse::for_actor(task, &s, actor).await).into_response())
}

async fn assign(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(task): Path<String>,
    ApiJson(body): ApiJson<AssignRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let task = TaskService::change(
        &s.task_service(),
        id(&task)?,
        actor,
        body.revision,
        TaskChange::Assign {
            assigned_to: body.assigned_to,
            reviewer_id: body.reviewer_id,
        },
    )
    .await?;
    Ok(success(TaskResponse::for_actor(task, &s, actor).await).into_response())
}

async fn execute(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(task): Path<String>,
    ApiJson(body): ApiJson<ExecuteRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let task = TaskService::get(&s.task_service(), id(&task)?, actor).await?;
    if task.source_execution_id.is_some() { return Err(Error::InvalidInput.into()); }
    let execution = ExecutionService::start_scoped(
        &s.execution_service(),
        task.workflow_id,
        actor,
        task.workflow_version,
        Some((task.id, body.revision)),
        body.request_key,
        body.entry_node_id,
        body.input,
    )
    .await?;
    Ok((
        StatusCode::ACCEPTED,
        success(ExecutionResponse::for_actor(execution, &s, actor).await),
    )
        .into_response())
}

async fn submit(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(task): Path<String>,
    ApiJson(body): ApiJson<SubmitRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let task = TaskService::change(
        &s.task_service(),
        id(&task)?,
        actor,
        body.revision,
        TaskChange::Submit {
            execution_id: body.execution_id,
            result: body.result,
            attachment_ids: body.attachment_ids,
        },
    )
    .await?;
    Ok(success(TaskResponse::for_actor(task, &s, actor).await).into_response())
}

async fn review(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(task): Path<String>,
    ApiJson(body): ApiJson<ReviewRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let task = TaskService::change(
        &s.task_service(),
        id(&task)?,
        actor,
        body.revision,
        TaskChange::Review {
            approved: body.approved,
            feedback: body.feedback,
        },
    )
    .await?;
    Ok(success(TaskResponse::for_actor(task, &s, actor).await).into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TaskInputRequest {
    revision: i64,
    values: Map<String, Value>,
}

async fn submit_input(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(task): Path<String>,
    ApiJson(body): ApiJson<TaskInputRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let task = TaskService::change(&s.task_service(), id(&task)?, actor, body.revision,
        TaskChange::SubmitInput { values: body.values }).await?;
    Ok(success(TaskResponse::for_actor(task, &s, actor).await).into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ApprovalRequest {
    revision: i64,
    approved: bool,
}

async fn decide_approval(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(task): Path<String>,
    ApiJson(body): ApiJson<ApprovalRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let task = TaskService::change(&s.task_service(), id(&task)?, actor, body.revision,
        TaskChange::DecideApproval { approved: body.approved }).await?;
    Ok(success(TaskResponse::for_actor(task, &s, actor).await).into_response())
}

async fn complete(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(task): Path<String>,
    ApiJson(body): ApiJson<CompleteRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let task = TaskService::change(
        &s.task_service(),
        id(&task)?,
        actor,
        body.revision,
        TaskChange::Complete {
            comment: body.comment,
        },
    )
    .await?;
    Ok(success(TaskResponse::for_actor(task, &s, actor).await).into_response())
}

async fn decide(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(task): Path<String>,
    ApiJson(body): ApiJson<DecideRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let task = TaskService::change(
        &s.task_service(),
        id(&task)?,
        actor,
        body.revision,
        TaskChange::Decide {
            approved: body.approved,
            comment: body.comment,
        },
    )
    .await?;
    Ok(success(TaskResponse::for_actor(task, &s, actor).await).into_response())
}

async fn submit_review_result(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(task): Path<String>,
    ApiJson(body): ApiJson<ReviewResultRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let task = TaskService::change(
        &s.task_service(),
        id(&task)?,
        actor,
        body.revision,
        TaskChange::ReviewResult {
            message: body.message,
        },
    )
    .await?;
    Ok(success(TaskResponse::for_actor(task, &s, actor).await).into_response())
}

async fn cancel(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(task): Path<String>,
    ApiJson(body): ApiJson<RevisionRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let task = TaskService::change(
        &s.task_service(),
        id(&task)?,
        actor,
        body.revision,
        TaskChange::Cancel,
    )
    .await?;
    Ok(success(TaskResponse::for_actor(task, &s, actor).await).into_response())
}

impl From<Error> for ApiError {
    fn from(error: Error) -> Self {
        let (status, code, message) = match error {
            Error::InvalidForm(message) => return Self::new(StatusCode::BAD_REQUEST, "INVALID_TASK_INPUT", "Check the submitted task fields")
                .with_details(serde_json::json!({ "message": message })),
            Error::AttachmentTooLarge => (
                StatusCode::PAYLOAD_TOO_LARGE,
                "TASK_ATTACHMENT_TOO_LARGE",
                "Attachment exceeds configured size limit",
            ),
            Error::AttachmentInUse => (
                StatusCode::CONFLICT,
                "TASK_ATTACHMENT_IN_USE",
                "Submitted attachments cannot be deleted",
            ),
            Error::AttachmentCapacity => (
                StatusCode::CONFLICT,
                "TASK_ATTACHMENT_CAPACITY",
                "Task attachment limit reached",
            ),
            Error::InvalidInput => (
                StatusCode::BAD_REQUEST,
                "INVALID_TASK_INPUT",
                "Invalid task input",
            ),
            Error::NotFound => (
                StatusCode::NOT_FOUND,
                "TASK_RESOURCE_NOT_FOUND",
                "Task resource not found",
            ),
            Error::Forbidden => (
                StatusCode::FORBIDDEN,
                "TASK_FORBIDDEN",
                "Task permission denied",
            ),
            Error::Conflict => (
                StatusCode::CONFLICT,
                "TASK_CONFLICT",
                "Task changed, has active executions or action is unavailable; reload before retrying",
            ),
            Error::Storage => (
                StatusCode::SERVICE_UNAVAILABLE,
                "TASK_STORAGE_UNAVAILABLE",
                "Task storage unavailable",
            ),
            Error::TransactionsRequired => (
                StatusCode::SERVICE_UNAVAILABLE,
                "TRANSACTIONS_REQUIRED",
                "MongoDB transactions are required",
            ),
        };
        Self::new(status, code, message)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ExecutionQuery {
    before: Option<ExecutionId>,
    limit: Option<u32>,
}

async fn executions(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(task): Path<String>,
    query: Result<Query<ExecutionQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let task = TaskService::get(&s.task_service(), id(&task)?, actor).await?;
    let Query(query) = query.map_err(|_| Error::InvalidInput)?;
    let limit = query.limit.unwrap_or(20);
    let executions = ExecutionService::list_scoped(
        &s.execution_service(),
        task.workflow_id,
        actor,
        Some(task.id),
        query.before,
        limit,
    )
    .await?;
    let mut context = crate::api::allowed_actions::ActionContext::new(&s, actor);
    let mut items = Vec::with_capacity(executions.len());
    for execution in executions {
        items.push(
            ExecutionSummaryResponse::from(execution)
                .with_actions(&mut context, actor, Some(&task))
                .await,
        );
    }
    Ok(success(items).into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UploadQuery {
    revision: i64,
    filename: String,
}

async fn upload(
    State(s): State<AppState>,
    Path(task): Path<String>,
    query: Result<Query<UploadQuery>, axum::extract::rejection::QueryRejection>,
    request: axum::extract::Request,
) -> Result<Response, ApiError> {
    let actor = user(&s, request.headers()).await?;
    let task = id(&task)?;
    let Query(query) = query.map_err(|_| Error::InvalidInput)?;
    if request
        .headers()
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        != Some("application/octet-stream")
    {
        return Err(ApiError::new(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "UNSUPPORTED_MEDIA_TYPE",
            "Use application/octet-stream",
        ));
    }
    TaskService::get(&s.task_service(), task, actor).await?;
    let bytes = axum::body::to_bytes(request.into_body(), s.task_config.attachment_max_bytes)
        .await
        .map_err(|_| Error::AttachmentTooLarge)?;
    let task = TaskService::change(
        &s.task_service(),
        task,
        actor,
        query.revision,
        TaskChange::Attach {
            filename: query.filename,
            bytes: bytes.to_vec(),
        },
    )
    .await?;
    Ok((
        StatusCode::CREATED,
        success(TaskResponse::for_actor(task, &s, actor).await),
    )
        .into_response())
}

async fn download(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((task, attachment)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let file = TaskService::download(
        &s.task_service(),
        id(&task)?,
        attachment.parse().map_err(|_| Error::InvalidInput)?,
        actor,
    )
    .await?;
    let encoded: String = file
        .attachment
        .filename
        .as_bytes()
        .iter()
        .map(|byte| format!("%{byte:02X}"))
        .collect();
    let disposition = axum::http::HeaderValue::from_str(&format!(
        "attachment; filename=\"attachment\"; filename*=UTF-8''{encoded}"
    ))
    .map_err(|_| Error::Storage)?;
    let mut response = file.bytes.into_response();
    response.headers_mut().insert(
        axum::http::header::CONTENT_TYPE,
        axum::http::HeaderValue::from_static("application/octet-stream"),
    );
    response
        .headers_mut()
        .insert(axum::http::header::CONTENT_DISPOSITION, disposition);
    response.headers_mut().insert(
        "x-content-type-options",
        axum::http::HeaderValue::from_static("nosniff"),
    );
    Ok(response)
}

async fn delete_attachment(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((task, attachment)): Path<(String, String)>,
    ApiJson(body): ApiJson<RevisionRequest>,
) -> Result<Response, ApiError> {
    let actor = user(&s, &headers).await?;
    let task = TaskService::change(
        &s.task_service(),
        id(&task)?,
        actor,
        body.revision,
        TaskChange::DeleteAttachment {
            attachment_id: attachment.parse().map_err(|_| Error::InvalidInput)?,
        },
    )
    .await?;
    Ok(success(TaskResponse::for_actor(task, &s, actor).await).into_response())
}
