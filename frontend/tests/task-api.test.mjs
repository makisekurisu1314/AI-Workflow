import assert from 'node:assert/strict'
import test from 'node:test'
import { mount, nodes, text, button, field, event } from './helpers/component-harness.mjs'

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

test('attachment download keeps authentication and returns bytes', async () => {
  const original = globalThis.fetch
  const { api, setAccessToken } = await import(`../src/api.js?binary=${Date.now()}`)
  setAccessToken('test-token')
  globalThis.fetch = async (path, options) => {
    assert.equal(path, '/api/tasks/t/attachments/a')
    assert.equal(options.headers.get('Authorization'), 'Bearer test-token')
    assert.equal(options.responseType, undefined)
    return new Response(new Uint8Array([0, 255, 20]), { headers: { 'Content-Type': 'application/octet-stream' } })
  }
  try { assert.deepEqual([...new Uint8Array(await (await api('/api/tasks/t/attachments/a', { responseType: 'blob' })).arrayBuffer())], [0, 255, 20]) }
  finally { globalThis.fetch = original }
})

test('binary downloads refresh expired authentication and preserve API failures', async () => {
  const original = globalThis.fetch
  const { api, setAccessToken } = await import(`../src/api.js?refresh=${Date.now()}`)
  setAccessToken('expired')
  let count = 0
  globalThis.fetch = async (path, options) => {
    count += 1
    if (count === 1) return json({ success: false, error: { message: 'Expired' } }, 401)
    if (count === 2) { assert.equal(path, '/api/auth/refresh'); return json({ data: { access_token: 'fresh' } }) }
    assert.equal(options.headers.get('Authorization'), 'Bearer fresh')
    return new Response('file')
  }
  try {
    assert.equal(await (await api('/api/tasks/t/attachments/a', { responseType: 'blob' })).text(), 'file')
    globalThis.fetch = async () => json({ success: false, error: { code: 'TASK_FORBIDDEN', message: 'Denied' } }, 403)
    await assert.rejects(api('/api/tasks/t/attachments/a', { responseType: 'blob' }), (error) => error.code === 'TASK_FORBIDDEN' && error.message === 'Denied')
  } finally { globalThis.fetch = original }
})

const task = { id: 't', revision: 7, title: 'Send update', description: '', priority: 'medium', status: 'pending', assigned_to: 'u', reviewer_id: 'r', attachments: [], submissions: [], active_execution_count: 0 }

test('task editing and reassignment send current revision and correct fields', async () => {
  const requests = []
  const props = { task: { ...task, allowed_actions: ['edit', 'assign'] }, assignmentRequirement: false, assignees: [{ user_id: 'u' }, { user_id: 'v' }], reviewers: [{ user_id: 'r' }], selectedAttachments: [], onSelectAttachments() {}, setBusy() {}, onChange(updated) { props.task = updated } }
  const view = await mount('components/TaskDetailsTools.jsx', 'TaskDetailsTools', props, async (path, options) => { requests.push({ path, options }); return options ? { ...props.task, revision: props.task.revision + 1 } : [] })
  await view.flush()
  button(view.render(), 'Edit task').props.onClick()
  field(view.render(), 'Title').props.onChange({ target: { value: 'New title' } })
  await nodes(view.render(), (node) => node.type === 'form')[0].props.onSubmit(event)
  assert.deepEqual(JSON.parse(requests.at(-1).options.body), { revision: 7, title: 'New title', description: '', priority: 'medium', due_at: null })
  button(view.render(), 'Reassign').props.onClick()
  field(view.render(), 'Assignee').props.onChange({ target: { value: 'v' } })
  await nodes(view.render(), (node) => node.type === 'form')[0].props.onSubmit(event)
  assert.equal(requests.at(-1).path, '/api/tasks/t/assignment')
  assert.deepEqual(JSON.parse(requests.at(-1).options.body), { revision: 8, assigned_to: 'v', reviewer_id: 'r' })
})

test('attachments upload raw bytes, select for submission and protect submitted files', async () => {
  const requests = []
  const file = { id: 'a', filename: 'result.txt', size: 10, uploaded_by: 'u', allowed_actions: ['delete'] }
  const props = { task: { ...task, status: 'in_progress', attachments: [file], allowed_actions: ['attach', 'submit'] }, assignees: [], reviewers: [], selectedAttachments: [], onSelectAttachments(ids) { props.selectedAttachments = ids }, setBusy() {}, onChange(updated) { props.task = updated } }
  const view = await mount('components/TaskDetailsTools.jsx', 'TaskDetailsTools', props, async (path, options) => { requests.push({ path, options }); return options ? props.task : [] })
  await view.flush()
  nodes(view.render(), (node) => node.type === 'input' && node.props.type === 'checkbox')[0].props.onChange({ target: { checked: true } })
  assert.deepEqual(props.selectedAttachments, ['a'])
  const upload = new Blob(['hello']); upload.name = 'a b.txt'
  await nodes(view.render(), (node) => node.type === 'input' && node.props.type === 'file')[0].props.onChange({ target: { files: [upload], value: 'file' } })
  assert.equal(requests.at(-1).options.body, upload)
  assert.equal(requests.at(-1).options.headers['Content-Type'], 'application/octet-stream')
  assert.equal(new URL(requests.at(-1).path, 'http://local').searchParams.get('filename'), 'a b.txt')
  button(view.render(), 'Delete').props.onClick()
  assert.ok(!requests.some((request) => request.options?.method === 'DELETE'))
  await button(view.render(), 'Delete attachment').props.onClick()
  assert.equal(requests.at(-1).options.method, 'DELETE')
  assert.equal(JSON.parse(requests.at(-1).options.body).revision, 7)
  props.task.submissions = [{ attachment_ids: ['a'] }]
  file.allowed_actions = []
  assert.equal(nodes(view.render(), (node) => node.type === 'button' && text(node) === 'Delete').length, 0)
})

test('viewer estimates without executing, then executes with identical input and task scope', async () => {
  const requests = []
  const canvas = { nodes: [], node_definitions: [], inputs: {
    message: { label: 'Message', kind: 'string', required: true },
    amount: { label: 'Amount', kind: 'number', required: true, default: 10 },
    confirm: { label: 'Confirm', kind: 'boolean' },
  } }
  const props = { task: { ...task, allowed_actions: ['execute'] }, canvas, loading: false, onTaskChange(updated) { props.task = updated } }
  const view = await mount('components/TaskWorkflowExecution.jsx', 'TaskWorkflowExecution', props, async (path, options) => {
    requests.push({ path, options })
    if (!options) return props.task
    if (path.endsWith('/estimate')) return { prediction: { min_ms: 10, max_ms: 20, expected_ms: 15, basis: 'baseline' }, nodes: [] }
    props.task = { ...props.task, status: 'in_progress', active_execution_count: 1, current_execution_id: 'e', allowed_actions: ['open_workflow'] }
    return { id: 'e', status: 'queued' }
  })
  await view.flush()
  const fields = nodes(view.render(), (node) => node.type?.name === 'WorkflowRunInputFields')[0].props
  assert.deepEqual(fields.fields.map((item) => item.name), ['message', 'amount', 'confirm'])
  assert.equal(fields.allowJson, false)
  await button(view.render(), 'Estimate time').props.onClick()
  await nodes(view.render(), (node) => node.type === 'form')[0].props.onSubmit(event)
  assert.ok(!requests.some((request) => request.options?.method === 'POST'))
  assert.match(text(view.render()), /Enter a value for Message/)
  fields.onChange({ mode: 'fields', values: { message: 'hello', confirm: 'false' } })
  await view.flush()
  await button(view.render(), 'Estimate time').props.onClick()
  assert.ok(!requests.some((request) => request.options && request.path.endsWith('/executions')))
  const expectedInput = { message: 'hello', confirm: false }
  assert.deepEqual(JSON.parse(requests.at(-1).options.body), { revision: 7, entry_node_id: null, input: expectedInput })
  await nodes(view.render(), (node) => node.type === 'form')[0].props.onSubmit(event)
  const execute = requests.find((request) => request.path.endsWith('/executions'))
  assert.equal(JSON.parse(execute.options.body).revision, 7)
  assert.deepEqual(JSON.parse(execute.options.body).input, expectedInput)
  assert.equal(nodes(view.render(), (node) => node.type === 'button' && text(node) === 'Execute workflow').length, 0)
  assert.equal(nodes(view.render(), (node) => node.type === 'button' && text(node) === 'Estimate time').length, 0)
})

function mockTaskWindow(t) {
  const listeners = new Map()
  const originalWindow = globalThis.window
  const originalHTMLElement = globalThis.HTMLElement
  globalThis.HTMLElement = class HTMLElement {}
  globalThis.window = {
    addEventListener: (type, listener) => listeners.set(type, listener),
    removeEventListener: (type) => listeners.delete(type),
    // Keep the delayed loading indicator out of tests with immediate API responses.
    setTimeout: () => 0,
    clearTimeout: () => {},
  }
  t.after(() => {
    if (originalWindow === undefined) delete globalThis.window
    else globalThis.window = originalWindow
    if (originalHTMLElement === undefined) delete globalThis.HTMLElement
    else globalThis.HTMLElement = originalHTMLElement
  })
  return listeners
}

test('batch task creation has multiple assignees and a stable retry key', async (t) => {
  mockTaskWindow(t)
  const requests = []
  const roles = [
    { id: 'worker', permissions: ['tasks.work', 'workflows.read', 'credentials.use'] },
    { id: 'worker-no-credentials', permissions: ['tasks.work', 'workflows.read'] },
    { id: 'reviewer', permissions: ['tasks.review', 'workflows.read'] },
    { id: 'no-workflow-access', permissions: ['tasks.work'] },
  ]
  const members = [
    { user_id: 'u', name: 'First worker', role_id: 'worker' },
    { user_id: 'v', name: 'Second worker', role_id: 'worker' },
    { user_id: 'r', name: 'Reviewer', role_id: 'reviewer' },
    { user_id: 'x', name: 'Restricted worker', role_id: 'no-workflow-access' },
    { user_id: 'y', name: 'Worker without credential access', role_id: 'worker-no-credentials' },
  ]
  const props = { workspaceId: 'w', workflows: [{ id: 'wf', published_version: 3, name: 'Workflow' }], members, userId: 'u', canManage: true }
  const view = await mount('pages/WorkspaceTasksPage.jsx', 'WorkspaceTasksPage', props, async (path, options) => {
    if (path === '/api/workspaces/w/roles') return roles
    if (path === '/api/workflows/wf/versions/3') return { credential_ids: ['credential'] }
    if (options?.method === 'POST') {
      requests.push({ path, options })
      throw new Error('Try again')
    }
    return { items: [], total: 0 }
  })
  try {
    await view.flush()
    button(view.render(), 'New task').props.onClick()
    field(view.render(), 'Title').props.onChange({ target: { value: 'Batch' } })
    field(view.render(), 'Published workflow').props.onChange({ target: { value: 'wf' } })
    await view.flush()
    assert.ok(text(view.render()).includes('Only members with Use credentials permission can be assigned.'))
    nodes(view.render(), (node) => node.props.className === 'workspace-task-batch-toggle')[0].props.onChange(true)
    const choices = nodes(view.render(), (node) => node.props.className === 'workspace-task-assignee-option')
    const names = choices.map((choice) => text(nodes(choice, (node) => node.type === 'strong')[0]))
    assert.deepEqual(names, ['First worker', 'Second worker'])
    for (const choice of choices) {
      nodes(choice, (node) => node.type === 'input' && node.props.type === 'checkbox')[0].props.onChange({ target: { checked: true } })
    }
    field(view.render(), 'Reviewer').props.onChange({ target: { value: 'r' } })
    await nodes(view.render(), (node) => node.type === 'form')[0].props.onSubmit(event)
    await nodes(view.render(), (node) => node.type === 'form')[0].props.onSubmit(event)
    assert.equal(requests[0].path, '/api/workspaces/w/tasks/batch')
    const first = JSON.parse(requests[0].options.body)
    assert.deepEqual(first.assignee_ids, ['u', 'v'])
    assert.equal(first.workflow_version, 3)
    assert.equal(first.assigned_to, undefined)
    assert.ok(first.request_key)
    assert.equal(first.request_key, JSON.parse(requests[1].options.body).request_key)
  } finally { view.dispose() }
})

test('my task views use role filters and submissions include selected attachments', async (t) => {
  mockTaskWindow(t)
  const requests = []
  const current = { ...task, task_type: 'input_required', status: 'in_progress', workflow_id: 'wf', current_execution_id: 'e', allowed_actions: ['submit'], attachments: [{ id: 'a', filename: 'proof.txt' }] }
  const props = { workspaceId: 'w', workflows: [], members: [], userId: 'u', canWork: true, canReview: true }
  const view = await mount('pages/WorkspaceTasksPage.jsx', 'WorkspaceTasksPage', props, async (path, options) => {
    requests.push({ path, options })
    if (path === '/api/tasks/t/submit') return { ...current, status: 'pending_review' }
    if (path === '/api/tasks/t') return current
    if (path === '/api/executions/e') return { status: 'completed' }
    return { items: [current], total: 1 }
  })
  try {
    await view.flush()
    field(view.render(), 'View').props.onChange({ target: { value: 'assigned' } })
    await view.flush()
    await new Promise((resolve) => setTimeout(resolve, 280))
    assert.ok(requests.some((request) => request.path.includes('/api/tasks/my?') && request.path.includes('role=assigned') && request.path.includes('workspace_id=w')))
    await nodes(view.render(), (node) => node.props?.className === 'workspace-task-summary')[0].props.onClick()
    nodes(view.render(), (node) => node.type === 'task-tools')[0].props.onSelectAttachments(['a'])
    field(view.render(), 'Result').props.onChange({ target: { value: 'Done' } })
    await nodes(view.render(), (node) => node.type === 'form' && node.props.className === 'workspace-task-action-form')[0].props.onSubmit(event)
    assert.deepEqual(JSON.parse(requests.find((request) => request.path === '/api/tasks/t/submit').options.body), { revision: 7, execution_id: 'e', result: 'Done', attachment_ids: ['a'] })
    field(view.render(), 'View').props.onChange({ target: { value: 'reviewer' } })
    await view.flush()
    await new Promise((resolve) => setTimeout(resolve, 280))
    assert.ok(requests.some((request) => request.path.includes('role=reviewer')))
  } finally { view.dispose() }
})

test('execution history supports pagination and opens results', async () => {
  const requests = []
  const rows = Array.from({ length: 20 }, (_, index) => ({ id: `run-${index}`, status: 'completed', created_at: '2026-11-09T00:00:00Z' }))
  const view = await mount('components/TaskDetailsTools.jsx', 'TaskDetailsTools', { task, canManage: false, userId: 'u', selectedAttachments: [] }, async (path) => {
    requests.push(path)
    return path.startsWith('/api/executions/') ? { status: 'completed', nodes: [{ node_id: 'n', status: 'completed', output: { message: 'sent' } }] } : rows
  })
  await view.flush()
  assert.equal(nodes(view.render(), (node) => node.type === 'button' && text(node) === 'Edit task').length, 0)
  await button(view.render(), 'Load more executions').props.onClick()
  assert.ok(requests.at(-1).includes('before=run-19'))
  await button(view.render(), 'View result').props.onClick()
  assert.ok(requests.includes('/api/executions/run-0'))
  assert.ok(requests.includes('/api/executions/run-0/progress'))
  assert.ok(requests.includes('/api/executions/run-0/analysis'))
  assert.ok(text(view.render()).includes('sent'))
})

test('task execution actions come from the backend response', async () => {
  const props = { task, selectedAttachments: [] }
  let allowedActions = ['cancel']
  const view = await mount('components/TaskDetailsTools.jsx', 'TaskDetailsTools', props, async (path) => {
    if (path === '/api/executions/e') return { id: 'e', task_id: task.id, status: 'running', allowed_actions: allowedActions }
    if (path.startsWith('/api/executions/')) return {}
    return [{ id: 'e', status: 'running' }]
  })
  try {
    await view.flush()
    await button(view.render(), 'View result').props.onClick()
    assert.ok(button(view.render(), 'Cancel execution'))
    allowedActions = []
    await button(view.render(), 'View result').props.onClick()
    assert.equal(nodes(view.render(), (node) => node.type === 'button' && text(node) === 'Cancel execution').length, 0)
  } finally { view.dispose() }
})

test('task details open in a separate tabbed window and leave list cards compact', async (t) => {
  mockTaskWindow(t)
  const current = { ...task, task_type: 'input_required', workflow_id: 'wf', workflow_version: 1, allowed_actions: ['open_workflow'], submissions: [], attachments: [] }
  let workflow = { id: 'wf', name: 'Invoice', published_version: 2, allowed_actions: ['edit'] }
  const opened = []
  const props = {
    workspaceId: 'w', workflows: [], members: [], userId: 'u',
    onOpenWorkflow: (item) => opened.push(item.workflow_version),
    onEditWorkflowDraft: (item) => opened.push(item.id),
  }
  const view = await mount('pages/WorkspaceTasksPage.jsx', 'WorkspaceTasksPage', props, async (path) => {
    if (path === '/api/tasks/t') return current
    if (path === '/api/workflows/wf') return workflow
    return { items: [current], total: 1 }
  })
  try {
    await view.flush()
    await new Promise((resolve) => setTimeout(resolve, 280))
    await nodes(view.render(), (node) => node.props?.className === 'workspace-task-summary')[0].props.onClick()
    await view.flush()
    const window = nodes(view.render(), (node) => node.type === 'dialog-shell' && node.props.dialogClassName?.includes('task-detail-window'))[0]
    assert.ok(window, 'Task uses the detail window')
    const card = nodes(view.render(), (node) => node.type === 'article')[0]
    assert.equal(nodes(card, (node) => node.props?.className === 'workspace-task-detail').length, 0)
    assert.equal(nodes(window, (node) => node.props?.role === 'tab').length, 4)
    assert.match(text(window), /Task uses version 1/)
    button(view.render(), 'Edit workflow draft').props.onClick()
    await button(view.render(), 'Open workflow').props.onClick()
    assert.deepEqual(opened, ['wf', 1])
    workflow = { ...workflow, published_version: 3, allowed_actions: [] }
    props.workflowRevision = 1
    await view.flush()
    assert.equal(nodes(view.render(), (node) => node.type === 'button' && text(node) === 'Edit workflow draft').length, 0)
    await button(view.render(), 'Open workflow').props.onClick()
    assert.deepEqual(opened, ['wf', 1, 1])
    button(view.render(), 'Attachments0').props.onClick()
    assert.equal(nodes(view.render(), (node) => node.type === 'task-tools')[0].props.activeTab, 'attachments')
    button(view.render(), 'Done').props.onClick()
    assert.equal(nodes(view.render(), (node) => node.type === 'dialog-shell').length, 0)
  } finally { view.dispose() }
})

test('workflow-created tasks can be completed without running a workflow', async (t) => {
  mockTaskWindow(t)
  const current = {
    ...task, workflow_id: 'wf', workflow_version: 1, source_execution_id: 'e',
    status: 'pending', allowed_actions: ['complete'], submissions: [], attachments: [],
  }
  const requests = []
  const view = await mount('pages/WorkspaceTasksPage.jsx', 'WorkspaceTasksPage', {
    workspaceId: 'w', workflows: [], members: [], userId: 'u',
    onOpenWorkflow: () => assert.fail('Standalone task should not open a workflow'),
  }, async (path, options) => {
    if (path === '/api/tasks/t') return current
    if (path === '/api/tasks/t/complete') {
      requests.push(JSON.parse(options.body))
      return { ...current, status: 'completed', allowed_actions: [] }
    }
    assert.ok(!path.startsWith('/api/workflows/'), path)
    return { items: [current], total: 1 }
  })
  try {
    await view.flush()
    await new Promise((resolve) => setTimeout(resolve, 280))
    await nodes(view.render(), (node) => node.props?.className === 'workspace-task-summary')[0].props.onClick()
    const detail = nodes(view.render(), (node) => node.props?.dialogClassName?.includes('task-detail-window'))[0]
    assert.equal(nodes(detail, (node) => node.props?.role === 'tab').length, 2)
    await button(view.render(), 'Mark complete').props.onClick()
    assert.deepEqual(requests, [{ revision: current.revision }])
    assert.match(text(view.render()), /Task completed/)
  } finally { view.dispose() }
})

test('an approval task submits the decision from the Tasks tab', async (t) => {
  mockTaskWindow(t)
  const current = {
    ...task, workflow_id: 'wf', workflow_version: 1, source_execution_id: 'e',
    approval: { decision: null }, allowed_actions: ['approve', 'reject'],
  }
  const requests = []
  const handleTaskRequest = async (path, options) => {
    if (path === '/api/tasks/t') return current
    if (path === '/api/tasks/t/approval') {
      requests.push(JSON.parse(options.body))
      return { ...current, status: 'completed', approval: { decision: 'rejected' }, allowed_actions: [] }
    }
    return { items: [current], total: 1 }
  }
  const view = await mount('pages/WorkspaceTasksPage.jsx', 'WorkspaceTasksPage', {
    workspaceId: 'w', workflows: [], members: [], userId: 'u',
  }, handleTaskRequest)
  try {
    await view.flush()
    await new Promise((resolve) => setTimeout(resolve, 280))
    await nodes(view.render(), (node) => node.props?.className === 'workspace-task-summary')[0].props.onClick()
    assert.match(text(view.render()), /Waiting for approval/)
    const props = nodes(view.render(), (node) => node.type?.name === 'TaskResponseActions')[0].props
    const actions = await mount('components/TaskResponseActions.jsx', 'TaskResponseActions', props, handleTaskRequest)
    assert.ok(button(actions.render(), 'Approve'))
    await button(actions.render(), 'Reject').props.onClick()
    assert.deepEqual(requests, [{ revision: current.revision, approved: false }])
    assert.match(text(actions.render()), /Rejection recorded/)
    assert.match(text(view.render()), /Rejected/)
  } finally { view.dispose() }
})

test('assignees submit a typed input request from Tasks', async (t) => {
  mockTaskWindow(t)
  const current = {
    ...task, source_execution_id: 'e', allowed_actions: ['submit_input'],
    input_request: { fields: { amount: { label: 'Amount', kind: 'number', required: true } }, values: null },
  }
  const requests = []
  const handleTaskRequest = async (path, options) => {
    if (path === '/api/tasks/t') return current
    if (path === '/api/tasks/t/input') {
      const request = JSON.parse(options.body)
      requests.push(request)
      return { ...current, status: 'completed', input_request: { ...current.input_request, values: request.values }, allowed_actions: [] }
    }
    return { items: [current], total: 1 }
  }
  const view = await mount('pages/WorkspaceTasksPage.jsx', 'WorkspaceTasksPage', {
    workspaceId: 'w', workflows: [], members: [], userId: 'u',
  }, handleTaskRequest)
  try {
    await view.flush()
    await new Promise((resolve) => setTimeout(resolve, 280))
    await nodes(view.render(), (node) => node.props?.className === 'workspace-task-summary')[0].props.onClick()
    assert.match(text(view.render()), /Waiting for input/)
    const props = nodes(view.render(), (node) => node.type?.name === 'TaskResponseActions')[0].props
    const actions = await mount('components/TaskResponseActions.jsx', 'TaskResponseActions', props, handleTaskRequest)
    const form = nodes(actions.render(), (node) => node.type === 'form' && text(node).includes('Submit input'))[0]
    await form.props.onSubmit({ preventDefault() {} })
    assert.equal(requests.length, 0)
    const input = nodes(actions.render(), (node) => typeof node.type === 'function' && node.props?.fields?.[0]?.name === 'amount')[0]
    input.props.onChange({ mode: 'fields', values: { amount: '19.25' } })
    await nodes(actions.render(), (node) => node.type === 'form' && text(node).includes('Submit input'))[0]
      .props.onSubmit({ preventDefault() {} })
    assert.deepEqual(requests, [{ revision: current.revision, values: { amount: 19.25 } }])
    assert.match(text(actions.render()), /Input submitted/)
    assert.match(text(view.render()), /Submitted/)
  } finally { view.dispose() }
})

test('slash focuses the Tasks search input', async (t) => {
  const listeners = mockTaskWindow(t)
  const view = await mount('pages/WorkspaceTasksPage.jsx', 'WorkspaceTasksPage', {
    workspaceId: 'w', workflows: [], members: [], userId: 'u', canWork: true,
  }, async () => ({ items: [], total: 0 }))
  try {
    await view.flush()
    const search = nodes(view.render(), (node) => node.props['aria-label'] === 'Search tasks')[0]
    let focused = false
    let prevented = false
    search.props.ref.current = { focus: () => { focused = true } }
    listeners.get('keydown')({ key: '/', preventDefault: () => { prevented = true } })
    assert.equal(focused, true)
    assert.equal(prevented, true)
  } finally { view.dispose() }
})

test('task filters and sort are sent with page requests beyond 100 tasks', async (t) => {
  mockTaskWindow(t)
  const requests = []
  const view = await mount('pages/WorkspaceTasksPage.jsx', 'WorkspaceTasksPage', {
    workspaceId: 'w', workflows: [], members: [{ user_id: 'u', name: 'Assignee' }], userId: 'u', canWork: true,
  }, async (path) => {
    requests.push(new URL(path, 'http://local').searchParams)
    return { items: [], total: 123 }
  })
  async function load() {
    await view.flush()
    await new Promise((resolve) => setTimeout(resolve, 280))
  }
  try {
    await load()
    nodes(view.render(), (node) => node.type === 'button' && node.props.className?.startsWith('workspace-task-filter-button'))[0].props.onClick()
    field(view.render(), 'Assignee').props.onChange({ target: { value: 'u' } })
    field(view.render(), 'Quick filter').props.onChange({ target: { value: 'due-soon' } })
    field(view.render(), 'Sort').props.onChange({ target: { value: 'priority' } })
    await load()
    nodes(view.render(), (node) => node.type === 'pagination')[0].props.onPageChange(14)
    await load()
    const query = requests.at(-1)
    assert.equal(query.get('page'), '14')
    assert.equal(query.get('limit'), '8')
    assert.equal(query.get('sort'), 'priority')
    assert.equal(query.get('assigned_to'), 'u')
    assert.equal(query.get('active_only'), 'true')
    assert.ok(Date.parse(query.get('due_after')) < Date.parse(query.get('due_before')))
  } finally { view.dispose() }
})
