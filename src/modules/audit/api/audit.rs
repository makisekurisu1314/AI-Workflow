use std::{
    net::SocketAddr,
    sync::{Arc, Mutex},
};

use axum::{
    extract::{ConnectInfo, MatchedPath, Request, State},
    http::HeaderValue,
    middleware::Next,
    response::Response,
};

use crate::{
    app::state::AppState,
    modules::audit::{
        application::audit::{self, AUDIT_SCOPE, AuditScope},
        domain::{ActorKind, AuditActor, AuditContext, AuditEvent, AuditOutcome, action},
    },
};

#[derive(Clone)]
pub struct FailureReason(pub &'static str);

pub async fn audit_request(State(s): State<AppState>, req: Request, next: Next) -> Response {
    let request_id = ulid::Ulid::generate().to_string();
    let route = req
        .extensions()
        .get::<MatchedPath>()
        .map(|path| path.as_str().to_owned());
    let method = req.method().as_str().to_owned();
    let action = request_action(&method, route.as_deref().unwrap_or(""));
    let context = AuditContext {
        correlation_id: None,
        request_id: Some(request_id.clone()),
        method: Some(method),
        route,
        peer_ip: req
            .extensions()
            .get::<ConnectInfo<SocketAddr>>()
            .map(|info| info.0.ip().to_string()),
        user_agent: req
            .headers()
            .get("user-agent")
            .and_then(|value| value.to_str().ok())
            .map(|value| {
                value
                    .chars()
                    .filter(|ch| !ch.is_control())
                    .take(512)
                    .collect()
            }),
        session_id: None,
    };
    let scope = Arc::new(Mutex::new(AuditScope {
        actor: AuditActor {
            kind: ActorKind::Anonymous,
            id: None,
        },
        target: None,
        context,
    }));

    AUDIT_SCOPE
        .scope(scope, async move {
            let mut response = next.run(req).await;

            if let Some(action) = action {
                if response.status().is_client_error() || response.status().is_server_error() {
                    let outcome = if response.status().is_server_error() {
                        AuditOutcome::Failure
                    } else {
                        AuditOutcome::Denied
                    };
                    let reason = response
                        .extensions()
                        .get::<FailureReason>()
                        .map(|value| value.0)
                        .unwrap_or("HTTP_ERROR");
                    let mut event = AuditEvent::new(action::API_REQUEST, outcome).reason(reason);
                    event.metadata.operation = Some(action.to_owned());
                    event.metadata.http_status = Some(response.status().as_u16());
                    if action == action::AUTH_LOGIN {
                        event.metadata.auth_method = Some(
                            if audit::current_scope().context.route.as_deref()
                                == Some("/api/auth/google")
                            {
                                "google"
                            } else {
                                "password"
                            }
                            .to_owned(),
                        );
                    }
                    audit::record(&s.audit, event).await;
                }
            }

            response.headers_mut().insert(
                "x-request-id",
                HeaderValue::from_str(&request_id).expect("valid request id"),
            );
            response
        })
        .await
}

fn request_action(method: &str, route: &str) -> Option<&'static str> {
    match (method, route) {
        ("POST", "/api/workspaces/{workspace_id}/canvas/estimate") => {
            Some(action::ANALYTICS_ACCESS)
        }
        ("POST", "/api/workflows/{workflow_id}/estimate")
        | ("POST", "/api/workflows/{workflow_id}/versions/{version}/estimate")
        | ("POST", "/api/tasks/{task_id}/estimate")
        | ("GET", "/api/executions/{instance_id}/progress")
        | ("GET", "/api/executions/{instance_id}/analysis") => Some(action::ANALYTICS_ACCESS),
        ("POST", "/api/workflows/{workflow_id}/test-runs") => Some(action::EXECUTION_TEST_STARTED),
        ("GET", "/api/workflows/{workflow_id}/test-runs") => Some(action::EXECUTION_ACCESS),
        (
            "GET",
            "/api/analytics/workflows/{workflow_id}/statistics"
            | "/api/analytics/workflows/{workflow_id}/nodes"
            | "/api/analytics/executions/trend",
        ) => Some(action::ANALYTICS_ACCESS),
        ("PUT", "/api/notifications/preferences") => Some(action::NOTIFICATION_PREFERENCES_UPDATED),
        ("PUT", "/api/notifications/{notification_id}/read") => Some(action::NOTIFICATION_READ),
        ("PUT", "/api/notifications/read-all") => Some(action::NOTIFICATIONS_READ_ALL),
        ("DELETE", "/api/notifications/{notification_id}") => Some(action::NOTIFICATION_DELETED),
        ("POST", "/api/tasks/{task_id}/attachments") => Some(action::TASK_ATTACHMENT_ADDED),
        ("GET", "/api/tasks/{task_id}/attachments/{attachment_id}") => {
            Some(action::TASK_ATTACHMENT_ACCESS)
        }
        ("DELETE", "/api/tasks/{task_id}/attachments/{attachment_id}") => {
            Some(action::TASK_ATTACHMENT_DELETED)
        }
        ("PUT", "/api/tasks/{task_id}") => Some(action::TASK_UPDATED),
        ("POST", "/api/workspaces/{workspace_id}/tasks/batch") => Some(action::TASK_BATCH_CREATED),
        ("GET", "/api/tasks/my") => Some(action::TASK_ACCESS),
        ("POST", "/api/workspaces/{workspace_id}/tasks") => Some(action::TASK_CREATED),
        ("POST", "/api/tasks/{task_id}/complete") => Some(action::TASK_COMPLETED),
        ("POST", "/api/tasks/{task_id}/input") => Some(action::TASK_INPUT_SUBMITTED),
        ("POST", "/api/tasks/{task_id}/approval") => Some(action::TASK_APPROVAL_DECIDED),
        ("GET", "/api/workspaces/{workspace_id}/tasks" | "/api/tasks/{task_id}") => {
            Some(action::TASK_ACCESS)
        }
        ("PUT", "/api/tasks/{task_id}/assignment") => Some(action::TASK_ASSIGNED),
        ("GET", "/api/tasks/{task_id}/executions") => Some(action::TASK_ACCESS),
        ("POST", "/api/tasks/{task_id}/executions") => Some(action::EXECUTION_STARTED),
        ("POST", "/api/tasks/{task_id}/submit") => Some(action::TASK_SUBMITTED),
        ("POST", "/api/tasks/{task_id}/review") => Some(action::TASK_REVIEW),
        ("POST", "/api/tasks/{task_id}/cancel") => Some(action::TASK_CANCELLED),
        (
            "POST",
            "/api/workspaces/{workspace_id}/oauth/authorizations/{authorization_id}/complete",
        ) => Some(action::OAUTH_CONNECTED),
        ("POST", "/api/workspaces/{workspace_id}/credentials/{credential_id}/oauth/refresh") => {
            Some(action::OAUTH_REFRESHED)
        }
        ("POST", "/api/workspaces/{workspace_id}/credentials/{credential_id}/oauth/disconnect") => {
            Some(action::OAUTH_DISCONNECTED)
        }
        ("POST", "/api/workflows/{workflow_id}/publish") => Some(action::WORKFLOW_PUBLISHED),
        ("POST", "/api/workflows/{workflow_id}/versions/{version}/restore") => {
            Some(action::WORKFLOW_VERSION_RESTORED)
        }
        (
            "GET",
            "/api/workflows/{workflow_id}/versions"
            | "/api/workflows/{workflow_id}/versions/{version}",
        ) => Some(action::WORKFLOW_ACCESS),
        ("POST", "/api/workspaces/{workspace_id}/credentials") => Some(action::CREDENTIAL_CREATED),
        ("PUT", "/api/workspaces/{workspace_id}/credentials/{credential_id}") => {
            Some(action::CREDENTIAL_UPDATED)
        }
        ("DELETE", "/api/workspaces/{workspace_id}/credentials/{credential_id}") => {
            Some(action::CREDENTIAL_DELETED)
        }
        (
            "GET",
            "/api/workspaces/{workspace_id}/credentials"
            | "/api/workspaces/{workspace_id}/credentials/{credential_id}",
        ) => Some(action::CREDENTIAL_ACCESS),
        ("POST", "/api/workspaces/{workspace_id}/node-types") => Some(action::NODE_TYPE_CREATED),
        ("GET", "/api/workspaces/{workspace_id}/node-types/{node_type}/versions/{version}") => {
            Some(action::WORKFLOW_ACCESS)
        }
        ("PUT", "/api/workspaces/{workspace_id}/node-types/{node_type}/versions/{version}") => {
            Some(action::NODE_TYPE_UPDATED)
        }
        (
            "POST",
            "/api/workspaces/{workspace_id}/node-types/{node_type}/versions/{version}/publish",
        ) => Some(action::NODE_TYPE_PUBLISHED),
        (
            "POST",
            "/api/workspaces/{workspace_id}/node-types/{node_type}/versions/{version}/disable",
        ) => Some(action::NODE_TYPE_DISABLED),
        (
            "GET",
            "/api/workspaces/{workspace_id}/node-types" | "/api/workflows/{workflow_id}/node-types",
        ) => Some(action::WORKFLOW_ACCESS),
        ("GET", "/api/workflows/{workflow_id}/canvas")
        | ("POST", "/api/workflows/{workflow_id}/validate") => Some(action::WORKFLOW_ACCESS),
        ("PUT", "/api/workflows/{workflow_id}/canvas")
        | ("POST", "/api/workflows/{workflow_id}/nodes" | "/api/workflows/{workflow_id}/edges")
        | (
            "PUT" | "DELETE",
            "/api/workflows/{workflow_id}/nodes/{node_id}"
            | "/api/workflows/{workflow_id}/edges/{edge_id}",
        ) => Some(action::WORKFLOW_CANVAS_UPDATED),
        ("POST", "/api/workspaces/{workspace_id}/workflows") => Some(action::WORKFLOW_CREATED),
        ("GET", "/api/workspaces/{workspace_id}/workflows" | "/api/workflows/{workflow_id}") => {
            Some(action::WORKFLOW_ACCESS)
        }
        ("PUT", "/api/workflows/{workflow_id}") => Some(action::WORKFLOW_UPDATED),
        ("POST", "/api/workspaces/{workspace_id}/workflow-folders") => {
            Some(action::WORKFLOW_FOLDER_CREATED)
        }
        ("PUT", "/api/workspaces/{workspace_id}/workflow-folders/{folder_id}") => {
            Some(action::WORKFLOW_FOLDER_RENAMED)
        }
        ("DELETE", "/api/workspaces/{workspace_id}/workflow-folders/{folder_id}") => {
            Some(action::WORKFLOW_FOLDER_DELETED)
        }
        ("PUT", "/api/workflows/{workflow_id}/folder") => Some(action::WORKFLOW_FOLDER_CHANGED),
        ("DELETE", "/api/workflows/{workflow_id}") => Some(action::WORKFLOW_DELETED),
        ("GET", "/api/users/me/invitations") => Some(action::WORKSPACE_ACCESS),
        ("POST", "/api/invitations/{invitation_id}/accept") => Some(action::WORKSPACE_JOINED),
        ("POST", "/api/invitations/{invitation_id}/decline") => {
            Some(action::WORKSPACE_INVITATION_DECLINED)
        }
        (
            "GET",
            "/api/workspaces/{workspace_id}/invitations"
            | "/api/workspaces/{workspace_id}/join-code",
        ) => Some(action::WORKSPACE_ACCESS),
        ("DELETE", "/api/workspaces/{workspace_id}/invitations/{invitation_id}") => {
            Some(action::WORKSPACE_INVITATION_REVOKED)
        }
        ("PUT", "/api/workspaces/{workspace_id}/join-code") => {
            Some(action::WORKSPACE_JOIN_CODE_CHANGED)
        }
        ("POST", "/api/workspaces/{workspace_id}/transfer-ownership") => {
            Some(action::WORKSPACE_OWNERSHIP_TRANSFERRED)
        }
        ("POST", "/api/workspaces/{workspace_id}/leave") => Some(action::WORKSPACE_MEMBER_LEFT),
        ("POST", "/api/workspaces/{workspace_id}/invitations") => Some(action::WORKSPACE_INVITED),
        ("POST", "/api/invitations/accept" | "/api/workspaces/join") => {
            Some(action::WORKSPACE_JOINED)
        }
        (
            "GET",
            "/api/workspaces/{workspace_id}/members"
            | "/api/workspaces/{workspace_id}/roles"
            | "/api/workspaces/{workspace_id}/permissions"
            | "/api/workspaces/{workspace_id}/members/me",
        ) => Some(action::WORKSPACE_ACCESS),
        ("DELETE", "/api/workspaces/{workspace_id}/members/{user_id}") => {
            Some(action::WORKSPACE_MEMBER_REMOVED)
        }
        ("PUT", "/api/workspaces/{workspace_id}/members/{user_id}/role") => {
            Some(action::WORKSPACE_ROLE_CHANGED)
        }
        ("POST", "/api/workspaces/{workspace_id}/roles") => Some(action::WORKSPACE_ROLE_CREATED),
        ("PUT", "/api/workspaces/{workspace_id}/roles/{role_id}") => {
            Some(action::WORKSPACE_ROLE_UPDATED)
        }
        ("DELETE", "/api/workspaces/{workspace_id}/roles/{role_id}") => {
            Some(action::WORKSPACE_ROLE_DELETED)
        }
        ("POST", "/api/workspaces" | "/api/workspaces/") => Some(action::WORKSPACE_CREATED),
        ("GET", "/api/workspaces" | "/api/workspaces/" | "/api/workspaces/{workspace_id}") => {
            Some(action::WORKSPACE_ACCESS)
        }
        ("PUT", "/api/workspaces/{workspace_id}") => Some(action::WORKSPACE_UPDATED),
        ("DELETE", "/api/workspaces/{workspace_id}") => Some(action::WORKSPACE_DELETED),
        ("POST", "/api/auth/register") => Some(action::USER_REGISTERED),
        ("POST", "/api/auth/login" | "/api/auth/google") => Some(action::AUTH_LOGIN),
        ("POST", "/api/auth/refresh") => Some(action::AUTH_TOKEN_REFRESHED),
        ("POST", "/api/auth/logout") => Some(action::AUTH_SESSION_REVOKED),
        ("POST", "/api/auth/logout-all") => Some(action::AUTH_SESSIONS_REVOKED),
        ("POST", "/api/auth/verify-email") => Some(action::USER_EMAIL_VERIFIED),
        ("POST", "/api/auth/resend-verification" | "/api/auth/forgot-password") => {
            Some(action::EMAIL_QUEUED)
        }
        ("POST", "/api/auth/reset-password") => Some(action::USER_PASSWORD_RESET),
        ("POST", "/api/auth/confirm-email-change") => Some(action::USER_EMAIL_CHANGED),
        ("PUT", "/api/users/me") => Some(action::USER_PROFILE_UPDATED),
        ("PUT", "/api/users/me/password") => Some(action::USER_PASSWORD_CHANGED),
        ("POST", "/api/users/me/google") => Some(action::USER_GOOGLE_LINKED),
        ("PUT", "/api/users/me/email") => Some(action::USER_EMAIL_CHANGE_REQUESTED),
        ("GET", "/api/users/me" | "/api/users/me/sessions") => Some(action::AUTH_ACCESS),
        ("DELETE", "/api/users/me/sessions/{session_id}") => Some(action::AUTH_SESSION_REVOKED),
        ("POST", "/api/workflows/{workflow_id}/instances") => Some(action::EXECUTION_STARTED),
        ("GET", "/api/executions/{instance_id}" | "/api/workflows/{workflow_id}/executions") => {
            Some(action::EXECUTION_ACCESS)
        }
        ("POST", "/api/executions/{instance_id}/cancel") => Some(action::EXECUTION_CANCELLED),
        _ => None,
    }
}
