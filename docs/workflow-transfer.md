
# Workflow JSON import/export

## Duplicate a Workflow

`POST /api/workflows/{workflow_id}/duplicate` requires `workflows.read` on the source Workflow and `workflows.create` in its Workspace. It creates a new draft from the current graph, variables, settings, and bindings. The new Workflow, node, and edge IDs are generated and node-output bindings are remapped. Existing same-Workspace credential and AI connection references are retained after current permission and node configuration validation.

Publication history, executions, trigger activation, and task links are not copied. The source may be published; the duplicate always starts as a draft. The optional body name overrides the default `Copy of {source name}` and must be 1–100 characters.

```powershell
$copy = Invoke-RestMethod "$base/api/workflows/$workflowId/duplicate" `
    -Method Post -Headers $headers -ContentType 'application/json' `
    -Body (@{} | ConvertTo-Json -Compress)
$copy.data.workflow
```

Workflow files use a versioned JSON package with `format: "ai_workflow.workflow"` and `format_version: 1`.

- `GET /api/workflows/{workflow_id}/export` requires `workflows.read` and downloads a raw `.json` attachment.
- `POST /api/workspaces/{workspace_id}/workflows/import/preview` requires `workflows.create` and returns a read-only import assessment. It does not create a Workflow or install node definitions.
- `POST /api/workspaces/{workspace_id}/workflows/import` requires `workflows.create` and returns HTTP 201 with the new canvas plus `reconfigure_required`.

Preview checks the package against the target Workspace and reports the draft name, node and edge counts, definitions that can be reused or would need installation, whether the caller can install those definitions, protected settings that need reconfiguration, blocking validation issues, missing ordinary required settings, and `can_import`. Missing ordinary settings do not block importing a draft; `required_settings` shows what still needs attention in the draft. A conflicting definition or malformed package returns an API error. Import still repeats validation because Workspace permissions and definitions can change after preview.

The package includes workflow name, description, the input contract, variables, nodes, edges, settings and data bindings. It also bundles each referenced published custom node definition. System definitions stay part of the application installation. Import always creates a new draft with a new workflow ID, node IDs and edge IDs. It remaps node-output references, including references inside string templates, then validates the graph and bindings against the target Workspace's published node definitions. Missing bundled custom definitions are installed in the target Workspace when the caller has `node_types.manage`. An identical existing definition is reused, and a conflicting definition is never overwritten. Import never publishes, activates or executes a workflow.

Recognized HTTP credential references and AI connection IDs are omitted from the file and reported as `reconfigure_required` when configured. To map them during import, add `configuration_mappings` to the package body. Each mapping uses the original exported `node_id`, the protected `field`, and a `target_id` belonging to the destination Workspace. Credentials must be available there; AI connections must be enabled. For example:

```json
{
  "configuration_mappings": [
    { "node_id": "01J...SOURCE_NODE", "field": "credential_id", "target_id": "01J...TARGET_CREDENTIAL" },
    { "node_id": "01J...AI_NODE", "field": "connection", "target_id": "01J...TARGET_AI_CONNECTION" }
  ]
}
```

The HTTP field name comes from that node definition and can differ between node types. Import also strips submitted protected settings unless they are explicitly supplied as mappings. Unmapped settings remain in `reconfigure_required`. Workspace secrets, attachments, triggers and their activation settings, executions, tasks, and published-version history do not move with this package. Other literal settings and workflow variables are included; do not store plaintext secrets in them.

Packages and request bodies are limited to 8 MiB, with at most 200 nodes and 1000 edges. The package is validated before one atomic create and audit write. Invalid or unavailable definitions/settings leave no partial workflow. The importer creates a separate copy even if the same file is uploaded more than once.

```powershell
$base = 'http://127.0.0.1:8080'
$headers = @{ Authorization = "Bearer $accessToken" }
$packagePath = '.\workflow-export.json'

Invoke-WebRequest "$base/api/workflows/$workflowId/export" -Headers $headers -OutFile $packagePath
$package = Get-Content -LiteralPath $packagePath -Raw | ConvertFrom-Json
$package.workflow.name
$package.reconfigure_required | ConvertTo-Json -Depth 10

# Add target configuration references before import. Use node IDs from the exported package.
$package | Add-Member -NotePropertyName configuration_mappings -NotePropertyValue @(
  @{ node_id = $sourceNodeId; field = 'credential_id'; target_id = $targetCredentialId }
)

# Preview against the destination Workspace. This does not save anything.
$previewBody = $package | ConvertTo-Json -Depth 100 -Compress
$previewBytes = [Text.Encoding]::UTF8.GetBytes($previewBody)
$preview = Invoke-RestMethod "$base/api/workspaces/$targetWorkspaceId/workflows/import/preview" -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' -Body $previewBytes
$preview.data | ConvertTo-Json -Depth 30
if (-not $preview.data.can_import) { throw 'Resolve the preview issues or permissions before importing.' }

$body = $package | ConvertTo-Json -Depth 100 -Compress
$bytes = [Text.Encoding]::UTF8.GetBytes($body)
$imported = Invoke-RestMethod "$base/api/workspaces/$targetWorkspaceId/workflows/import" -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' -Body $bytes
$imported.data.canvas.workflow
$imported.data.reconfigure_required | ConvertTo-Json -Depth 10
```

Check the returned `reconfigure_required` list, finish the listed settings and any ordinary missing required settings, then validate and publish with the existing Workflow APIs. Custom node definition installation is separately audited. This is a Workflow transfer package, not a MongoDB backup.
