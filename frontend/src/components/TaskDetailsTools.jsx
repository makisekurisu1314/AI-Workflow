import { allows } from '../utils/allowedActions'
import { ExecutionRetryDialog } from './ExecutionRetryDialog'
import { FormFeedback } from './FormFeedback'
import { ExecutionDetails } from './ExecutionDetails'
import { downloadBlob } from '../utils/download'
import { formatDateTime, toLocalDateTime } from '../utils/format'
import {
  fetchExecutionMetrics,
  cancelExecution as requestCancelExecution,
  retryExecution as requestRetryExecution,
} from '../services/executions'
import React, { useEffect, useState } from 'react'
import { api } from '../api'
import { DialogShell } from './DialogShell'
import { assignmentCredentialHint } from '../hooks/useTaskAssignmentRequirements'

export function TaskDetailsTools({
  task,
  assignees = [],
  assignmentRequirement,
  reviewers,
  busy,
  setBusy,
  onChange,
  selectedAttachments,
  onSelectAttachments,
  activeTab = 'all',
  executionRevision,
}) {
  const [retryConfirmationOpen, setRetryConfirmationOpen] = useState(false)
  const [dialog, setDialog] = useState('')
  const [form, setForm] = useState({})
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [history, setHistory] = useState([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [execution, setExecution] = useState(null)
  const [executionProgress, setExecutionProgress] = useState(null)
  const [executionAnalysis, setExecutionAnalysis] = useState(null)
  const [executionBusy, setExecutionBusy] = useState(false)
  const assignmentReady = typeof assignmentRequirement === 'boolean' && assignees.some((member) => member.user_id === form.assigned_to)
  const attachmentAccess = allows(task, 'attach')
  const submittedIds = new Set(
    (task.submissions || []).flatMap((item) => item.attachment_ids || []),
  )

  async function loadHistory(more = false, background = false) {
    if (!background) {
      setHistoryLoading(true)
      setError('')
    }
    try {
      const query = new URLSearchParams({ limit: '20' })
      if (more && history.length) query.set('before', history.at(-1).id)
      const rows = await api(
        `/api/tasks/${encodeURIComponent(task.id)}/executions?${query}`,
      )
      setHistory((current) => (more ? [...current, ...rows] : rows))
      setHasMore(rows.length === 20)
    } catch (err) {
      if (!background) setError(err.message)
    } finally {
      setHistoryLoading(false)
    }
  }

  useEffect(() => {
    if (['all', 'executions'].includes(activeTab) && history.length <= 20 && !historyLoading) {
      void loadHistory(false, history.length > 0)
    }
  }, [task.id, task.current_execution_id, activeTab, executionRevision])

  useEffect(() => {
    if (!executionRevision) return undefined
    if (dialog !== 'execution' || !execution?.id || executionBusy) return undefined
    const controller = new AbortController()
    const id = execution.id
    const options = { signal: controller.signal }
    api(`/api/executions/${encodeURIComponent(id)}`, options)
      .then(async (detail) => {
        if (controller.signal.aborted) return
        setExecution(detail)
        const metrics = await fetchExecutionMetrics(id, options)
        if (controller.signal.aborted) return
        setExecutionProgress(metrics.progress)
        setExecutionAnalysis(metrics.analysis)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [task.id, executionRevision, activeTab, dialog, execution?.id, executionBusy])

  function edit(kind) {
    setError('')
    setForm({
      revision: task.revision,
      title: task.title,
      description: task.description,
      priority: task.priority,
      due_at: toLocalDateTime(task.due_at),
      assigned_to: task.assigned_to,
      reviewer_id: task.reviewer_id,
    })
    setDialog(kind)
  }

  async function save(event) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const assignment = dialog === 'assignment'
      if (assignment && !assignmentReady) throw new Error(assignmentCredentialHint(assignmentRequirement) || 'Choose an eligible assignee.')
      const body = assignment
        ? {
            revision: form.revision,
            assigned_to: form.assigned_to,
            reviewer_id: task.source_execution_id ? form.assigned_to : form.reviewer_id,
          }
        : {
            revision: form.revision,
            title: form.title.trim(),
            description: form.description,
            priority: form.priority,
            due_at: form.due_at ? new Date(form.due_at).toISOString() : null,
          }
      onChange(
        await api(
          `/api/tasks/${encodeURIComponent(task.id)}${assignment ? '/assignment' : ''}`,
          { method: 'PUT', body: JSON.stringify(body) },
        ),
      )
      setDialog('')
      setNotice(assignment ? 'Task assignment updated.' : 'Task details saved.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function upload(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || busy) return
    setBusy(true)
    setError('')
    try {
      if (!file.size) throw new Error('Choose a non-empty file.')
      const query = new URLSearchParams({
        revision: String(task.revision),
        filename: file.name,
      })
      onChange(
        await api(
          `/api/tasks/${encodeURIComponent(task.id)}/attachments?${query}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: file,
          },
        ),
      )
      setNotice('Attachment uploaded.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function download(file) {
    setError('')
    try {
      const blob = await api(
        `/api/tasks/${encodeURIComponent(task.id)}/attachments/${encodeURIComponent(file.id)}`,
        { responseType: 'blob' },
      )
      downloadBlob(blob, file.filename)
    } catch (err) {
      setError(err.message)
    }
  }

  async function remove() {
    setBusy(true)
    setError('')
    try {
      onChange(
        await api(
          `/api/tasks/${encodeURIComponent(task.id)}/attachments/${encodeURIComponent(form.id)}`,
          {
            method: 'DELETE',
            body: JSON.stringify({ revision: task.revision }),
          },
        ),
      )
      onSelectAttachments(selectedAttachments.filter((id) => id !== form.id))
      setDialog('')
      setNotice('Attachment deleted.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function showExecution(id) {
    setError('')
    setExecutionProgress(null)
    setExecutionAnalysis(null)
    try {
      const detail = await api(`/api/executions/${encodeURIComponent(id)}`)
      setExecution(detail)
      setDialog('execution')
      await loadExecutionMetrics(id)
    } catch (err) {
      setError(err.message)
    }
  }

  async function loadExecutionMetrics(id = execution?.id) {
    if (!id) return
    setExecutionBusy(true)
    setError('')
    const metrics = await fetchExecutionMetrics(id)
    setExecutionProgress(metrics.progress)
    setExecutionAnalysis(metrics.analysis)
    if (metrics.error) setError(metrics.error)
    setExecutionBusy(false)
  }

  async function cancelExecution() {
    if (!allows(execution, 'cancel') || executionBusy) return
    setExecutionBusy(true)
    setError('')
    try {
      const updated = await requestCancelExecution(execution)
      setExecution(updated)
      await loadExecutionMetrics(updated.id)
      if (task.id)
        onChange(await api(`/api/tasks/${encodeURIComponent(task.id)}`))
      await loadHistory()
    } catch (err) {
      setError(err.message)
    } finally {
      setExecutionBusy(false)
    }
  }

  async function retryExecution() {
    if (!allows(execution, 'retry') || executionBusy) return
    setExecutionBusy(true)
    setError('')
    try {
      const retry = await requestRetryExecution(execution, task.revision)
      setExecution(retry)
      await loadExecutionMetrics(retry.id)
      if (task.id)
        onChange(await api(`/api/tasks/${encodeURIComponent(task.id)}`))
      await loadHistory()
      setRetryConfirmationOpen(false)
    } catch (err) {
      setError(err.message)
    } finally {
      setExecutionBusy(false)
    }
  }

  return (
    <div className="task-details-tools">
      {allows(task, 'edit') && ['all', 'overview'].includes(activeTab) && (
        <div className="workspace-task-review-actions task-management-actions">
          <button
            className="button button-outline"
            type="button"
            disabled={busy}
            onClick={() => edit('details')}
          >
            Edit task
          </button>
          {allows(task, 'assign') && <button
            className="button button-outline"
            type="button"
            disabled={busy}
            onClick={() => edit('assignment')}
          >
            Reassign
          </button>}
        </div>
      )}
      {!dialog && error && (
        <div className="form-alert" role="alert">
          {error}
        </div>
      )}
      {notice && <div role="status">{notice}</div>}
      <section
        className="task-tools-section"
        hidden={!['all', 'attachments'].includes(activeTab)}
      >
        <h4>Attachments</h4>
        {attachmentAccess && (
          <label className="task-upload-label">
            Upload attachment
            <input
              type="file"
              disabled={busy || task.attachments?.length >= 20}
              onChange={upload}
            />
          </label>
        )}
        {!task.attachments?.length && <p>No attachments.</p>}
        {(task.attachments || []).map((file) => (
          <div className="task-attachment-row" key={file.id}>
            {allows(task, 'submit') && (
                <input
                  type="checkbox"
                  aria-label={`Include ${file.filename} in submission`}
                  disabled={busy}
                  checked={selectedAttachments.includes(file.id)}
                  onChange={(event) =>
                    onSelectAttachments(
                      event.target.checked
                        ? [...selectedAttachments, file.id]
                        : selectedAttachments.filter((id) => id !== file.id),
                    )
                  }
                />
              )}
            <button
              className="text-button"
              type="button"
              onClick={() => download(file)}
            >
              {file.filename}
            </button>
            <small>
              {Math.ceil(file.size / 1024)} KB
              {submittedIds.has(file.id) ? ' · Submitted' : ''}
            </small>
            {allows(file, 'delete') && (
                <button
                  className="text-button"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setForm(file)
                    setError('')
                    setDialog('delete')
                  }}
                >
                  Delete
                </button>
              )}
          </div>
        ))}
        {allows(task, 'submit') &&
          !!task.attachments?.length && (
            <small>
              Select attachments to include when submitting for review.
            </small>
          )}
      </section>
      <section
        className="task-tools-section"
        hidden={!['all', 'executions'].includes(activeTab)}
      >
        <div className="workspace-task-review-actions">
          <h4>Execution history</h4>
        </div>
        {!history.length && (
          <p>
            {historyLoading ? 'Loading executions...' : 'No executions yet.'}
          </p>
        )}
        {history.map((run) => (
          <div className="task-execution-row" key={run.id}>
            <span>{formatDateTime(run.created_at)}</span>
            <strong>{run.status.replaceAll('_', ' ')}</strong>
            {run.error_code && <small>{run.error_code}</small>}
            <button
              className="text-button"
              type="button"
              onClick={() => showExecution(run.id)}
            >
              View result
            </button>
          </div>
        ))}
        {hasMore && (
          <button
            className="text-button"
            type="button"
            disabled={historyLoading}
            onClick={() => loadHistory(true)}
          >
            Load more executions
          </button>
        )}
      </section>
      {dialog && (
        <DialogShell
          title={
            dialog === 'details'
              ? 'Edit task'
              : dialog === 'assignment'
                ? 'Reassign task'
                : dialog === 'delete'
                  ? 'Delete attachment?'
                  : 'Execution result'
          }
          onClose={() => {
            if (!busy) setDialog('')
          }}
        >
          {['details', 'assignment'].includes(dialog) ? (
            <form className="modal-form workspace-action-form" onSubmit={save}>
              {dialog === 'details' ? (
                <>
                  <label className="form-field">
                    Title
                    <input
                      className="form-control"
                      required
                      maxLength={200}
                      value={form.title}
                      onChange={(event) =>
                        setForm({ ...form, title: event.target.value })
                      }
                    />
                  </label>
                  <label className="form-field">
                    Description
                    <textarea
                      className="form-control"
                      maxLength={5000}
                      rows={3}
                      value={form.description}
                      onChange={(event) =>
                        setForm({ ...form, description: event.target.value })
                      }
                    />
                  </label>
                  <label className="form-field">
                    Priority
                    <select
                      className="form-control"
                      value={form.priority}
                      onChange={(event) =>
                        setForm({ ...form, priority: event.target.value })
                      }
                    >
                      {['low', 'medium', 'high', 'urgent'].map((value) => (
                        <option key={value}>{value}</option>
                      ))}
                    </select>
                  </label>
                  <label className="form-field">
                    Due date
                    <input
                      className="form-control"
                      type="datetime-local"
                      value={form.due_at}
                      onChange={(event) =>
                        setForm({ ...form, due_at: event.target.value })
                      }
                    />
                  </label>
                </>
              ) : (
                <>
                  <label className="form-field">
                    Assignee
                    <select
                      className="form-control"
                      required
                      disabled={typeof assignmentRequirement !== 'boolean'}
                      value={assignmentReady ? form.assigned_to : ''}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          assigned_to: event.target.value,
                          reviewer_id:
                            form.reviewer_id === event.target.value
                              ? ''
                              : form.reviewer_id,
                        })
                      }
                    >
                      <option value="">Choose member</option>
                      {assignees.map((member) => (
                        <option key={member.user_id} value={member.user_id}>
                          {member.name || member.email}
                        </option>
                      ))}
                    </select>
                  </label>
                  {assignmentCredentialHint(assignmentRequirement) && <p className="muted" role="status">{assignmentCredentialHint(assignmentRequirement)}</p>}
                  {!task.source_execution_id && (
                    <label className="form-field">
                      Reviewer
                      <select
                        className="form-control"
                        required
                        value={form.reviewer_id}
                        onChange={(event) =>
                          setForm({ ...form, reviewer_id: event.target.value })
                        }
                      >
                        <option value="">Choose reviewer</option>
                        {reviewers
                          .filter((member) => member.user_id !== form.assigned_to)
                          .map((member) => (
                            <option key={member.user_id} value={member.user_id}>
                              {member.name || member.email}
                            </option>
                          ))}
                      </select>
                    </label>
                  )}
                  <p>
                    {task.source_execution_id ? 'Changing the assignee returns the task to Pending.' : 'Changing the assignee returns the task to Pending and clears its current execution.'}
                  </p>
                </>
              )}
              <FormFeedback error={error} />
              <div className="modal-actions">
                <button
                  className="button button-subtle button-compact"
                  type="button"
                  disabled={busy}
                  onClick={() => setDialog('')}
                >
                  Cancel
                </button>
                <button
                  className="button button-primary button-compact"
                  disabled={busy || (dialog === 'assignment' && !assignmentReady)}
                >
                  {busy ? 'Saving...' : 'Save changes'}
                </button>
              </div>
            </form>
          ) : dialog === 'delete' ? (
            <div className="modal-form workspace-action-form">
              <p>
                Delete <strong>{form.filename}</strong>?
              </p>
              <FormFeedback error={error} />
              <div className="modal-actions">
                <button
                  className="button button-subtle button-compact"
                  disabled={busy}
                  onClick={() => setDialog('')}
                >
                  Keep attachment
                </button>
                <button
                  className="button button-danger button-compact"
                  disabled={busy}
                  onClick={remove}
                >
                  {busy ? 'Deleting...' : 'Delete attachment'}
                </button>
              </div>
            </div>
          ) : (
            <div className="modal-form workspace-action-form">
              <p>
                Status: <strong>{execution?.status === 'waiting_for_input' ? 'Waiting for input' : execution?.status === 'waiting_for_approval' ? 'Waiting for approval' : execution?.status}</strong>
              </p>
              <div className="modal-actions">
                {allows(execution, 'cancel') && (
                    <button
                      className="button button-danger button-compact"
                      type="button"
                      disabled={executionBusy}
                      onClick={cancelExecution}
                    >
                      Cancel execution
                    </button>
                  )}
                {allows(execution, 'retry') && (
                    <button
                      className="button button-primary button-compact"
                      type="button"
                      disabled={executionBusy}
                      onClick={() => setRetryConfirmationOpen(true)}
                    >
                      Retry execution
                    </button>
                  )}
              </div>
              <FormFeedback error={error} />
              <ExecutionDetails
                execution={execution}
                progress={executionProgress}
                analysis={executionAnalysis}
              />
            </div>
          )}
        </DialogShell>
      )}
      {retryConfirmationOpen && (
        <ExecutionRetryDialog
          busy={executionBusy}
          error={error}
          onClose={() => setRetryConfirmationOpen(false)}
          onConfirm={retryExecution}
        />
      )}
    </div>
  )
}
