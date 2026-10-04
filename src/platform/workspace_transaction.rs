use crate::modules::workspace::domain::{Workspace, WorkspacePermission as Permission};
use crate::modules::workspace::infrastructure::bson_models::WorkspaceDocument;
use crate::shared::types::id::{UserId, WorkspaceId};
use mongodb::{
    ClientSession, Database,
    bson::{Document, doc},
    options::{Acknowledgment, ReadConcern, WriteConcern},
};

pub(crate) enum TransactionError {
    Storage,
    Conflict,
    Forbidden,
    NotFound,
    TransactionsRequired,
}

fn storage(error: mongodb::error::Error) -> TransactionError {
    if error.contains_label("TransientTransactionError") {
        TransactionError::Conflict
    } else {
        TransactionError::Storage
    }
}

pub(crate) struct WorkspaceTransaction {
    database: Database,
}

impl WorkspaceTransaction {
    pub fn new(database: Database) -> Self {
        Self { database }
    }
    pub async fn begin(&self) -> Result<ClientSession, TransactionError> {
        let topology = self
            .database
            .run_command(doc! {"hello": 1})
            .await
            .map_err(storage)?;
        if topology.get_str("setName").is_err() && topology.get_str("msg").ok() != Some("isdbgrid")
        {
            return Err(TransactionError::TransactionsRequired);
        }
        let mut session = self
            .database
            .client()
            .start_session()
            .await
            .map_err(storage)?;
        session
            .start_transaction()
            .read_concern(ReadConcern::snapshot())
            .write_concern(
                WriteConcern::builder()
                    .w(Acknowledgment::Majority)
                    .journal(true)
                    .build(),
            )
            .await
            .map_err(storage)?;
        Ok(session)
    }

    pub async fn commit(session: &mut ClientSession) -> Result<(), TransactionError> {
        for _ in 0..3 {
            match session.commit_transaction().await {
                Ok(()) => return Ok(()),
                Err(error) if error.contains_label("UnknownTransactionCommitResult") => continue,
                Err(error) => return Err(storage(error)),
            }
        }
        Err(TransactionError::Storage)
    }

    pub async fn workspace(
        &self,
        id: WorkspaceId,
        actor: UserId,
        permission: Permission,
        session: &mut ClientSession,
    ) -> Result<Workspace, TransactionError> {
        let workspace = self
            .database
            .collection::<WorkspaceDocument>("workspaces")
            .find_one(doc! {"id": id.to_string(), "deleted": false, "members": actor.to_string()})
            .session(&mut *session)
            .await
            .map(|record| record.map(WorkspaceDocument::into_domain))
            .map_err(storage)?
            .ok_or(TransactionError::NotFound)?;
        if !workspace.can(actor, Permission::ReadWorkflows) || !workspace.can(actor, permission) {
            return Err(TransactionError::Forbidden);
        }
        self.database
            .collection::<Document>("workspaces")
            .update_one(
                doc! {"id": id.to_string(), "deleted": false},
                doc! {"$inc": {"execution_write_version": 1_i64}},
            )
            .session(&mut *session)
            .await
            .map_err(storage)?;
        Ok(workspace)
    }
}
