use crate::modules::workspace::infrastructure::bson_models::WorkspaceDocument;
use async_trait::async_trait;
use mongodb::{
    Collection, Database, IndexModel,
    bson::{self, Bson, DateTime, Document, doc},
    options::{IndexOptions, ReturnDocument},
};

use crate::{
    modules::{
        audit::domain::{AuditEvent, action},
        workspace::{
            application::workspace_repository::{WorkspaceError, WorkspaceRepository},
            domain::{TestDeliveryTargets, Workspace, WorkspacePermission},
        },
    },
    shared::types::id::{UserId, WorkspaceId},
};

use crate::modules::audit::infrastructure::audit_outbox;

pub struct MongoWorkspaceRepository {
    database: Database,
    collection: Collection<WorkspaceDocument>,
}

impl MongoWorkspaceRepository {
    pub fn from_database(database: Database) -> Self {
        Self {
            collection: database.collection("workspaces"),
            database,
        }
    }

    pub async fn ensure_indexes(&self) -> mongodb::error::Result<()> {
        for field in ["id", "workspace_code"] {
            self.collection
                .create_index(
                    IndexModel::builder()
                        .keys(doc! { field: 1 })
                        .options(IndexOptions::builder().unique(true).build())
                        .build(),
                )
                .await?;
        }
        self.collection
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "members": 1, "deleted": 1, "id": 1 })
                    .build(),
            )
            .await?;
        self.collection
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "invitations.token_hash": 1 })
                    .options(IndexOptions::builder().sparse(true).build())
                    .build(),
            )
            .await?;
        self.collection
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "invitations.email": 1, "invitations.correlation_id": 1 })
                    .options(IndexOptions::builder().sparse(true).build())
                    .build(),
            )
            .await?;
        Ok(())
    }

    fn value<T: serde::Serialize>(value: &T) -> Result<Bson, WorkspaceError> {
        bson::serialize_to_bson(value).map_err(|_| WorkspaceError::Storage)
    }

    fn event(action: &str, id: WorkspaceId) -> AuditEvent {
        let mut event = audit_outbox::event(action, "workspace", id);
        event.workspace_id = Some(id.to_string());
        event
    }

    async fn mutate(
        &self,
        id: WorkspaceId,
        user: UserId,
        update: Document,
        event: AuditEvent,
        authorized: impl FnOnce(&Workspace) -> bool,
    ) -> Result<Workspace, WorkspaceError> {
        let before = self.get(id, user).await?.ok_or(WorkspaceError::NotFound)?;
        if !authorized(&before) {
            return Err(WorkspaceError::Forbidden);
        }
        let mut filter = doc! { "id": Self::value(&id)?, "members": Self::value(&user)?, "deleted": false,
            "membership_version": before.membership_version
        };
        if event.action == action::WORKSPACE_DELETED {
            filter.insert("active_execution_count", doc! {"$not": {"$gt": 0_i64}});
            filter.insert("active_task_count", doc! {"$not": {"$gt": 0_i64}});
        }
        let update =
            audit_outbox::append(update, &event, false).map_err(|_| WorkspaceError::Storage)?;
        if let Some(workspace) = self
            .collection
            .find_one_and_update(audit_outbox::bounded(filter.clone()), update)
            .return_document(ReturnDocument::After)
            .await
            .map(|record| record.map(WorkspaceDocument::into_domain))
            .map_err(|_| WorkspaceError::Storage)?
        {
            return Ok(workspace);
        }
        if self
            .collection
            .find_one(filter)
            .await
            .map(|record| record.map(WorkspaceDocument::into_domain))
            .map_err(|_| WorkspaceError::Storage)?
            .is_some()
        {
            return Err(WorkspaceError::Storage);
        }
        match self.get(id, user).await? {
            Some(_) => Err(WorkspaceError::Conflict),
            None => Err(WorkspaceError::NotFound),
        }
    }
}

#[async_trait]
impl WorkspaceRepository for MongoWorkspaceRepository {
    async fn received_invitations(
        &self,
        email: &str,
        after: Option<&str>,
        limit: u32,
    ) -> Result<Vec<crate::modules::workspace::domain::ReceivedInvitation>, WorkspaceError> {
        let mut filter = doc! { "invitations.email": email };
        if let Some(after) = after {
            filter.insert("invitations.correlation_id", doc! { "$gt": after });
        }
        let mut cursor = self.collection.aggregate(vec![
            doc! { "$match": { "deleted": false, "invitations.email": email } },
            doc! { "$unwind": "$invitations" },
            doc! { "$match": filter },
            doc! { "$sort": { "invitations.correlation_id": 1 } },
            doc! { "$limit": i64::from(limit) },
            doc! { "$project": { "_id": 0, "workspace_id": "$id", "workspace_name": "$name", "invitation": "$invitations" } }
        ]).await.map_err(|_| WorkspaceError::Storage)?;
        let mut results = Vec::new();
        while cursor
            .advance()
            .await
            .map_err(|_| WorkspaceError::Storage)?
        {
            results.push(
                bson::deserialize_from_document(
                    cursor
                        .deserialize_current()
                        .map_err(|_| WorkspaceError::Storage)?,
                )
                .map_err(|_| WorkspaceError::Storage)?,
            );
        }
        Ok(results)
    }

    async fn find_by_invitation_id(
        &self,
        id: &str,
        email: &str,
    ) -> Result<Option<Workspace>, WorkspaceError> {
        self.collection.find_one(doc! { "deleted": false, "invitations": { "$elemMatch": { "correlation_id": id, "email": email } } }).await.map(|record| record.map(WorkspaceDocument::into_domain)).map_err(|_| WorkspaceError::Storage)
    }

    async fn find_by_code(&self, code: &str) -> Result<Option<Workspace>, WorkspaceError> {
        self.collection
            .find_one(doc! { "workspace_code": code, "deleted": false, "join_code_enabled": true })
            .await
            .map(|record| record.map(WorkspaceDocument::into_domain))
            .map_err(|_| WorkspaceError::Storage)
    }

    async fn find_by_invitation(
        &self,
        hash: &str,
        email: &str,
    ) -> Result<Option<Workspace>, WorkspaceError> {
        self.collection
            .find_one(doc! { "deleted": false, "invitations": { "$elemMatch": {
                "token_hash": hash, "email": email, "status": "pending"
            } } })
            .await
            .map(|record| record.map(WorkspaceDocument::into_domain))
            .map_err(|_| WorkspaceError::Storage)
    }

    async fn save_membership(
        &self,
        workspace: &Workspace,
        event: AuditEvent,
        invitation: Option<(&str, &str)>,
    ) -> Result<Workspace, WorkspaceError> {
        let mut session = crate::platform::workspace_transaction::WorkspaceTransaction::new(
            self.database.clone(),
        )
        .begin()
        .await?;
        let before = self.collection.find_one(doc! {"id": workspace.id.to_string(), "deleted": false, "membership_version":workspace.membership_version}).session(&mut session).await.map(|record| record.map(WorkspaceDocument::into_domain)).map_err(write_error)?.ok_or(WorkspaceError::Conflict)?;
        let mut filter = doc! { "id": Self::value(&workspace.id)?, "deleted": false };
        filter.insert("membership_version", workspace.membership_version);
        if let Some((hash, email)) = invitation {
            filter.insert(
                "invitations",
                doc! { "$elemMatch": { "token_hash": hash, "email": email, "status": "pending" } },
            );
        }
        let update = audit_outbox::append(
            doc! {
                "$set": {
                    "owner_id": Self::value(&workspace.owner_id)?,
                    "members": Self::value(&workspace.members)?,
                    "roles": Self::value(&workspace.roles)?,
                    "role_definitions": Self::value(&workspace.role_definitions)?,
                    "invitations": Self::value(&workspace.invitations)?,
                    "workspace_code": &workspace.workspace_code,
                    "join_code_enabled": workspace.join_code_enabled,
                    "updated_at": DateTime::now()
                },
                "$inc": { "membership_version": 1_i64 }
            },
            &event,
            false,
        )
        .map_err(|_| WorkspaceError::Storage)?;
        if let Some(result) = self
            .collection
            .find_one_and_update(audit_outbox::bounded(filter.clone()), update)
            .return_document(ReturnDocument::After)
            .session(&mut session)
            .await
            .map(|record| record.map(WorkspaceDocument::into_domain))
            .map_err(write_error)?
        {
            crate::modules::workspace::infrastructure::workspace_notifications::emit(
                &self.database,
                &mut session,
                &before,
                &result,
                &event,
            )
            .await
            .map_err(write_error)?;
            crate::platform::workspace_transaction::WorkspaceTransaction::commit(&mut session)
                .await?;
            return Ok(result);
        }
        if self
            .collection
            .find_one(filter)
            .session(&mut session)
            .await
            .map(|record| record.map(WorkspaceDocument::into_domain))
            .map_err(|_| WorkspaceError::Storage)?
            .is_some()
        {
            return Err(WorkspaceError::Storage);
        }
        Err(WorkspaceError::Conflict)
    }

    async fn create(&self, workspace: &Workspace) -> Result<Workspace, WorkspaceError> {
        self.ensure_indexes()
            .await
            .map_err(|_| WorkspaceError::Storage)?;
        let mut document = bson::serialize_to_document(&WorkspaceDocument::from(workspace))
            .map_err(|_| WorkspaceError::Storage)?;
        document.insert(
            "_audit_outbox",
            vec![
                audit_outbox::entry(&Self::event(action::WORKSPACE_CREATED, workspace.id))
                    .map_err(|_| WorkspaceError::Storage)?,
            ],
        );
        self.collection
            .clone_with_type::<Document>()
            .insert_one(document)
            .await
            .map_err(write_error)?;
        Ok(workspace.clone())
    }

    async fn list(
        &self,
        user: UserId,
        after: Option<WorkspaceId>,
        limit: u32,
    ) -> Result<Vec<Workspace>, WorkspaceError> {
        let mut filter = doc! { "members": Self::value(&user)?, "deleted": false };
        if let Some(after) = after {
            filter.insert("id", doc! { "$gt": Self::value(&after)? });
        }
        let mut cursor = self
            .collection
            .find(filter)
            .sort(doc! { "id": 1 })
            .limit(i64::from(limit))
            .await
            .map_err(|_| WorkspaceError::Storage)?;
        let mut workspaces = Vec::new();
        while cursor
            .advance()
            .await
            .map_err(|_| WorkspaceError::Storage)?
        {
            workspaces.push(
                cursor
                    .deserialize_current()
                    .map_err(|_| WorkspaceError::Storage)?
                    .into(),
            );
        }
        Ok(workspaces)
    }

    async fn get(
        &self,
        id: WorkspaceId,
        user: UserId,
    ) -> Result<Option<Workspace>, WorkspaceError> {
        self.collection
            .find_one(
                doc! { "id": Self::value(&id)?, "members": Self::value(&user)?, "deleted": false },
            )
            .await
            .map(|record| record.map(WorkspaceDocument::into_domain))
            .map_err(|_| WorkspaceError::Storage)
    }

    async fn update(
        &self,
        id: WorkspaceId,
        user: UserId,
        name: &str,
        description: Option<&str>,
        logo_style: Option<crate::shared::logo_style::LogoStyle>,
    ) -> Result<Workspace, WorkspaceError> {
        let mut fields = doc! { "name": name, "updated_at": DateTime::now() };
        let mut event = Self::event(action::WORKSPACE_UPDATED, id);
        event.metadata.changed_fields = vec!["name".to_owned()];
        if let Some(description) = description {
            fields.insert("description", description);
            event.metadata.changed_fields.push("description".to_owned());
        }
        if let Some(style) = logo_style {
            fields.insert("logo_style", bson::serialize_to_bson(&style).map_err(|_| WorkspaceError::Storage)?);
            event.metadata.changed_fields.push("logo_style".to_owned());
        }
        self.mutate(id, user, doc! { "$set": fields }, event, |workspace| {
            workspace.can(user, WorkspacePermission::UpdateWorkspace)
        })
        .await
    }

    async fn update_test_delivery(
        &self,
        id: WorkspaceId,
        actor: UserId,
        targets: TestDeliveryTargets,
    ) -> Result<TestDeliveryTargets, WorkspaceError> {
        let mut event = Self::event(action::WORKSPACE_UPDATED, id);
        event.metadata.changed_fields = vec!["test_delivery_targets".into()];
        let targets = bson::serialize_to_bson(&targets).map_err(|_| WorkspaceError::Storage)?;
        let updated = self.mutate(
            id, actor,
            doc! { "$set": { "test_delivery_targets": targets, "updated_at": DateTime::now() } },
            event,
            |workspace| workspace.can_manage_test_delivery(actor),
        ).await?;
        Ok(updated.test_delivery_targets)
    }

    async fn delete(&self, id: WorkspaceId, user: UserId) -> Result<(), WorkspaceError> {
        self.mutate(
            id,
            user,
            doc! { "$set": { "deleted": true, "updated_at": DateTime::now() } },
            Self::event(action::WORKSPACE_DELETED, id),
            |workspace| workspace.owner_id == user,
        )
        .await?;
        Ok(())
    }
}

fn write_error(error: mongodb::error::Error) -> WorkspaceError {
    if error.contains_label("TransientTransactionError") {
        return WorkspaceError::Conflict;
    }
    use mongodb::error::{ErrorKind, WriteFailure};
    match error.kind.as_ref() {
        ErrorKind::Command(error) if error.code == 11000 => WorkspaceError::CodeCollision,
        ErrorKind::Write(WriteFailure::WriteError(error)) if error.code == 11000 => {
            WorkspaceError::CodeCollision
        }
        _ => WorkspaceError::Storage,
    }
}

impl From<crate::platform::workspace_transaction::TransactionError> for WorkspaceError {
    fn from(error: crate::platform::workspace_transaction::TransactionError) -> Self {
        use crate::platform::workspace_transaction::TransactionError;
        match error {
            TransactionError::Conflict => Self::Conflict,
            TransactionError::Forbidden => Self::Forbidden,
            TransactionError::NotFound => Self::NotFound,
            TransactionError::TransactionsRequired => Self::TransactionsRequired,
            TransactionError::Storage => Self::Storage,
        }
    }
}
