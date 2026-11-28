import { FormFeedback } from './FormFeedback'
import { createRequestKey } from '../utils/requestKey'
import React, { useEffect, useState } from 'react'
import { api } from '../api'
import { DialogShell } from './DialogShell'
import { WorkflowGraphPreview } from './WorkflowGraphPreview'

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
  const [error, setError] = useState('')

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

  async function generate(event) {
    event.preventDefault()
    if (!prompt.trim() || busy) return
    setBusy(true)
    setError('')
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
      setError(cause.message)
    } finally {
      setBusy(false)
    }
  }

  async function confirm() {
    if (!preview?.valid || busy) return
    setBusy(true)
    setError('')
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
      setError(cause.message)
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
        <FormFeedback error={error} />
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
                  setError('')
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
