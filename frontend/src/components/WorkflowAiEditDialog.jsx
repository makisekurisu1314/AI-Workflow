import { FormFeedback } from './FormFeedback'
import { createRequestKey } from '../utils/requestKey'
import React, { useEffect, useState } from 'react'
import { api } from '../api'
import { DialogShell } from './DialogShell'
import { WorkflowGraphPreview } from './WorkflowGraphPreview'

function aiEditErrorMessage(code, providerStatus) {
  switch (code) {
    case 'AI_FORBIDDEN':
      return 'Your workspace role does not allow AI Edit. Ask a workspace admin to check your workflow editing and Use credentials permissions.'
    case 'FORBIDDEN':
    case 'WORKFLOW_PERMISSION_REQUIRED':
      return 'You do not have permission to edit this workflow. Ask a workspace admin to check your access.'
    case 'WORKFLOW_CREDENTIAL_PERMISSION_REQUIRED':
    case 'WORKFLOW_CREDENTIAL_USE_REQUIRED':
      return 'You need the Use credentials permission to apply changes that use workflow credentials.'
    case 'AI_CONNECTION_UNAVAILABLE':
      return 'The default AI connection for this workspace is no longer available. Ask a workspace admin to enable it or choose another default in Credentials.'
    case 'AI_CREDENTIAL_UNAVAILABLE':
    case 'AI_AUTH_REJECTED':
      return 'The default AI connection’s credentials are missing, disabled, or rejected by the provider. Ask a workspace admin to check the connection in Credentials.'
    case 'AI_PLATFORM_DISABLED':
    case 'AI_PLATFORM_UNAVAILABLE':
      return 'This workspace has no available default AI connection. Ask a workspace admin to set one in Credentials.'
    case 'AI_PROVIDER_UNAVAILABLE':
    case 'AI_MODEL_UNAVAILABLE':
      return 'The provider or model on the default AI connection is unavailable. Ask a workspace admin to choose an available model in Credentials.'
    case 'AI_CAPABILITY_UNSUPPORTED':
      return 'The default AI model does not support structured output, which AI Edit uses to build a workflow preview. Ask a workspace admin to choose a model that supports it.'
    case 'AI_TIMEOUT':
      return 'The AI service took too long to respond. Try again or describe a smaller change.'
    case 'AI_PROVIDER_RATE_LIMITED':
    case 'AI_CONCURRENCY_LIMIT':
    case 'AI_DRAFT_RATE_LIMITED':
      return 'AI Edit is handling too many requests right now. Wait a little and try again.'
    case 'AI_DAILY_LIMIT':
      return 'This workspace has reached its daily AI usage limit. Try again after the limit resets.'
    case 'AI_CONFLICT':
    case 'WORKFLOW_CONFLICT':
      return 'The workflow changed while AI Edit was open. Reopen AI Edit from the latest draft and try again.'
    case 'WORKFLOW_NOT_DRAFT':
      return 'Open the editable workflow draft to use AI Edit.'
    case 'AI_DRAFT_CATALOG_TOO_LARGE':
    case 'AI_REPAIR_CONTEXT_TOO_LARGE':
      return 'The workflow and node information are too large for the AI model to process. Try a smaller change or a simpler workflow.'
    case 'AI_DRAFT_NODE_UNAVAILABLE':
    case 'AI_DRAFT_UNSUPPORTED':
      return 'AI Edit could not build the requested change with the available workflow nodes. Try describing a smaller set of steps.'
    case 'AI_REPAIR_FAILED':
    case 'AI_INVALID_RESPONSE':
    case 'AI_INVALID_JSON':
    case 'AI_SCHEMA_MISMATCH':
    case 'AI_INCOMPLETE_RESPONSE':
    case 'AI_UNSUPPORTED_RESPONSE':
    case 'AI_RESPONSE_TOO_LARGE':
    case 'AI_VALIDATION_FAILED':
      return 'The AI returned changes that could not be turned into a usable workflow preview. Try describing a smaller or more specific change.'
    case 'AI_PROVIDER_FAILED':
      if (providerStatus >= 300 && providerStatus < 400) {
        return 'The AI provider redirected the request. Ask a workspace admin to check the connection address.'
      }
      if (providerStatus === 404 || providerStatus === 405 || providerStatus === 410) {
        return 'The AI provider could not process the request at the configured address. Ask a workspace admin to check the connection address and model.'
      }
      if (providerStatus === 408 || providerStatus === 504) {
        return 'The AI provider reported a timeout. Try again shortly.'
      }
      if (providerStatus >= 400 && providerStatus < 500) {
        return 'The AI provider rejected the request. Ask a workspace admin to check that the default model accepts structured workflow requests.'
      }
      if (providerStatus >= 500 && providerStatus < 600) {
        return 'The AI provider’s service returned an error. Try again shortly.'
      }
      return 'The AI provider returned an unexpected response. Try again shortly.'
    case 'AI_TRANSPORT_FAILED':
    case 'AI_DNS_FAILED':
      return 'AI Edit could not reach the AI provider. Try again shortly.'
    case 'AI_UNAVAILABLE':
      return 'AI Edit is currently unavailable. Ask a workspace admin to check that AI is configured.'
    default:
      return null
  }
}

export default function WorkflowAiEditDialog({
  workflow,
  canvas,
  onClose,
  onApplied,
}) {
  const [prompt, setPrompt] = useState('')
  const [preview, setPreview] = useState(null)
  const [nodeTypes, setNodeTypes] = useState([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  useEffect(() => {
    let active = true
    api(`/api/workflows/${encodeURIComponent(workflow.id)}/node-types`)
      .then((items) => {
        if (active) setNodeTypes(items || [])
      })
      .catch(() => {
        if (active) setNodeTypes([])
      })
    return () => {
      active = false
    }
  }, [workflow.id])

  const canApplyPreview = preview ? (preview.can_apply ?? true) : false
  const hasMissingSettings = preview?.issues?.some(
    (issue) => issue.code === 'REQUIRED_SETTING',
  )
  const errorCode = error?.code
  const causeCode = error?.details?.last_error?.code
  const providerStatus = error?.details?.provider_http_status
  const errorMessage = error && (
    (errorCode === 'AI_REPAIR_FAILED' && aiEditErrorMessage(causeCode)) ||
    aiEditErrorMessage(errorCode, providerStatus) ||
    (error.status === 403
      ? 'Your workspace role does not allow this AI Edit action. Ask a workspace admin to check your access.'
      : 'AI Edit could not complete this request. Try again shortly.')
  )

  async function generate(event) {
    event.preventDefault()
    if (!prompt.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await api(
        `/api/workflows/${encodeURIComponent(workflow.id)}/ai/edits`,
        {
          method: 'POST',
          body: JSON.stringify({
            revision: workflow.revision,
            request_key: createRequestKey(),
            prompt: prompt.trim(),
            connection_id: null,
            node_types: [],
            semantic_review: true,
            max_repairs: 1,
          }),
        },
      )
      setPreview(result)
    } catch (cause) {
      setError(cause)
    } finally {
      setBusy(false)
    }
  }

  async function confirm() {
    if (!canApplyPreview || busy) return
    setBusy(true)
    setError(null)
    try {
      const updated = await api(
        `/api/workflows/${encodeURIComponent(workflow.id)}/ai/edits/confirm`,
        {
          method: 'POST',
          body: JSON.stringify({
            revision: preview.base_revision,
            proposal: preview.proposal,
          }),
        },
      )
      await onApplied(updated)
      onClose()
    } catch (cause) {
      setError(cause)
    } finally {
      setBusy(false)
    }
  }

  return (
    <DialogShell
      title={`AI edit · ${workflow.name}`}
      onClose={() => !busy && onClose()}
      dialogClassName="workspace-action-dialog workflow-ai-edit-dialog"
    >
      <form className="modal-form workspace-action-form" onSubmit={generate}>
        {!preview ? (
          <label className="form-field">
            Describe the changes
            <textarea
              className="form-control"
              autoFocus
              rows={5}
              maxLength={4000}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="Describe what to add, remove, or change in this workflow."
            />
            <small>
              AI will prepare a draft preview. Nothing changes until you
              confirm. Do not include secrets.
            </small>
          </label>
        ) : (
          <section className="ai-edit-preview">
            <div className="ai-edit-preview-heading">
              <div>
                <strong>
                  {preview.valid
                    ? 'Configuration complete'
                    : canApplyPreview
                      ? 'Draft can be saved unfinished'
                      : 'This proposal cannot be applied'}
                </strong>
                <p>
                  {hasMissingSettings
                    ? 'You can fill in missing node settings in the editor before publishing.'
                    : 'Review the current draft and proposed changes before applying.'}
                </p>
              </div>
              <span
                className={`ai-edit-status${preview.valid ? ' is-valid' : canApplyPreview ? ' is-warning' : ' is-invalid'}`}
              >
                {preview.valid
                  ? 'All checks passed'
                  : canApplyPreview
                    ? 'Draft can be applied'
                    : 'Cannot apply'}
              </span>
            </div>
            <div className="ai-edit-change-summary">
              <span>
                <strong>{preview.changes?.added_node_ids?.length || 0}</strong>{' '}
                added
              </span>
              <span>
                <strong>
                  {preview.changes?.updated_node_ids?.length || 0}
                </strong>{' '}
                changed
              </span>
              <span>
                <strong>
                  {preview.changes?.removed_node_ids?.length || 0}
                </strong>{' '}
                removed
              </span>
              <span>
                <strong>{preview.changes?.edges_changed ? 'Yes' : 'No'}</strong>{' '}
                connections changed
              </span>
            </div>
            <div
              className="ai-edit-change-legend"
              aria-label="Node change legend"
            >
              <span className="is-added">Added</span>
              <span className="is-updated">Changed</span>
              <span className="is-removed">Removed</span>
            </div>
            {(preview.changes?.name_changed ||
              preview.changes?.description_changed) && (
              <div className="ai-edit-metadata-change">
                Workflow details will also change to{' '}
                <strong>{preview.proposal.name}</strong>
                {preview.proposal.description
                  ? ` — ${preview.proposal.description}`
                  : ''}
              </div>
            )}
            <div className="ai-edit-graph-comparison">
              <section className="ai-edit-graph-panel">
                <div className="ai-edit-graph-heading">
                  <strong>Before</strong>
                  <small>
                    {canvas?.nodes?.length || 0} nodes ·{' '}
                    {canvas?.edges?.length || 0} connections
                  </small>
                </div>
                {canvas?.nodes?.length ? (
                  <WorkflowGraphPreview
                    workflow={{
                      nodes: canvas.nodes,
                      edges: canvas.edges || [],
                    }}
                    nodeTypes={nodeTypes}
                    changes={preview.changes}
                    changeSide="before"
                    otherEdges={preview.proposal.edges}
                  />
                ) : (
                  <p className="ai-edit-empty-graph">
                    The current workflow has no nodes.
                  </p>
                )}
              </section>
              <section className="ai-edit-graph-panel">
                <div className="ai-edit-graph-heading">
                  <strong>Proposed</strong>
                  <small>
                    {preview.proposal.nodes.length} nodes ·{' '}
                    {preview.proposal.edges.length} connections
                  </small>
                </div>
                {preview.proposal.nodes.length ? (
                  <WorkflowGraphPreview
                    workflow={preview.proposal}
                    nodeTypes={nodeTypes}
                    changes={preview.changes}
                    changeSide="after"
                    otherEdges={canvas?.edges || []}
                  />
                ) : (
                  <p className="ai-edit-empty-graph">
                    The proposal removes all workflow nodes.
                  </p>
                )}
              </section>
            </div>
            {preview.semantic_review && (
              <div
                className={`ai-edit-review-result${preview.semantic_review.passed ? ' is-valid' : ' is-invalid'}`}
              >
                <strong>
                  {preview.semantic_review.passed
                    ? 'Request review passed'
                    : 'Request review found gaps'}
                </strong>
                {!!preview.semantic_review.issues?.length && (
                  <ul>
                    {preview.semantic_review.issues.map((item, index) => (
                      <li key={index}>{item.summary}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {!!preview.issues?.length && (
              <div className="ai-edit-validation-issues">
                <strong>
                  {canApplyPreview
                    ? 'Items to finish or review before publishing'
                    : 'Validation issues'}
                </strong>
                <ul>
                  {preview.issues.map((issue, index) => (
                    <li key={index}>{issue.message || issue.code}</li>
                  ))}
                </ul>
              </div>
            )}
            {!!preview.limitations?.length && (
              <small className="ai-edit-limitations">
                {preview.limitations.join(' ')}
              </small>
            )}
            {preview.usage && (
              <small className="ai-edit-usage">
                {preview.model} · {preview.usage.input_tokens ?? 0} input /{' '}
                {preview.usage.output_tokens ?? 0} output tokens
              </small>
            )}
          </section>
        )}
        {errorMessage && (
          <div className="ai-edit-error">
            <FormFeedback error={errorMessage} />
            {errorCode && (
              <details>
                <summary>Error details</summary>
                <code className="execution-error-code">{errorCode}</code>
                {causeCode && causeCode !== errorCode && (
                  <code className="execution-error-code">{causeCode}</code>
                )}
                {Number.isInteger(providerStatus) && (
                  <p>Provider HTTP status <strong>{providerStatus}</strong></p>
                )}
              </details>
            )}
          </div>
        )}
        <div className="modal-actions">
          <button
            className="button button-outline button-compact"
            type="button"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </button>
          {preview ? (
            <>
              <button
                className="button button-outline button-compact"
                type="button"
                disabled={busy}
                onClick={() => {
                  setPreview(null)
                  setError(null)
                }}
              >
                Edit prompt
              </button>
              <button
                className="button button-primary button-compact"
                type="button"
                disabled={busy || !canApplyPreview}
                onClick={confirm}
              >
                {busy ? 'Applying…' : 'Apply to draft'}
              </button>
            </>
          ) : (
            <button
              className="button button-primary button-compact"
              disabled={busy || !prompt.trim()}
            >
              {busy ? 'Generating…' : 'Preview changes'}
            </button>
          )}
        </div>
      </form>
    </DialogShell>
  )
}
