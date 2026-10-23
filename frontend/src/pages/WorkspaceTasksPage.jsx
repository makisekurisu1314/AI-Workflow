import React, { useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import { Icon } from '../components/Icon'
import { Pagination } from '../components/Pagination'

const pageSize = 8

function displayDate(value) {
  if (!value) return 'No due date'
  return new Date(value).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
}

function label(value = '') {
  return value
    .replaceAll('_', ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
}

export default function WorkspaceTasksPage({
  workspaceId,
  workflows,
  members,
  userId,
  canManage,
  canWork,
  canReview,
}) {
  const [tasks, setTasks] = useState([])
  const [roles, setRoles] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [filter, setFilter] = useState('all')
  const [page, setPage] = useState(1)
  const [selectedId, setSelectedId] = useState('')
  const [selectedTask, setSelectedTask] = useState(null)
  const [executionStatus, setExecutionStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [entryChoices, setEntryChoices] = useState([])
  const [entryChoice, setEntryChoice] = useState('')
  const [runTask, setRunTask] = useState(null)
  const [runInput, setRunInput] = useState('{}')
  const [result, setResult] = useState('')
  const [feedback, setFeedback] = useState('')
  const [createForm, setCreateForm] = useState({
    title: '',
    description: '',
    workflow_id: '',
    assigned_to: '',
    reviewer_id: '',
    priority: 'medium',
    due_at: '',
  })

  const publishedWorkflows = useMemo(
    () => workflows.filter((workflow) => workflow.published_version),
    [workflows],
  )
  const taskAssignees = members.filter((member) => {
    const permissions =
      roles.find((role) => role.id === member.role_id)?.permissions || []
    return (
      permissions.includes('tasks.work') &&
      permissions.includes('workflows.read')
    )
  })
  const taskReviewers = members.filter((member) => {
    const permissions =
      roles.find((role) => role.id === member.role_id)?.permissions || []
    return (
      permissions.includes('tasks.review') &&
      permissions.includes('workflows.read')
    )
  })

  async function loadTasks() {
    setLoading(true)
    setError('')
    try {
      const items = await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/tasks?limit=100`,
      )
      setTasks(items || [])
    } catch (err) {
      setError(
        err.code === 'TASK_FORBIDDEN'
          ? 'Your role needs workflows.read and at least one task permission (tasks.manage, tasks.work, or tasks.review) to access this tab.'
          : err.message,
      )
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    setSelectedId('')
    setSelectedTask(null)
    setPage(1)
    loadTasks()
  }, [workspaceId])

  useEffect(() => {
    if (!canManage) {
      setRoles([])
      return
    }
    api(`/api/workspaces/${encodeURIComponent(workspaceId)}/roles`)
      .then((items) => setRoles(items || []))
      .catch(() => setRoles([]))
  }, [workspaceId, canManage])

  const filteredTasks = tasks.filter(
    (task) => filter === 'all' || task.status === filter,
  )
  const pageCount = Math.max(1, Math.ceil(filteredTasks.length / pageSize))
  const visibleTasks = filteredTasks.slice(
    (page - 1) * pageSize,
    page * pageSize,
  )

  useEffect(() => {
    setPage((current) => Math.min(current, pageCount))
  }, [pageCount])

  async function createTask(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const workflow = publishedWorkflows.find(
        (item) => item.id === createForm.workflow_id,
      )
      if (!workflow) throw new Error('Choose a published workflow.')
      if (!createForm.assigned_to || !createForm.reviewer_id)
        throw new Error('Choose an assignee and a different reviewer.')
      await api(`/api/workspaces/${encodeURIComponent(workspaceId)}/tasks`, {
        method: 'POST',
        body: JSON.stringify({
          title: createForm.title,
          description: createForm.description,
          workflow_id: workflow.id,
          workflow_version: workflow.published_version,
          assigned_to: createForm.assigned_to,
          reviewer_id: createForm.reviewer_id,
          priority: createForm.priority,
          due_at: createForm.due_at
            ? new Date(createForm.due_at).toISOString()
            : null,
        }),
      })
      setCreateForm({
        title: '',
        description: '',
        workflow_id: '',
        assigned_to: '',
        reviewer_id: '',
        priority: 'medium',
        due_at: '',
      })
      setCreateOpen(false)
      setNotice('Task created.')
      await loadTasks()
    } catch (err) {
      setError(
        err.code === 'TASK_FORBIDDEN'
          ? 'Task creation needs tasks.manage. The assignee needs tasks.work, and the reviewer needs tasks.review. Everyone involved also needs workflows.read.'
          : err.message,
      )
    } finally {
      setBusy(false)
    }
  }

  async function openTask(task) {
    if (selectedId === task.id) {
      setSelectedId('')
      setSelectedTask(null)
      return
    }
    setSelectedId(task.id)
    setSelectedTask(null)
    setExecutionStatus('')
    setError('')
    try {
      const detail = await api(`/api/tasks/${encodeURIComponent(task.id)}`)
      setSelectedTask(detail)
      if (detail.current_execution_id) {
        const execution = await api(
          `/api/executions/${encodeURIComponent(detail.current_execution_id)}`,
        )
        setExecutionStatus(execution.status)
      }
    } catch (err) {
      setError(err.message)
    }
  }

  async function refreshSelectedTask() {
    if (!selectedId) return
    setError('')
    try {
      const detail = await api(`/api/tasks/${encodeURIComponent(selectedId)}`)
      setSelectedTask(detail)
      if (detail.current_execution_id) {
        const execution = await api(
          `/api/executions/${encodeURIComponent(detail.current_execution_id)}`,
        )
        setExecutionStatus(execution.status)
      } else {
        setExecutionStatus('')
      }
    } catch (err) {
      setError(err.message)
    }
  }

  async function prepareRun(task) {
    setBusy(true)
    setError('')
    try {
      const version = await api(
        `/api/workflows/${encodeURIComponent(task.workflow_id)}/versions/${task.workflow_version}`,
      )
      const definitions = new Map(
        (version.node_definitions || []).map((definition) => [
          `${definition.node_type}:${definition.version}`,
          definition,
        ]),
      )
      const triggers = (version.nodes || []).filter(
        (node) =>
          definitions.get(`${node.node_type}:${node.node_type_version}`)
            ?.execution?.kind === 'trigger',
      )
      setRunTask(task)
      setRunInput('{}')
      setEntryChoices(
        triggers.map((node) => ({
          id: node.id,
          name: node.name || node.node_type,
        })),
      )
      setEntryChoice(triggers.length === 1 ? triggers[0].id : '')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function startExecution(event) {
    event.preventDefault()
    if (!runTask) return
    setBusy(true)
    setError('')
    try {
      const input = JSON.parse(runInput || '{}')
      if (!input || typeof input !== 'object' || Array.isArray(input))
        throw new Error('Input must be a JSON object.')
      const execution = await api(
        `/api/tasks/${encodeURIComponent(runTask.id)}/executions`,
        {
          method: 'POST',
          body: JSON.stringify({
            revision: runTask.revision,
            request_key: crypto.randomUUID().replaceAll('-', ''),
            entry_node_id: entryChoice || null,
            input,
          }),
        },
      )
      setRunTask(null)
      setNotice(`Workflow execution started (${execution.status}).`)
      await loadTasks()
      const refreshed = await api(
        `/api/tasks/${encodeURIComponent(runTask.id)}`,
      )
      setSelectedTask(refreshed)
      setSelectedId(runTask.id)
      if (refreshed.current_execution_id) {
        const latestExecution = await api(
          `/api/executions/${encodeURIComponent(refreshed.current_execution_id)}`,
        )
        setExecutionStatus(latestExecution.status)
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function submitResult(event) {
    event.preventDefault()
    if (!selectedTask?.current_execution_id) return
    setBusy(true)
    setError('')
    try {
      const updated = await api(
        `/api/tasks/${encodeURIComponent(selectedTask.id)}/submit`,
        {
          method: 'POST',
          body: JSON.stringify({
            revision: selectedTask.revision,
            execution_id: selectedTask.current_execution_id,
            result,
            attachment_ids: [],
          }),
        },
      )
      setSelectedTask(updated)
      setResult('')
      setNotice('Task submitted for review.')
      await loadTasks()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function reviewTask(approved) {
    if (!selectedTask) return
    setBusy(true)
    setError('')
    try {
      const updated = await api(
        `/api/tasks/${encodeURIComponent(selectedTask.id)}/review`,
        {
          method: 'POST',
          body: JSON.stringify({
            revision: selectedTask.revision,
            approved,
            feedback,
          }),
        },
      )
      setSelectedTask(updated)
      setFeedback('')
      setNotice(approved ? 'Task approved.' : 'Changes requested.')
      await loadTasks()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  function memberName(id) {
    const member = members.find((item) => item.user_id === id)
    return member?.name || member?.email || 'Workspace member'
  }

  return (
    <section className="reference-section workspace-tasks-page">
      <div className="workspace-tasks-heading">
        <div>
          <h2>Tasks</h2>
          <p>
            Assign published workflows to members and review their submissions.
          </p>
        </div>
        {canManage && (
          <button
            className="button button-primary"
            type="button"
            onClick={() => setCreateOpen((open) => !open)}
          >
            <Icon name="plus" size={15} /> {createOpen ? 'Close' : 'New task'}
          </button>
        )}
      </div>

      {createOpen && (
        <form
          className="reference-card workspace-task-create"
          onSubmit={createTask}
        >
          <h3>Create a task</h3>
          <label>
            Title
            <input
              required
              maxLength={200}
              value={createForm.title}
              onChange={(event) =>
                setCreateForm({ ...createForm, title: event.target.value })
              }
            />
          </label>
          <label>
            Description
            <textarea
              rows={3}
              value={createForm.description}
              onChange={(event) =>
                setCreateForm({
                  ...createForm,
                  description: event.target.value,
                })
              }
            />
          </label>
          <div className="workspace-task-form-grid">
            <label>
              Published workflow
              <select
                required
                value={createForm.workflow_id}
                onChange={(event) =>
                  setCreateForm({
                    ...createForm,
                    workflow_id: event.target.value,
                  })
                }
              >
                <option value="">Choose workflow</option>
                {publishedWorkflows.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} · v{item.published_version}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Priority
              <select
                value={createForm.priority}
                onChange={(event) =>
                  setCreateForm({ ...createForm, priority: event.target.value })
                }
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="urgent">Urgent</option>
              </select>
            </label>
            <label>
              Assignee
              <select
                required
                value={createForm.assigned_to}
                onChange={(event) =>
                  setCreateForm({
                    ...createForm,
                    assigned_to: event.target.value,
                  })
                }
              >
                <option value="">Choose member</option>
                {taskAssignees.map((item) => (
                  <option key={item.user_id} value={item.user_id}>
                    {item.name || item.email}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Reviewer
              <select
                required
                value={createForm.reviewer_id}
                onChange={(event) =>
                  setCreateForm({
                    ...createForm,
                    reviewer_id: event.target.value,
                  })
                }
              >
                <option value="">Choose reviewer</option>
                {taskReviewers
                  .filter((item) => item.user_id !== createForm.assigned_to)
                  .map((item) => (
                    <option key={item.user_id} value={item.user_id}>
                      {item.name || item.email}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Due date
              <input
                type="datetime-local"
                value={createForm.due_at}
                onChange={(event) =>
                  setCreateForm({ ...createForm, due_at: event.target.value })
                }
              />
            </label>
          </div>
          {!publishedWorkflows.length && (
            <p className="muted">
              Publish a workflow before assigning it as a task.
            </p>
          )}
          {(!taskAssignees.length || !taskReviewers.length) && (
            <p className="muted">
              Choose members with task work and review permissions before
              creating a task.
            </p>
          )}
          <button
            className="button button-primary"
            disabled={
              busy ||
              !publishedWorkflows.length ||
              !taskAssignees.length ||
              !taskReviewers.length
            }
          >
            {busy ? 'Creating…' : 'Create task'}
          </button>
        </form>
      )}

      {error && (
        <p className="form-alert" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="workspace-task-notice" role="status">
          {notice}
        </p>
      )}

      <div className="workspace-tasks-toolbar">
        <div className="filter-tabs">
          {[
            'all',
            'pending',
            'in_progress',
            'pending_review',
            'changes_requested',
            'completed',
            'cancelled',
          ].map((status) => (
            <button
              key={status}
              className={filter === status ? 'selected' : ''}
              type="button"
              onClick={() => {
                setFilter(status)
                setPage(1)
              }}
            >
              {label(status)}
            </button>
          ))}
        </div>
        <button className="text-button" type="button" onClick={loadTasks}>
          Refresh
        </button>
      </div>

      <div className="workspace-task-list">
        {loading ? (
          <div className="reference-empty">Loading tasks…</div>
        ) : (
          visibleTasks.map((task) => (
            <article
              className={`reference-card workspace-task-card ${selectedId === task.id ? 'is-expanded' : ''}`}
              key={task.id}
            >
              <button
                className="workspace-task-summary"
                type="button"
                onClick={() => openTask(task)}
              >
                <span className="workspace-task-icon">
                  <Icon name="grid" size={18} />
                </span>
                <span className="workspace-task-copy">
                  <strong>{task.title}</strong>
                  <small>
                    {workflows.find((item) => item.id === task.workflow_id)
                      ?.name || 'Workflow'}{' '}
                    · v{task.workflow_version} · Assigned to{' '}
                    {memberName(task.assigned_to)}
                  </small>
                </span>
                <span className={`workspace-task-status status-${task.status}`}>
                  {label(task.status)}
                </span>
                <small
                  className={
                    task.overdue
                      ? 'workspace-task-overdue'
                      : 'workspace-task-due'
                  }
                >
                  {task.overdue ? 'Overdue · ' : ''}
                  {displayDate(task.due_at)}
                </small>
              </button>
              {selectedId === task.id && selectedTask && (
                <div className="workspace-task-detail">
                  <p>
                    {selectedTask.description || 'No description provided.'}
                  </p>
                  <button
                    className="text-button workspace-task-refresh"
                    type="button"
                    onClick={refreshSelectedTask}
                  >
                    Refresh task details
                  </button>
                  <div className="workspace-task-meta">
                    <span>
                      Reviewer: {memberName(selectedTask.reviewer_id)}
                    </span>
                    <span>Priority: {label(selectedTask.priority)}</span>
                    <span>Created: {displayDate(selectedTask.created_at)}</span>
                  </div>
                  {selectedTask.submissions?.map((submission) => (
                    <div
                      className="workspace-task-submission"
                      key={submission.execution_id}
                    >
                      <strong>Submission</strong>
                      <p>{submission.result}</p>
                      {submission.feedback && (
                        <small>Reviewer feedback: {submission.feedback}</small>
                      )}
                    </div>
                  ))}
                  {canWork &&
                    selectedTask.assigned_to === userId &&
                    ['pending', 'changes_requested'].includes(
                      selectedTask.status,
                    ) && (
                      <button
                        className="button button-outline"
                        type="button"
                        disabled={busy}
                        onClick={() => prepareRun(selectedTask)}
                      >
                        Run workflow
                      </button>
                    )}
                  {runTask?.id === selectedTask.id && (
                    <form
                      className="workspace-task-action-form"
                      onSubmit={startExecution}
                    >
                      {entryChoices.length > 1 && (
                        <label>
                          Workflow entry
                          <select
                            required
                            value={entryChoice}
                            onChange={(event) =>
                              setEntryChoice(event.target.value)
                            }
                          >
                            <option value="">Choose trigger</option>
                            {entryChoices.map((entry) => (
                              <option key={entry.id} value={entry.id}>
                                {entry.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      <label>
                        Workflow input (JSON)
                        <textarea
                          rows={3}
                          value={runInput}
                          onChange={(event) => setRunInput(event.target.value)}
                        />
                      </label>
                      <button
                        className="button button-primary"
                        disabled={
                          busy || (entryChoices.length > 1 && !entryChoice)
                        }
                      >
                        {busy ? 'Starting…' : 'Start workflow'}
                      </button>
                    </form>
                  )}
                  {canWork &&
                    selectedTask.assigned_to === userId &&
                    selectedTask.status === 'in_progress' && (
                      <form
                        className="workspace-task-action-form"
                        onSubmit={submitResult}
                      >
                        <label>
                          Result
                          <textarea
                            required
                            rows={3}
                            value={result}
                            onChange={(event) => setResult(event.target.value)}
                          />
                        </label>
                        {executionStatus && executionStatus !== 'completed' && (
                          <small>
                            Workflow execution is {label(executionStatus)}.
                            Refresh task details when it completes.
                          </small>
                        )}
                        <button
                          className="button button-primary"
                          disabled={busy || executionStatus !== 'completed'}
                        >
                          {busy ? 'Submitting…' : 'Submit for review'}
                        </button>
                      </form>
                    )}
                  {canReview &&
                    selectedTask.reviewer_id === userId &&
                    selectedTask.status === 'pending_review' && (
                      <div className="workspace-task-action-form">
                        <label>
                          Review feedback
                          <textarea
                            rows={3}
                            value={feedback}
                            onChange={(event) =>
                              setFeedback(event.target.value)
                            }
                          />
                        </label>
                        <div className="workspace-task-review-actions">
                          <button
                            className="button button-outline"
                            type="button"
                            disabled={busy}
                            onClick={() => reviewTask(false)}
                          >
                            Request changes
                          </button>
                          <button
                            className="button button-primary"
                            type="button"
                            disabled={busy}
                            onClick={() => reviewTask(true)}
                          >
                            Approve
                          </button>
                        </div>
                      </div>
                    )}
                </div>
              )}
            </article>
          ))
        )}
        {!loading && !filteredTasks.length && (
          <div className="reference-empty">No tasks match this status.</div>
        )}
      </div>
      {filteredTasks.length > pageSize && (
        <Pagination
          page={page}
          pageCount={pageCount}
          onPageChange={setPage}
          ariaLabel="Task pages"
          className="workspace-tasks-pagination"
          caption={`Showing ${(page - 1) * pageSize + 1} to ${Math.min(page * pageSize, filteredTasks.length)} of ${filteredTasks.length} tasks`}
        />
      )}
    </section>
  )
}
