import React, { useState } from 'react'
import { api } from '../api'
import { DialogShell } from './DialogShell'

function newRequestKey() {
  return (
    globalThis.crypto?.randomUUID?.() ||
    `${Date.now()}-${Math.random().toString(36).slice(2)}`
  )
}

export default function WorkflowAiEditDialog({ workflow, onClose, onApplied }) {
  const [prompt, setPrompt] = useState('')
  const [preview, setPreview] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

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
            request_key: newRequestKey(),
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
      dialogClassName="workspace-action-dialog"
    >
      <form className="modal-form workspace-action-form" onSubmit={generate}>
        {!preview ? (
          <label>
            Describe the changes
            <textarea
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
            <strong>
              {preview.valid
                ? 'Valid draft preview'
                : 'This proposal needs changes'}
            </strong>
            <p>
              {preview.changes?.added_node_ids?.length || 0} nodes added ·{' '}
              {preview.changes?.removed_node_ids?.length || 0} removed ·{' '}
              {preview.changes?.updated_node_ids?.length || 0} updated
            </p>
            {!!preview.issues?.length && (
              <ul>
                {preview.issues.map((issue, index) => (
                  <li key={index}>{issue.message || issue.code}</li>
                ))}
              </ul>
            )}
            {!!preview.limitations?.length && (
              <ul>
                {preview.limitations.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            )}
            {preview.usage && (
              <small>
                {preview.model} · {preview.usage.input_tokens ?? 0} input /{' '}
                {preview.usage.output_tokens ?? 0} output tokens
              </small>
            )}
          </section>
        )}
        {error && (
          <div className="form-alert" role="alert">
            {error}
          </div>
        )}
        <div className="modal-actions">
          <button
            className="button button-outline"
            type="button"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </button>
          {preview ? (
            <>
              <button
                className="button button-outline"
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
                className="button button-primary"
                type="button"
                disabled={busy || !preview.valid}
                onClick={confirm}
              >
                {busy ? 'Applying…' : 'Apply to draft'}
              </button>
            </>
          ) : (
            <button
              className="button button-primary"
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
