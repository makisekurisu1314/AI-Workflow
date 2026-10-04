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

Cloud providers use an HTTPS base URL, `requires_auth:true`, `allow_private:false`, and an explicit model allowlist. Set the platform's key in `AI_DEFAULT_API_KEY`; users' keys belong in existing encrypted Workspace `bearer_token` credentials. OAuth credentials are not accepted here. Some compatible providers require `token_parameter:"max_completion_tokens"` instead of `max_tokens`. The adapter uses system/user messages, one text choice and `stream:false`; models requiring different request formats need another adapter.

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
