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
  const props = { task: { ...task }, canManage: true, userId: 'u', assignees: [{ user_id: 'u' }, { user_id: 'v' }], reviewers: [{ user_id: 'r' }], selectedAttachments: [], onSelectAttachments() {}, setBusy() {}, onChange(updated) { props.task = updated } }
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
  const file = { id: 'a', filename: 'result.txt', size: 10, uploaded_by: 'u' }
  const props = { task: { ...task, status: 'in_progress', attachments: [file] }, canManage: true, canWork: true, userId: 'u', assignees: [], reviewers: [], selectedAttachments: [], onSelectAttachments(ids) { props.selectedAttachments = ids }, setBusy() {}, onChange(updated) { props.task = updated } }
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
  assert.equal(nodes(view.render(), (node) => node.type === 'button' && text(node) === 'Delete').length, 0)
})

test('viewer estimates without executing, then executes with identical input and task scope', async () => {
  const requests = []
  const props = { task: { ...task }, canvas: { nodes: [], node_definitions: [] }, canExecute: true, loading: false, onTaskChange(updated) { props.task = updated } }
  const view = await mount('components/TaskWorkflowExecution.jsx', 'TaskWorkflowExecution', props, async (path, options) => {
    requests.push({ path, options })
    if (!options) return props.task
    return path.endsWith('/estimate') ? { prediction: { min_ms: 10, max_ms: 20, expected_ms: 15, basis: 'baseline' }, nodes: [] } : { id: 'e', status: 'queued' }
  })
  await view.flush()
  button(view.render(), 'Add workflow input').props.onClick()
  field(view.render(), 'Workflow input').props.onChange({ target: { value: '{"message":"hello"}' } })
  await view.flush()
  await button(view.render(), 'Estimate time').props.onClick()
  assert.ok(!requests.some((request) => request.options && request.path.endsWith('/executions')))
  assert.deepEqual(JSON.parse(requests.at(-1).options.body), { revision: 7, entry_node_id: null, input: { message: 'hello' } })
  await nodes(view.render(), (node) => node.type === 'form')[0].props.onSubmit(event)
  const execute = requests.find((request) => request.path.endsWith('/executions'))
  assert.equal(JSON.parse(execute.options.body).revision, 7)
  assert.deepEqual(JSON.parse(execute.options.body).input, { message: 'hello' })
  assert.equal(button(view.render(), 'Execute workflow').props.disabled, true)
  props.canExecute = false
  assert.equal(button(view.render(), 'Estimate time').props.disabled, true)
})

test('batch task creation has multiple assignees and a stable retry key', async () => {
  const requests = []
  const props = { workspaceId: 'w', workflows: [{ id: 'wf', published_version: 3, name: 'Workflow' }], members: [], userId: 'u', canManage: true }
  const view = await mount('pages/WorkspaceTasksPage.jsx', 'WorkspaceTasksPage', props, async (path, options) => {
    requests.push({ path, options })
    if (options) throw new Error('Try again')
    return []
  })
  button(view.render(), 'New task').props.onClick()
  field(view.render(), 'Title').props.onChange({ target: { value: 'Batch' } })
  field(view.render(), 'Published workflow').props.onChange({ target: { value: 'wf' } })
  nodes(view.render(), (node) => node.type === 'input' && node.props.type === 'checkbox')[0].props.onChange({ target: { checked: true } })
  field(view.render(), 'Assignees').props.onChange({ target: { selectedOptions: [{ value: 'u' }, { value: 'v' }] } })
  field(view.render(), 'Reviewer').props.onChange({ target: { value: 'r' } })
  await nodes(view.render(), (node) => node.type === 'form')[0].props.onSubmit(event)
  await nodes(view.render(), (node) => node.type === 'form')[0].props.onSubmit(event)
  assert.equal(requests[0].path, '/api/workspaces/w/tasks/batch')
  const first = JSON.parse(requests[0].options.body)
  assert.deepEqual(first.assignee_ids, ['u', 'v'])
  assert.equal(first.workflow_version, 3)
  assert.equal(first.assigned_to, undefined)
  assert.equal(first.request_key, JSON.parse(requests[1].options.body).request_key)
})

test('my task views use role filters and submissions include selected attachments', async () => {
  const requests = []
  const current = { ...task, status: 'in_progress', workflow_id: 'wf', current_execution_id: 'e', attachments: [{ id: 'a', filename: 'proof.txt' }] }
  const props = { workspaceId: 'w', workflows: [], members: [], userId: 'u', canWork: true, canReview: true }
  const view = await mount('pages/WorkspaceTasksPage.jsx', 'WorkspaceTasksPage', props, async (path, options) => {
    requests.push({ path, options })
    if (path === '/api/tasks/t/submit') return { ...current, status: 'pending_review' }
    if (path === '/api/tasks/t') return current
    if (path === '/api/executions/e') return { status: 'completed' }
    return [current]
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
    return path.startsWith('/api/executions/') ? { status: 'completed', nodes: [{ node_id: 'n', status: 'completed', outputs: { message: 'sent' } }] } : rows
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

test('task details open in a separate tabbed window and leave list cards compact', async () => {
  const current = { ...task, workflow_id: 'wf', workflow_version: 1, submissions: [], attachments: [] }
  const view = await mount('pages/WorkspaceTasksPage.jsx', 'WorkspaceTasksPage', { workspaceId: 'w', workflows: [], members: [], userId: 'u', canWork: true }, async (path) => path === '/api/tasks/t' ? current : [current])
  try {
    await view.flush()
    await new Promise((resolve) => setTimeout(resolve, 280))
    await nodes(view.render(), (node) => node.props?.className === 'workspace-task-summary')[0].props.onClick()
    const window = nodes(view.render(), (node) => node.type === 'dialog-shell' && node.props.dialogClassName?.includes('task-detail-window'))[0]
    assert.ok(window, 'Task uses the detail window')
    const card = nodes(view.render(), (node) => node.type === 'article')[0]
    assert.equal(nodes(card, (node) => node.props?.className === 'workspace-task-detail').length, 0)
    assert.equal(nodes(window, (node) => node.props?.role === 'tab').length, 4)
    button(view.render(), 'Attachments0').props.onClick()
    assert.equal(nodes(view.render(), (node) => node.type === 'task-tools')[0].props.activeTab, 'attachments')
    button(view.render(), 'Done').props.onClick()
    assert.equal(nodes(view.render(), (node) => node.type === 'dialog-shell').length, 0)
  } finally { view.dispose() }
})
