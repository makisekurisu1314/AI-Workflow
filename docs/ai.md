# AI text generation

AI provides non-streaming, compatible Chat Completions text generation, strict structured extraction, model capability metadata and a connection validation endpoint. It does not provide agents, tool execution, conversations, RAG or native provider-specific APIs.

## Configuration

AI configuration belongs to `AppConfig.ai`. The platform default is unavailable until configured. Restart the API after changing environment configuration. Provider URLs are administrator-controlled; Workspace users select an allowed provider and model, rather than submitting arbitrary server URLs.

Example for an administrator-hosted local server:

```dotenv
AI_PROVIDERS_JSON='[{"id":"local","name":"Local AI","base_url":"http://127.0.0.1:11434/v1","models":["YOUR_INSTALLED_MODEL"],"requires_auth":false,"allow_private":true,"token_parameter":"max_tokens"}]'
AI_DEFAULT_PROVIDER=local
AI_DEFAULT_MODEL=YOUR_INSTALLED_MODEL
AI_DEFAULT_API_KEY=
AI_DAILY_REQUESTS_PER_WORKSPACE=100
AI_DAILY_OUTPUT_TOKENS_PER_WORKSPACE=100000
AI_MAX_OUTPUT_TOKENS=2048
AI_MAX_CONCURRENT_PER_WORKSPACE=2
```

`base_url` includes the API prefix, such as `/v1`. The adapter appends `/chat/completions`. Localhost refers to the backend machine/container, not the browser user's computer. Install and serve the model separately. Ollama and LM Studio support compatible endpoints, but each selected model still needs deployment-specific verification.

Cloud providers use an HTTPS base URL, `requires_auth:true`, `allow_private:false`, and an explicit model allowlist. Set the platform's key in `AI_DEFAULT_API_KEY`; users' keys belong in existing encrypted Workspace `bearer_token` credentials. OAuth credentials are not accepted here. Some compatible providers require `token_parameter:"max_completion_tokens"` instead of `max_tokens`. The adapter uses system/user messages and `stream:false`; `supports_candidate_count` controls whether it sends `n:1` and defaults to true. Models requiring different request formats need another adapter.

No configured providers (`AI_PROVIDERS_JSON=[]`) is valid. URLs and keys are not exposed by the provider listing. Redirects, environment proxies and private destinations are disabled unless the administrator explicitly enables private destinations for that provider. Public providers currently require IPv4 connectivity. Existing HTTP-node destination restrictions are unchanged.

## API

All endpoints require an authenticated, verified user. Workspace endpoints require current membership.

| Method | Endpoint | Permission |
|---|---|---|
| GET | `/api/ai/providers` | Authenticated user |
| GET | `/api/workspaces/{workspace_id}/ai/connections` | `credentials.use` or `credentials.manage` |
| POST | `/api/workspaces/{workspace_id}/ai/connections` | `credentials.manage` |
| PUT | `/api/workspaces/{workspace_id}/ai/connections/{connection_id}` | `credentials.manage` |
| GET | `/api/workspaces/{workspace_id}/ai/defaults` | `credentials.use` or `credentials.manage` |
| PUT | `/api/workspaces/{workspace_id}/ai/defaults` | `credentials.manage` |
| GET | `/api/workspaces/{workspace_id}/ai/usage` | `credentials.manage` |

Connection creation requires `name`, `provider`, `model`, `enabled`; `credential_id` is optional for providers without authentication. Updates replace these fields and require the current `revision`. Disable a connection with `enabled:false`; there is no deletion endpoint. Maximum 100 connections per Workspace, including disabled connections. An enabled connection prevents deletion of its credential. Providers and credentials must remain valid when saving a connection.

Defaults are `{connection_id:null, platform_enabled:true, revision:0}` initially. PUT requires all three fields and the current revision. A Workspace may disable platform-default use without disabling its own connections. Concurrent changes can return `409 AI_CONFLICT`; refresh state before retrying management operations.

Usage returns an array, descending by opaque `id`; request the next page with the final item's `id` as `before`. `limit` defaults to 50, range 1–100. Execution IDs combine execution and node IDs; validation IDs have a validation prefix. Ordering is not completion-time ordering. Entries include provider/model, selected connection revision, actor, execution/node, reserved output tokens, timestamps, outcome and reported usage. Missing provider usage is `null`, not zero. Expired unfinished reservations appear as `unknown`.

## Node

The JSON-installed system node is `ai_generate_text`, version 1, displayed as **Generate text**. Settings:

```json
{
  "connection": "",
  "model": "",
  "instruction": "Summarize the supplied text in three sentences.",
  "input": "Text to summarize",
  "max_output_tokens": 512
}
```

Selection is node connection → Workspace default → platform default. Empty `model` uses the selected connection's model. A connection permits model overrides within its provider allowlist; the platform default only permits its configured default model. An unavailable selected connection fails; it never falls back to a different provider.

Instructions and input support existing data bindings. Connection/model settings cannot use dynamic bindings. Outputs are `text`, `model` and `usage` (`input_tokens`, `output_tokens`, `total_tokens`), followed by the `next` port. Custom registered nodes may use `execution:{"kind":"ai_text"}` with this same field/output contract and their own labels/default instructions, or `ai_structured` with the contract below. Existing draft and published execution APIs run the node; there is no arbitrary direct text-generation endpoint. The validation endpoint below sends only a fixed probe.

The execution actor needs `credentials.use`, even for the platform default. The store checks active execution ownership, node state, lease, membership and permission immediately before reservation. Published snapshots retain node settings, not secret values or a copy of Workspace connection settings. The connection is resolved when the node starts; its revision is retained in usage.

Input plus instructions are limited to 8192 UTF-8 bytes. Generated text is limited to 6000 UTF-8 bytes and the entire node output remains subject to the existing 8192-byte JSON limit. Provider bodies are limited to 64 KiB. Truncated responses, refusals and tool requests fail rather than continuing with partial text. A request has a 100-second HTTP deadline inside the existing node deadline. Local model cold starts can exceed it.

## Usage and failure behavior

Workspace transactions reserve a request and its maximum output-token allowance before contacting the provider. Daily limits reset at UTC midnight and apply across platform and user connections. Reservations are conservative: failures do not refund requests or output allowance. This is an allowance counter, not billing or an estimate of actual token charges. Input-token cost is not covered by the output allowance; use provider-side spend limits as well.

Concurrent reservations are serialized through the Workspace. One ledger ID per execution/node prevents repeating the same outbound request after an uncertain result. There are no automatic provider retries or provider fallbacks. Retrying a Workflow creates another execution and can make another billable request. Cancellation cannot undo a dispatched request. The in-flight reservation expires after 150 seconds; an interrupted worker's outcome remains unknown rather than being silently retried.

Mutations and call outcomes use the existing audit outbox. Failed calls record failure outcomes and fixed error codes without provider response bodies or secrets. Prompts and generated content are absent from the AI usage ledger and audit events, but normal Workflow execution snapshots/input/output still contain them and follow execution access and retention rules.

New collections: `ai_connections` and `ai_usage`. Workspace defaults are additional fields on existing Workspace documents. Usage has no TTL and is not covered by execution archival, preserving the duplicate-call guard. Long-term AI-ledger archival, monetary budgets and provider-specific adapters are follow-up work.

## PowerShell

Use an existing access token and Workspace ID. For authenticated providers, create a manual `bearer_token` credential using the existing credentials API first.

```powershell
$base = 'http://127.0.0.1:8080'
$headers = @{ Authorization = "Bearer $accessToken" }
$providers = Invoke-RestMethod "$base/api/ai/providers" -Headers $headers
$providers.data | ConvertTo-Json -Depth 10

$body = @{
    name = 'My local model'
    provider = 'local'
    model = 'YOUR_INSTALLED_MODEL'
    credential_id = $null
    enabled = $true
} | ConvertTo-Json
$connection = (Invoke-RestMethod "$base/api/workspaces/$workspaceId/ai/connections" -Method Post -Headers $headers -ContentType 'application/json' -Body $body).data

$defaults = (Invoke-RestMethod "$base/api/workspaces/$workspaceId/ai/defaults" -Headers $headers).data
$body = @{ connection_id = $connection.id; platform_enabled = $true; revision = $defaults.revision } | ConvertTo-Json
Invoke-RestMethod "$base/api/workspaces/$workspaceId/ai/defaults" -Method Put -Headers $headers -ContentType 'application/json' -Body $body

Invoke-RestMethod "$base/api/workspaces/$workspaceId/ai/connections" -Headers $headers
Invoke-RestMethod "$base/api/workspaces/$workspaceId/ai/usage?limit=50" -Headers $headers
```

Add `ai_generate_text` to a Workflow using the existing canvas APIs, provide the settings above, and execute a draft or published version. Provider listing and connection creation validate configuration and references; they do not send a paid test request or prove model availability.

## Model capability metadata

Provider definitions accept `model_capabilities`, keyed by an allowed model ID. Unspecified models default to `structured_output:false`. These are administrator declarations, not automatically discovered or verified capabilities. The public provider response supplies an explicit entry for every allowed model and global application capabilities (text generation/structured output supported; tool calling/streaming not implemented).

```json
{
  "id": "groq",
  "name": "Groq",
  "base_url": "https://api.groq.com/openai/v1",
  "models": ["openai/gpt-oss-20b"],
  "model_capabilities": {
    "openai/gpt-oss-20b": {"structured_output": true}
  },
  "requires_auth": true,
  "allow_private": false,
  "token_parameter": "max_completion_tokens"
}
```

Place the provider object inside the `AI_PROVIDERS_JSON` array. The current Groq model supports strict JSON Schema according to [Groq documentation](https://console.groq.com/docs/structured-outputs). A declaration does not imply that every model implements all provider features. The backend rejects an undeclared structured capability before reserving usage or sending a request; it never silently switches to prompt-only JSON.

Google Gemini can use the OpenAI-compatible endpoint with the Gemini API key stored as a Workspace `bearer_token` credential. The adapter omits `n` when `supports_candidate_count` is false because Gemini 3 and 4 do not support the candidate-count parameter. Google documents structured output through the compatibility API, but that compatibility surface is beta; verify each model's JSON Schema behavior before declaring the capability.

```json
{
  "id": "gemini",
  "name": "Google Gemini",
  "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
  "models": ["gemini-3.5-flash-lite", "gemini-3.8-flash"],
  "model_capabilities": {
    "gemini-3.5-flash-lite": {"structured_output": true},
    "gemini-3.8-flash": {"structured_output": true}
  },
  "requires_auth": true,
  "allow_private": false,
  "token_parameter": "max_tokens",
  "supports_candidate_count": false
}
```

Gemini API keys can be created in [Google AI Studio](https://ai.google.dev/gemini-api/docs/get-started). Current pricing lists a free tier for Gemini 3.5 Flash-Lite; availability and quotas depend on the Google project. Google currently states that free-tier content may be used to improve its products, while paid-tier content is not. Inform Workspace users before they send workflow data through their own keys.

## Extract information node

`ai_extract_data` v1, displayed as **Extract information**, uses `execution.kind:ai_structured`. It retains `connection`, `model`, `instruction`, `input`, and `max_output_tokens` from the text node and adds a required object setting `schema`. The output is `data` (object), `model` (string), and `usage` (object); the continuation port is `next`. Custom nodes can register the same contract with their own defaults and labels.

Example `schema` setting:

```json
{
  "type": "object",
  "properties": {
    "name": {"type": "string"},
    "amount": {"type": ["number", "null"]},
    "category": {"type": "string", "enum": ["invoice", "other"]}
  },
  "required": ["name", "amount", "category"],
  "additionalProperties": false
}
```

The initial `workflow_strict_v1` profile is a deliberately bounded subset of JSON Schema:

- Root type must be `object`.
- Types: object, array, string, number, integer, boolean and null. Nullable fields use a two-element type array containing the value type and `null`.
- Objects require `properties`, every property listed in `required`, and `additionalProperties:false`. Missing and extra fields are rejected.
- Arrays require one `items` schema. Scalar `enum` and `description` are supported.
- Maximum serialized schema size: 4096 bytes; root depth 0, maximum depth 6; at most 128 schema nodes, 32 properties per object and 32 enum values.
- Other keywords are rejected, including `$ref`, `$schema`, patterns, formats, numeric/string/array limits and composition keywords. They are not silently ignored. Date/currency semantics still need business validation.

Schema settings must be literal; they cannot be data-bound. Invalid supplied schemas are rejected during canvas validation and again before the provider request. The adapter sends `response_format.type:json_schema` with `strict:true`. The application parses the entire returned text as JSON and independently validates its shape. Markdown fences, wrong types, missing fields, additional fields, truncation and unsupported capabilities fail the node. There is no automatic repair or paid retry. Generated values can still be factually wrong even when their shape is valid.

Use the existing `node_output` binding with `field:"data"` and a JSON pointer such as `/name` to consume extracted fields. The existing 8192-byte node-output budget still applies; output contains the parsed object, not a duplicate raw-text field.

## Connection validation

`POST /api/workspaces/{workspace_id}/ai/validate` requires both `credentials.manage` and `credentials.use`. It checks a selected enabled connection or the usual Workspace/platform default. It sends a fixed short text probe, or a fixed `{ok:true}` structured probe when requested. It does not accept arbitrary prompts, endpoints or keys.

```powershell
$body = @{
    request_key = [guid]::NewGuid().ToString('N')
    connection_id = $null
    structured_output = $true
} | ConvertTo-Json
Invoke-RestMethod "$base/api/workspaces/$workspaceId/ai/validate" -Method Post -Headers $headers -ContentType 'application/json' -Body $body
```

Set `connection_id` to a saved connection ID to validate it explicitly. Set `structured_output:false` for a text-only check. A successful response contains `valid:true`, reported `model`, `structured_output`, `usage`, `duration_ms`, and `usage_id`. Errors use the standard error envelope, not `valid:false` inside a success response.

Each request reserves up to 1024 output tokens (capped by the configured maximum) and shares the Workspace daily request/token allowance and concurrency slot. The existing in-memory limiter also allows at most 10 validation attempts per actor per process in a 15-minute window. This is a real provider call and may incur provider charges. Failure does not refund allowance.

`request_key` is 16–48 ASCII letters, digits, hyphens or underscores. Reusing a key already reserved within the same Workspace returns `409 AI_ALREADY_REQUESTED` without another provider call; this is a duplicate-call guard rather than cached-response replay. Use the usage endpoint to inspect an uncertain outcome. A failure before reservation does not consume the key. Use a new key for an intentional new check.

Validation records use `purpose:"validation"`, null execution/node IDs and `structured_output`; ordinary calls use `purpose:"execution"`. No new collection is needed. Older entries may omit purpose/structured_output. Both success and failure use the audit outbox. A successful probe verifies the selected path at that moment, not all possible schemas, future availability or every Workflow input.

## Transaction contention

AI list/default/usage reads check permission in a snapshot without incrementing the Workspace write counter. Connection changes, default changes and usage reservations still fence Workspace permissions and credential mutations. Reservation transactions retry `AI_CONFLICT` at most four attempts with bounded backoff, before contacting the provider. This does not retry provider requests. If a reservation commit is uncertain but succeeded, the stable usage ID prevents another reservation and outbound call. Management APIs may still return optimistic-concurrency conflicts; refresh state before retrying.

The actual API/Worker/DB integration verification is documented in [AI integration validation](ai-integration-validation-2026-10-04.md).

## Natural-language workflow draft generation

`POST /api/workspaces/{workspace_id}/ai/workflow-drafts` generates an editable proposal without storing a workflow. Provide a prompt (maximum 4000 UTF-8 bytes). `node_types` is optional: when omitted or empty, the server ranks published executable definitions against prompt/catalog keyword matches and gives the model up to 16 relevant definitions. If there are no direct matches, it expands to the available executable catalog, subject to the context-size bound; if that catalog is too large, the API asks the user to choose node types manually. Explicitly providing 1–16 exact node type/version pairs restricts generation to those definitions. Requires `workflows.read`, `workflows.create`, and `credentials.use`; the selected/default model must support strict structured output. Uses existing workspace AI quotas, concurrency limits and usage/audit records (`purpose: workflow_draft`), plus 10 attempts per actor per process per 15-minute window. The same reserved request key cannot call the provider again. Transport failures are not retried. Semantic review and bounded repair are enabled by default for the workflow builder; each model call consumes the existing AI quota.

`semantic_review` defaults to true for draft and edit requests. It asks the selected model for an additional intent-alignment review, checking missing steps, unsuitable nodes, ordering, connections and unsupported requirements against the original request and proposal. The review is advisory and costs another model call. Set it to false to disable. `max_repairs` defaults to 1; if issues are found and a repair attempt remains, the generator makes a bounded correction and reviews the corrected result. Unresolved issues with affected node IDs are returned in `semantic_review.issues`. The existing deterministic graph and node-setting validation still runs after each generated proposal. A passed semantic review does not guarantee business correctness.

Generation feedback is available through `POST /api/workspaces/{workspace_id}/ai/feedback`. Submit the `usage_id` returned by a successful workflow draft or edit, a rating from 1 to 5, and up to five distinct fixed tags: `wrong_nodes`, `missing_steps`, `incorrect_connections`, `incorrect_settings`, `ignored_instruction`, or `other`. The caller must have `credentials.use` or `credentials.manage` and must own that successful generation. Repeating feedback for the same usage ID updates the caller's existing rating. The record stores only the usage ID, actor, provider/model/purpose, rating, tags, and timestamps; it never stores prompts or generated proposals. `GET /api/workspaces/{workspace_id}/ai/feedback/summary?days=30` returns average rating, rating counts, and issue-tag counts grouped by provider, model, and purpose for 1–90 days. This summary requires `credentials.manage`.

```powershell
$feedbackBody = @{
    usage_id = $preview.usage_id
    rating = 2
    tags = @('missing_steps', 'incorrect_connections')
} | ConvertTo-Json -Compress
Invoke-RestMethod "$base/api/workspaces/$workspaceId/ai/feedback" -Method Post -Headers $headers -ContentType 'application/json' -Body $feedbackBody
Invoke-RestMethod "$base/api/workspaces/$workspaceId/ai/feedback/summary?days=30" -Headers $headers
```

The prompt and selected definitions' display metadata, setting schemas and ports are sent to the configured AI provider. Automatic catalog selection uses local keyword matching; when no definition matches, the full available catalog is used if it fits the bounded context. The model chooses the final nodes from the supplied definitions. It does not send stored workflows or execution histories to the provider, and it is not a semantic search index. Credential secrets are never loaded into this request. Do not put secrets in your prompt or registered field defaults/descriptions. Total provider instruction/input is limited to 32768 bytes. The configured output-token limit and 32768-byte text/decoded output bounds still apply. Raw prompts and proposals are not added to the usage ledger.

Draft generation supports 1–20 nodes, at most 50 edges, acyclic graphs, static settings and automatic data bindings. The proposal can be refined repeatedly with `POST /api/workspaces/{workspace_id}/ai/workflow-drafts/refine`; every refinement is validated and returned without saving the workflow. The frontend displays the graph preview before confirmation. The catalog context includes declared data outputs. Generated bindings support workflow input, upstream node outputs, JSON Pointer selection and scalar string templates. Temporary model node keys are remapped to real node IDs, including template references. The backend rejects unknown references/outputs, static-setting conflicts, incompatible types, prohibited targets and sources without an upstream path, both during generation and confirmation. Existing canvas APIs remain available for editing. Unknown required values should be omitted, and generated credential/AI connection references are stripped. Backend validation rejects unknown types, invalid versions/ports/settings, duplicate nodes/edges and cycles. Full-validation issues such as missing required fields are returned in `issues`; unfinished drafts may still be saved. `valid` and `validation_scope: graph_and_node_settings` describe configuration checks only, not business correctness, publication authorization or external availability. Always review model-generated content and destinations.

`POST /api/workspaces/{workspace_id}/ai/workflow-drafts/confirm` accepts the editable `proposal` object. It checks current workspace permissions and node definitions again, then creates the entire canvas and its audit event in one transaction. Requires `workflows.create` and `workflows.read`, plus `credentials.use` for credential references. Keep `draft_id` unchanged across retries: duplicate confirmation returns 409, never another workflow or an overwrite. If the response was lost, GET `/api/workflows/{draft_id}/canvas` to check the saved result. No AI call is needed for confirmation. Nothing is published or executed automatically. AI request bodies are limited to 256 KiB. Editing names, positions, settings, nodes, edges and bindings is supported within these limits. The endpoint validates client-supplied proposals; it does not require a signed or persisted AI preview.

```powershell
$draftBody = @{
    request_key = [guid]::NewGuid().ToString('N')
    prompt = 'Create a manual workflow that asks AI to write a short welcome message.'
    connection_id = $null
} | ConvertTo-Json -Depth 20
$preview = (Invoke-RestMethod "$base/api/workspaces/$workspaceId/ai/workflow-drafts" -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($draftBody))).data
$preview | ConvertTo-Json -Depth 30

$proposal = $preview.proposal
$proposal.name = 'Welcome message draft'
$confirmBody = $proposal | ConvertTo-Json -Depth 30
$saved = (Invoke-RestMethod "$base/api/workspaces/$workspaceId/ai/workflow-drafts/confirm" -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($confirmBody))).data
$workflowId = $saved.workflow.id
Invoke-RestMethod "$base/api/workflows/$workflowId/canvas" -Headers $headers
```

Use existing publish and test-run APIs after completing settings/bindings. A successful AI usage record means the structured provider response passed AI validation; workflow-specific validation can still reject that response, with no workflow saved. Chat history remains outside this batch. Workflow inputs have no declared schema here; input existence/types, values selected by JSON Pointer and availability on conditional branches remain runtime checks. Generated bindings do not guarantee successful execution.


To request automatic bindings, use the same generation endpoint and name the input/output relationship explicitly:

```powershell
$draftBody = @{
    request_key = [guid]::NewGuid().ToString('N')
    prompt = 'Start manually. Summarize workflow input source_text using AI, then send the AI text to Discord. Leave the Discord credential and channel for me to fill in.'
    node_types = @(
        @{ node_type = 'manual_trigger'; version = 1 }
        @{ node_type = 'ai_generate_text'; version = 1 }
        @{ node_type = 'discord_send_message'; version = 1 }
    )
} | ConvertTo-Json -Depth 20
$preview = (Invoke-RestMethod "$base/api/workspaces/$workspaceId/ai/workflow-drafts" -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($draftBody))).data
$preview.proposal.nodes | Select-Object name, setting, bindings | ConvertTo-Json -Depth 30
$preview.issues | ConvertTo-Json -Depth 10
```

The AI node should bind `input` to `{source:"input",field:"source_text",pointer:""}`. The Discord message field should reference the AI node's real ID and declared `text` output. Review these bindings, fill in required settings, then confirm the proposal using the earlier example. Send `source_text` in the execution input when running it. Generation itself does not send a Discord message.

### Refining an unsaved workflow proposal

Use the preview's `Update workflow` action to send the current proposal and a change request to `POST /api/workspaces/{workspace_id}/ai/workflow-drafts/refine`. The request includes the original workflow description and the requested change so the semantic review can check both. The returned proposal replaces the current preview only; it is not persisted until the user chooses `Create draft`.

```powershell
$refineBody = @{
    request_key = [guid]::NewGuid().ToString('N')
    prompt = "Original request:`n$prompt`n`nRequested changes:`nAdd a step that filters rows with an empty email before sending the message."
    connection_id = $connectionId
    proposal = $preview.proposal
} | ConvertTo-Json -Depth 40
$preview = (Invoke-RestMethod "$base/api/workspaces/$workspaceId/ai/workflow-drafts/refine" -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($refineBody))).data
$preview.proposal | ConvertTo-Json -Depth 40
```

## Natural-language editing of existing drafts

POST `/api/workflows/{workflow_id}/ai/edits` previews an edited canvas; POST `/api/workflows/{workflow_id}/ai/edits/confirm` applies the reviewed proposal.

Editing requires `workflows.read` and `workflows.update`, not `workflows.create`. Generation also requires `credentials.use`; confirmation applies existing credential-use checks. Only draft workflows are supported. Existing published snapshots, variables and execution history remain unchanged. Both endpoints check the requested revision; generation also rechecks after the model responds. Concurrent edits/publication and repeated confirmation return 409. Fetch the latest canvas and generate a fresh proposal; do not blindly change the revision on an old proposal.

Supply revision, request_key, prompt and optional connection_id. Optional `node_types` adds available definitions; existing node versions are included automatically. Combined catalog maximum: 16 types. Initial and proposed graphs: at most 20 nodes and 50 edges. The existing input/output limits and shared AI quotas apply. Usage purpose is `workflow_edit`, with ID `workflow_edit:{workflow_id}:{request_key}`. Generation shares the draft-generation rate limit and duplicate-call protection.

The provider receives current editable settings, bindings and graph metadata. Declared HTTP credential references and AI connection settings are omitted and restored for retained nodes of the same type/version. Credential secrets are not included in that context. Other literal settings are sent; do not store plaintext secrets in them. Positions and IDs are preserved for retained nodes; unchanged connections retain edge IDs. Review the full proposal because models can make unintended changes.

The response includes `base_revision`, `changes` (added/removed/updated node IDs and edge/metadata change flags), `proposal` and validation issues. Confirmation accepts the reviewed full proposal, revalidates it, and atomically saves metadata, canvas, revision and audit outbox. Missing required values may remain in drafts; invalid graphs or bindings are rejected. No automatic publication or execution occurs.

```powershell
$canvas = (Invoke-RestMethod "$base/api/workflows/$workflowId/canvas" -Headers $headers).data
$body = @{
    revision = $canvas.workflow.revision
    request_key = [guid]::NewGuid().ToString('N')
    prompt = 'After the AI summary, add a Discord message containing that summary. Keep other nodes unchanged. Leave missing credential and channel settings for me to fill in.'
    node_types = @(@{ node_type = 'discord_send_message'; version = 1 })
} | ConvertTo-Json -Depth 30
$edit = (Invoke-RestMethod "$base/api/workflows/$workflowId/ai/edits" -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body))).data
$edit.changes | ConvertTo-Json -Depth 10
$edit.proposal | ConvertTo-Json -Depth 30
$edit.issues | ConvertTo-Json -Depth 10

$body = @{ revision = $edit.base_revision; proposal = $edit.proposal } | ConvertTo-Json -Depth 30
$saved = (Invoke-RestMethod "$base/api/workflows/$workflowId/ai/edits/confirm" -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body))).data
$saved.workflow
```

## Bounded validation repair and semantic review

Both draft generation and existing-workflow edit generation accept `max_repairs` (0–2, default 1) and `semantic_review` (default true). Each generation and review call reserves its own request/output allowance and concurrency slot and records usage/audit events. This does not retry an uncertain transport request; with semantic review enabled and two repairs, a request can use up to six calls.

Repairable failures include invalid JSON/schema, malformed draft output, invalid graph structure, settings or bindings. The model receives the original request/catalog/current draft, the previous structured response when available, and up to 32 validation issues. It must return a full corrected proposal. Issue node references are converted back to model keys. Every response goes through the same validators, ID conversion and protected-setting restoration. Prompts, prior responses and generated canvases are not stored in the usage ledger or audit events.

Missing required values that are allowed in unfinished drafts remain preview issues and do not trigger additional paid calls. Unsupported requests, unavailable registered definitions/credentials, revoked permissions, stale revisions, limits, provider auth/rate failures, refusals, truncation, oversized responses and timeouts stop the operation. A rejected JSON/schema response may have no available raw response or reported token usage for the repair context.

Successful previews include `attempts`, with each call's usage ID, reported usage and validation or semantic-review findings. The existing top-level `usage` and `usage_id` describe the final successful generation call, not a sum. The optional `semantic_review` object includes its own usage ID and token usage. Null usage means unknown. Repair IDs append `:repair:1` or `:repair:2`; semantic review IDs append `:semantic:0`, `:semantic:1` or `:semantic:2`. The original request key remains reserved; resending it never resumes a partially completed sequence or makes another provider call. Use a new key for a deliberate new generation.

If repairable errors remain after the configured limit, the API returns HTTP 422 `AI_REPAIR_FAILED`, with `error.details.attempts` and `last_error`. The same error is used when adding feedback would exceed the 32768-byte input budget, with last_error code `AI_REPAIR_CONTEXT_TOO_LARGE`; no oversized repair is dispatched. With max_repairs 0 the original validation error remains unchanged. Non-repairable errors keep their ordinary API status/code; use the usage endpoint to inspect already reserved attempts. No proposal is automatically saved, published or executed. Editing checks the original revision before each reservation and after generation.

```powershell
$body = @{
    request_key = [guid]::NewGuid().ToString('N')
    prompt = 'Run manually, summarize workflow input source_text with AI, then rewrite that summary more briefly in another AI node.'
    max_repairs = 1
    semantic_review = $true
    node_types = @(
        @{ node_type = 'manual_trigger'; version = 1 }
        @{ node_type = 'ai_generate_text'; version = 1 }
    )
} | ConvertTo-Json -Depth 20
$preview = (Invoke-RestMethod "$base/api/workspaces/$workspaceId/ai/workflow-drafts" -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body))).data
$preview.attempts | ConvertTo-Json -Depth 20
$preview.proposal | ConvertTo-Json -Depth 30
```

For existing-workflow edits, add the same `max_repairs` and optional `semantic_review` fields to the edit generation request. Confirmation remains a separate model-free API call. Allow client timeouts for up to six sequential model deadlines when using semantic review with two repairs.
