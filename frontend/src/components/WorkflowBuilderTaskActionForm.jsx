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
  taskRevision,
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

  useEffect(() => {
    let active = true
    setError('')
    setNotice('')
    setFields([])
    setInput({ mode: 'fields', values: {} })
    setEntries([])
    setEntry('')
    setResult('')
    setMessage('')
    setExecutionStatus('')

    if (task?.task_type === 'input_required' && allows(task, 'execute')) {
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
  }, [task?.id, task?.revision, task?.task_type])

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

  useEffect(() => {
    if (!taskRevision || !task?.id) return
    let active = true
    api(`/api/tasks/${encodeURIComponent(task.id)}`)
      .then((updated) => {
        if (active) onTaskUpdated(updated)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [task?.id, taskRevision, onTaskUpdated])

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
      await api(`/api/tasks/${encodeURIComponent(task.id)}/submit`, {
        method: 'POST',
        body: JSON.stringify({
          revision: task.revision,
          execution_id: task.current_execution_id,
          result,
          attachment_ids: [],
        }),
      })
      await refreshTask()
      setResult('')
      setNotice('Task submitted for review.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function completeTask() {
    setBusy(true)
    setError('')
    try {
      await api(`/api/tasks/${encodeURIComponent(task.id)}/complete`, {
        method: 'POST',
        body: JSON.stringify({ revision: task.revision, comment: '' }),
      })
      await refreshTask()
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
      await api(`/api/tasks/${encodeURIComponent(task.id)}/attachments?${query}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file,
      })
      await refreshTask()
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
      await api(`/api/tasks/${encodeURIComponent(task.id)}/review-result`, {
        method: 'POST',
        body: JSON.stringify({ revision: task.revision, message: message.trim() }),
      })
      await refreshTask()
      setMessage('')
      setNotice('Review submitted.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function decide(approved) {
    if (busy || (!approved && !message.trim())) return
    setBusy(true)
    setError('')
    try {
      await api(`/api/tasks/${encodeURIComponent(task.id)}/decision`, {
        method: 'POST',
        body: JSON.stringify({ revision: task.revision, approved, comment: message }),
      })
      await refreshTask()
      setMessage('')
      setNotice(approved ? 'Approval recorded.' : 'Rejection recorded.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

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
            {executionStatus && executionStatus !== 'completed' && <small>Workflow execution is {executionStatus.replaceAll('_', ' ')}.</small>}
            <button className="button button-primary" type="button" disabled={busy || executionStatus !== 'completed'} onClick={submitResult}>
              {busy ? 'Submitting…' : 'Submit for review'}
            </button>
          </div>
        )}
        {task.task_type === 'file_upload' && allows(task, 'attach') && (
          <>
            <label className="task-upload-label">
              Upload required file
              <input type="file" disabled={busy || task.attachments?.length >= 20} onChange={uploadFile} />
            </label>
            {!task.attachments?.length && <small>Upload the required file before completing this task.</small>}
            {allows(task, 'complete') && (
              <button className="button button-primary" type="button" disabled={busy || !task.attachments?.length} onClick={() => setConfirmComplete(true)}>
                Mark as Completed
              </button>
            )}
          </>
        )}
        {task.task_type === 'general_task' && allows(task, 'complete') && (
          <button className="button button-primary" type="button" disabled={busy} onClick={() => setConfirmComplete(true)}>
            Mark as Completed
          </button>
        )}
        {task.task_type === 'approval' && allows(task, 'decide') && (
          <>
            <label className="form-field">
              Rejection reason (required to reject)
              <textarea className="form-control" rows={3} value={message} onChange={(event) => setMessage(event.target.value)} />
            </label>
            <div className="workspace-task-review-actions">
              <button className="button button-outline" type="button" disabled={busy || !message.trim()} onClick={() => decide(false)}>Reject</button>
              <button className="button button-primary" type="button" disabled={busy} onClick={() => decide(true)}>Approve</button>
            </div>
          </>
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
