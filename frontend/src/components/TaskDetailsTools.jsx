import React, { useEffect, useState } from 'react'
import { api } from '../api'
import { DialogShell } from './DialogShell'

function localDate(value) {
  if (!value) return ''
  const date = new Date(value)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16)
}

export function TaskDetailsTools({
  task,
  canManage,
  canWork,
  canExecuteWorkflow = false,
  userId,
  assignees,
  reviewers,
  busy,
  setBusy,
  onChange,
  selectedAttachments,
  onSelectAttachments,
  activeTab = 'all',
}) {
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
  const terminal = ['completed', 'cancelled'].includes(task.status)
  const active = task.active_execution_count > 0
  const attachmentAccess =
    !terminal &&
    !active &&
    ['pending', 'in_progress', 'changes_requested'].includes(task.status) &&
    (canManage || (canWork && task.assigned_to === userId))
  const submittedIds = new Set(
    (task.submissions || []).flatMap((item) => item.attachment_ids || []),
  )

  async function loadHistory(more = false) {
    setHistoryLoading(true)
    setError('')
    try {
      const query = new URLSearchParams({ limit: '20' })
      if (more && history.length) query.set('before', history.at(-1).id)
      const rows = await api(
        `/api/tasks/${encodeURIComponent(task.id)}/executions?${query}`,
      )
      setHistory((current) => (more ? [...current, ...rows] : rows))
      setHasMore(rows.length === 20)
    } catch (err) {
      setError(err.message)
    } finally {
      setHistoryLoading(false)
    }
  }

  useEffect(() => {
    void loadHistory()
  }, [task.id, task.current_execution_id])

  function edit(kind) {
    setError('')
    setForm({
      title: task.title,
      description: task.description,
      priority: task.priority,
      due_at: localDate(task.due_at),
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
      const body = assignment
        ? {
            revision: task.revision,
            assigned_to: form.assigned_to,
            reviewer_id: form.reviewer_id,
          }
        : {
            revision: task.revision,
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
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = file.filename
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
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
    const path = `/api/executions/${encodeURIComponent(id)}`
    const [progress, analysis] = await Promise.allSettled([
      api(`${path}/progress`),
      api(`${path}/analysis`),
    ])
    if (progress.status === 'fulfilled') setExecutionProgress(progress.value)
    if (analysis.status === 'fulfilled') setExecutionAnalysis(analysis.value)
    const failed = [progress, analysis].find(
      (item) => item.status === 'rejected',
    )
    if (failed)
      setError(failed.reason?.message || 'Could not load execution metrics.')
    setExecutionBusy(false)
  }

  async function cancelExecution() {
    if (!execution || executionBusy) return
    setExecutionBusy(true)
    setError('')
    try {
      const updated = await api(
        `/api/executions/${encodeURIComponent(execution.id)}/cancel`,
        {
          method: 'POST',
          body: JSON.stringify({ revision: execution.revision }),
        },
      )
      setExecution(updated)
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
    if (!execution || executionBusy) return
    if (
      !window.confirm(
        'Retry this execution from the beginning? Completed steps will run again and external effects may repeat.',
      )
    )
      return
    setExecutionBusy(true)
    setError('')
    try {
      const retry = await api(
        `/api/executions/${encodeURIComponent(execution.id)}/retry`,
        {
          method: 'POST',
          body: JSON.stringify({
            revision: execution.revision,
            task_revision: execution.task_id ? task.revision : undefined,
            request_key:
              globalThis.crypto?.randomUUID?.().replaceAll('-', '') ||
              `${Date.now()}retry`,
          }),
        },
      )
      setExecution(retry)
      if (task.id)
        onChange(await api(`/api/tasks/${encodeURIComponent(task.id)}`))
      await loadHistory()
    } catch (err) {
      setError(err.message)
    } finally {
      setExecutionBusy(false)
    }
  }

  return (
    <div className="task-details-tools">
      {canManage && !terminal && ['all', 'overview'].includes(activeTab) && (
        <div className="workspace-task-review-actions task-management-actions">
          <button
            className="button button-outline"
            type="button"
            disabled={busy}
            onClick={() => edit('details')}
          >
            Edit task
          </button>
          <button
            className="button button-outline"
            type="button"
            disabled={busy || active}
            onClick={() => edit('assignment')}
          >
            Reassign
          </button>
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
            {canWork &&
              task.assigned_to === userId &&
              task.status === 'in_progress' && (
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
            {attachmentAccess &&
              !submittedIds.has(file.id) &&
              (canManage || file.uploaded_by === userId) && (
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
        {canWork &&
          task.assigned_to === userId &&
          task.status === 'in_progress' &&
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
          <button
            className="text-button"
            type="button"
            disabled={historyLoading}
            onClick={() => loadHistory()}
          >
            Refresh history
          </button>
        </div>
        {!history.length && (
          <p>
            {historyLoading ? 'Loading executions...' : 'No executions yet.'}
          </p>
        )}
        {history.map((run) => (
          <div className="task-execution-row" key={run.id}>
            <span>{new Date(run.created_at).toLocaleString()}</span>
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
                  <label>
                    Title
                    <input
                      required
                      maxLength={200}
                      value={form.title}
                      onChange={(event) =>
                        setForm({ ...form, title: event.target.value })
                      }
                    />
                  </label>
                  <label>
                    Description
                    <textarea
                      maxLength={5000}
                      rows={3}
                      value={form.description}
                      onChange={(event) =>
                        setForm({ ...form, description: event.target.value })
                      }
                    />
                  </label>
                  <label>
                    Priority
                    <select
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
                  <label>
                    Due date
                    <input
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
                  <label>
                    Assignee
                    <select
                      required
                      value={form.assigned_to}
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
                  <label>
                    Reviewer
                    <select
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
                  <p>
                    Changing the assignee returns the task to Pending and clears
                    its current execution.
                  </p>
                </>
              )}
              {error && (
                <div className="form-alert" role="alert">
                  {error}
                </div>
              )}
              <div className="modal-actions">
                <button
                  className="button button-subtle"
                  type="button"
                  disabled={busy}
                  onClick={() => setDialog('')}
                >
                  Cancel
                </button>
                <button className="button button-primary" disabled={busy}>
                  {busy ? 'Saving...' : 'Save changes'}
                </button>
              </div>
            </form>
          ) : dialog === 'delete' ? (
            <div className="modal-form workspace-action-form">
              <p>
                Delete <strong>{form.filename}</strong>?
              </p>
              {error && (
                <div className="form-alert" role="alert">
                  {error}
                </div>
              )}
              <div className="modal-actions">
                <button
                  className="button button-subtle"
                  disabled={busy}
                  onClick={() => setDialog('')}
                >
                  Keep attachment
                </button>
                <button
                  className="button button-danger"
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
                Status: <strong>{execution?.status}</strong>
              </p>
              <div className="modal-actions">
                <button
                  className="button button-outline"
                  type="button"
                  disabled={executionBusy}
                  onClick={() => loadExecutionMetrics()}
                >
                  {executionBusy ? 'Refreshing…' : 'Refresh progress'}
                </button>
                {canExecuteWorkflow &&
                  ['queued', 'running'].includes(execution?.status) && (
                    <button
                      className="button button-danger"
                      type="button"
                      disabled={executionBusy}
                      onClick={cancelExecution}
                    >
                      Cancel execution
                    </button>
                  )}
                {execution?.task_id &&
                  canWork &&
                  task.assigned_to === userId &&
                  ['failed', 'cancelled'].includes(execution?.status) && (
                    <button
                      className="button button-primary"
                      type="button"
                      disabled={executionBusy}
                      onClick={retryExecution}
                    >
                      Retry execution
                    </button>
                  )}
              </div>
              {error && (
                <div className="form-alert" role="alert">
                  {error}
                </div>
              )}
              {execution?.error_code && (
                <div className="form-alert">{execution.error_code}</div>
              )}
              {executionProgress && (
                <section className="execution-metrics">
                  <strong>Progress</strong>
                  <p>
                    {executionProgress.completed_nodes ?? 0} /{' '}
                    {executionProgress.total_nodes ?? 0} completed ·{' '}
                    {executionProgress.running_nodes ?? 0} running ·{' '}
                    {executionProgress.pending_nodes ?? 0} pending ·{' '}
                    {executionProgress.failed_nodes ?? 0} failed
                  </p>
                  {executionProgress.remaining_expected_ms != null && (
                    <small>
                      Estimated remaining:{' '}
                      {(executionProgress.remaining_expected_ms / 1000).toFixed(
                        1,
                      )}
                      s
                    </small>
                  )}
                  {executionProgress.warnings?.map((warning, index) => (
                    <small key={index}>{warning}</small>
                  ))}
                </section>
              )}
              {executionAnalysis && (
                <section className="execution-metrics">
                  <strong>Duration analysis</strong>
                  <p>
                    Measured turnaround:{' '}
                    {executionAnalysis.actual_turnaround_ms == null
                      ? 'Pending'
                      : `${(executionAnalysis.actual_turnaround_ms / 1000).toFixed(2)}s`}
                  </p>
                  {executionAnalysis.estimate?.turnaround?.expected_ms !=
                    null && (
                    <small>
                      Estimate:{' '}
                      {(
                        executionAnalysis.estimate.turnaround.expected_ms / 1000
                      ).toFixed(2)}
                      s
                    </small>
                  )}
                </section>
              )}
              {execution?.nodes?.map((node) => (
                <details key={node.node_id}>
                  <summary>
                    {node.node_id} · {node.status}
                  </summary>
                  {node.error_code && <p>{node.error_code}</p>}
                  <pre className="task-json-output">
                    {JSON.stringify(node.outputs, null, 2)}
                  </pre>
                </details>
              ))}
            </div>
          )}
        </DialogShell>
      )}
    </div>
  )
}
