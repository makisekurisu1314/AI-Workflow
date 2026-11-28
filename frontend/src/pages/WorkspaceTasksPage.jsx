import { FilterCheckbox } from '../components/FilterCheckbox'
import { FormFeedback } from '../components/FormFeedback'
import { createRequestKey } from '../utils/requestKey'
import { parseJsonObject } from '../utils/json'
import { formatDateTime, formatDate, titleCase as label } from '../utils/format'
import { ConfirmationDialog } from '../components/ConfirmationDialog'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import { Icon } from '../components/Icon'
import { Pagination } from '../components/Pagination'
import { DialogShell } from '../components/DialogShell'
import { TaskDetailsTools } from '../components/TaskDetailsTools'
import { LoadingState } from '../components/LoadingState'
import { useDelayedLoading } from '../hooks/useDelayedLoading'
import { ToggleSwitch } from '../components/ToggleSwitch'

const pageSize = 8

const displayDate = (value) => formatDate(value, 'No due date')

export default function WorkspaceTasksPage({
  workspaceId,
  workflows,
  members,
  userId,
  canManage,
  canWork,
  canExecuteWorkflow = false,
  canReview,
  onOpenWorkflow,
}) {
  const [tasks, setTasks] = useState([])
  const [roles, setRoles] = useState([])
  const [loading, setLoading] = useState(true)
  const showLoading = useDelayedLoading(loading)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [filter, setFilter] = useState('all')
  const [page, setPage] = useState(1)
  const [selectedId, setSelectedId] = useState('')
  const [selectedTask, setSelectedTask] = useState(null)
  const [detailTab, setDetailTab] = useState('overview')
  const detailRequest = useRef(0)
  const [executionStatus, setExecutionStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [taskToCancel, setTaskToCancel] = useState(null)
  const [cancelError, setCancelError] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [createError, setCreateError] = useState('')
  const [batchCreate, setBatchCreate] = useState(false)
  const [batchAssignees, setBatchAssignees] = useState([])
  const [batchAssigneeSearch, setBatchAssigneeSearch] = useState('')
  const batchRequest = useRef(null)
  const listRequest = useRef(0)
  const [listScope, setListScope] = useState('workspace')
  const [search, setSearch] = useState('')
  const [priorityFilter, setPriorityFilter] = useState('')
  const [overdueOnly, setOverdueOnly] = useState(false)
  const [moreTasks, setMoreTasks] = useState(false)
  const [selectedAttachments, setSelectedAttachments] = useState([])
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

  async function loadTasks(more = false) {
    more = more === true
    const request = ++listRequest.current
    setLoading(true)
    setError('')
    try {
      const query = new URLSearchParams({ limit: '100' })
      if (listScope !== 'workspace') {
        query.set('workspace_id', workspaceId)
        query.set('role', listScope)
      }
      if (filter !== 'all') query.set('status', filter)
      if (search.trim()) query.set('q', search.trim())
      if (priorityFilter) query.set('priority', priorityFilter)
      if (overdueOnly) query.set('overdue', 'true')
      if (more && tasks.length) query.set('before', tasks.at(-1).id)
      const path =
        listScope === 'workspace'
          ? `/api/workspaces/${encodeURIComponent(workspaceId)}/tasks`
          : '/api/tasks/my'
      const items = await api(`${path}?${query}`)
      if (request !== listRequest.current) return
      setTasks((current) =>
        more ? [...current, ...(items || [])] : items || [],
      )
      setMoreTasks(items?.length === 100)
    } catch (err) {
      if (request !== listRequest.current) return
      setError(
        err.code === 'TASK_FORBIDDEN'
          ? 'Your role needs workflows.read and at least one task permission (tasks.manage, tasks.work, or tasks.review) to access this tab.'
          : err.message,
      )
    } finally {
      if (request === listRequest.current) setLoading(false)
    }
  }

  useEffect(() => {
    setSelectedId('')
    setSelectedTask(null)
    setTaskToCancel(null)
    setCancelError('')
    setPage(1)
    setSelectedAttachments([])
    const timer = setTimeout(() => loadTasks(), 250)
    return () => {
      clearTimeout(timer)
      listRequest.current += 1
    }
  }, [workspaceId, listScope, filter, search, priorityFilter, overdueOnly])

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
    setCreateError('')
    try {
      const workflow = publishedWorkflows.find(
        (item) => item.id === createForm.workflow_id,
      )
      if (!workflow) throw new Error('Choose a published workflow.')
      if (batchCreate && (!batchAssignees.length || batchAssignees.length > 25))
        throw new Error('Choose between 1 and 25 assignees.')
      if ((!batchCreate && !createForm.assigned_to) || !createForm.reviewer_id)
        throw new Error('Choose an assignee and a different reviewer.')
      if (
        (batchCreate ? batchAssignees : [createForm.assigned_to]).includes(
          createForm.reviewer_id,
        )
      )
        throw new Error('The reviewer must be different from every assignee.')
      const payload = {
        title: createForm.title,
        description: createForm.description,
        workflow_id: workflow.id,
        workflow_version: workflow.published_version,
        reviewer_id: createForm.reviewer_id,
        priority: createForm.priority,
        due_at: createForm.due_at
          ? new Date(createForm.due_at).toISOString()
          : null,
      }
      if (batchCreate) {
        payload.assignee_ids = batchAssignees
        const signature = JSON.stringify(payload)
        if (batchRequest.current?.signature !== signature)
          batchRequest.current = {
            signature,
            key: createRequestKey(),
          }
        payload.request_key = batchRequest.current.key
      } else payload.assigned_to = createForm.assigned_to
      await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/tasks${batchCreate ? '/batch' : ''}`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      )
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
      setBatchAssignees([])
      batchRequest.current = null
      setNotice(
        batchCreate
          ? 'Tasks created for the selected assignees.'
          : 'Task created.',
      )
      await loadTasks()
    } catch (err) {
      setCreateError(
        err.code === 'TASK_FORBIDDEN'
          ? 'Task creation needs tasks.manage. The assignee needs tasks.work, and the reviewer needs tasks.review. Everyone involved also needs workflows.read.'
          : err.message,
      )
    } finally {
      setBusy(false)
    }
  }

  async function openTask(task) {
    const request = ++detailRequest.current
    setDetailTab('overview')
    setSelectedId(task.id)
    setSelectedAttachments([])
    setResult('')
    setFeedback('')
    setSelectedTask(null)
    setExecutionStatus('')
    setError('')
    setNotice('')
    try {
      const detail = await api(`/api/tasks/${encodeURIComponent(task.id)}`)
      if (request !== detailRequest.current) return
      setSelectedTask(detail)
      if (detail.current_execution_id) {
        const execution = await api(
          `/api/executions/${encodeURIComponent(detail.current_execution_id)}`,
        )
        if (request === detailRequest.current)
          setExecutionStatus(execution.status)
      }
    } catch (err) {
      if (request === detailRequest.current) setError(err.message)
    }
  }

  function closeTask() {
    if (busy) return
    detailRequest.current += 1
    setSelectedId('')
    setSelectedTask(null)
    setRunTask(null)
    setError('')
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
    if (onOpenWorkflow) {
      onOpenWorkflow(task)
      return
    }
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
      const input = parseJsonObject(runInput)
      const execution = await api(
        `/api/tasks/${encodeURIComponent(runTask.id)}/executions`,
        {
          method: 'POST',
          body: JSON.stringify({
            revision: runTask.revision,
            request_key: createRequestKey(),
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
            attachment_ids: selectedAttachments,
          }),
        },
      )
      setSelectedTask(updated)
      setResult('')
      setSelectedAttachments([])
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

  async function cancelTask(task) {
    if (busy || !canManage || task.active_execution_count > 0) return
    setBusy(true)
    setCancelError('')
    setError('')
    setNotice('')
    try {
      const updated = await api(
        `/api/tasks/${encodeURIComponent(task.id)}/cancel`,
        {
          method: 'POST',
          body: JSON.stringify({ revision: task.revision }),
        },
      )
      setTasks((current) =>
        current.map((item) =>
          item.id === updated.id ? { ...item, ...updated } : item,
        ),
      )
      setSelectedTask((current) =>
        current?.id === updated.id ? updated : current,
      )
      setRunTask((current) => (current?.id === updated.id ? null : current))
      setNotice('Task cancelled.')
      setTaskToCancel(null)
    } catch (err) {
      setCancelError(
        err.code === 'TASK_CONFLICT'
          ? 'This task changed or has an active execution. Refresh tasks and try again.'
          : err.message,
      )
    } finally {
      setBusy(false)
    }
  }

  function memberName(id) {
    const member = members.find((item) => item.user_id === id)
    return member?.name || member?.email || 'Workspace member'
  }

  function updateTask(updated) {
    setSelectedTask(updated)
    setTasks((current) =>
      current.map((item) =>
        item.id === updated.id ? { ...item, ...updated } : item,
      ),
    )
    if (!updated.current_execution_id) setExecutionStatus('')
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
            onClick={() => {
              setCreateError('')
              setCreateOpen(true)
            }}
          >
            <Icon name="plus" size={15} /> New task
          </button>
        )}
      </div>

      {createOpen && (
        <DialogShell
          title="Create a task"
          description="Assign a published workflow to one or more workspace members."
          closeDisabled={busy}
          onClose={() => setCreateOpen(false)}
          dialogClassName="workspace-task-create-dialog"
        >
          <form
            className="workspace-task-create workspace-task-create-modal"
            onSubmit={createTask}
          >
            <label className="form-field">
              Title
              <input
                className="form-control"
                required
                maxLength={200}
                value={createForm.title}
                onChange={(event) =>
                  setCreateForm({ ...createForm, title: event.target.value })
                }
              />
            </label>
            <label className="form-field">
              Description
              <textarea
                className="form-control"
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
              <label className="form-field">
                Published workflow
                <select
                  className="form-control"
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
              <label className="form-field">
                Priority
                <select
                  className="form-control"
                  value={createForm.priority}
                  onChange={(event) =>
                    setCreateForm({
                      ...createForm,
                      priority: event.target.value,
                    })
                  }
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="urgent">Urgent</option>
                </select>
              </label>
              {!batchCreate && (
                <label className="form-field">
                  Assignee
                  <select
                    className="form-control"
                    required
                    value={createForm.assigned_to}
                    onChange={(event) =>
                      setCreateForm({
                        ...createForm,
                        assigned_to: event.target.value,
                        reviewer_id:
                          createForm.reviewer_id === event.target.value
                            ? ''
                            : createForm.reviewer_id,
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
              )}
              <label className="form-field">
                Reviewer
                <select
                  className="form-control"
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
                    .filter((item) =>
                      batchCreate
                        ? !batchAssignees.includes(item.user_id)
                        : item.user_id !== createForm.assigned_to,
                    )
                    .map((item) => (
                      <option key={item.user_id} value={item.user_id}>
                        {item.name || item.email}
                      </option>
                    ))}
                </select>
              </label>
              <label className="form-field">
                Due date
                <input
                  className="form-control"
                  type="datetime-local"
                  value={createForm.due_at}
                  onChange={(event) =>
                    setCreateForm({ ...createForm, due_at: event.target.value })
                  }
                />
              </label>
            </div>
            <ToggleSwitch
              className="workspace-task-batch-toggle"
              label="Create one task per assignee"
              description="Select multiple members below, up to 25 people."
              checked={batchCreate}
              onChange={(checked) => {
                setBatchCreate(checked)
                if (!checked) {
                  setBatchAssignees([])
                  setBatchAssigneeSearch('')
                }
              }}
            />
            {batchCreate && (
              <section className="workspace-task-assignee-picker">
                <div className="workspace-task-assignee-picker-heading">
                  <div>
                    <strong>Assignees</strong>
                    <small>Select up to 25 members</small>
                  </div>
                  <span>{batchAssignees.length} / 25 selected</span>
                </div>
                <input
                  className="form-control form-control-compact"
                  type="search"
                  value={batchAssigneeSearch}
                  onChange={(event) =>
                    setBatchAssigneeSearch(event.target.value)
                  }
                  placeholder="Search members"
                  aria-label="Search task assignees"
                />
                <div
                  className="workspace-task-assignee-list"
                  role="group"
                  aria-label="Select task assignees"
                >
                  {taskAssignees
                    .filter((member) =>
                      `${member.name || ''} ${member.email || ''}`
                        .toLowerCase()
                        .includes(batchAssigneeSearch.trim().toLowerCase()),
                    )
                    .map((member) => {
                      const selected = batchAssignees.includes(member.user_id)
                      return (
                        <label
                          className="workspace-task-assignee-option"
                          key={member.user_id}
                        >
                          <input
                            type="checkbox"
                            checked={selected}
                            disabled={!selected && batchAssignees.length >= 25}
                            onChange={(event) => {
                              if (event.target.checked) {
                                setBatchAssignees((current) =>
                                  current.length < 25 &&
                                  !current.includes(member.user_id)
                                    ? [...current, member.user_id]
                                    : current,
                                )
                                if (createForm.reviewer_id === member.user_id)
                                  setCreateForm({
                                    ...createForm,
                                    reviewer_id: '',
                                  })
                              } else {
                                setBatchAssignees((current) =>
                                  current.filter((id) => id !== member.user_id),
                                )
                              }
                            }}
                          />
                          <span>
                            <strong>{member.name || 'Workspace member'}</strong>
                            <small>{member.email || member.user_id}</small>
                          </span>
                        </label>
                      )
                    })}
                  {!taskAssignees.length && (
                    <p className="muted">No eligible members are available.</p>
                  )}
                  {taskAssignees.length > 0 &&
                    !taskAssignees.some((member) =>
                      `${member.name || ''} ${member.email || ''}`
                        .toLowerCase()
                        .includes(batchAssigneeSearch.trim().toLowerCase()),
                    ) && <p className="muted">No members match your search.</p>}
                </div>
              </section>
            )}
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
            {createError && (
              <p className="form-alert" role="alert">
                {createError}
              </p>
            )}
            <div className="workspace-task-create-modal-actions">
              <button
                className="button button-subtle"
                type="button"
                disabled={busy}
                onClick={() => setCreateOpen(false)}
              >
                Cancel
              </button>
              <button
                className="button button-primary"
                disabled={
                  busy ||
                  (batchCreate && !batchAssignees.length) ||
                  !publishedWorkflows.length ||
                  !taskAssignees.length ||
                  !taskReviewers.length
                }
              >
                {busy
                  ? 'Creating…'
                  : batchCreate
                    ? 'Create tasks'
                    : 'Create task'}
              </button>
            </div>
          </form>
        </DialogShell>
      )}

      {error && !selectedId && (
        <p className="form-alert" role="alert">
          {error}
        </p>
      )}
      {notice && !selectedId && (
        <p className="workspace-task-notice" role="status">
          {notice}
        </p>
      )}

      <div className="workspace-tasks-toolbar">
        <div className="task-list-filters">
          <label className="form-field">
            View
            <select
              className="form-control form-control-compact"
              value={listScope}
              onChange={(event) => setListScope(event.target.value)}
            >
              <option value="workspace">Workspace tasks</option>
              <option value="assigned">Assigned to me</option>
              <option value="reviewer">My reviews</option>
            </select>
          </label>
          <label className="form-field">
            Search
            <input
              className="form-control form-control-compact"
              type="search"
              maxLength={100}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search tasks"
            />
          </label>
          <label className="form-field">
            Priority
            <select
              className="form-control form-control-compact"
              value={priorityFilter}
              onChange={(event) => setPriorityFilter(event.target.value)}
            >
              <option value="">All priorities</option>
              {['low', 'medium', 'high', 'urgent'].map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
          <label className="task-checkbox-label">
            <FilterCheckbox
              checked={overdueOnly}
              onChange={(event) => setOverdueOnly(event.target.checked)}
            />
            Overdue only
          </label>
        </div>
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
        {showLoading ? (
          <LoadingState label="Loading tasks…" />
        ) : (
          visibleTasks.map((task) => (
            <article
              className="reference-card workspace-task-card"
              key={task.id}
            >
              <div className="workspace-task-card-heading">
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
                  <span
                    className={`workspace-task-status status-${task.status}`}
                  >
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
                {canManage &&
                  !['completed', 'cancelled'].includes(task.status) && (
                    <button
                      className="button button-outline workspace-task-cancel"
                      type="button"
                      disabled={busy || task.active_execution_count > 0}
                      title={
                        task.active_execution_count > 0
                          ? 'Wait for the active execution to finish before cancelling.'
                          : 'Cancel this task'
                      }
                      aria-label={`Cancel task: ${task.title}`}
                      onClick={() => {
                        setCancelError('')
                        setTaskToCancel(task)
                      }}
                    >
                      Cancel
                    </button>
                  )}
              </div>
            </article>
          ))
        )}
        {!loading && !filteredTasks.length && (
          <div className="reference-empty">No tasks match this status.</div>
        )}
      </div>
      {selectedId && (
        <DialogShell
          title="Task details"
          backdropClassName="workspace-action-backdrop task-detail-backdrop"
          dialogClassName="workspace-action-dialog task-detail-window"
          onClose={closeTask}
        >
          {!selectedTask ? (
            <div className="task-window-loading" role="status">
              {error ? (
                <>
                  <p className="form-alert" role="alert">
                    {error}
                  </p>
                  <button
                    className="button button-outline"
                    onClick={() => openTask({ id: selectedId })}
                  >
                    Retry
                  </button>
                </>
              ) : (
                'Loading task details...'
              )}
            </div>
          ) : (
            <div className="workspace-task-detail">
              <div className="task-window-hero">
                <div className="task-window-title">
                  <span className="task-window-eyebrow">
                    {workflows.find(
                      (item) => item.id === selectedTask.workflow_id,
                    )?.name || 'Workflow'}{' '}
                    · Version {selectedTask.workflow_version}
                  </span>
                  <h3>{selectedTask.title}</h3>
                  <span
                    className={`workspace-task-status status-${selectedTask.status}`}
                  >
                    {label(selectedTask.status)}
                  </span>
                </div>
                <div className="task-window-primary-actions">
                  <button
                    className="button button-outline button-compact"
                    type="button"
                    disabled={busy}
                    onClick={refreshSelectedTask}
                  >
                    Refresh
                  </button>
                  {canWork && selectedTask.assigned_to === userId && (
                    <button
                      className="button button-primary button-compact"
                      type="button"
                      disabled={busy}
                      onClick={() => prepareRun(selectedTask)}
                    >
                      Open workflow <Icon name="arrow" size={14} />
                    </button>
                  )}
                </div>
              </div>
              <div
                className="task-window-tabs"
                role="tablist"
                aria-label="Task details"
              >
                {['overview', 'attachments', 'executions', 'submissions'].map(
                  (value) => (
                    <button
                      key={value}
                      id={`task-tab-${value}`}
                      role="tab"
                      type="button"
                      aria-selected={detailTab === value}
                      aria-controls="task-window-panel"
                      tabIndex={detailTab === value ? 0 : -1}
                      onClick={() => setDetailTab(value)}
                      onKeyDown={(event) => {
                        const tabs = Array.from(
                          event.currentTarget.parentElement.querySelectorAll(
                            '[role="tab"]',
                          ),
                        )
                        const index = tabs.indexOf(event.currentTarget)
                        const next =
                          event.key === 'ArrowRight'
                            ? (index + 1) % tabs.length
                            : event.key === 'ArrowLeft'
                              ? (index + tabs.length - 1) % tabs.length
                              : event.key === 'Home'
                                ? 0
                                : event.key === 'End'
                                  ? tabs.length - 1
                                  : null
                        if (next !== null) {
                          event.preventDefault()
                          tabs[next].click()
                          tabs[next].focus()
                        }
                      }}
                    >
                      {label(value)}
                      {['attachments', 'submissions'].includes(value) && (
                        <span>{selectedTask[value]?.length || 0}</span>
                      )}
                    </button>
                  ),
                )}
              </div>
              <div
                className="task-window-body"
                id="task-window-panel"
                role="tabpanel"
                aria-labelledby={`task-tab-${detailTab}`}
                tabIndex={0}
              >
                <FormFeedback error={error} />
                <FormFeedback notice={notice} />
                <section
                  className="task-overview-panel"
                  hidden={detailTab !== 'overview'}
                >
                  <h4>Description</h4>
                  <p className="task-window-description">
                    {selectedTask.description || 'No description provided.'}
                  </p>
                  <dl className="task-window-meta">
                    <div>
                      <dt>Assignee</dt>
                      <dd>{memberName(selectedTask.assigned_to)}</dd>
                    </div>
                    <div>
                      <dt>Reviewer</dt>
                      <dd>{memberName(selectedTask.reviewer_id)}</dd>
                    </div>
                    <div>
                      <dt>Priority</dt>
                      <dd>
                        <span
                          className={`task-priority priority-${selectedTask.priority}`}
                        >
                          {label(selectedTask.priority)}
                        </span>
                      </dd>
                    </div>
                    <div>
                      <dt>Due date</dt>
                      <dd
                        className={
                          selectedTask.overdue ? 'workspace-task-overdue' : ''
                        }
                      >
                        {displayDate(selectedTask.due_at)}
                      </dd>
                    </div>
                    <div>
                      <dt>Created</dt>
                      <dd>{displayDate(selectedTask.created_at)}</dd>
                    </div>
                  </dl>
                </section>
                <TaskDetailsTools
                  key={selectedTask.id}
                  activeTab={detailTab}
                  task={selectedTask}
                  canManage={canManage}
                  canWork={canWork}
                  canExecuteWorkflow={canExecuteWorkflow}
                  userId={userId}
                  assignees={taskAssignees}
                  reviewers={taskReviewers}
                  busy={busy}
                  setBusy={setBusy}
                  onChange={updateTask}
                  selectedAttachments={selectedAttachments}
                  onSelectAttachments={setSelectedAttachments}
                />
                <section
                  className="task-submissions-panel"
                  hidden={detailTab !== 'submissions'}
                >
                  {!selectedTask.submissions?.length && (
                    <div className="task-window-empty">
                      <Icon name="grid" size={24} />
                      <strong>No submissions yet</strong>
                      <p>
                        The assignee's results and reviewer feedback will appear
                        here.
                      </p>
                    </div>
                  )}
                  {selectedTask.submissions?.map((submission, index) => (
                    <div
                      className="workspace-task-submission"
                      key={submission.execution_id}
                    >
                      <div className="task-submission-heading">
                        <strong>Submission {index + 1}</strong>
                        <span>
                          {submission.approved === true
                            ? 'Approved'
                            : submission.approved === false
                              ? 'Changes requested'
                              : 'Awaiting review'}
                        </span>
                      </div>
                      <small>{formatDateTime(submission.submitted_at)}</small>
                      <p>{submission.result}</p>
                      {submission.feedback && (
                        <small>Reviewer feedback: {submission.feedback}</small>
                      )}
                    </div>
                  ))}
                </section>
                <div
                  className="task-window-actions-panel"
                  hidden={detailTab !== 'overview'}
                >
                  {runTask?.id === selectedTask.id && (
                    <form
                      className="workspace-task-action-form"
                      onSubmit={startExecution}
                    >
                      {entryChoices.length > 1 && (
                        <label className="form-field">
                          Workflow entry
                          <select
                            className="form-control"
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
                      <label className="form-field">
                        Workflow input (JSON)
                        <textarea
                          className="form-control"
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
                        <label className="form-field">
                          Result
                          <textarea
                            className="form-control"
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
                        <label className="form-field">
                          Review feedback
                          <textarea
                            className="form-control"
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
              </div>
              <div className="task-window-footer">
                <small>
                  Revision {selectedTask.revision}
                  {selectedTask.active_execution_count > 0
                    ? ' · Workflow execution in progress'
                    : ''}
                </small>
                <button
                  className="button button-subtle button-compact"
                  type="button"
                  disabled={busy}
                  onClick={closeTask}
                >
                  Done
                </button>
              </div>
            </div>
          )}
        </DialogShell>
      )}
      {taskToCancel && (
        <ConfirmationDialog
          title="Cancel task?"
          busy={busy}
          error={cancelError}
          confirmLabel="Cancel task"
          busyLabel="Cancelling..."
          cancelLabel="Keep task"
          onClose={() => setTaskToCancel(null)}
          onConfirm={() => cancelTask(taskToCancel)}
        >
          <p>
            Cancel <strong>{taskToCancel.title}</strong>? This task will be
            marked as cancelled.
          </p>
        </ConfirmationDialog>
      )}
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
      {moreTasks && (
        <button
          className="button button-outline"
          type="button"
          disabled={loading}
          onClick={() => loadTasks(true)}
        >
          Load more tasks
        </button>
      )}
    </section>
  )
}
