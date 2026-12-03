import React, { useEffect, useState } from 'react'
import { api } from '../api'
import { ConfirmationDialog } from './ConfirmationDialog'
import { WorkflowRunInputFields } from './WorkflowRunInputFields'
import { createRequestKey } from '../utils/requestKey'
import { buildWorkflowInput, declaredWorkflowInputs } from '../utils/workflowRunInputs'
import { getTriggerNodes } from '../utils/workflowGraph'

const allows = (task, action) => task?.allowed_actions?.includes(action)

export function WorkflowBuilderTaskActionForm({
  task,
  executionRevision,
  onTaskUpdated,
  onViewWorkflow,
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [fields, setFields] = useState([])
  const [fieldsLoading, setFieldsLoading] = useState(false)
  const [input, setInput] = useState({ mode: 'fields', values: {} })
  const [entries, setEntries] = useState([])
  const [entry, setEntry] = useState('')
  const [executionStatus, setExecutionStatus] = useState('')
  const [result, setResult] = useState('')
  const [message, setMessage] = useState('')
  const [confirmComplete, setConfirmComplete] = useState(false)
  const [selectedAttachments, setSelectedAttachments] = useState([])
  const canRun = task?.task_type === 'input_required' && allows(task, 'execute')

  useEffect(() => {
    setError('')
    setNotice('')
    setResult('')
    setMessage('')
    setSelectedAttachments([])
    setExecutionStatus('')
  }, [task?.id])

  useEffect(() => {
    let active = true
    setFields([])
    setFieldsLoading(false)
    setInput({ mode: 'fields', values: {} })
    setEntries([])
    setEntry('')
    if (canRun) {
      setFieldsLoading(true)
      api(`/api/workflows/${encodeURIComponent(task.workflow_id)}/versions/${task.workflow_version}`)
        .then((version) => {
          if (!active) return
          const triggers = getTriggerNodes(version)
          setFields(declaredWorkflowInputs(version))
          setEntries(triggers.map((node) => ({
            id: node.id,
            name: node.name || node.node_type,
          })))
          setEntry(triggers.length === 1 ? triggers[0].id : '')
        })
        .catch((err) => {
          if (active) setError(err.message)
        })
        .finally(() => {
          if (active) setFieldsLoading(false)
        })
    }

    return () => {
      active = false
    }
  }, [task?.id, task?.workflow_id, task?.workflow_version, canRun])

  useEffect(() => {
    let active = true
    if (task?.current_execution_id) {
      api(`/api/executions/${encodeURIComponent(task.current_execution_id)}`)
        .then((execution) => {
          if (active) setExecutionStatus(execution.status)
        })
        .catch(() => {})
    }
    return () => {
      active = false
    }
  }, [task?.current_execution_id, executionRevision])

  async function refreshTask() {
    const updated = await api(`/api/tasks/${encodeURIComponent(task.id)}`)
    onTaskUpdated(updated)
    return updated
  }

  async function startWorkflow() {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const execution = await api(`/api/tasks/${encodeURIComponent(task.id)}/executions`, {
        method: 'POST',
        body: JSON.stringify({
          revision: task.revision,
          request_key: createRequestKey(),
          entry_node_id: entry || null,
          input: buildWorkflowInput(fields, input),
        }),
      })
      const updated = await refreshTask()
      setExecutionStatus(execution.status)
      setNotice('Workflow execution started.')
      if (updated.current_execution_id && execution.status === 'running') {
        api(`/api/executions/${encodeURIComponent(updated.current_execution_id)}`)
          .then((current) => setExecutionStatus(current.status))
          .catch(() => {})
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function submitResult() {
    if (busy || !task.current_execution_id) return
    setBusy(true)
    setError('')
    try {
      const updated = await api(`/api/tasks/${encodeURIComponent(task.id)}/submit`, {
        method: 'POST',
        body: JSON.stringify({
          revision: task.revision,
          execution_id: task.current_execution_id,
          result,
          attachment_ids: selectedAttachments.filter((id) => task.attachments?.some((item) => item.id === id)),
        }),
      })
      onTaskUpdated(updated)
      setSelectedAttachments([])
      setResult('')
      setNotice('Task submitted for review.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function completeTask() {
    if (busy || !allows(task, 'complete')) return
    setBusy(true)
    setError('')
    try {
      const updated = await api(`/api/tasks/${encodeURIComponent(task.id)}/complete`, {
        method: 'POST',
        body: JSON.stringify({ revision: task.revision, comment: result.trim() }),
      })
      onTaskUpdated(updated)
      setConfirmComplete(false)
      setNotice('Task marked as completed.')
    } catch (err) {
      setError(err.message)
      throw err
    } finally {
      setBusy(false)
    }
  }

  async function uploadFile(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || busy) return
    setBusy(true)
    setError('')
    try {
      if (!file.size) throw new Error('Choose a non-empty file.')
      const query = new URLSearchParams({ revision: String(task.revision), filename: file.name })
      const updated = await api(`/api/tasks/${encodeURIComponent(task.id)}/attachments?${query}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file,
      })
      onTaskUpdated(updated)
      if (allows(task, 'submit')) {
        const known = new Set(task.attachments?.map(({ id }) => id))
        setSelectedAttachments((current) => [...current, ...(updated.attachments || [])
          .map(({ id }) => id).filter((id) => !known.has(id) && !current.includes(id))])
      }
      setNotice('File uploaded.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function submitReviewMessage() {
    if (busy || !message.trim()) return
    setBusy(true)
    setError('')
    try {
      const updated = await api(`/api/tasks/${encodeURIComponent(task.id)}/review-result`, {
        method: 'POST',
        body: JSON.stringify({ revision: task.revision, message: message.trim() }),
      })
      onTaskUpdated(updated)
      setMessage('')
      setNotice('Review submitted.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const hasActions =
    (task.task_type === 'input_required' && (allows(task, 'execute') || allows(task, 'submit'))) ||
    (task.task_type === 'file_upload' && allows(task, 'attach')) || allows(task, 'complete') ||
    (task.task_type === 'review' && allows(task, 'review_result')) ||
    (task.task_type === 'approval' && allows(task, 'open_workflow') && onViewWorkflow)

  if (!hasActions && !error && !notice) return null

  return (
    <div className="task-window-actions-panel">
      <div className="workspace-task-action-form">
        {task.task_type === 'input_required' && allows(task, 'execute') && (
          <div className="workflow-task-action-subform">
            {fieldsLoading ? <p className="muted">Loading workflow inputs…</p> : (
              <WorkflowRunInputFields fields={fields} input={input} onChange={setInput} allowJson={false} disabled={busy} />
            )}
            {entries.length > 1 && (
              <label className="form-field">
                Workflow entry
                <select className="form-control" value={entry} required onChange={(event) => setEntry(event.target.value)}>
                  <option value="">Choose trigger</option>
                  {entries.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
            )}
            <button className="button button-primary" type="button" disabled={busy || fieldsLoading || (entries.length > 1 && !entry)} onClick={startWorkflow}>
              {busy ? 'Starting…' : 'Run workflow'}
            </button>
          </div>
        )}
        {task.task_type === 'input_required' && allows(task, 'submit') && (
          <div className="workflow-task-action-subform">
            <label className="form-field">
              Result
              <textarea className="form-control" rows={3} required value={result} onChange={(event) => setResult(event.target.value)} />
            </label>
            {allows(task, 'attach') && (
              <label className="task-upload-label">
                Upload attachment
                <input type="file" disabled={busy || task.attachments?.length >= 20} onChange={uploadFile} />
              </label>
            )}
            {(task.attachments || []).map((file) => (
              <label key={file.id} className="task-attachment-row">
                <input type="checkbox" checked={selectedAttachments.includes(file.id)} disabled={busy}
                  onChange={(event) => {
                    const checked = event.target.checked
                    setSelectedAttachments((current) => checked ? [...current, file.id] : current.filter((id) => id !== file.id))
                  }} />
                <span>{file.filename}</span>
              </label>
            ))}
            {executionStatus && executionStatus !== 'completed' && <small>Workflow execution is {executionStatus.replaceAll('_', ' ')}.</small>}
            <button className="button button-primary" type="button" disabled={busy || executionStatus !== 'completed'} onClick={submitResult}>
              {busy ? 'Submitting…' : 'Submit for review'}
            </button>
          </div>
        )}
        {task.task_type === 'file_upload' && allows(task, 'attach') && (
          <label className="task-upload-label">
            Upload required file
            <input type="file" disabled={busy || task.attachments?.length >= 20} onChange={uploadFile} />
          </label>
        )}
        {allows(task, 'complete') && (
          <div className="workflow-task-action-subform">
            <label className="form-field">
              Completion comment <small>Optional</small>
              <textarea className="form-control" rows={2} value={result} onChange={(event) => setResult(event.target.value)} />
            </label>
            {task.task_type === 'file_upload' && !task.attachments?.length && (
              <small>Upload the required file before completing this task.</small>
            )}
            <button className="button button-primary" type="button"
              disabled={busy || (task.task_type === 'file_upload' && !task.attachments?.length)}
              onClick={() => setConfirmComplete(true)}>
              Mark as Completed
            </button>
          </div>
        )}
        {task.task_type === 'review' && allows(task, 'review_result') && (
          <>
            {onViewWorkflow && (
              <button className="button button-outline" type="button" disabled={busy} onClick={() => onViewWorkflow(task)}>
                View workflow
              </button>
            )}
            <label className="form-field">
              Review message
              <textarea className="form-control" rows={3} required value={message} onChange={(event) => setMessage(event.target.value)} />
            </label>
            <button className="button button-primary" type="button" disabled={busy || !message.trim()} onClick={submitReviewMessage}>
              Submit Review
            </button>
          </>
        )}
        {task.task_type === 'approval' && allows(task, 'open_workflow') && onViewWorkflow && (
          <button className="button button-outline" type="button" disabled={busy} onClick={() => onViewWorkflow(task)}>
            View workflow
          </button>
        )}
        {error && <p className="form-alert" role="alert">{error}</p>}
        {notice && <p className="form-notice" role="status">{notice}</p>}
      </div>
      {confirmComplete && (
        <ConfirmationDialog
          title="Mark this task as completed?"
          confirmLabel="Mark as Completed"
          confirmClassName="button button-primary"
          busy={busy}
          onClose={() => setConfirmComplete(false)}
          onConfirm={completeTask}
        >
          <p>{task.task_type === 'file_upload' ? 'The uploaded file will remain attached to this task.' : 'This will complete the task.'}</p>
        </ConfirmationDialog>
      )}
    </div>
  )
}
