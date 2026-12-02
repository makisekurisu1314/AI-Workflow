use crate::{
    app::config::ai::AiConfig,
    modules::{
        ai::{application::AiStore, domain::*},
        audit::{
            domain::{ActorKind, AuditActor},
            infrastructure::audit_outbox,
        },
        credential::{
            domain::{Credential, CredentialKind},
            infrastructure::bson_models::CredentialDocument,
        },
        workspace::{domain::WorkspacePermission, infrastructure::bson_models::WorkspaceDocument},
    },
    platform::workspace_transaction::WorkspaceTransaction,
    shared::types::id::{AiConnectionId, CredentialId, UserId, WorkspaceId},
};
use mongodb::{
    ClientSession, Database, IndexModel,
    bson::{self, Document, doc},
    options::IndexOptions,
};

pub struct MongoAiStore {
    database: Database,
}

impl MongoAiStore {
    pub fn new(database: Database) -> Self {
        Self { database }
    }

    pub async fn ensure_indexes(&self) -> mongodb::error::Result<()> {
        for collection in ["ai_connections", "ai_usage"] {
            self.database
                .collection::<Document>(collection)
                .create_index(
                    IndexModel::builder()
                        .keys(doc! {"id":1})
                        .options(IndexOptions::builder().unique(true).build())
                        .build(),
                )
                .await?;
            self.database
                .collection::<Document>(collection)
                .create_index(
                    IndexModel::builder()
                        .keys(doc! {"workspace_id":1,"id":1})
                        .build(),
                )
                .await?;
        }
        for keys in [
            doc! {"workspace_id":1,"created_at":1},
            doc! {"workspace_id":1,"status":1,"expires_at":1},
        ] {
            self.database
                .collection::<Document>("ai_usage")
                .create_index(IndexModel::builder().keys(keys).build())
                .await?;
        }
        self.database
            .collection::<Document>("ai_connections")
            .create_index(
                IndexModel::builder()
                    .keys(doc! {"workspace_id":1,"credential_id":1,"enabled":1})
                    .build(),
            )
            .await?;
        self.database
            .collection::<Document>("ai_feedback")
            .create_index(
                IndexModel::builder()
                    .keys(doc! {"workspace_id":1,"usage_id":1,"actor_id":1})
                    .options(IndexOptions::builder().unique(true).build())
                    .build(),
            )
            .await?;
        self.database
            .collection::<Document>("ai_feedback")
            .create_index(
                IndexModel::builder()
                    .keys(doc! {"workspace_id":1,"created_at":-1})
                    .build(),
            )
            .await?;
        Ok(())
    }

    async fn begin(&self) -> Result<ClientSession, &'static str> {
        WorkspaceTransaction::new(self.database.clone())
            .begin()
            .await
            .map_err(|_| "AI_TRANSACTION_UNAVAILABLE")
    }
    async fn commit(session: &mut ClientSession) -> Result<(), &'static str> {
        WorkspaceTransaction::commit(session)
            .await
            .map_err(|_| "AI_CONFLICT")
    }

    async fn authorize(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        manage: bool,
        write: bool,
        session: &mut ClientSession,
    ) -> Result<Document, &'static str> {
        self.workspace_scope(workspace, actor, write, session, |scope| {
            scope.can(actor, WorkspacePermission::ManageCredentials)
                || (!manage && scope.can(actor, WorkspacePermission::UseCredentials))
        })
        .await
    }

    async fn workspace_scope(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        write: bool,
        session: &mut ClientSession,
        allowed: impl FnOnce(&crate::modules::workspace::domain::Workspace) -> bool,
    ) -> Result<Document, &'static str> {
        let filter = doc! {"id":workspace.to_string(),"deleted":false,"members":actor.to_string()};
        let record = self
            .database
            .collection::<Document>("workspaces")
            .find_one(filter.clone())
            .session(&mut *session)
            .await
            .map_err(|_| "AI_STORAGE_UNAVAILABLE")?
            .ok_or("AI_NOT_FOUND")?;
        let scope: WorkspaceDocument = bson::deserialize_from_document(record.clone())
            .map_err(|_| "AI_STORAGE_UNAVAILABLE")?;
        let scope = scope.into_domain();
        if !allowed(&scope) {
            return Err("AI_FORBIDDEN");
        }
        if write {
            self.database
                .collection::<Document>("workspaces")
                .update_one(filter, doc! {"$inc":{"credential_write_version":1_i64}})
                .session(session)
                .await
                .map_err(|_| "AI_CONFLICT")?;
        }
        Ok(record)
    }

    async fn credential(
        &self,
        workspace: WorkspaceId,
        id: CredentialId,
        session: &mut ClientSession,
    ) -> Result<Credential, &'static str> {
        let value = self
            .database
            .collection::<CredentialDocument>("credentials")
            .find_one(
                doc! {"workspace_id":workspace.to_string(),"id":id.to_string(),"deleted":false},
            )
            .session(session)
            .await
            .map_err(|_| "AI_STORAGE_UNAVAILABLE")?
            .ok_or("AI_CREDENTIAL_UNAVAILABLE")?
            .into_domain();
        if value.oauth.is_some()
            || value.kind != CredentialKind::BearerToken
            || value.encrypted_secret.is_none()
        {
            return Err("AI_CREDENTIAL_UNAVAILABLE");
        }
        Ok(value)
    }

    fn event(
        action: &str,
        workspace: WorkspaceId,
        actor: UserId,
        resource: &str,
        id: &str,
    ) -> crate::modules::audit::domain::AuditEvent {
        let mut event = audit_outbox::event(action, resource, id);
        event.workspace_id = Some(workspace.to_string());
        event.actor = AuditActor {
            kind: ActorKind::User,
            id: Some(actor.to_string()),
        };
        event
    }

    fn read_defaults(record: &Document) -> Result<AiDefaults, &'static str> {
        Ok(AiDefaults {
            connection_id: record
                .get_str("ai_default_connection_id")
                .ok()
                .map(str::parse)
                .transpose()
                .map_err(|_| "AI_STORAGE_UNAVAILABLE")?,
            platform_enabled: record.get_bool("ai_platform_enabled").unwrap_or(true),
            revision: record.get_i64("ai_settings_revision").unwrap_or(0),
        })
    }
    async fn reserve_attempt(
        &self,
        config: &AiConfig,
        context: &AiContext,
        request: &AiRequest,
    ) -> Result<ResolvedCall, &'static str> {
        let mut session = self.begin().await?;
        let workspace = self
            .workspace_scope(
                context.workspace,
                context.actor,
                true,
                &mut session,
                |scope| {
                    let can_use = scope.can(context.actor, WorkspacePermission::UseCredentials);
                    match context.source {
                        AiSource::Validation { .. } => {
                            can_use
                                && scope.can(context.actor, WorkspacePermission::ManageCredentials)
                        }
                        AiSource::Execution { .. } => {
                            can_use
                                || (scope.can(context.actor, WorkspacePermission::ReadWorkflows)
                                    && scope
                                        .can(context.actor, WorkspacePermission::UpdateWorkflows))
                        }
                        _ => can_use,
                    }
                },
            )
            .await?;
        let scope = bson::deserialize_from_document::<WorkspaceDocument>(workspace.clone())
            .map_err(|_| "AI_STORAGE_UNAVAILABLE")?
            .into_domain();
        let delegated = !scope.can(context.actor, WorkspacePermission::UseCredentials);
        let (id, execution_id, node_id, purpose) = match &context.source {
            AiSource::WorkflowEdit {
                workflow,
                revision,
                request_key,
            } => {
                if !scope.can(context.actor, WorkspacePermission::UpdateWorkflows)
                    || !scope.can(context.actor, WorkspacePermission::ReadWorkflows)
                {
                    return Err("AI_FORBIDDEN");
                }
                let filter = doc! {"id":workflow.to_string(),"workspace_id":context.workspace.to_string(),"revision":*revision,"status":"draft","deleted":false};
                if self
                    .database
                    .collection::<Document>("workflows")
                    .update_one(filter, doc! {"$inc":{"ai_write_version":1_i64}})
                    .session(&mut session)
                    .await
                    .map_err(|_| "AI_CONFLICT")?
                    .matched_count
                    != 1
                {
                    return Err("AI_CONFLICT");
                }
                (
                    format!("workflow_edit:{workflow}:{request_key}"),
                    None,
                    None,
                    "workflow_edit",
                )
            }
            AiSource::WorkflowDraft { request_key } => {
                if !scope.can(context.actor, WorkspacePermission::CreateWorkflows)
                    || !scope.can(context.actor, WorkspacePermission::ReadWorkflows)
                {
                    return Err("AI_FORBIDDEN");
                }
                (
                    format!("workflow_draft:{}:{request_key}", context.workspace),
                    None,
                    None,
                    "workflow_draft",
                )
            }
            AiSource::WorkflowAnalysis {
                workflow,
                request_key,
            } => {
                if !scope.can(context.actor, WorkspacePermission::ReadWorkflows) {
                    return Err("AI_FORBIDDEN");
                }
                let exists = self
                    .database
                    .collection::<Document>("workflows")
                    .find_one(doc! {
                        "id":workflow.to_string(),
                        "workspace_id":context.workspace.to_string(),
                        "deleted":false
                    })
                    .session(&mut session)
                    .await
                    .map_err(|_| "AI_STORAGE_UNAVAILABLE")?
                    .is_some();
                if !exists {
                    return Err("AI_NOT_FOUND");
                }
                (
                    format!("workflow_analysis:{workflow}:{request_key}"),
                    None,
                    None,
                    "workflow_analysis",
                )
            }
            AiSource::Execution {
                execution,
                node,
                revision,
            } => {
                let mut active = doc! {
                    "id": execution.to_string(),
                    "workspace_id": context.workspace.to_string(),
                    "started_by": context.actor.to_string(),
                    "revision": *revision,
                    "status": "running",
                    "nodes": { "$elemMatch": {
                        "node_id": node.to_string(),
                        "status": "running",
                        "lease_until": { "$gt": bson::DateTime::now() },
                    }},
                };
                if delegated {
                    active.insert("mode", "draft");
                    let connection = request
                        .connection
                        .filter(|_| !request.use_platform_default)
                        .ok_or("AI_FORBIDDEN")?;
                    let mut approved_node = doc! { "id": node.to_string(), "setting.connection": connection.to_string() };
                    if let Some(model) = &request.model {
                        approved_node.insert("setting.model", model);
                    } else {
                        approved_node.insert(
                            "setting.model",
                            doc! { "$in": [bson::Bson::Null, bson::Bson::String(String::new())] },
                        );
                    }
                    let approved = self
                        .database
                        .collection::<Document>("execution_snapshots")
                        .find_one(doc! {
                            "execution_id": execution.to_string(),
                            "workspace_id": context.workspace.to_string(),
                            "delegated_draft_ai": true,
                            "nodes": { "$elemMatch": approved_node },
                        })
                        .projection(doc! { "_id": 1 })
                        .session(&mut session)
                        .await
                        .map_err(|_| "AI_STORAGE_UNAVAILABLE")?
                        .is_some();
                    if !approved {
                        return Err("AI_FORBIDDEN");
                    }
                }
                if self
                    .database
                    .collection::<Document>("executions")
                    .update_one(active, doc! {"$inc":{"ai_write_version":1_i64}})
                    .session(&mut session)
                    .await
                    .map_err(|_| "AI_CONFLICT")?
                    .matched_count
                    != 1
                {
                    return Err("AI_EXECUTION_UNAVAILABLE");
                }
                (
                    format!("{execution}:{node}"),
                    Some(execution.to_string()),
                    Some(node.to_string()),
                    "execution",
                )
            }
            AiSource::Validation { request_key } => (
                format!("validation:{}:{request_key}", context.workspace),
                None,
                None,
                "validation",
            ),
        };
        let defaults = Self::read_defaults(&workspace)?;
        let connection_id = if request.use_platform_default {
            None
        } else {
            request.connection.or(defaults.connection_id)
        };
        let (provider_id, model, credential_id, platform, connection_revision) = if let Some(id) =
            connection_id
        {
            let connection=self.database.collection::<AiConnection>("ai_connections").find_one(doc! {"id":id.to_string(),"workspace_id":context.workspace.to_string(),"enabled":true}).session(&mut session).await.map_err(|_| "AI_STORAGE_UNAVAILABLE")?.ok_or("AI_CONNECTION_UNAVAILABLE")?;
            (
                connection.provider,
                request.model.clone().unwrap_or(connection.model),
                connection.credential_id,
                false,
                Some(connection.revision),
            )
        } else {
            if !defaults.platform_enabled {
                return Err("AI_PLATFORM_DISABLED");
            }
            let model = config
                .default_model
                .clone()
                .ok_or("AI_PLATFORM_UNAVAILABLE")?;
            if request.model.as_ref().is_some_and(|value| value != &model) {
                return Err("AI_INVALID_INPUT");
            }
            (
                config
                    .default_provider
                    .clone()
                    .ok_or("AI_PLATFORM_UNAVAILABLE")?,
                model,
                None,
                true,
                None,
            )
        };
        let provider = config
            .providers
            .iter()
            .find(|value| value.id == provider_id)
            .ok_or("AI_PROVIDER_UNAVAILABLE")?;
        if !provider.models.contains(&model) {
            return Err("AI_MODEL_UNAVAILABLE");
        }
        if request.schema.is_some()
            && !provider
                .model_capabilities
                .get(&model)
                .is_some_and(|capability| capability.structured_output)
        {
            return Err("AI_CAPABILITY_UNSUPPORTED");
        }
        let credential = if let Some(id) = credential_id {
            Some(self.credential(context.workspace, id, &mut session).await?)
        } else {
            None
        };
        if provider.requires_auth && !platform && credential.is_none() {
            return Err("AI_CREDENTIAL_UNAVAILABLE");
        }
        let usage = self.database.collection::<Document>("ai_usage");

        if usage
            .find_one(doc! {"id":&id})
            .session(&mut session)
            .await
            .map_err(|_| "AI_STORAGE_UNAVAILABLE")?
            .is_some()
        {
            return Err("AI_ALREADY_REQUESTED");
        }
        let now = chrono::Utc::now();
        let start = now.date_naive().and_hms_opt(0, 0, 0).unwrap().and_utc();
        let mut cursor=usage.aggregate(vec![doc! {"$match":{"workspace_id":context.workspace.to_string(),"created_at":{"$gte":bson::DateTime::from_chrono(start)}}},doc! {"$group":{"_id":null,"requests":{"$sum":1_i64},"tokens":{"$sum":"$reserved_output_tokens"}}}]).session(&mut session).await.map_err(|_| "AI_STORAGE_UNAVAILABLE")?;
        if let Some(row) = cursor
            .next(&mut session)
            .await
            .transpose()
            .map_err(|_| "AI_STORAGE_UNAVAILABLE")?
        {
            if row.get_i64("requests").unwrap_or(0) >= config.daily_requests as i64
                || row.get_i64("tokens").unwrap_or(0) + i64::from(request.max_output_tokens)
                    > config.daily_output_tokens as i64
            {
                return Err("AI_DAILY_LIMIT");
            }
        } else if u64::from(request.max_output_tokens) > config.daily_output_tokens {
            return Err("AI_DAILY_LIMIT");
        }
        if usage.count_documents(doc! {"workspace_id":context.workspace.to_string(),"status":"reserved","expires_at":{"$gt":bson::DateTime::from_chrono(now)}}).session(&mut session).await.map_err(|_| "AI_STORAGE_UNAVAILABLE")? >= config.max_concurrent { return Err("AI_CONCURRENCY_LIMIT"); }
        let event = Self::event(
            "ai.request_reserved",
            context.workspace,
            context.actor,
            "ai_request",
            &id,
        );
        usage.insert_one(doc! {"id":&id,"workspace_id":context.workspace.to_string(),"actor_id":context.actor.to_string(),"execution_id":execution_id,"node_id":node_id,"purpose":purpose,"structured_output":request.schema.is_some(),"connection_id":connection_id.map(|id| id.to_string()),"connection_revision":connection_revision,"provider":&provider_id,"model":&model,"platform":platform,"reserved_output_tokens":i64::from(request.max_output_tokens),"status":"reserved","created_at":bson::DateTime::from_chrono(now),"expires_at":bson::DateTime::from_chrono(now+chrono::Duration::seconds(150)),"_audit_outbox":[audit_outbox::entry(&event).map_err(|_| "AI_STORAGE_UNAVAILABLE")?]}).session(&mut session).await.map_err(|_| "AI_CONFLICT")?;
        Self::commit(&mut session).await?;
        Ok(ResolvedCall {
            usage_id: id,
            provider: provider_id,
            model,
            platform,
            credential,
        })
    }
}

#[async_trait::async_trait]
impl AiStore for MongoAiStore {
    async fn connections(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
    ) -> Result<Vec<AiConnection>, &'static str> {
        let mut session = self.begin().await?;
        self.authorize(workspace, actor, false, false, &mut session)
            .await?;
        let mut cursor = self
            .database
            .collection::<AiConnection>("ai_connections")
            .find(doc! {"workspace_id":workspace.to_string()})
            .sort(doc! {"id":1})
            .limit(100)
            .session(&mut session)
            .await
            .map_err(|_| "AI_STORAGE_UNAVAILABLE")?;
        let mut result = Vec::new();
        while let Some(value) = cursor
            .next(&mut session)
            .await
            .transpose()
            .map_err(|_| "AI_STORAGE_UNAVAILABLE")?
        {
            result.push(value);
        }
        Self::commit(&mut session).await?;
        Ok(result)
    }

    async fn save_connection(
        &self,
        config: &AiConfig,
        workspace: WorkspaceId,
        actor: UserId,
        id: Option<AiConnectionId>,
        input: ConnectionInput,
    ) -> Result<AiConnection, &'static str> {
        if input.name.trim().is_empty()
            || input.name.trim().chars().count() > 100
            || (id.is_some() != input.revision.is_some())
            || input
                .revision
                .is_some_and(|value| value < 1 || value == i64::MAX)
        {
            return Err("AI_INVALID_INPUT");
        }
        let provider = config
            .providers
            .iter()
            .find(|item| item.id == input.provider)
            .ok_or("AI_PROVIDER_UNAVAILABLE")?;
        if !provider.models.contains(&input.model)
            || (provider.requires_auth && input.credential_id.is_none())
        {
            return Err("AI_INVALID_INPUT");
        }
        let mut session = self.begin().await?;
        self.authorize(workspace, actor, true, true, &mut session)
            .await?;
        if let Some(credential) = input.credential_id {
            self.credential(workspace, credential, &mut session).await?;
        }
        let collection = self.database.collection::<Document>("ai_connections");
        let creating = id.is_none();
        if creating
            && collection
                .count_documents(doc! {"workspace_id":workspace.to_string()})
                .session(&mut session)
                .await
                .map_err(|_| "AI_STORAGE_UNAVAILABLE")?
                >= 100
        {
            return Err("AI_CONNECTION_LIMIT");
        }
        let id = id.unwrap_or_else(AiConnectionId::new);
        let connection = AiConnection {
            id,
            workspace_id: workspace,
            name: input.name.trim().into(),
            provider: input.provider,
            model: input.model,
            credential_id: input.credential_id,
            enabled: input.enabled,
            revision: input.revision.unwrap_or(0) + 1,
        };
        let mut document =
            bson::serialize_to_document(&connection).map_err(|_| "AI_STORAGE_UNAVAILABLE")?;
        document.insert("updated_at", bson::DateTime::now());
        let event = Self::event(
            "ai.connection_saved",
            workspace,
            actor,
            "ai_connection",
            &id.to_string(),
        );
        if creating {
            document.insert("created_at", bson::DateTime::now());
            document.insert(
                "_audit_outbox",
                vec![audit_outbox::entry(&event).map_err(|_| "AI_STORAGE_UNAVAILABLE")?],
            );
            collection
                .insert_one(document)
                .session(&mut session)
                .await
                .map_err(|_| "AI_CONFLICT")?;
        } else {
            let update = audit_outbox::append(doc! {"$set":document}, &event, false)
                .map_err(|_| "AI_STORAGE_UNAVAILABLE")?;
            if collection.update_one(audit_outbox::bounded(doc! {"id":id.to_string(),"workspace_id":workspace.to_string(),"revision":input.revision}),update).session(&mut session).await.map_err(|_| "AI_CONFLICT")?.matched_count != 1 { return Err("AI_CONFLICT"); }
        }
        Self::commit(&mut session).await?;
        Ok(connection)
    }

    async fn defaults(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        change: Option<AiDefaults>,
    ) -> Result<AiDefaults, &'static str> {
        let mut session = self.begin().await?;
        let record = self
            .authorize(
                workspace,
                actor,
                change.is_some(),
                change.is_some(),
                &mut session,
            )
            .await?;
        let mut defaults = Self::read_defaults(&record)?;
        if let Some(mut value) = change {
            if value.revision != defaults.revision || value.revision == i64::MAX {
                return Err("AI_CONFLICT");
            }
            if let Some(id) = value.connection_id {
                if self.database.collection::<Document>("ai_connections").find_one(doc! {"id":id.to_string(),"workspace_id":workspace.to_string(),"enabled":true}).session(&mut session).await.map_err(|_| "AI_STORAGE_UNAVAILABLE")?.is_none() { return Err("AI_NOT_FOUND"); }
            }
            value.revision += 1;
            let event = Self::event(
                "ai.defaults_updated",
                workspace,
                actor,
                "workspace",
                &workspace.to_string(),
            );
            let update=audit_outbox::append(doc! {"$set":{"ai_default_connection_id":value.connection_id.map(|id| id.to_string()),"ai_platform_enabled":value.platform_enabled,"ai_settings_revision":value.revision}},&event,false).map_err(|_| "AI_STORAGE_UNAVAILABLE")?;
            if self
                .database
                .collection::<Document>("workspaces")
                .update_one(
                    audit_outbox::bounded(doc! {"id":workspace.to_string()}),
                    update,
                )
                .session(&mut session)
                .await
                .map_err(|_| "AI_CONFLICT")?
                .matched_count
                != 1
            {
                return Err("AI_CONFLICT");
            }
            defaults = value;
        }
        Self::commit(&mut session).await?;
        Ok(defaults)
    }

    async fn reserve(
        &self,
        config: &AiConfig,
        context: &AiContext,
        request: &AiRequest,
    ) -> Result<ResolvedCall, &'static str> {
        for attempt in 0..4 {
            match self.reserve_attempt(config, context, request).await {
                Err("AI_CONFLICT") if attempt < 3 => {
                    tokio::time::sleep(std::time::Duration::from_millis(25 * (attempt + 1))).await
                }
                result => return result,
            }
        }
        Err("AI_CONFLICT")
    }

    async fn complete(
        &self,
        id: &str,
        response: Result<&AiResponse, &'static str>,
    ) -> Result<(), &'static str> {
        let (status, usage, model, error) = match response {
            Ok(value) => (
                "succeeded",
                Some(&value.usage),
                Some(value.model.as_str()),
                None,
            ),
            Err(code) => ("failed", None, None, Some(code)),
        };
        let collection = self.database.collection::<Document>("ai_usage");
        let record = collection
            .find_one(doc! {"id":id})
            .await
            .map_err(|_| "AI_STORAGE_UNAVAILABLE")?
            .ok_or("AI_STORAGE_UNAVAILABLE")?;
        let mut event = Self::event(
            "ai.request_completed",
            record
                .get_str("workspace_id")
                .map_err(|_| "AI_STORAGE_UNAVAILABLE")?
                .parse()
                .map_err(|_| "AI_STORAGE_UNAVAILABLE")?,
            record
                .get_str("actor_id")
                .map_err(|_| "AI_STORAGE_UNAVAILABLE")?
                .parse()
                .map_err(|_| "AI_STORAGE_UNAVAILABLE")?,
            "ai_request",
            id,
        );
        if error.is_some() {
            event.outcome = crate::modules::audit::domain::AuditOutcome::Failure;
        }
        let update=audit_outbox::append(doc! {"$set":{"status":status,"usage":bson::serialize_to_bson(&usage).map_err(|_| "AI_STORAGE_UNAVAILABLE")?,"reported_model":model,"error_code":error,"finished_at":bson::DateTime::now()}},&event,false).map_err(|_| "AI_STORAGE_UNAVAILABLE")?;
        if collection
            .update_one(
                audit_outbox::bounded(doc! {"id":id,"status":"reserved"}),
                update,
            )
            .await
            .map_err(|_| "AI_STORAGE_UNAVAILABLE")?
            .matched_count
            != 1
        {
            return Err("AI_STORAGE_UNAVAILABLE");
        }
        Ok(())
    }

    async fn usage(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        before: Option<String>,
        limit: u32,
    ) -> Result<serde_json::Value, &'static str> {
        if !(1..=100).contains(&limit) || before.as_ref().is_some_and(|value| value.len() > 100) {
            return Err("AI_INVALID_INPUT");
        }
        let mut session = self.begin().await?;
        self.authorize(workspace, actor, true, false, &mut session)
            .await?;
        let mut filter = doc! {"workspace_id":workspace.to_string()};
        if let Some(before) = before {
            filter.insert("id", doc! {"$lt":before});
        }
        let mut cursor = self
            .database
            .collection::<Document>("ai_usage")
            .find(filter)
            .projection(doc! {"_id":0,"_audit_outbox":0})
            .sort(doc! {"id":-1})
            .limit(i64::from(limit))
            .session(&mut session)
            .await
            .map_err(|_| "AI_STORAGE_UNAVAILABLE")?;
        let mut items = Vec::new();
        while let Some(mut row) = cursor
            .next(&mut session)
            .await
            .transpose()
            .map_err(|_| "AI_STORAGE_UNAVAILABLE")?
        {
            if row.get_str("status").is_ok_and(|value| value == "reserved")
                && row
                    .get_datetime("expires_at")
                    .is_ok_and(|time| time < &bson::DateTime::now())
            {
                row.insert("status", "unknown");
            }
            for key in ["created_at", "finished_at", "expires_at"] {
                if let Ok(value) = row.get_datetime(key) {
                    let value = value.to_chrono().to_rfc3339();
                    row.insert(key, value);
                }
            }
            items.push(serde_json::to_value(row).map_err(|_| "AI_STORAGE_UNAVAILABLE")?);
        }
        Self::commit(&mut session).await?;
        Ok(serde_json::json!(items))
    }

    async fn submit_feedback(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        input: AiFeedbackInput,
    ) -> Result<serde_json::Value, &'static str> {
        if input.usage_id.is_empty()
            || input.usage_id.len() > 160
            || !(1..=5).contains(&input.rating)
            || input.tags.len() > 5
            || input
                .tags
                .iter()
                .map(AiFeedbackTag::as_str)
                .collect::<std::collections::HashSet<_>>()
                .len()
                != input.tags.len()
        {
            return Err("AI_INVALID_INPUT");
        }
        let mut session = self.begin().await?;
        self.authorize(workspace, actor, false, false, &mut session)
            .await?;
        let usage = self.database.collection::<Document>("ai_usage");
        let request = usage
            .find_one(doc! {
                "id": &input.usage_id,
                "workspace_id": workspace.to_string(),
                "actor_id": actor.to_string(),
                "status": "succeeded",
                "purpose": {"$in": ["workflow_draft", "workflow_edit"]}
            })
            .session(&mut session)
            .await
            .map_err(|_| "AI_STORAGE_UNAVAILABLE")?
            .ok_or("AI_NOT_FOUND")?;
        let provider = request
            .get_str("provider")
            .map_err(|_| "AI_STORAGE_UNAVAILABLE")?;
        let model = request
            .get_str("model")
            .map_err(|_| "AI_STORAGE_UNAVAILABLE")?;
        let purpose = request
            .get_str("purpose")
            .map_err(|_| "AI_STORAGE_UNAVAILABLE")?;
        let now = bson::DateTime::now();
        let tags = input
            .tags
            .iter()
            .map(AiFeedbackTag::as_str)
            .collect::<Vec<_>>();
        let collection = self.database.collection::<Document>("ai_feedback");
        collection
            .replace_one(
                doc! {"workspace_id":workspace.to_string(),"usage_id":&input.usage_id,"actor_id":actor.to_string()},
                doc! {
                    "workspace_id": workspace.to_string(),
                    "usage_id": &input.usage_id,
                    "actor_id": actor.to_string(),
                    "provider": provider,
                    "model": model,
                    "purpose": purpose,
                    "rating": i64::from(input.rating),
                    "tags": &tags,
                    "created_at": now,
                    "updated_at": now
                },
            )
            .upsert(true)
            .session(&mut session)
            .await
            .map_err(|_| "AI_CONFLICT")?;
        Self::commit(&mut session).await?;
        Ok(serde_json::json!({"usage_id":input.usage_id,"rating":input.rating,"tags":tags}))
    }

    async fn feedback_summary(
        &self,
        workspace: WorkspaceId,
        actor: UserId,
        days: u32,
    ) -> Result<serde_json::Value, &'static str> {
        if !(1..=90).contains(&days) {
            return Err("AI_INVALID_INPUT");
        }
        let mut session = self.begin().await?;
        self.authorize(workspace, actor, true, false, &mut session)
            .await?;
        let since = chrono::Utc::now() - chrono::Duration::days(i64::from(days));
        let filter = doc! {
            "workspace_id": workspace.to_string(),
            "created_at": {"$gte": bson::DateTime::from_chrono(since)}
        };
        let feedback = self.database.collection::<Document>("ai_feedback");
        let mut pipeline = vec![doc! {"$match":filter.clone()}];
        let mut group = doc! {
            "_id": {"provider":"$provider","model":"$model","purpose":"$purpose"},
            "count": {"$sum":1_i64},
            "rating_sum": {"$sum":"$rating"}
        };
        for rating in 1..=5 {
            group.insert(
                format!("rating_{rating}"),
                doc! {"$sum": {"$cond": [{"$eq":["$rating",rating]},1_i64,0_i64]}},
            );
        }
        pipeline.push(doc! {"$group":group});
        pipeline.push(doc! {"$sort":{"_id.provider":1,"_id.model":1,"_id.purpose":1}});
        let mut cursor = feedback
            .aggregate(pipeline)
            .session(&mut session)
            .await
            .map_err(|_| "AI_STORAGE_UNAVAILABLE")?;
        let mut groups = Vec::new();
        while let Some(row) = cursor
            .next(&mut session)
            .await
            .transpose()
            .map_err(|_| "AI_STORAGE_UNAVAILABLE")?
        {
            let key = row
                .get_document("_id")
                .map_err(|_| "AI_STORAGE_UNAVAILABLE")?;
            let count = row.get_i64("count").unwrap_or(0);
            let rating_sum = row.get_i64("rating_sum").unwrap_or(0);
            let breakdown = (1..=5)
                .map(|rating| {
                    (
                        rating.to_string(),
                        serde_json::json!(row.get_i64(&format!("rating_{rating}")).unwrap_or(0)),
                    )
                })
                .collect::<serde_json::Map<_, _>>();
            groups.push(serde_json::json!({
                "provider": key.get_str("provider").unwrap_or_default(),
                "model": key.get_str("model").unwrap_or_default(),
                "purpose": key.get_str("purpose").unwrap_or_default(),
                "feedback_count": count,
                "average_rating": if count == 0 { 0.0 } else { rating_sum as f64 / count as f64 },
                "ratings": breakdown,
                "issue_counts": {}
            }));
        }
        let tags_pipeline = vec![
            doc! {"$match":filter},
            doc! {"$unwind":"$tags"},
            doc! {"$group":{"_id":{"provider":"$provider","model":"$model","purpose":"$purpose","tag":"$tags"},"count":{"$sum":1_i64}}},
        ];
        let mut tags_cursor = feedback
            .aggregate(tags_pipeline)
            .session(&mut session)
            .await
            .map_err(|_| "AI_STORAGE_UNAVAILABLE")?;
        while let Some(row) = tags_cursor
            .next(&mut session)
            .await
            .transpose()
            .map_err(|_| "AI_STORAGE_UNAVAILABLE")?
        {
            let key = row
                .get_document("_id")
                .map_err(|_| "AI_STORAGE_UNAVAILABLE")?;
            let provider = key.get_str("provider").unwrap_or_default();
            let model = key.get_str("model").unwrap_or_default();
            let purpose = key.get_str("purpose").unwrap_or_default();
            if let Some(group) = groups.iter_mut().find(|group| {
                group["provider"] == provider
                    && group["model"] == model
                    && group["purpose"] == purpose
            }) {
                group["issue_counts"][key.get_str("tag").unwrap_or_default()] =
                    serde_json::json!(row.get_i64("count").unwrap_or(0));
            }
        }
        Self::commit(&mut session).await?;
        Ok(serde_json::json!({"period_days":days,"groups":groups}))
    }
}
