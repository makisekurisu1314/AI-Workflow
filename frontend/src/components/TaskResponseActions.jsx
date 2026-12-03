import React, { useState } from 'react'
import { api } from '../api'
import { allows } from '../utils/allowedActions'
import { titleCase } from '../utils/format'
import { downloadBlob } from '../utils/download'
import { buildWorkflowInput, declaredWorkflowInputs } from '../utils/workflowRunInputs'
import { FormFeedback } from './FormFeedback'
import { WorkflowRunInputFields } from './WorkflowRunInputFields'

export function taskResponseStatus(task) {
  if (task.input_request?.values) return 'Submitted'
  if (task.input_request || task.input_requested) {
    if (task.status === 'pending') return 'Waiting for input'
    if (task.status === 'completed' && task.input_request) return 'Timed out'
  }
  if (task.approval?.decision) return titleCase(task.approval.decision)
  if (task.approval && task.status === 'pending') return 'Waiting for approval'
  return titleCase(task.status)
}

export function TaskResponseActions({ task, onTaskUpdated, onBusyChange, disabled = false }) {
  const [input, setInput] = useState({ mode: 'fields', values: {} })
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const fields = declaredWorkflowInputs({ inputs: task.input_request?.fields })
  const values = task.input_request?.values
  const manualDecision = !task.approval && allows(task, 'decide')
  const canReview = allows(task, 'review')
  const lastSubmission = canReview ? task.submissions?.at(-1) : null
  const reviewFiles = (task.attachments || []).filter((file) =>
    lastSubmission?.attachment_ids?.includes(file.id),
  )
  const requiresReason = manualDecision || canReview
  const canApprove = canReview || manualDecision || allows(task, 'approve')
  const canReject = canReview || manualDecision || allows(task, 'reject')
  const canSubmit = Boolean(task.input_request) && allows(task, 'submit_input')
  const isDisabled = busy || disabled

  async function download(file) {
    try {
      const blob = await api(`/api/tasks/${encodeURIComponent(task.id)}/attachments/${encodeURIComponent(file.id)}`, {
        responseType: 'blob',
      })
      downloadBlob(blob, file.filename)
    } catch (cause) {
      setError(cause.message)
    }
  }

  async function submit(action, approved) {
    if (isDisabled || (action === 'input' ? !canSubmit : approved ? !canApprove : !canReject)) return
    if (action !== 'input' && requiresReason && !approved && !comment.trim()) return
    setBusy(true)
    onBusyChange?.(true)
    setError('')
    setNotice('')
    try {
      const payload = action === 'input'
        ? { values: buildWorkflowInput(fields, input) }
        : { approved, ...(canReview ? { feedback: comment.trim() } : manualDecision ? { comment: comment.trim() } : {}) }
      const path = action === 'input' ? 'input' : canReview ? 'review' : manualDecision ? 'decision' : 'approval'
      const taskUrl = `/api/tasks/${encodeURIComponent(task.id)}`
      const updated = await api(`${taskUrl}/${path}`, {
        method: 'POST',
        body: JSON.stringify({ revision: task.revision, ...payload }),
      })
      onTaskUpdated(updated)
      setNotice(action === 'input' ? 'Input submitted.' : approved ? 'Approval recorded.' : canReview ? 'Changes requested.' : 'Rejection recorded.')
    } catch (cause) {
      setError(cause.details?.message || cause.message)
      if (cause.code === 'TASK_CONFLICT') {
        try {
          onTaskUpdated(await api(`/api/tasks/${encodeURIComponent(task.id)}`))
        } catch {
          // Keep the original action error visible.
        }
      }
    } finally {
      setBusy(false)
      onBusyChange?.(false)
    }
  }

  if (!canSubmit && !canApprove && !canReject && !values && !error && !notice) return null

  return (
    <div className="task-response">
      {canSubmit && (
        <form className="task-response-form" onSubmit={(event) => {
          event.preventDefault()
          void submit('input')
        }}>
          <WorkflowRunInputFields fields={fields} input={input} onChange={setInput}
            allowJson={false} disabled={isDisabled} />
          <div className="task-response-buttons">
            <button className="button button-primary button-compact" disabled={isDisabled}>Submit input</button>
          </div>
        </form>
      )}
      {(canApprove || canReject) && (
        <div className="task-response-form">
          {lastSubmission?.result && (
            <div className="workspace-task-completion-comment">
              <strong>Submitted result</strong>
              <p>{lastSubmission.result}</p>
            </div>
          )}
          {reviewFiles.map((file) => (
            <button key={file.id} type="button" className="text-button"
              disabled={isDisabled} onClick={() => download(file)}>{file.filename}</button>
          ))}
          {requiresReason && (
            <label className="form-field">
              {canReview ? 'Review feedback' : 'Rejection reason'}
              <small>{canReview ? 'Required to request changes' : 'Required to reject'}</small>
              <textarea className="form-control" rows={2} value={comment} disabled={isDisabled}
                onChange={(event) => setComment(event.target.value)} />
            </label>
          )}
          <div className="task-response-buttons">
            {canReject && <button type="button" className="button button-outline button-compact"
              disabled={isDisabled || (requiresReason && !comment.trim())} onClick={() => submit('approval', false)}>{canReview ? 'Request changes' : 'Reject'}</button>}
            {canApprove && <button type="button" className="button button-primary button-compact"
              disabled={isDisabled} onClick={() => submit('approval', true)}>Approve</button>}
          </div>
        </div>
      )}
      {values && (
        <dl className="task-response-values">
          {fields.filter(({ name }) => Object.hasOwn(values, name)).map(({ name, label }) => (
            <div key={name}>
              <dt>{label || name}</dt>
              <dd>{typeof values[name] === 'string' ? values[name] : JSON.stringify(values[name])}</dd>
            </div>
          ))}
        </dl>
      )}
      <FormFeedback error={error} notice={notice} />
    </div>
  )
}
