import { ProfileAvatar } from '../components/ProfileAvatar'
import { allows } from '../utils/allowedActions'
import { FilterCheckbox } from '../components/FilterCheckbox'
import { FormFeedback } from '../components/FormFeedback'
import { WorkflowRunInputFields } from '../components/WorkflowRunInputFields'
import { createRequestKey } from '../utils/requestKey'
import { buildWorkflowInput, declaredWorkflowInputs } from '../utils/workflowRunInputs'
import { getTriggerNodes } from '../utils/workflowGraph'
import { assignmentCredentialHint, taskVersionPath, useTaskAssignmentRequirements } from '../hooks/useTaskAssignmentRequirements'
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

const listPageSize = 8
const taskStatusOrder = [
  'pending',
  'in_progress',
  'pending_review',
  'changes_requested',
  'completed',
  'cancelled',
]
const taskTypes = [
  { value: 'general_task', label: 'General Task', description: 'Complete general work without specific inputs.', example: 'Review a document' },
  { value: 'input_required', label: 'Input Required', description: 'Enter the required information before running the workflow.', example: 'Enter customer information' },
  { value: 'file_upload', label: 'File Upload', description: 'Upload the file required to complete this task.', example: 'Upload payment receipt' },
  { value: 'approval', label: 'Approval', description: 'Approve or reject the submitted request.', example: 'Approve registration' },
  { value: 'review', label: 'Review', description: 'Inspect the workflow and submit a review message.', example: 'Verify submitted information' },
]
const taskTypeLabel = (value) => taskTypes.find((item) => item.value === value)?.label || 'General Task'

const displayDate = (value) => formatDate(value, 'No due date')
const taskFilterDefaults = {
  listScope: 'workspace',
  search: '',
  filter: 'all',
  priorityFilter: '',
  overdueOnly: false,
  quickFilter: 'all',
  assigneeFilter: '',
}

function taskFilterCookieName(workspaceId) {
  const safeWorkspaceId = String(workspaceId || 'default').replace(
    /[^a-zA-Z0-9_-]/g,
    '_',
  )
  return `workspace_task_filters_${safeWorkspaceId}`
}

function readTaskFilterCookie(workspaceId) {
  if (typeof document === 'undefined') return taskFilterDefaults
  try {
    const prefix = `${taskFilterCookieName(workspaceId)}=`
    const value = document.cookie
      .split('; ')
      .find((cookie) => cookie.startsWith(prefix))
      ?.slice(prefix.length)
    if (!value) return taskFilterDefaults
    const saved = JSON.parse(decodeURIComponent(value))
    return {
      listScope: ['workspace', 'assigned', 'reviewer'].includes(saved.listScope)
        ? saved.listScope
        : taskFilterDefaults.listScope,
      search:
        typeof saved.search === 'string' ? saved.search.slice(0, 100) : '',
      filter: [
        'all',
        'pending',
        'in_progress',
        'pending_review',
        'changes_requested',
        'completed',
        'cancelled',
      ].includes(saved.filter)
        ? saved.filter
        : 'all',
      priorityFilter: ['low', 'medium', 'high', 'urgent'].includes(
        saved.priorityFilter,
      )
        ? saved.priorityFilter
        : '',
      overdueOnly: saved.overdueOnly === true,
      quickFilter: ['all', 'assigned', 'due-soon'].includes(saved.quickFilter)
        ? saved.quickFilter
        : 'all',
      assigneeFilter:
        typeof saved.assigneeFilter === 'string' ? saved.assigneeFilter : '',
    }
  } catch {
    return taskFilterDefaults
  }
}

function writeTaskFilterCookie(workspaceId, filters) {
  if (typeof document === 'undefined' || !workspaceId) return
  try {
    const secure = window.location.protocol === 'https:' ? '; Secure' : ''
    document.cookie = `${taskFilterCookieName(workspaceId)}=${encodeURIComponent(JSON.stringify(filters))}; Max-Age=31536000; Path=/; SameSite=Lax${secure}`
  } catch {
    // Filter persistence is optional when cookies are unavailable.
  }
}

export default function WorkspaceTasksPage({
  workspaceId,
  liveRevision,
  executionRevision,
  workflowRevision,
  workflows,
  members,
  userId,
  canManage,
  onOpenWorkflow,
  onEditWorkflowDraft,
}) {
  const initialFilters = useRef(null)
  if (initialFilters.current === null) {
    initialFilters.current = readTaskFilterCookie(workspaceId)
  }
  const filterWorkspace = useRef(workspaceId)
  const searchInput = useRef(null)
  const [tasks, setTasks] = useState([])
  const [roles, setRoles] = useState([])
  const [loading, setLoading] = useState(true)
  const showLoading = useDelayedLoading(loading)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [filter, setFilter] = useState(initialFilters.current.filter)
  const [page, setPage] = useState(1)
  const [selectedId, setSelectedId] = useState('')
  const [selectedTask, setSelectedTask] = useState(null)
  const [taskWorkflow, setTaskWorkflow] = useState(null)
  const standaloneTask = Boolean(selectedTask?.source_execution_id)
  const inputTask = selectedTask?.input_request
  const [taskFormInput, setTaskFormInput] = useState({ mode: 'fields', values: {} })
  const taskFormFields = declaredWorkflowInputs({ inputs: inputTask?.fields })
  const taskWorkflowId = standaloneTask ? undefined : selectedTask?.workflow_id
  const canEditTaskWorkflow = taskWorkflow?.id === taskWorkflowId && allows(taskWorkflow, 'edit')

  useEffect(() => {
    if (!taskWorkflowId || !onEditWorkflowDraft) return
    const controller = new AbortController()
    setTaskWorkflow(null)
    api(`/api/workflows/${encodeURIComponent(taskWorkflowId)}`, { signal: controller.signal })
      .then((workflow) => {
        if (!controller.signal.aborted) setTaskWorkflow(workflow)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [taskWorkflowId, workspaceId, workflowRevision, Boolean(onEditWorkflowDraft)])

  useEffect(() => {
    if (
      selectedTask?.task_type !== 'input_required' ||
      !allows(selectedTask, 'execute')
    ) {
      setRunTask(null)
      setRunFields([])
      setRunFieldsLoading(false)
      return undefined
    }
    const controller = new AbortController()
    setRunTask(null)
    setRunFieldsLoading(true)
    api(
      `/api/workflows/${encodeURIComponent(selectedTask.workflow_id)}/versions/${selectedTask.workflow_version}`,
      { signal: controller.signal },
    )
      .then((version) => {
        if (controller.signal.aborted) return
        const triggers = getTriggerNodes(version)
        setRunTask(selectedTask)
        setRunFields(declaredWorkflowInputs(version))
        setRunInput({ mode: 'fields', values: {} })
        setEntryChoices(
          triggers.map((node) => ({
            id: node.id,
            name: node.name || node.node_type,
          })),
        )
        setEntryChoice(triggers.length === 1 ? triggers[0].id : '')
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message)
      })
      .finally(() => {
        if (!controller.signal.aborted) setRunFieldsLoading(false)
      })
    return () => controller.abort()
  }, [selectedTask?.id, selectedTask?.revision, selectedTask?.task_type])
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
  const [listScope, setListScope] = useState(initialFilters.current.listScope)
  const [search, setSearch] = useState(initialFilters.current.search)
  const [priorityFilter, setPriorityFilter] = useState(
    initialFilters.current.priorityFilter,
  )
  const [overdueOnly, setOverdueOnly] = useState(
    initialFilters.current.overdueOnly,
  )
  const [quickFilter, setQuickFilter] = useState(
    initialFilters.current.quickFilter,
  )
  const [assigneeFilter, setAssigneeFilter] = useState(
    initialFilters.current.assigneeFilter,
  )
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [sortBy, setSortBy] = useState('due')
  const [groupBy, setGroupBy] = useState('status')
  const [viewMode, setViewMode] = useState('list')
  const pageSize = viewMode === 'board' ? 100 : listPageSize
  const listKey = JSON.stringify([workspaceId, userId, page, pageSize, sortBy, listScope, filter, search, priorityFilter, overdueOnly, assigneeFilter, quickFilter])
  const currentListKey = useRef(listKey)
  currentListKey.current = listKey
  const [selectedTaskIds, setSelectedTaskIds] = useState([])
  const [bulkPriority, setBulkPriority] = useState('')
  const [bulkAssignee, setBulkAssignee] = useState('')
  const [bulkBusy, setBulkBusy] = useState(false)
  const [bulkConfirmation, setBulkConfirmation] = useState('')
  const [totalTasks, setTotalTasks] = useState(0)
  const [selectedAttachments, setSelectedAttachments] = useState([])
  const [entryChoices, setEntryChoices] = useState([])
  const [entryChoice, setEntryChoice] = useState('')
  const [runTask, setRunTask] = useState(null)
  const [runInput, setRunInput] = useState({ mode: 'fields', values: {} })
  const [runFields, setRunFields] = useState([])
  const [runFieldsLoading, setRunFieldsLoading] = useState(false)
  const [result, setResult] = useState('')
  const [feedback, setFeedback] = useState('')
  const [completeConfirmationOpen, setCompleteConfirmationOpen] = useState(false)
  const [createForm, setCreateForm] = useState({
    title: '',
    description: '',
    task_type: 'general_task',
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
  const credentialAssignees = taskAssignees.filter((member) =>
    roles.find((role) => role.id === member.role_id)?.permissions?.includes('credentials.use'),
  )
  const taskReviewers = members.filter((member) => {
    const permissions =
      roles.find((role) => role.id === member.role_id)?.permissions || []
    return (
      permissions.includes('tasks.review') &&
      permissions.includes('workflows.read')
    )
  })

  async function loadTasks(background = false) {
    if (currentListKey.current !== listKey) return
    const request = ++listRequest.current
    const isCurrent = () => request === listRequest.current && currentListKey.current === listKey
    if (!background) {
      setLoading(true)
      setError('')
    }
    try {
      const query = new URLSearchParams({ limit: String(pageSize), page: String(page), sort: sortBy })
      if (listScope !== 'workspace') {
        query.set('workspace_id', workspaceId)
        query.set('role', listScope)
      }
      if (filter !== 'all') query.set('status', filter)
      if (search.trim()) query.set('q', search.trim())
      if (priorityFilter) query.set('priority', priorityFilter)
      if (overdueOnly) query.set('overdue', 'true')
      if (assigneeFilter) query.set('assigned_to', assigneeFilter)
      if (quickFilter === 'assigned') query.set('assigned_to', userId)
      if (quickFilter === 'due-soon') {
        const start = new Date()
        start.setHours(0, 0, 0, 0)
        const end = new Date(start)
        end.setDate(end.getDate() + 7)
        query.set('due_after', start.toISOString())
        query.set('due_before', end.toISOString())
        query.set('active_only', 'true')
      }
      const path =
        listScope === 'workspace'
          ? `/api/workspaces/${encodeURIComponent(workspaceId)}/tasks`
          : '/api/tasks/my'
      const result = quickFilter === 'assigned' && assigneeFilter && assigneeFilter !== userId
        ? { items: [], total: 0 }
        : await api(`${path}?${query}`)
      if (!isCurrent()) return
      setTasks(result.items)
      setTotalTasks(result.total)
      setPage((current) => Math.min(current, Math.max(1, Math.ceil(result.total / pageSize))))
    } catch (err) {
      if (!isCurrent()) return
      setError(
        err.code === 'TASK_FORBIDDEN'
          ? 'Your role needs workflows.read and at least one task permission (tasks.manage, tasks.work, or tasks.review) to access this tab.'
          : err.message,
      )
    } finally {
      if (isCurrent()) setLoading(false)
    }
  }

  useEffect(() => {
    setSelectedId('')
    setSelectedTask(null)
    setTaskToCancel(null)
    setCancelError('')
    setPage(1)
    setSelectedAttachments([])
  }, [workspaceId, listScope, filter, search, priorityFilter, overdueOnly, assigneeFilter, quickFilter, sortBy, pageSize])

  useEffect(() => {
    setLoading(true)
    const timer = setTimeout(() => loadTasks(), 250)
    return () => {
      clearTimeout(timer)
      listRequest.current += 1
    }
  }, [listKey])

  useEffect(() => {
    if (!liveRevision) return
    if (selectedId && !busy) void refreshSelectedTask()
    const timer = setTimeout(() => loadTasks(true), 250)
    return () => clearTimeout(timer)
  }, [liveRevision])

  useEffect(() => {
    if (filterWorkspace.current !== workspaceId) {
      filterWorkspace.current = workspaceId
      const saved = readTaskFilterCookie(workspaceId)
      setListScope(saved.listScope)
      setSearch(saved.search)
      setFilter(saved.filter)
      setPriorityFilter(saved.priorityFilter)
      setOverdueOnly(saved.overdueOnly)
      setQuickFilter(saved.quickFilter)
      setAssigneeFilter(saved.assigneeFilter)
      return
    }
    writeTaskFilterCookie(workspaceId, {
      listScope,
      search,
      filter,
      priorityFilter,
      overdueOnly,
      quickFilter,
      assigneeFilter,
    })
  }, [
    workspaceId,
    listScope,
    search,
    filter,
    priorityFilter,
    overdueOnly,
    quickFilter,
    assigneeFilter,
  ])

  useEffect(() => {
    if (!canManage) {
      setRoles([])
      return
    }
    api(`/api/workspaces/${encodeURIComponent(workspaceId)}/roles`)
      .then((items) => setRoles(items || []))
      .catch(() => setRoles([]))
  }, [workspaceId, canManage])

  useEffect(() => {
    try {
      const saved = JSON.parse(
        localStorage.getItem(`workspace-task-view:${workspaceId}`) || '{}',
      )
      if (saved.viewMode) setViewMode(saved.viewMode)
      if (saved.sortBy) setSortBy(saved.sortBy)
      if (saved.groupBy) setGroupBy(saved.groupBy)
    } catch {
      // Ignore invalid view preferences.
    }
  }, [workspaceId])

  useEffect(() => {
    try {
      localStorage.setItem(
        `workspace-task-view:${workspaceId}`,
        JSON.stringify({ viewMode, sortBy, groupBy }),
      )
    } catch {
      // View preferences are optional when storage is unavailable.
    }
  }, [workspaceId, viewMode, sortBy, groupBy])

  const pageCount = Math.max(1, Math.ceil(totalTasks / pageSize))
  const visibleTasks = tasks

  useEffect(() => {
    setSelectedTaskIds([])
  }, [
    workspaceId,
    listScope,
    filter,
    search,
    priorityFilter,
    overdueOnly,
    assigneeFilter,
    quickFilter,
  ])

  useEffect(() => {
    function handleTaskShortcuts(event) {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      )
        return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
      )
        return
      if (event.key === '/' && !selectedId) {
        event.preventDefault()
        searchInput.current?.focus()
      }
      if (event.key.toLowerCase() === 'n' && canManage && !selectedId) {
        event.preventDefault()
        setCreateError('')
        setCreateOpen(true)
      }
    }
    window.addEventListener('keydown', handleTaskShortcuts)
    return () => window.removeEventListener('keydown', handleTaskShortcuts)
  }, [canManage, selectedId])

  const taskGroups = useMemo(() => {
    const groups = new Map()
    for (const task of visibleTasks) {
      const key =
        groupBy === 'assignee'
          ? memberName(task.assigned_to)
          : groupBy === 'priority'
            ? label(task.priority)
            : task.status
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(task)
    }
    const entries = [...groups.entries()]
    if (groupBy === 'status') {
      entries.sort(
        ([left], [right]) =>
          taskStatusOrder.indexOf(left) - taskStatusOrder.indexOf(right),
      )
      return entries.map(([status, groupedTasks]) => [label(status), groupedTasks])
    }
    return entries
  }, [visibleTasks, groupBy, members])
  const activeFilterCount = [
    filter !== 'all',
    priorityFilter !== '',
    assigneeFilter !== '',
    overdueOnly,
    quickFilter !== 'all',
  ].filter(Boolean).length
  const hasTaskFilters = activeFilterCount > 0 || search.trim() !== ''
  const selectedTasks = tasks.filter((task) =>
    selectedTaskIds.includes(task.id),
  )
  const createWorkflow = publishedWorkflows.find((workflow) => workflow.id === createForm.workflow_id)
  const createVersionPath = createOpen && createWorkflow ? taskVersionPath(createWorkflow.id, createWorkflow.published_version) : ''
  const detailVersionPath = allows(selectedTask, 'assign') && !standaloneTask ? taskVersionPath(selectedTask.workflow_id, selectedTask.workflow_version) : ''
  const canAssignSelectedTasks = selectedTasks.length > 0 && selectedTasks.every((task) => allows(task, 'assign'))
  const canEditSelectedTasks = selectedTasks.length > 0 && selectedTasks.every((task) => allows(task, 'edit'))
  const bulkVersionPaths = canAssignSelectedTasks ? selectedTasks.filter((task) => !task.source_execution_id).map((task) => taskVersionPath(task.workflow_id, task.workflow_version)) : []
  const requirements = useTaskAssignmentRequirements([createVersionPath, detailVersionPath, ...bulkVersionPaths])
  const createRequirement = requirements[createVersionPath]
  const detailRequirement = standaloneTask ? false : requirements[detailVersionPath]
  const bulkRequirements = bulkVersionPaths.map((path) => requirements[path])
  const bulkRequirement = bulkRequirements.includes(null) ? null : bulkRequirements.includes(undefined) ? undefined : bulkRequirements.includes(true)
  const eligibleAssignees = (requirement) => requirement === true ? credentialAssignees : requirement === false ? taskAssignees : []
  const createAssignees = eligibleAssignees(createRequirement)
  const bulkAssignees = eligibleAssignees(bulkRequirement)
  const canSubmitBulkAssignee = canAssignSelectedTasks && bulkAssignees.some((member) => member.user_id === bulkAssignee)
  const bulkCredentialHint = bulkRequirement === true
    ? 'At least one selected workflow uses credentials. Only members with Use credentials permission can be assigned.'
    : assignmentCredentialHint(bulkRequirement)
  const canCancelSelectedTasks = selectedTasks.length > 0 && selectedTasks.every((task) => allows(task, 'cancel'))

  function toggleTaskSelection(id) {
    setSelectedTaskIds((current) =>
      current.includes(id)
        ? current.filter((value) => value !== id)
        : [...current, id],
    )
  }

  function clearTaskFilters() {
    setFilter('all')
    setSearch('')
    setPriorityFilter('')
    setAssigneeFilter('')
    setOverdueOnly(false)
    setQuickFilter('all')
    setPage(1)
    setFiltersOpen(false)
  }

  function requestBulkConfirmation(action) {
    const selected = tasks.filter((task) => selectedTaskIds.includes(task.id))
    if (!selected.length) return
    if (action === 'priority' && !canEditSelectedTasks) return
    if (action === 'cancel' && !canCancelSelectedTasks) return
    if (action === 'assignee' && !canSubmitBulkAssignee) return
    if (
      action === 'assignee' &&
      selected.some((task) => !task.source_execution_id && task.reviewer_id === bulkAssignee)
    ) {
      setError(
        'The selected assignee is a reviewer on one or more selected tasks. Change those reviewers first.',
      )
      return
    }
    setBulkConfirmation(action)
  }

  async function performBulkAction() {
    const selected = tasks.filter((task) => selectedTaskIds.includes(task.id))
    if (!selected.length) throw new Error('Select at least one task.')
    if (bulkConfirmation === 'assignee' && !canSubmitBulkAssignee) throw new Error('Choose an eligible assignee.')
    setBulkBusy(true)
    setError('')
    try {
      const updatedTasks = []
      for (const task of selected) {
        const updated =
          bulkConfirmation === 'cancel'
            ? await api(`/api/tasks/${encodeURIComponent(task.id)}/cancel`, {
                method: 'POST',
                body: JSON.stringify({ revision: task.revision }),
              })
            : bulkConfirmation === 'assignee'
              ? await api(
                  `/api/tasks/${encodeURIComponent(task.id)}/assignment`,
                  {
                    method: 'PUT',
                    body: JSON.stringify({
                      revision: task.revision,
                      assigned_to: bulkAssignee,
                      reviewer_id: task.reviewer_id,
                    }),
                  },
                )
              : await api(`/api/tasks/${encodeURIComponent(task.id)}`, {
                  method: 'PUT',
                  body: JSON.stringify({
                    revision: task.revision,
                    title: task.title,
                    description: task.description || '',
                    priority: bulkPriority,
                    due_at: task.due_at || null,
                  }),
                })
        updatedTasks.push(updated)
      }
      setTasks((current) =>
        current.map(
          (task) =>
            updatedTasks.find((updated) => updated.id === task.id) || task,
        ),
      )
      setSelectedTaskIds([])
      setBulkPriority('')
      setBulkAssignee('')
      setNotice(
        bulkConfirmation === 'cancel'
          ? `${updatedTasks.length} task${updatedTasks.length === 1 ? '' : 's'} cancelled.`
          : `${updatedTasks.length} task${updatedTasks.length === 1 ? '' : 's'} updated.`,
      )
      setBulkConfirmation('')
    } catch (err) {
      await loadTasks()
      throw new Error(
        `Some selected tasks may have been changed before this failed: ${err.message}`,
      )
    } finally {
      setBulkBusy(false)
    }
  }

  async function createTask(event) {
    event.preventDefault()
    setBusy(true)
    setCreateError('')
    try {
      const workflow = createWorkflow
      if (!workflow) throw new Error('Choose a published workflow.')
      if (batchCreate && (!batchAssignees.length || batchAssignees.length > 25))
        throw new Error('Choose between 1 and 25 assignees.')
      if ((!batchCreate && !createForm.assigned_to) || !createForm.reviewer_id)
        throw new Error('Choose an assignee and a different reviewer.')
      if ((batchCreate ? batchAssignees : [createForm.assigned_to]).some((id) =>
        !createAssignees.some((member) => member.user_id === id),
      )) throw new Error(assignmentCredentialHint(createRequirement) || 'Choose an eligible assignee.')
      if (
        (batchCreate ? batchAssignees : [createForm.assigned_to]).includes(
          createForm.reviewer_id,
        )
      )
        throw new Error('The reviewer must be different from every assignee.')
      const payload = {
        title: createForm.title,
        description: createForm.description,
        task_type: createForm.task_type,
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
      try {
        localStorage.setItem(
          `workspace-task-create:${workspaceId}`,
          JSON.stringify({
            assigned_to: batchCreate ? '' : createForm.assigned_to,
            reviewer_id: createForm.reviewer_id,
            priority: createForm.priority,
          }),
        )
      } catch {
        // Remembered form defaults are optional when storage is unavailable.
      }
      setCreateForm({
        title: '',
        description: '',
        task_type: 'general_task',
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
    setTaskFormInput({ mode: 'fields', values: {} })
    setSelectedAttachments([])
    setRunTask(null)
    setRunFields([])
    setRunFieldsLoading(false)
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
    setRunFields([])
    setRunFieldsLoading(false)
    setError('')
  }

  async function refreshSelectedTask() {
    if (!selectedId) return
    const request = ++detailRequest.current
    try {
      const detail = await api(`/api/tasks/${encodeURIComponent(selectedId)}`)
      if (request !== detailRequest.current) return
      setSelectedTask(detail)
      if (detail.current_execution_id) {
        const execution = await api(
          `/api/executions/${encodeURIComponent(detail.current_execution_id)}`,
        )
        if (request === detailRequest.current) setExecutionStatus(execution.status)
      } else {
        setExecutionStatus('')
      }
    } catch {
      // Keep the displayed task if its background refresh fails.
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
      const triggers = getTriggerNodes(version)
      setRunTask(task)
      setRunFields(declaredWorkflowInputs(version))
      setRunInput({ mode: 'fields', values: {} })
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
      const input = buildWorkflowInput(runFields, runInput)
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

  async function completeTask() {
    if (!selectedTask || busy || !allows(selectedTask, 'complete')) return
    setBusy(true)
    setError('')
    try {
      const updated = await api(
        `/api/tasks/${encodeURIComponent(selectedTask.id)}/complete`,
        {
          method: 'POST',
          body: JSON.stringify({
            revision: selectedTask.revision,
            ...(!standaloneTask ? { comment: result } : {}),
          }),
        },
      )
      setSelectedTask(updated)
      setResult('')
      setCompleteConfirmationOpen(false)
      setNotice(standaloneTask ? 'Task completed.' : 'Task marked as completed.')
      await loadTasks()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function submitReviewResult() {
    if (!selectedTask || !result.trim()) return
    setBusy(true)
    setError('')
    try {
      const updated = await api(
        `/api/tasks/${encodeURIComponent(selectedTask.id)}/review-result`,
        {
          method: 'POST',
          body: JSON.stringify({
            revision: selectedTask.revision,
            message: result.trim(),
          }),
        },
      )
      setSelectedTask(updated)
      setResult('')
      setNotice('Review submitted.')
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

  async function submitTaskInput(event) {
    event.preventDefault()
    if (busy || !allows(selectedTask, 'submit_input')) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const values = buildWorkflowInput(taskFormFields, taskFormInput)
      const updated = await api(`/api/tasks/${encodeURIComponent(selectedTask.id)}/input`, {
        method: 'POST',
        body: JSON.stringify({ revision: selectedTask.revision, values }),
      })
      updateTask(updated)
      setNotice('Input submitted.')
    } catch (error) {
      setError(error.details?.message || error.message)
      if (error.code === 'TASK_CONFLICT') await refreshSelectedTask()
    } finally {
      setBusy(false)
    }
  }

  async function decideApproval(task, approved) {
    if (busy || !allows(task, approved ? 'approve' : 'reject')) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const updated = await api(`/api/tasks/${encodeURIComponent(task.id)}/approval`, {
        method: 'POST',
        body: JSON.stringify({ revision: task.revision, approved }),
      })
      updateTask(updated)
      setNotice(approved ? 'Approval recorded.' : 'Rejection recorded.')
    } catch (error) {
      setError(error.message)
      await refreshSelectedTask()
    } finally {
      setBusy(false)
    }
  }

  async function decideTask(approved) {
    if (!selectedTask) return
    setBusy(true)
    setError('')
    try {
      const updated = await api(
        `/api/tasks/${encodeURIComponent(selectedTask.id)}/decision`,
        {
          method: 'POST',
          body: JSON.stringify({
            revision: selectedTask.revision,
            approved,
            comment: feedback,
          }),
        },
      )
      setSelectedTask(updated)
      setFeedback('')
      setNotice(approved ? 'Approval recorded.' : 'Rejection recorded.')
      await loadTasks()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function cancelTask(task) {
    if (busy || !allows(task, 'cancel')) return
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

  function memberById(id) {
    return members.find((item) => item.user_id === id)
  }

  function memberName(id) {
    const member = memberById(id)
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

  function renderTaskCard(task) {
    const selected = selectedTaskIds.includes(task.id)
    if (viewMode === 'board') {
      return (
        <article
          className={`reference-card workspace-task-board-card ${selected ? 'is-selected' : ''}`}
          key={task.id}
        >
          <div className="workspace-task-board-card-top">
            <label
              className="workspace-task-select"
              aria-label={`Select ${task.title}`}
            >
              <input
                type="checkbox"
                checked={selected}
                onChange={() => toggleTaskSelection(task.id)}
              />
            </label>
            <span
              className={`workspace-task-board-priority priority-${task.priority}`}
            >
              {label(task.priority)}
            </span>
            {allows(task, 'cancel') && (
              <button
                className="workspace-task-board-cancel"
                type="button"
                disabled={busy}
                title="Cancel this task"
                onClick={() => {
                  setCancelError('')
                  setTaskToCancel(task)
                }}
              >
                Cancel
              </button>
            )}
          </div>
          <button
            className="workspace-task-board-title"
            type="button"
            onClick={() => openTask(task)}
          >
            <strong>{task.title}</strong>
            <span>
              {workflows.find((item) => item.id === task.workflow_id)?.name ||
                'Workflow'}{' '}
              · v{task.workflow_version}
            </span>
          </button>
          <div className="workspace-task-board-meta">
            <span className="workspace-task-type">{taskTypeLabel(task.task_type)}</span>
            <span className="workspace-task-board-assignee">
              <ProfileAvatar className="task-assignee-avatar" name={memberName(task.assigned_to)} avatar={memberById(task.assigned_to)?.avatar} />
              {memberName(task.assigned_to)}
            </span>
            <span
              className={
                task.overdue ? 'workspace-task-overdue' : 'workspace-task-due'
              }
            >
              {task.overdue ? 'Overdue · ' : ''}
              {displayDate(task.due_at)}
            </span>
          </div>
        </article>
      )
    }
    return (
      <article
        className={`reference-card workspace-task-card ${selected ? 'is-selected' : ''}`}
        key={task.id}
      >
        <div className="workspace-task-card-heading">
          <label
            className="workspace-task-select"
            aria-label={`Select ${task.title}`}
          >
            <input
              type="checkbox"
              checked={selected}
              onChange={() => toggleTaskSelection(task.id)}
            />
          </label>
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
                {workflows.find((item) => item.id === task.workflow_id)?.name ||
                  'Workflow'}
                {' · '}v{task.workflow_version}
                {' · '}
                {memberName(task.assigned_to)}{' · '}{taskTypeLabel(task.task_type)}
              </small>
            </span>
            <span className={`workspace-task-status status-${task.status}`}>
              {label(task.status)}
            </span>
            <span className={`task-priority priority-${task.priority}`}>
              {label(task.priority)}
            </span>
            <small
              className={
                task.overdue ? 'workspace-task-overdue' : 'workspace-task-due'
              }
            >
              {task.overdue ? 'Overdue · ' : ''}
              {displayDate(task.due_at)}
            </small>
          </button>
          {allows(task, 'cancel') && (
            <button
              className="button button-outline workspace-task-cancel"
              type="button"
              disabled={busy}
              title="Cancel this task"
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
    )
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
              try {
                const defaults = JSON.parse(
                  localStorage.getItem(
                    `workspace-task-create:${workspaceId}`,
                  ) || '{}',
                )
                setCreateForm((current) => ({
                  ...current,
                  assigned_to: defaults.assigned_to || '',
                  reviewer_id: defaults.reviewer_id || '',
                  priority: defaults.priority || 'medium',
                }))
              } catch {
                // Start with the current defaults if saved preferences are invalid.
              }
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
            <label className="form-field">
              Task type
              <select
                className="form-control"
                value={createForm.task_type}
                onChange={(event) =>
                  setCreateForm({ ...createForm, task_type: event.target.value })
                }
              >
                {taskTypes.map((item) => (
                  <option key={item.value} value={item.value}>{item.label}</option>
                ))}
              </select>
              <small className="muted">
                {taskTypes.find((item) => item.value === createForm.task_type)?.description}. Example: {taskTypes.find((item) => item.value === createForm.task_type)?.example}
              </small>
            </label>
            <div className="workspace-task-form-grid">
              <label className="form-field">
                Published workflow
                <select
                  className="form-control"
                  required
                  value={createForm.workflow_id}
                  onChange={(event) => {
                    setCreateForm({
                      ...createForm,
                      workflow_id: event.target.value,
                      assigned_to: '',
                    })
                    setBatchAssignees([])
                  }}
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
                    {createAssignees.map((item) => (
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
                  {createAssignees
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
                  {!createAssignees.length && createVersionPath && typeof createRequirement === 'boolean' && (
                    <p className="muted">No eligible members are available.</p>
                  )}
                  {createAssignees.length > 0 &&
                    !createAssignees.some((member) =>
                      `${member.name || ''} ${member.email || ''}`
                        .toLowerCase()
                        .includes(batchAssigneeSearch.trim().toLowerCase()),
                    ) && <p className="muted">No members match your search.</p>}
                </div>
              </section>
            )}
            {createVersionPath && assignmentCredentialHint(createRequirement) && (
              <p className="muted" role="status">{assignmentCredentialHint(createRequirement)}</p>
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
                  !createAssignees.length ||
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
        <div
          className="form-notice app-toast workspace-task-toast"
          role="status"
        >
          {notice}
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => setNotice('')}
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      )}

      <div className="workspace-tasks-toolbar">
        <div className="workspace-task-toolbar-main">
          <label className="workspace-task-scope">
            <span>View</span>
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
          <label className="workspace-task-search">
            <input
              ref={searchInput}
              className="form-control form-control-compact"
              type="search"
              aria-label="Search tasks"
              maxLength={100}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search tasks"
            />
          </label>
          <button
            className={`workspace-task-filter-button ${filtersOpen || activeFilterCount ? 'is-active' : ''}`}
            type="button"
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen((open) => !open)}
          >
            <Icon name="settings" size={15} />
            Filters
            {activeFilterCount > 0 && <span>{activeFilterCount}</span>}
          </button>
          <label className="workspace-task-toolbar-select">
            <span>Sort</span>
            <select
              className="form-control form-control-compact"
              value={sortBy}
              onChange={(event) => setSortBy(event.target.value)}
            >
              <option value="due">Due date</option>
              <option value="priority">Priority</option>
              <option value="created">Newest</option>
              <option value="title">Title</option>
            </select>
          </label>
          <div className="workspace-task-view-toggle" aria-label="Task view">
            <button
              type="button"
              aria-pressed={viewMode === 'list'}
              onClick={() => setViewMode('list')}
            >
              List
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'board'}
              onClick={() => setViewMode('board')}
            >
              Board
            </button>
          </div>
          <button
            className="text-button workspace-task-clear-toolbar"
            type="button"
            disabled={!hasTaskFilters}
            onClick={clearTaskFilters}
          >
            <Icon name="close" size={13} /> Clear filters
          </button>
        </div>
        {filtersOpen && (
          <div className="workspace-task-filter-panel">
            <label className="form-field">
              Status
              <select
                className="form-control form-control-compact"
                value={filter}
                onChange={(event) => {
                  setFilter(event.target.value)
                  setPage(1)
                }}
              >
                {[
                  'all',
                  'pending',
                  'in_progress',
                  'pending_review',
                  'changes_requested',
                  'completed',
                  'cancelled',
                ].map((status) => (
                  <option key={status} value={status}>
                    {status === 'all' ? 'All statuses' : label(status)}
                  </option>
                ))}
              </select>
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
            <label className="form-field">
              Assignee
              <select
                className="form-control form-control-compact"
                value={assigneeFilter}
                onChange={(event) => {
                  setAssigneeFilter(event.target.value)
                  setPage(1)
                }}
              >
                <option value="">All assignees</option>
                {members.map((member) => (
                  <option key={member.user_id} value={member.user_id}>
                    {member.name || member.email}
                  </option>
                ))}
              </select>
            </label>
            <label className="form-field">
              Quick filter
              <select
                className="form-control form-control-compact"
                value={quickFilter}
                onChange={(event) => setQuickFilter(event.target.value)}
              >
                <option value="all">None</option>
                <option value="assigned">Assigned to me</option>
                <option value="due-soon">Due in 7 days</option>
              </select>
            </label>
            <label className="task-checkbox-label">
              <FilterCheckbox
                checked={overdueOnly}
                onChange={(event) => setOverdueOnly(event.target.checked)}
              />
              Overdue only
            </label>
            {viewMode === 'list' && (
              <label className="form-field workspace-task-group-select">
                Group
                <select
                  className="form-control form-control-compact"
                  value={groupBy}
                  onChange={(event) => setGroupBy(event.target.value)}
                >
                  <option value="status">Status</option>
                  <option value="assignee">Assignee</option>
                  <option value="priority">Priority</option>
                </select>
              </label>
            )}
          </div>
        )}
      </div>

      {selectedTaskIds.length > 0 && (
        <div className="workspace-task-bulk-bar">
          <div className="workspace-task-bulk-summary">
            <strong>{selectedTasks.length} selected</strong>
            <button
              className="workspace-task-bulk-clear"
              type="button"
              onClick={() => setSelectedTaskIds([])}
            >
              Clear selection
            </button>
          </div>
          {(canEditSelectedTasks || canAssignSelectedTasks || canCancelSelectedTasks) && (
            <>
              <select
                aria-label="Bulk priority"
                className="form-control form-control-compact"
                disabled={!canEditSelectedTasks}
                value={bulkPriority}
                onChange={(event) => {
                  setBulkPriority(event.target.value)
                  setBulkAssignee('')
                }}
              >
                <option value="">Set priority…</option>
                {['low', 'medium', 'high', 'urgent'].map((value) => (
                  <option key={value} value={value}>
                    {label(value)}
                  </option>
                ))}
              </select>
              <select
                aria-label="Bulk assignee"
                className="form-control form-control-compact"
                value={canSubmitBulkAssignee ? bulkAssignee : ''}
                disabled={!canAssignSelectedTasks || typeof bulkRequirement !== 'boolean'}
                onChange={(event) => {
                  setBulkAssignee(event.target.value)
                  setBulkPriority('')
                }}
              >
                <option value="">Reassign to…</option>
                {bulkAssignees.map((member) => (
                  <option key={member.user_id} value={member.user_id}>
                    {member.name || member.email}
                  </option>
                ))}
              </select>
              <button
                className="button button-primary button-compact"
                type="button"
                disabled={bulkBusy || (!(bulkPriority && canEditSelectedTasks) && !canSubmitBulkAssignee)}
                onClick={() =>
                  requestBulkConfirmation(
                    bulkAssignee ? 'assignee' : 'priority',
                  )
                }
              >
                Apply changes
              </button>
              {bulkCredentialHint && <span className="muted" role="status">{bulkCredentialHint}</span>}
              <button
                className="button button-outline button-compact workspace-task-bulk-cancel"
                type="button"
                disabled={!canCancelSelectedTasks || bulkBusy}
                title={
                  canCancelSelectedTasks
                    ? 'Cancel all selected tasks'
                    : 'Select active, non-cancelled tasks with no running execution'
                }
                onClick={() => requestBulkConfirmation('cancel')}
              >
                Cancel selected
              </button>
            </>
          )}
        </div>
      )}

      <div
        className={`workspace-task-list ${viewMode === 'board' ? 'workspace-task-board' : ''}`}
      >
        {showLoading ? (
          <LoadingState label="Loading tasks…" />
        ) : viewMode === 'board' ? (
          taskStatusOrder.map((status) => {
            const columnTasks = visibleTasks.filter(
              (task) => task.status === status,
            )
            return (
              <section className="workspace-task-board-column" key={status}>
                <h3>
                  {label(status)} <span>{columnTasks.length}</span>
                </h3>
                {columnTasks.length ? (
                  columnTasks.map(renderTaskCard)
                ) : (
                  <p className="workspace-task-board-empty">No tasks</p>
                )}
              </section>
            )
          })
        ) : (
          taskGroups.map(([group, groupTasks]) => (
            <section className="workspace-task-group" key={group}>
              <h3>
                {group} <span>{groupTasks.length}</span>
              </h3>
              {groupTasks.map(renderTaskCard)}
            </section>
          ))
        )}
        {!loading && !showLoading && !visibleTasks.length && (
          <div className="reference-empty">
            No tasks match these filters.{' '}
            <button
              className="text-button"
              type="button"
              onClick={clearTaskFilters}
            >
              Clear filters
            </button>
          </div>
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
                    {inputTask ? '· Input request' : selectedTask.approval ? '· Approval request' : standaloneTask ? '· Created by workflow' : `· Task uses version ${selectedTask.workflow_version}`}
                  </span>
                  <h3>{selectedTask.title}</h3>
                  <span
                    className={`workspace-task-status status-${selectedTask.status}`}
                  >
                    {inputTask?.values ? 'Submitted'
                      : inputTask && selectedTask.status === 'pending' ? 'Waiting for input'
                      : inputTask && selectedTask.status === 'completed' ? 'Timed out'
                      : selectedTask.approval?.decision ? label(selectedTask.approval.decision)
                      : selectedTask.approval && selectedTask.status === 'pending' ? 'Waiting for approval'
                      : label(selectedTask.status)}
                  </span>
                </div>
                <div className="task-window-primary-actions">
                  {allows(selectedTask, 'reject') && (
                    <button type="button" className="button button-outline button-compact" disabled={busy} onClick={() => decideApproval(selectedTask, false)}>
                      Reject
                    </button>
                  )}
                  {allows(selectedTask, 'approve') && (
                    <button type="button" className="button button-primary button-compact" disabled={busy} onClick={() => decideApproval(selectedTask, true)}>
                      Approve
                    </button>
                  )}
                  {standaloneTask && allows(selectedTask, 'complete') && (
                    <button type="button" className="button button-primary button-compact" disabled={busy} onClick={completeTask}>
                      Mark complete
                    </button>
                  )}
                  {selectedTask.task_type !== 'review' && canEditTaskWorkflow && onEditWorkflowDraft && (
                    <button
                      className="button button-outline button-compact"
                      type="button"
                      disabled={busy}
                      onClick={() => onEditWorkflowDraft(taskWorkflow)}
                    >
                      Edit workflow draft
                    </button>
                  )}
                  {!standaloneTask && allows(selectedTask, 'open_workflow') && (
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
                {(selectedTask.approval || inputTask ? ['overview'] : standaloneTask || selectedTask.task_type === 'file_upload' ? ['overview', 'attachments'] : !selectedTask.task_type || selectedTask.task_type === 'input_required' ? ['overview', 'attachments', 'executions', 'submissions'] : ['overview']).map(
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
                  {allows(selectedTask, 'submit_input') && (
                    <form className="workspace-task-action-form" onSubmit={submitTaskInput}>
                      <WorkflowRunInputFields fields={taskFormFields} input={taskFormInput}
                        onChange={setTaskFormInput} allowJson={false} disabled={busy} />
                      <button className="button button-primary button-compact" disabled={busy}>Submit input</button>
                    </form>
                  )}
                  {inputTask?.values && (
                    <dl className="task-window-meta">
                      {taskFormFields.filter(({ name }) => Object.hasOwn(inputTask.values, name)).map(({ name, label }) => (
                        <div key={name}><dt>{label || name}</dt><dd>{String(inputTask.values[name])}</dd></div>
                      ))}
                    </dl>
                  )}
                  {!standaloneTask && selectedTask.task_type && (
                  <div className="workspace-task-type-guidance">
                    <strong>{taskTypeLabel(selectedTask.task_type)} task</strong>
                    <p>
                      {selectedTask.task_type === 'general_task' && 'Complete the work, add an optional comment, then mark the task as completed.'}
                      {selectedTask.task_type === 'input_required' && 'Fill in the workflow input fields, run the workflow, and submit the result for review.'}
                      {selectedTask.task_type === 'file_upload' && 'Upload the required file in Attachments, then mark the task as completed.'}
                      {selectedTask.task_type === 'approval' && 'Review the submitted information, then approve it or reject it with a reason.'}
                      {selectedTask.task_type === 'review' && 'Check the submitted information and enter your review result before approving or requesting changes.'}
                    </p>
                  </div>
                  )}
                  {selectedTask.completion_comment && typeof selectedTask.decision_approved !== 'boolean' && (
                    <div className="workspace-task-completion-comment">
                      <strong>{selectedTask.task_type === 'review' ? 'Review message' : 'Completion comments'}</strong>
                      <p>{selectedTask.completion_comment}</p>
                    </div>
                  )}
                  {typeof selectedTask.decision_approved === 'boolean' && (
                    <div className="workspace-task-completion-comment">
                      <strong>Decision</strong>
                      <p>{selectedTask.decision_approved ? 'Approved' : 'Rejected'}</p>
                      {selectedTask.completion_comment && <p>{selectedTask.completion_comment}</p>}
                    </div>
                  )}
                  <dl className="task-window-meta">
                    <div>
                      <dt>Task type</dt>
                      <dd>{taskTypeLabel(selectedTask.task_type)}</dd>
                    </div>
                    <div>
                      <dt>{selectedTask.approval ? 'Approver' : 'Assignee'}</dt>
                      <dd>{memberName(selectedTask.assigned_to)}</dd>
                    </div>
                    {!standaloneTask && (
                      <div>
                        <dt>Reviewer</dt>
                        <dd>{memberName(selectedTask.reviewer_id)}</dd>
                      </div>
                    )}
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
                  executionRevision={executionRevision}
                  key={selectedTask.id}
                  activeTab={detailTab}
                  task={selectedTask}
                  assignees={eligibleAssignees(detailRequirement)}
                  assignmentRequirement={detailRequirement}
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
                  {runFieldsLoading && selectedTask.task_type === 'input_required' && (
                    <p className="muted">Loading workflow input fields…</p>
                  )}
                  {runTask?.id === selectedTask.id && selectedTask.task_type === 'input_required' && allows(selectedTask, 'execute') && (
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
                      <WorkflowRunInputFields fields={runFields} input={runInput} onChange={setRunInput} allowJson={false} disabled={busy} />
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
                  {allows(selectedTask, 'submit') && selectedTask.task_type === 'input_required' && (
                      <form
                        className="workspace-task-action-form"
                        onSubmit={submitResult}
                      >
                        <label className="form-field">
                          Result
                          <textarea
                            className="form-control"
                            required={selectedTask.task_type === 'review'}
                            rows={3}
                            value={result}
                            onChange={(event) => setResult(event.target.value)}
                          />
                        </label>
                        {executionStatus && executionStatus !== 'completed' && (
                          <small>
                            Workflow execution is {label(executionStatus)}.
                            You can submit once it completes.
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
                  {!standaloneTask && allows(selectedTask, 'complete') && ['general_task', 'file_upload'].includes(selectedTask.task_type) && (
                    <div className="workspace-task-action-form">
                      {selectedTask.task_type === 'file_upload' && (
                        <p className="muted">
                          {selectedTask.attachments?.length
                            ? `${selectedTask.attachments.length} file(s) uploaded.`
                            : 'Upload the required file below before completing.'}
                        </p>
                      )}
                      <button
                        className="button button-primary"
                        type="button"
                        disabled={busy || (selectedTask.task_type === 'file_upload' && !selectedTask.attachments?.length)}
                        onClick={() => setCompleteConfirmationOpen(true)}
                      >
                        Mark as Completed
                      </button>
                    </div>
                  )}
                  {allows(selectedTask, 'review_result') && selectedTask.task_type === 'review' && (
                    <div className="workspace-task-action-form">
                      <label className="form-field">
                        Review message
                        <textarea
                          className="form-control"
                          required
                          rows={3}
                          value={result}
                          onChange={(event) => setResult(event.target.value)}
                        />
                      </label>
                      <button
                        className="button button-primary"
                        type="button"
                        disabled={busy || !result.trim()}
                        onClick={submitReviewResult}
                      >
                        Submit Review
                      </button>
                    </div>
                  )}
                  {allows(selectedTask, 'decide') && selectedTask.task_type === 'approval' && (
                    <div className="workspace-task-action-form">
                      <label className="form-field">
                        Rejection reason {selectedTask.task_type === 'approval' ? '(required to reject)' : ''}
                        <textarea
                          className="form-control"
                          rows={3}
                          value={feedback}
                          onChange={(event) => setFeedback(event.target.value)}
                        />
                      </label>
                      <div className="workspace-task-review-actions">
                        <button
                          className="button button-outline"
                          type="button"
                          disabled={busy || !feedback.trim()}
                          onClick={() => decideTask(false)}
                        >
                          Reject
                        </button>
                        <button
                          className="button button-primary"
                          type="button"
                          disabled={busy}
                          onClick={() => decideTask(true)}
                        >
                          Approve
                        </button>
                      </div>
                    </div>
                  )}
                  {allows(selectedTask, 'review') && (
                      <div className="workspace-task-action-form">
                        <label className="form-field">
                          Review result
                          <textarea
                            className="form-control"
                            required={selectedTask.task_type === 'review'}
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
                            {selectedTask.task_type === 'approval' ? 'Reject' : 'Request changes'}
                          </button>
                          <button
                            className="button button-primary"
                            type="button"
                            disabled={busy || (selectedTask.task_type === 'review' && !feedback.trim())}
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
      {completeConfirmationOpen && (
        <ConfirmationDialog
          title="Mark this task as completed?"
          confirmLabel="Mark as Completed"
          confirmClassName="button button-primary"
          busy={busy}
          onClose={() => setCompleteConfirmationOpen(false)}
          onConfirm={completeTask}
        >
          <p>
            {selectedTask?.task_type === 'file_upload'
              ? 'The uploaded file will remain attached to this task.'
              : 'This will complete the task and save your optional comment.'}
          </p>
        </ConfirmationDialog>
      )}
      {bulkConfirmation && (
        <ConfirmationDialog
          title={
            bulkConfirmation === 'cancel'
              ? `Cancel ${selectedTasks.length} task${selectedTasks.length === 1 ? '' : 's'}?`
              : `Apply changes to ${selectedTasks.length} task${selectedTasks.length === 1 ? '' : 's'}?`
          }
          busy={bulkBusy}
          confirmLabel={
            bulkConfirmation === 'cancel'
              ? 'Cancel selected tasks'
              : 'Confirm changes'
          }
          busyLabel={bulkConfirmation === 'cancel' ? 'Cancelling…' : 'Saving…'}
          confirmClassName={
            bulkConfirmation === 'cancel'
              ? 'button button-danger'
              : 'button button-primary'
          }
          onClose={() => setBulkConfirmation('')}
          onConfirm={performBulkAction}
        >
          <p>
            {bulkConfirmation === 'cancel' ? (
              <>
                This will cancel{' '}
                <strong>{selectedTasks.length} selected tasks</strong>. This
                action cannot be undone.
              </>
            ) : bulkConfirmation === 'assignee' ? (
              <>
                Reassign <strong>{selectedTasks.length} selected tasks</strong>{' '}
                to {memberName(bulkAssignee)}?
              </>
            ) : (
              <>
                Set the priority of{' '}
                <strong>{selectedTasks.length} selected tasks</strong> to{' '}
                {label(bulkPriority)}?
              </>
            )}
          </p>
        </ConfirmationDialog>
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
      {pageCount > 1 && (
        <Pagination
          page={page}
          pageCount={pageCount}
          onPageChange={setPage}
          ariaLabel="Task pages"
          className="workspace-tasks-pagination"
          caption={`Showing ${(page - 1) * pageSize + 1} to ${Math.min(page * pageSize, totalTasks)} of ${totalTasks} tasks`}
        />
      )}
    </section>
  )
}
