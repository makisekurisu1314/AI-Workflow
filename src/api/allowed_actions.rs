use std::collections::HashMap;

use crate::{
    app::state::AppState,
    modules::{
        execution::domain::execution::{ExecutionMode, ExecutionStatus},
        task::domain::{Task, TaskStatus, TaskType, can_manage_execution, can_work},
        workspace::domain::{Workspace, WorkspacePermission as Permission},
    },
    shared::types::id::{UserId, WorkspaceId},
};

pub(crate) type AllowedActions = Vec<&'static str>;

/// Request-local workspace lookup shared by list items and detail responses.
pub(crate) struct ActionContext<'a> {
    state: &'a AppState,
    actor: UserId,
    workspaces: HashMap<WorkspaceId, Option<Workspace>>,
}

impl<'a> ActionContext<'a> {
    pub(crate) fn new(state: &'a AppState, actor: UserId) -> Self {
        Self {
            state,
            actor,
            workspaces: HashMap::new(),
        }
    }

    pub(crate) async fn workspace(&mut self, id: WorkspaceId) -> Option<&Workspace> {
        if !self.workspaces.contains_key(&id) {
            let workspace = self
                .state
                .workspace_repository
                .get(id, self.actor)
                .await
                .ok()
                .flatten();
            self.workspaces.insert(id, workspace);
        }
        self.workspaces.get(&id).and_then(Option::as_ref)
    }
}

pub(crate) fn workflow_actions(
    workspace: Option<&Workspace>,
    actor: UserId,
    published: bool,
) -> AllowedActions {
    let can = |permission| workspace.is_some_and(|scope| scope.can(actor, permission));
    let mut actions = vec![];
    if can(Permission::UpdateWorkflows) {
        actions.extend(["edit", "move_to_folder", "restore_version", "test"]);
    }
    if can(Permission::DeleteWorkflows) {
        actions.push("delete");
    }
    if can(Permission::CreateWorkflows) {
        actions.push("duplicate");
    }
    if can(Permission::PublishWorkflows) {
        actions.push("publish");
        if published {
            actions.push("manage_triggers");
            if can(Permission::ExecuteWorkflows) {
                actions.push("enable_triggers");
            }
        }
    }
    if can(Permission::ExecuteWorkflows) && published {
        actions.push("run");
    }
    actions
}

pub(crate) fn task_actions(
    workspace: Option<&Workspace>,
    actor: UserId,
    assignee: UserId,
    reviewer: UserId,
    task_type: TaskType,
    status: TaskStatus,
    active: i64,
    has_execution: bool,
) -> AllowedActions {
    let can = |permission| workspace.is_some_and(|scope| scope.can(actor, permission));
    let mut actions = vec![];
    let work = workspace.is_some_and(|scope| can_work(scope, actor, assignee));
    if work {
        actions.push("open_workflow");
    }
    if status.terminal() {
        return actions;
    }
    if can(Permission::ManageTasks) {
        actions.push("edit");
        if active == 0 {
            actions.extend(["assign", "cancel"]);
        }
    }
    if active == 0 {
        if work {
            if status.runnable() {
                actions.push("execute");
                if matches!(task_type, TaskType::GeneralTask | TaskType::FileUpload) {
                    actions.push("complete");
                }
                if task_type == TaskType::Approval {
                    actions.push("decide");
                }
                if task_type == TaskType::Review {
                    actions.push("review_result");
                }
            }
            if status == TaskStatus::InProgress && has_execution {
                actions.push("submit");
            }
        }
        if status.runnable() && (can(Permission::ManageTasks) || work) {
            actions.push("attach");
        }
        if actor == reviewer
            && actor != assignee
            && status == TaskStatus::PendingReview
            && can(Permission::ReviewTasks)
        {
            actions.push("review");
        }
    }
    actions
}

pub(crate) fn execution_actions(
    workspace: Option<&Workspace>,
    actor: UserId,
    mode: ExecutionMode,
    status: ExecutionStatus,
    archived: bool,
    task_scoped: bool,
    task: Option<&Task>,
) -> AllowedActions {
    let can = |permission| workspace.is_some_and(|scope| scope.can(actor, permission));
    if archived {
        return vec![];
    }
    let (cancel, retry) = if task_scoped {
        match (workspace, task) {
            (Some(scope), Some(task)) => (
                can_manage_execution(scope, actor, task.assigned_to),
                can_work(scope, actor, task.assigned_to)
                    && task.status.runnable()
                    && task.active_execution_count == 0,
            ),
            _ => (false, false),
        }
    } else if mode == ExecutionMode::Draft {
        (can(Permission::UpdateWorkflows), false)
    } else {
        let execute = can(Permission::ExecuteWorkflows);
        (execute, execute)
    };
    let mut actions = vec![];
    if cancel && !status.terminal() {
        actions.push("cancel");
    }
    if retry && matches!(status, ExecutionStatus::Failed | ExecutionStatus::Cancelled) {
        actions.push("retry");
    }
    actions
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::modules::workspace::domain::default_roles;

    #[test]
    fn default_member_actions_depend_on_assignment_and_execution_status() {
        let member = UserId::new();
        let owner = UserId::new();
        let admin = UserId::new();
        let workspace = Workspace {
            id: WorkspaceId::new(),
            workspace_code: String::new(),
            join_code_enabled: false,
            name: String::new(),
            description: String::new(),
            logo_style: None,
            owner_id: owner,
            members: vec![owner, admin, member],
            deleted: false,
            roles: [
                (member.to_string(), "member".to_owned()),
                (admin.to_string(), "admin".to_owned()),
            ]
            .into(),
            invitations: vec![],
            role_definitions: default_roles(),
            membership_version: 1,
            test_delivery_targets: Default::default(),
            created_at: chrono::Utc::now(),
            updated_at: chrono::Utc::now(),
        };
        assert!(workspace.can_manage_test_delivery(owner));
        assert!(workspace.can_manage_test_delivery(admin));
        assert!(!workspace.can_manage_test_delivery(member));
        let task = Task {
            task_type: TaskType::InputRequired,
            completion_comment: None,
            decision_approved: None,
            id: crate::shared::types::id::TaskId::new(),
            workspace_id: workspace.id,
            workflow_id: crate::shared::types::id::WorkflowId::new(),
            workflow_version: 1,
            title: String::new(),
            priority: Default::default(),
            due_at: None,
            description: String::new(),
            assigned_to: member,
            reviewer_id: owner,
            source_execution_id: None,
            approval: None,
            input_request: None,
            created_by: owner,
            status: TaskStatus::InProgress,
            revision: 1,
            active_execution_count: 1,
            current_execution_id: None,
            submissions: vec![],
            attachments: vec![],
            created_at: workspace.created_at,
            updated_at: workspace.updated_at,
            finished_at: None,
        };
        let scope = Some(&workspace);
        assert_eq!(
            execution_actions(
                scope,
                member,
                ExecutionMode::Published,
                ExecutionStatus::Running,
                false,
                true,
                Some(&task)
            ),
            vec!["cancel"],
        );
        assert!(
            execution_actions(
                scope,
                member,
                ExecutionMode::Published,
                ExecutionStatus::Running,
                false,
                true,
                None
            )
            .is_empty()
        );
        let actions = workflow_actions(scope, member, true);
        assert!(actions.contains(&"edit"));
        assert!(actions.contains(&"test"));
        assert!(!actions.contains(&"delete"));
        assert!(!actions.contains(&"run"));
        assert!(!actions.contains(&"manage_triggers"));

        let actions = task_actions(
            scope,
            member,
            member,
            owner,
            TaskType::GeneralTask,
            TaskStatus::Pending,
            0,
            false,
        );
        assert!(actions.contains(&"execute"));
        assert!(!actions.contains(&"assign"));
        assert!(
            task_actions(
                scope,
                member,
                owner,
                member,
                TaskType::GeneralTask,
                TaskStatus::PendingReview,
                0,
                true
            )
            .contains(&"review")
        );
        assert!(
            execution_actions(
                scope,
                member,
                ExecutionMode::Published,
                ExecutionStatus::Running,
                false,
                false,
                None
            )
            .is_empty()
        );
        assert!(
            execution_actions(
                scope,
                owner,
                ExecutionMode::Published,
                ExecutionStatus::Failed,
                true,
                false,
                None
            )
            .is_empty()
        );
    }
}
