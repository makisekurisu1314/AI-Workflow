import assert from 'node:assert/strict'
import test from 'node:test'
import { parseJsonObject } from '../src/utils/json.js'
import { createRequestKey } from '../src/utils/requestKey.js'
import { formatDate, formatDateTime, formatDuration, titleCase, toLocalDateTime } from '../src/utils/format.js'
import { applyPublishedVersion, getTriggerNodes, layoutWorkflowPreview, roundCoordinateUp, edgeIdentity } from '../src/utils/workflowGraph.js'
import { workflowReportHtml } from '../src/utils/workflowAnalytics.js'
import { activityDetail } from '../src/utils/activityDetails.js'
import { downloadBlob } from '../src/utils/download.js'
import { fetchExecutionMetrics, cancelExecution, retryExecution } from '../src/services/executions.js'
import { mount, nodes, text, field, button, event } from './helpers/component-harness.mjs'

test('workflow folders survive a reload and stay scoped to each workspace', async () => {
  const original = globalThis.localStorage
  const stored = new Map()
  globalThis.localStorage = {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
    removeItem: (key) => stored.delete(key),
  }
  const open = (workspaceId) => mount('hooks/useWorkflowFolderSelection.js', 'useWorkflowFolderSelection', {
    userId: 'member', workspaceId,
  })
  try {
    const key = 'workflow-folder:member:team-a'
    const first = await open('team-a')
    first.render()[1]('invoice-folder')
    first.dispose()
    assert.equal(stored.get(key), 'invoice-folder')
    const reloaded = await open('team-a')
    const another = await open('team-b')
    try {
      assert.equal(reloaded.render()[0], 'invoice-folder')
      assert.equal(another.render()[0], 'all')
    } finally {
      reloaded.dispose()
      another.dispose()
    }
  } finally {
    if (original === undefined) delete globalThis.localStorage
    else globalThis.localStorage = original
  }
})

test('workspace test delivery settings read and save only the selected workspace', async () => {
  const requests = []
  const view = await mount('components/WorkspaceTestDeliverySettings.jsx', 'WorkspaceTestDeliverySettings', {
    workspaceId: 'team-a',
  }, async (path, options) => {
    requests.push({ path, options })
    return options?.body ? JSON.parse(options.body) : { email: 'team-a@example.com', discord_channel: '12345' }
  })
  try {
    await view.flush()
    assert.equal(field(view.render(), 'Test email address').props.value, 'team-a@example.com')
    field(view.render(), 'Test Discord channel ID').props.onChange({ target: { value: '' } })
    await nodes(view.render(), (node) => node.type === 'form')[0].props.onSubmit(event)
    assert.deepEqual(requests.map(({ path }) => path), [
      '/api/workspaces/team-a/test-delivery', '/api/workspaces/team-a/test-delivery',
    ])
    assert.deepEqual(JSON.parse(requests[1].options.body), { email: 'team-a@example.com', discord_channel: null })
    assert.match(text(view.render()), /Test destinations saved/)
  } finally {
    view.dispose()
  }
})

test('activity uses recorded and current names and falls back to resource types', () => {
  const folders = [{ id: 'f', name: 'Current folder' }]
  const workflows = [{ id: 'w', name: 'Invoice follow-up' }]
  assert.equal(activityDetail({ resource_type: 'workflow_folder', resource_id: 'f', resource_name: 'Original folder' }, { folders }), 'Original folder')
  assert.equal(activityDetail({ resource_type: 'workflow_folder', resource_id: 'f' }, { folders }), 'Current folder')
  assert.equal(activityDetail({ resource_type: 'execution', resource_id: 'e', workflow_id: 'w' }, { workflows }), 'Invoice follow-up')
  assert.equal(activityDetail({ resource_type: 'task', resource_id: 'internal-id' }), 'Task')
})

test('shared pagination uses the same controls on every page and can jump', async () => {
  const props = { page: 1, pageCount: 19, onPageChange: (page) => { props.page = page } }
  const view = await mount('components/Pagination.jsx', 'Pagination', props)
  const controls = () => nodes(view.render(), (node) => node.type === 'button')
  assert.equal(controls().length, 3)
  for (let count = 0; count < 9; count += 1) controls()[2].props.onClick()
  assert.equal(controls().length, 3)
  assert.equal(text(controls()[1]), 'Page 10 of 19')
  controls()[1].props.onClick()
  const jumpInput = () => nodes(view.render(), (node) => node.type === 'input')[0]
  assert.equal(jumpInput().props.type, 'text')
  assert.equal(jumpInput().props.inputMode, 'numeric')
  jumpInput().props.onChange({ target: { value: '999' } })
  assert.equal(jumpInput().props.value, '19')
  assert.equal(controls().length, 2)
  const input = jumpInput().props
  input.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {}, currentTarget: { blur: input.onBlur } })
  assert.equal(text(controls()[1]), 'Page 19 of 19')
  assert.equal(controls()[2].props.disabled, true)
  controls()[1].props.onClick()
  jumpInput().props.onBlur()
  assert.equal(text(controls()[1]), 'Page 19 of 19')
  controls()[1].props.onClick()
  jumpInput().props.onChange({ target: { value: '6' } })
  jumpInput().props.onBlur()
  assert.equal(text(controls()[1]), 'Page 6 of 19')
  view.dispose()
})

test('workflow audit activity shows basic publication information', async () => {
  const view = await mount('components/WorkflowActivityList.jsx', 'WorkflowActivityList', {
    activity: [
      { id: 'publish', kind: 'workflow.published', workflow_version: 2, outcome: 'success', actor_name: 'Alex', created_at: '2026-11-21T00:00:00Z' },
      { id: 'move', kind: 'workflow.folder_changed', outcome: 'success', actor_name: 'Alex', created_at: '2026-11-20T00:00:00Z' },
    ],
  })
  const rows = nodes(view.render(), (node) => node.type === 'li')
  assert.match(text(rows[0]), /Version 2 published/)
  assert.match(text(rows[0]), /Alex/)
  assert.match(text(rows[1]), /Workflow folder changed/)
  assert.equal(nodes(rows[0], (node) => node.type === 'button').length, 0)
  view.dispose()
})

test('workflow versions show the publisher and note and open the selected version', async () => {
  let selected
  const view = await mount('components/WorkflowVersionList.jsx', 'WorkflowVersionList', {
    workflowId: 'invoice',
    publishedVersion: 2,
    onOpenVersion: (version) => { selected = version },
  }, async (path) => {
    assert.equal(path, '/api/workflows/invoice/versions?limit=100')
    return [
      { version: 3, published_by_name: 'Alex', published_at: '2026-11-22T00:00:00Z' },
      { version: 2, published_by_name: 'Alex', version_note: 'Update invoice reminder', published_at: '2026-11-21T00:00:00Z' },
    ]
  })
  const tree = await view.flush()
  const [otherVersion, row] = nodes(tree, (node) => node.type === 'button')
  assert.doesNotMatch(text(otherVersion), /Current/)
  assert.match(text(row), /Version 2CurrentPublished by AlexUpdate invoice reminder/)
  assert.equal(nodes(row, (node) => node.type === 'time')[0].props.dateTime, '2026-11-21T00:00:00Z')
  row.props.onClick()
  assert.deepEqual(selected, { workflow_id: 'invoice', workflow_version: 2 })
  view.dispose()
})

test('the first publication updates the workflow used by controls without replacing newer draft metadata', () => {
  const workflow = { id: 'invoice', status: 'draft', revision: 3, published_version: null, allowed_actions: ['publish'] }
  const version = { workflow_id: 'invoice', version: 1, published_revision: 4, allowed_actions: ['publish', 'run', 'manage_triggers'] }
  assert.deepEqual(applyPublishedVersion(workflow, version), { ...workflow, revision: 4, published_version: 1, allowed_actions: version.allowed_actions })
  assert.equal(applyPublishedVersion({ ...workflow, revision: 5 }, version).revision, 5)
  const unrelated = { ...workflow, id: 'other' }
  assert.equal(applyPublishedVersion(unrelated, version), unrelated)
})

test('one scoped stream batches inbox, task and execution updates', async (t) => {
  const previous = globalThis.document
  let visibilityChanged
  globalThis.document = {
    visibilityState: 'visible',
    addEventListener(type, callback) { if (type === 'visibilitychange') visibilityChanged = callback },
    removeEventListener() {},
  }
  t.after(() => {
    if (previous === undefined) delete globalThis.document
    else globalThis.document = previous
  })
  let events
  let connection
  let requests = 0
  const view = await mount('hooks/useLiveUpdates.js', 'useLiveUpdates', { userId: 'user', workspaceId: 'ws', view: 'tasks' }, undefined, {
    async apiStream(path, { signal }) {
      requests += 1
      assert.equal(path, '/api/updates/stream?workspace_id=ws')
      connection = signal
      const body = new ReadableStream({ start(controller) { events = controller } })
      signal.addEventListener('abort', () => events.close(), { once: true })
      return { body }
    },
  })
  try {
    await view.flush()
    const push = (value) => events.enqueue(new TextEncoder().encode(value))
    push('event: ready\ndata: {}\n\n')
    await new Promise((resolve) => setTimeout(resolve, 210))
    assert.equal(view.render().executions, 1)
    assert.equal(view.render().webhooks, undefined)
    visibilityChanged()
    await new Promise((resolve) => setTimeout(resolve, 210))
    assert.equal(view.render().executions, 1)
    document.visibilityState = 'hidden'
    push('event: update\ndata: {"topic":"execution_finished"}\n\n')
    push('event: update\ndata: {"topic":"execution_finished"}\n\n')
    push('event: update\ndata: {"topic":"inbox"}\n\n')
    await new Promise((resolve) => setTimeout(resolve, 210))
    assert.equal(view.render().executions, 1)
    document.visibilityState = 'visible'
    visibilityChanged()
    await new Promise((resolve) => setTimeout(resolve, 210))
    const revisions = view.render()
    assert.equal(requests, 1)
    assert.deepEqual([revisions.inbox, revisions.tasks, revisions.executions, revisions.dashboard, revisions.activity], [2, 2, 2, 1, 1])
    assert.equal(revisions.webhooks, undefined)
  } finally { view.dispose() }
  assert.equal(connection.aborted, true)
})

test('two editor sessions receive the committed canvas position on their existing scoped streams', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const original = globalThis.document
  globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  t.after(() => {
    if (original === undefined) delete globalThis.document
    else globalThis.document = original
  })
  const connections = new Map()
  const previews = []
  const editors = await Promise.all(['editor-a', 'editor-b'].map((userId) => mount(
    'hooks/useLiveUpdates.js', 'useLiveUpdates',
    { userId, workspaceId: 'workspace', workflowId: 'invoice', view: 'editor',
      onParameterPreview: (preview) => previews.push([userId, preview]) },
    undefined,
    { async apiStream(path, { signal }) {
      assert.equal(path, '/api/updates/stream?workspace_id=workspace&workflow_id=invoice')
      const body = new ReadableStream({ start(controller) { connections.set(userId, controller) } })
      signal.addEventListener('abort', () => connections.get(userId).close(), { once: true })
      return { body }
    } },
  )))
  try {
    await Promise.all(editors.map((editor) => editor.flush()))
    const encoder = new TextEncoder()
    const emit = (data) => connections.forEach((stream) => {
      stream.enqueue(encoder.encode(`event: canvas_update\ndata: ${JSON.stringify(data)}\n\n`))
    })
    emit({ workflow_id: 'other', revision: 9, positions: [] })
    await Promise.all(editors.map((editor) => editor.flush()))
    assert.ok(editors.every((editor) => editor.render().canvasUpdate === undefined))
    const update = { workflow_id: 'invoice', revision: 8, positions: [{ id: 'node', position: { x: 27, y: 14 } }] }
    emit(update)
    emit({ ...update, revision: 7 })
    await Promise.all(editors.map((editor) => editor.flush()))
    for (const editor of editors) assert.deepEqual(editor.render().canvasUpdate, update)
    const draft = { workflow_id: 'invoice', actor_id: 'editor-a', node_id: 'node', field: 'message', text: 'Still typing' }
    connections.forEach((stream) => {
      stream.enqueue(encoder.encode(`event: parameter_preview\ndata: ${JSON.stringify(draft)}\n\n`))
    })
    await Promise.all(editors.map((editor) => editor.flush()))
    assert.deepEqual(previews, [['editor-b', draft]])
  } finally { editors.forEach((editor) => editor.dispose()) }
})

test('workflow presence slows down while idle, reports node changes immediately, and pauses in hidden tabs', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const original = globalThis.document
  const document = new EventTarget()
  document.visibilityState = 'visible'
  globalThis.document = document
  t.after(() => {
    if (original === undefined) delete globalThis.document
    else globalThis.document = original
  })
  const props = { workflowId: 'invoice', nodeId: 'first', enabled: true }
  const requests = []
  let shared = false
  const view = await mount('hooks/useWorkflowPresence.js', 'useWorkflowPresence', props, async (path, options) => {
    requests.push({ path, node: JSON.parse(options.body).node_id })
    return { revision: 2, editors: shared ? [{ user_id: 'peer', self: false }] : [] }
  }, {
    // The harness supplies a single props argument to the export.
    args: (value) => [value.workflowId, value.nodeId, value.enabled],
  })
  try {
    await view.flush()
    assert.deepEqual(requests, [{ path: '/api/workflows/invoice/canvas/presence', node: 'first' }])
    t.mock.timers.tick(7999)
    await view.flush()
    assert.equal(requests.length, 1)
    t.mock.timers.tick(1)
    await view.flush()
    assert.equal(requests.length, 2)
    shared = true
    props.nodeId = 'second'
    await view.flush()
    assert.equal(requests.at(-1).node, 'second')
    t.mock.timers.tick(4000)
    await view.flush()
    assert.equal(requests.length, 4)
    document.visibilityState = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    props.nodeId = 'third'
    t.mock.timers.tick(30000)
    await view.flush()
    assert.equal(requests.length, 4)
    document.visibilityState = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    await view.flush()
    assert.equal(requests.length, 5)
    assert.equal(requests.at(-1).node, 'third')
  } finally { view.dispose() }
})

test('workflow history keeps the run list visible when opening execution details', async () => {
  const auditPaths = []
  const runs = [
    { id: '01AAAAAAAAAAAAAAAAAAAAAAAA', status: 'completed', version: 1 },
    { id: '01BBBBBBBBBBBBBBBBBBBBBBBB', status: 'failed', version: 1 },
  ]
  const view = await mount('components/WorkflowExecutionsDialog.jsx', 'WorkflowExecutionsDialog', {
    workflow: { id: 'workflow', name: 'Invoice follow-up', published_version: 2 },
  }, async (path) => {
    if (path.includes('/activity?')) {
      auditPaths.push(path)
      return [{ id: 'published', kind: 'workflow.published', outcome: 'success' }]
    }
    if (path.endsWith('/executions?limit=20')) return runs
    if (path === '/api/workflows/workflow/versions/2') return { nodes: [{ id: 'node-a', name: 'New name' }] }
    if (path === '/api/workflows/workflow/versions/1') return {
      nodes: [
        { id: 'node-a', name: 'Notify', node_type: 'email_send', node_type_version: 1 },
        { id: 'node-b', name: 'Notify', node_type: 'discord_send_message', node_type_version: 1 },
      ],
      node_definitions: [
        { node_type: 'email_send', version: 1, name: 'Email' },
        { node_type: 'discord_send_message', version: 1, name: 'Discord' },
      ],
    }
    if (path === `/api/executions/${runs[0].id}`) return { ...runs[0], nodes: [
      { node_id: 'node-a', status: 'completed' }, { node_id: 'node-b', status: 'completed' },
    ] }
    return []
  })
  try {
    const runRows = (tree) => nodes(tree, (item) => item.props?.className === 'workflow-execution-history-row')
    const panel = await view.flush()
    assert.equal(runRows(panel).length, 2)
    runRows(panel)[0].props.onClick()
    const selected = await view.flush()
    assert.deepEqual(runRows(selected).map((item) => item.props['aria-pressed']), [true, false])
    assert.equal(nodes(selected, (item) => item.props?.['aria-label'] === 'Execution details').length, 1)
    const summaries = nodes(selected, (item) => item.type === 'summary').map(text)
    assert.deepEqual(summaries, ['Notify · Email · completed', 'Notify · Discord · completed'])
    assert.equal(nodes(selected, (item) => item.type === 'code' && text(item) === 'node-a').length, 1)
    assert.deepEqual(auditPaths, [])
    button(selected, 'Activity log').props.onClick()
    const activityPanel = await view.flush()
    assert.deepEqual(auditPaths, ['/api/workflows/workflow/activity?limit=100&type=all'])
    const log = nodes(activityPanel, (item) => item.type?.name === 'WorkflowActivityList')[0]
    assert.equal(log.props.activity[0].id, 'published')
    field(activityPanel, 'Type').props.onChange({ target: { value: 'publications' } })
    await view.flush()
    assert.equal(auditPaths.at(-1), '/api/workflows/workflow/activity?limit=100&type=publications')
    button(view.render(), 'Workflow versions').props.onClick()
    const versionsPanel = view.render()
    assert.equal(nodes(versionsPanel, (item) => item.type?.name === 'WorkflowVersionList')[0].props.workflowId, 'workflow')
  } finally {
    view.dispose()
  }
})

test('workflow controls can reopen directly on the versions tab', async () => {
  const view = await mount('components/WorkflowExecutionsDialog.jsx', 'WorkflowExecutionsDialog', {
    workflow: { id: 'invoice', name: 'Invoice follow-up' },
    initialMode: 'controls',
    initialSection: 'versions',
  })
  const tree = view.render()
  assert.equal(button(tree, 'Workflow versions').props['aria-selected'], true)
  assert.equal(nodes(tree, (item) => item.type?.name === 'WorkflowVersionList')[0].props.workflowId, 'invoice')
  view.dispose()
})

test('workflow controls open delivery history for webhook managers', async () => {
  const props = { workflow: { id: 'invoice', name: 'Invoice follow-up', published_version: 3 }, initialMode: 'controls' }
  const manager = await mount('components/WorkflowExecutionsDialog.jsx', 'WorkflowExecutionsDialog', { ...props, onSaveWebhook() {} })
  const reader = await mount('components/WorkflowExecutionsDialog.jsx', 'WorkflowExecutionsDialog', props)
  try {
    assert.ok(!nodes(reader.render(), (node) => node.props.role === 'tab' && text(node) === 'Webhook deliveries').length)
    button(manager.render(), 'Webhook deliveries').props.onClick()
    const panel = nodes(manager.render(), (node) => node.type?.name === 'WorkflowWebhookDeliveries')[0]
    assert.equal(panel.props.workflowId, 'invoice')
    panel.props.onOpenExecution({ id: 'run-1', version: 2 })
    assert.equal(button(manager.render(), 'Executions').props['aria-selected'], true)
    assert.ok(nodes(manager.render(), (node) => node.props['aria-label'] === 'Execution details').length)
  } finally {
    reader.dispose()
    manager.dispose()
  }
})

test('delivery history explains statuses and links duplicate receipts to their original execution', async () => {
  const requests = []
  const opened = []
  const base = { node_id: 'hook', provider: 'github', version: 2, received_at: '2026-12-02T00:00:00Z' }
  const rejected = { ...base, id: 'bad', status: 'rejected', reason: 'authentication_failed' }
  const duplicate = { ...base, id: 'duplicate', status: 'accepted', reason: 'duplicate_delivery', execution_id: 'run-1' }
  const ignored = { ...base, id: 'ping', status: 'ignored', reason: 'ping' }
  const interrupted = { ...base, id: 'interrupted', status: 'failed', reason: 'dispatch_interrupted' }
  const props = {
    workflowId: 'invoice', currentVersion: 3, webhooks: [],
    loadVersion: async () => ({ nodes: [{ id: 'hook', name: 'Invoice webhook' }] }),
    onOpenExecution: (run) => opened.push(run),
  }
  const view = await mount('components/WorkflowWebhookDeliveries.jsx', 'WorkflowWebhookDeliveries', props, async (path) => {
    requests.push(path)
    if (path.endsWith('/deliveries/bad')) return rejected
    if (path.endsWith('/deliveries/duplicate')) return duplicate
    if (path.includes('before=bad')) return { items: [ignored, interrupted], next_cursor: null }
    if (path.includes('status=rejected')) return { items: [rejected], next_cursor: null }
    return { items: [duplicate, rejected], next_cursor: 'bad' }
  })
  const rows = () => nodes(view.render(), (node) => node.props.className === 'workflow-activity-row webhook-delivery-row')
  try {
    await view.flush()
    assert.match(text(view.render()), /No execution started.*secret or signature/)
    rows()[0].props.onClick()
    await view.flush()
    assert.match(text(view.render()), /Invoice webhook/)
    assert.match(text(view.render()), /No new run was started/)
    button(view.render(), 'View execution').props.onClick()
    assert.deepEqual(opened, [{ id: 'run-1', version: 2 }])
    assert.ok(requests.includes('/api/workflows/invoice/triggers/hook/deliveries/duplicate'))
    button(view.render(), 'Load older deliveries').props.onClick()
    await view.flush()
    assert.equal(rows().length, 4)
    assert.match(text(view.render()), /GitHub connection check/)
    assert.match(text(view.render()), /Processing was interrupted before a workflow run was queued/)
    field(view.render(), 'Status').props.onChange({ target: { value: 'rejected' } })
    await view.flush()
    assert.match(requests.at(-1), /webhook-deliveries\?limit=20&status=rejected$/)
    assert.equal(rows().length, 1)
  } finally { view.dispose() }
})

test('webhook settings show the callback and save mapped inputs through the node action', async (t) => {
  const previous = globalThis.window
  globalThis.window = { location: { origin: 'https://workflow.example' } }
  t.after(() => { globalThis.window = previous })
  const saved = []
  const view = await mount('components/WorkflowWebhookSettings.jsx', 'WorkflowWebhookSettings', {
    workflowId: 'invoice', node: { id: 'hook', name: 'Invoice received' }, canExecute: true,
    onSave: async (...args) => { saved.push(args); return 'new-secret' },
  })
  assert.equal(field(view.render(), 'Webhook URL').props.value, 'https://workflow.example/api/hooks/invoice/hook')
  field(view.render(), 'Enable this webhook').props.onChange({ target: { checked: true } })
  field(view.render(), 'Workflow input mapping (JSON)').props.onChange({ target: { value: '{"invoice":{"pointer":"/id"}}' } })
  nodes(view.render(), (item) => item.type === 'form')[0].props.onSubmit({ preventDefault() {} })
  const panel = await view.flush()
  assert.deepEqual(saved, [['hook', { enabled: true, rotate_secret: false, webhook: {
    provider: 'json', delivery_id_pointer: null, events: [], input_mapping: { invoice: { pointer: '/id' } },
  } }]])
  assert.equal(field(panel, 'Webhook secret').props.value, 'new-secret')
  view.dispose()
})

test('AI Edit applies an unfinished preview when the server allows it', async () => {
  const calls = []
  const proposal = { nodes: [], edges: [] }
  const updated = { workflow: { id: 'weekly-report', revision: 2 } }
  let applied
  let closed = false
  const view = await mount('components/WorkflowAiEditDialog.jsx', 'default', {
    workflow: { id: 'weekly-report', name: 'Weekly Report', revision: 1 },
    onApplied: (canvas) => { applied = canvas },
    onClose: () => { closed = true },
  }, async (path, options) => {
    calls.push([path, JSON.parse(options.body)])
    return path.endsWith('/confirm') ? updated : {
      valid: false, can_apply: true, base_revision: 1, proposal,
    }
  })
  try {
    nodes(view.render(), (node) => node.type === 'textarea')[0].props.onChange({
      target: { value: 'Add a reporting step' },
    })
    await nodes(view.render(), (node) => node.type === 'form')[0].props.onSubmit(event)
    const apply = button(view.render(), 'Apply to draft')
    assert.equal(apply.props.disabled, false)
    await apply.props.onClick()
    assert.deepEqual(calls[1], ['/api/workflows/weekly-report/ai/edits/confirm', { revision: 1, proposal }])
    assert.equal(applied, updated)
    assert.equal(closed, true)
  } finally { view.dispose() }
})

test('AI Edit explains failures and keeps diagnostic codes in collapsed details', async () => {
  const cases = [
    ['AI_FORBIDDEN', /does not allow AI Edit/, {}],
    ['AI_CONNECTION_UNAVAILABLE', /default AI connection.*no longer available/, {}],
    ['AI_CAPABILITY_UNSUPPORTED', /does not support structured output/, {}],
    ['AI_TIMEOUT', /took too long to respond/, {}],
    ['AI_REPAIR_FAILED', /took too long to respond/, { last_error: { code: 'AI_TIMEOUT' } }],
    ['AI_PROVIDER_FAILED', /provider rejected the request/, { provider_http_status: 400 }],
    ['AI_PROVIDER_FAILED', /check the connection address/, { provider_http_status: 404 }],
    ['AI_PROVIDER_FAILED', /provider’s service returned an error/, { provider_http_status: 503 }],
    ['AI_AUTH_REJECTED', /credentials are missing, disabled, or rejected/, { provider_http_status: 401 }],
  ]
  for (const [code, reason, details] of cases) {
    const view = await mount('components/WorkflowAiEditDialog.jsx', 'default', {
      workflow: { id: 'weekly-report', name: 'Weekly Report', revision: 1 },
    }, async (path) => {
      assert.equal(path, '/api/workflows/weekly-report/ai/edits')
      throw Object.assign(new Error('AI request could not be completed'), { code, details })
    })
    try {
      const prompt = 'Add a reporting step'
      nodes(view.render(), (node) => node.type === 'textarea')[0].props.onChange({ target: { value: prompt } })
      await nodes(view.render(), (node) => node.type === 'form')[0].props.onSubmit(event)
      const rendered = view.render()
      const [alert] = nodes(rendered, (node) => node.props.role === 'alert')
      const [diagnostics] = nodes(rendered, (node) => node.type === 'details')
      assert.match(text(alert), reason)
      assert.ok(!text(alert).includes(code))
      assert.equal(diagnostics.props.open, undefined)
      assert.deepEqual(nodes(diagnostics, (node) => node.type === 'code').map(text),
        details.last_error ? [code, details.last_error.code] : [code])
      if (details.provider_http_status) {
        assert.ok(text(diagnostics).includes(`Provider HTTP status ${details.provider_http_status}`))
        assert.ok(!text(alert).includes(String(details.provider_http_status)))
      }
      assert.equal(nodes(rendered, (node) => node.type === 'textarea')[0].props.value, prompt)
    } finally { view.dispose() }
  }
})

test('workflow cards show list statuses on the first render', async () => {
  const workflows = [
    { trigger_status: 'enabled', allowed_actions: ['manage_triggers'] },
    { trigger_status: 'enabled', allowed_actions: [] },
    { trigger_status: 'disabled', allowed_actions: [] },
    { trigger_status: 'manual_only', allowed_actions: [] },
    { trigger_status: 'draft', allowed_actions: [] },
  ].map((workflow, index) => ({
    id: `workflow-${index}`, name: `Workflow ${index}`,
    published_version: workflow.trigger_status === 'draft' ? null : 2,
    ...workflow,
  }))
  const view = await mount('pages/WorkspaceWorkflowsPage.jsx', 'default', {
    workflowTotal: 151, visibleWorkflows: workflows, folders: [{ id: 'folder-a', name: 'Finance' }], folderFilter: 'all',
    overview: { total: 167, folder_counts: { 'folder-a': 124 } },
    search: '', page: 13, pageCount: 13, pageSize: 12,
  })
  const badges = nodes(view.render(), (node) => node.props.className?.startsWith('status-badge '))
  assert.deepEqual(badges.map(text), [
    'Published', 'Enabled', 'Published', 'Enabled', 'Published', 'Disabled',
    'Published', 'Manual only', 'Draft',
  ])
  assert.equal(badges[1].props.className, badges[3].props.className)
  assert.match(text(view.render()), /All workflows167 workflows.*Finance124 workflows/)
  assert.equal(nodes(view.render(), (node) => node.type === 'pagination')[0].props.caption, 'Showing 145 to 151 of 151 workflows')
  view.dispose()
})

test('workspace cards show server summaries including counts beyond 100', async () => {
  const view = await mount('components/WorkspaceCard.jsx', 'WorkspaceCard', {
    workspace: { id: 'w', name: 'Team', summary: {
      owner_name: 'Alex', member_count: 101, workflow_count: 150, can_delete_workspace: false,
    } },
  })
  assert.match(text(view.render()), /Owner: Alex.*Members: 101.*Workflows: 150/)
  view.dispose()
})

test('execution JSON accepts empty input and objects, rejecting non-object payloads', () => {
  for (const value of ['', '   ', '{}']) assert.deepEqual(parseJsonObject(value), {})
  assert.deepEqual(parseJsonObject('{"message":"你好","nested":{"ok":true}}'), { message: '你好', nested: { ok: true } })
  for (const value of ['null', '[]', '3', 'false', '"hello"']) assert.throws(() => parseJsonObject(value), /JSON object/)
  assert.throws(() => parseJsonObject('{bad}'), SyntaxError)
})

test('request keys remain nonempty, unique, and safe without randomUUID', (t) => {
  const keys = Array.from({ length: 100 }, createRequestKey)
  assert.equal(new Set(keys).size, keys.length)
  keys.forEach((key) => assert.match(key, /^[a-zA-Z0-9]+$/))
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined })
  t.after(() => descriptor ? Object.defineProperty(globalThis, 'crypto', descriptor) : delete globalThis.crypto)
  assert.ok(createRequestKey())
  assert.notEqual(createRequestKey(), createRequestKey())
})

test('shared formatting handles missing values, local inputs, and duration units', () => {
  assert.equal(formatDate(null, 'No due date'), 'No due date')
  assert.equal(formatDateTime('invalid'), '—')
  assert.equal(toLocalDateTime('invalid'), '')
  assert.equal(toLocalDateTime('2026-11-22T12:34:00'), '2026-11-22T12:34')
  assert.equal(formatDuration(null), '—')
  assert.equal(formatDuration(12.6), '13 ms')
  assert.equal(formatDuration(1500), '1.50 s')
  assert.equal(titleCase('changes_requested'), 'Changes Requested')
})

test('trigger matching uses execution metadata and the exact definition version', () => {
  const canvas = {
    nodes: [{ id: 'a', node_type: 'trigger', node_type_version: 1 }, { id: 'b', node_type: 'trigger', node_type_version: 2 }],
    node_definitions: [{ node_type: 'trigger', version: 1, category: 'custom', execution: { kind: 'trigger' } }, { node_type: 'trigger', version: 2, execution: { kind: 'action' } }],
  }
  assert.deepEqual(getTriggerNodes(canvas).map((node) => node.id), ['a'])
  assert.deepEqual(getTriggerNodes(undefined), [])
})

test('shared graph previews lay out branches and tolerate cycles or dangling edges', () => {
  const graphNodes = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  const edges = [{ source_node_id: 'a', target_node_id: 'b' }, { source_node_id: 'a', target_node_id: 'c' }]
  for (const compact of [false, true]) {
    const result = layoutWorkflowPreview(graphNodes, edges, compact)
    assert.ok(result.positions.get('b').x > result.positions.get('a').x)
    assert.equal(result.positions.get('b').x, result.positions.get('c').x)
    assert.notEqual(result.positions.get('b').y, result.positions.get('c').y)
    const cycle = layoutWorkflowPreview(graphNodes, [...edges, { source_node_id: 'b', target_node_id: 'a' }, { source_node_id: 'missing', target_node_id: 'a' }], compact)
    assert.ok(cycle.width < 2000)
    assert.equal(cycle.positions.size, 3)
  }
  assert.equal(roundCoordinateUp(1.2300000000000002), 1.23)
  assert.equal(roundCoordinateUp('invalid'), 'invalid')
  assert.notEqual(edgeIdentity({ source_port: 'a', target_port: 'b' }), edgeIdentity({ source_port: 'b', target_port: 'a' }))
})

test('PDF reports escape workflow, node, and recommendation text and retain trend data', () => {
  const html = workflowReportHtml({
    statistics: { mode: 'published', total_executions: 2 },
    nodes: { nodes: [{ node_id: 'n', node_name: '<script>node</script>', total_runs: 2 }] },
    trend: { interval: 'day', points: [{ bucket_start: '2026-11-22', total_executions: 2 }] },
    recommendations: [{ type: 'test', message: '<img src=x>', suggestion: 'A & B' }],
  }, '<script>workflow</script>')
  assert.ok(!html.includes('<script>'))
  assert.ok(!html.includes('<img src=x>'))
  assert.ok(html.includes('&lt;script&gt;workflow&lt;/script&gt;'))
  assert.ok(html.includes('A &amp; B'))
  assert.ok(html.includes('2026-11-22'))
  assert.ok(html.includes('Node performance'))
})

test('account avatars show the uploaded image and fall back to initials', async () => {
  const uploadedAvatar = 'data:image/webp;base64,example'
  const uploaded = await mount('components/ProfileAvatar.jsx', 'ProfileAvatar', {
    name: 'Ada Lee',
    avatar: uploadedAvatar,
  })
  assert.equal(uploaded.render().props.children.props.src, uploadedAvatar)

  const fallback = await mount('components/ProfileAvatar.jsx', 'ProfileAvatar', { name: 'Ada Lee', letters: 2 })
  assert.equal(fallback.render().props.children, 'AL')
})

test('workspace cards render the shared logo from the workspace record', async () => {
  const view = await mount('components/WorkspaceCard.jsx', 'WorkspaceCard', {
    workspace: {
      id: 'w',
      name: 'Finance',
      logo_style: { icon: 'clock', borderColor: '#3293d1', backgroundColor: '#eff9ff' },
    },
  })
  const logo = nodes(view.render(), (node) => node.props?.className === 'workspace-card-icon')[0]
  assert.equal(logo.props.style.borderColor, '#3293d1')
  assert.equal(logo.props.style.backgroundColor, '#eff9ff')
  assert.equal(logo.props.children.props.name, 'clock')
})

test('downloads remove temporary links and revoke URLs after starting the download', (t) => {
  const calls = []
  const previous = globalThis.document
  const link = { click() { calls.push('clicked') }, remove() { calls.push('removed') } }
  globalThis.document = { createElement: () => link, body: { appendChild() {} } }
  t.after(() => { globalThis.document = previous })
  t.mock.method(URL, 'createObjectURL', () => 'blob:test')
  t.mock.method(URL, 'revokeObjectURL', (url) => calls.push(url))
  let cleanup
  t.mock.method(globalThis, 'setTimeout', (callback) => { cleanup = callback })
  downloadBlob(new Blob(['file']), 'report.json')
  assert.equal(link.download, 'report.json')
  assert.deepEqual(calls, ['clicked', 'removed'])
  cleanup()
  assert.deepEqual(calls, ['clicked', 'removed', 'blob:test'])
})

test('execution services preserve revision and task scope, retaining partial metrics on failure', async (t) => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, body: options.body && JSON.parse(options.body) })
    if (url.endsWith('/analysis')) return new Response(JSON.stringify({ error: { message: 'Analysis unavailable' } }), { status: 503 })
    return new Response(JSON.stringify({ data: url.endsWith('/progress') ? { completed_nodes: 2 } : { id: 'new' } }))
  })
  const metrics = await fetchExecutionMetrics('run/1')
  assert.equal(metrics.progress.completed_nodes, 2)
  assert.equal(metrics.analysis, null)
  assert.equal(metrics.error, 'Analysis unavailable')
  await cancelExecution({ id: 'r', revision: 7 })
  assert.deepEqual(requests.at(-1).body, { revision: 7 })
  await retryExecution({ id: 'r', revision: 8, task_id: 't' }, 12)
  assert.equal(requests.at(-1).body.task_revision, 12)
  assert.equal(requests.at(-1).body.revision, 8)
  assert.ok(requests.at(-1).body.request_key)
  await retryExecution({ id: 'r', revision: 8 })
  assert.ok(!('task_revision' in requests.at(-1).body))
})

test('empty notification pages can still toggle select all', async () => {
  const view = await mount('pages/NotificationsPage.jsx', 'NotificationsPage', {}, async () => ({ items: [], total: 0 }))
  await view.flush()
  let input = field(view.render(), 'Select all on page')
  assert.ok(!input.props.disabled)
  input.props.onChange({ target: { checked: true } })
  assert.equal(field(view.render(), 'Select all on page').props.checked, true)
  field(view.render(), 'Select all on page').props.onChange({ target: { checked: false } })
  assert.equal(field(view.render(), 'Select all on page').props.checked, false)
})

test('notification rows resolve task and workflow names before opening details', async () => {
  const notifications = [
    { id: 'n1', kind: 'task_assigned', resource_type: 'task', resource_id: 'task-1', created_at: '2026-11-22T00:00:00Z' },
    { id: 'n2', kind: 'execution_failed', resource_type: 'execution', resource_id: 'execution-1', created_at: '2026-11-22T00:00:00Z' },
  ]
  const requests = []
  const view = await mount('pages/NotificationsPage.jsx', 'NotificationsPage', {}, async (path) => {
    requests.push(path)
    if (path.startsWith('/api/notifications?')) return { items: notifications, total: notifications.length }
    if (path === '/api/tasks/task-1') return { title: 'Review invoice' }
    if (path === '/api/executions/execution-1') return { workflow_id: 'w1' }
    if (path === '/api/workflows/w1') return { name: 'Invoice follow-up' }
    throw new Error('Unexpected request')
  })
  await view.flush()
  const content = text(await view.flush())
  assert.match(content, /Review invoice/)
  assert.match(content, /Invoice follow-up/)
  assert.doesNotMatch(content, /task-1|execution-1/)
  assert.equal(requests.length, 4)
  view.dispose()
})

test('notification select all stays scoped to the page and tracks individual selections', async () => {
  const notifications = Array.from({ length: 6 }, (_, index) => ({ id: `n${index}`, kind: 'task_assigned', resource_type: 'task', resource_id: `t${index}`, created_at: '2026-11-22T00:00:00Z' }))
  const view = await mount('pages/NotificationsPage.jsx', 'NotificationsPage', { workspaceId: 'workspace-1' }, async (path) => {
    if (!path.startsWith('/api/notifications?')) return {}
    const query = new URL(path, 'http://local').searchParams
    assert.equal(query.get('workspace_id'), 'workspace-1')
    if (query.get('kind') === 'task_assigned') {
      assert.equal(query.get('read'), 'false')
      return { items: [notifications[5]], total: 106 }
    }
    return { items: notifications.slice(0, 5), total: 106 }
  })
  await view.flush()
  field(view.render(), 'Select all on page').props.onChange({ target: { checked: true } })
  assert.ok(button(view.render(), 'Delete selected (5)'))
  const selection = nodes(view.render(), (node) => node.props?.className === 'filter-checkbox notification-select')[0]
  selection.props.onChange()
  assert.equal(field(view.render(), 'Select all on page').props.checked, false)
  assert.ok(button(view.render(), 'Delete selected (4)'))
  const pagination = nodes(view.render(), (node) => node.type === 'pagination')[0]
  assert.equal(pagination.props.pageCount, 22)
  pagination.props.onPageChange(2)
  await view.flush()
  assert.equal(field(view.render(), 'Select all on page').props.checked, false)
  field(view.render(), 'Select all on page').props.onChange({ target: { checked: true } })
  assert.ok(button(view.render(), 'Delete selected (5)'))
  field(view.render(), 'Status').props.onChange({ target: { value: 'unread' } })
  field(view.render(), 'Type').props.onChange({ target: { value: 'task_assigned' } })
  await view.flush()
  await view.flush()
  const filteredPager = nodes(view.render(), (node) => node.type === 'pagination')[0]
  assert.equal(filteredPager.props.page, 1)
  filteredPager.props.onPageChange(22)
  await view.flush()
  const lastPage = nodes(view.render(), (node) => node.type === 'pagination')[0].props
  assert.equal(lastPage.caption, 'Showing 106 to 106 of 106 notifications')
  assert.equal(lastPage.page, 22)
  view.dispose()
})

test('notifications refresh the current page when a live inbox update shifts its rows', async () => {
  const props = { liveRevision: 0 }
  const pages = []
  const view = await mount('pages/NotificationsPage.jsx', 'NotificationsPage', props, async (path) => {
    pages.push(new URL(path, 'http://local').searchParams.get('page'))
    return { items: [], total: 12 }
  })
  try {
    await view.flush()
    nodes(view.render(), (node) => node.type === 'pagination')[0].props.onPageChange(2)
    await view.flush()
    props.liveRevision += 1
    await view.flush()
    assert.deepEqual(pages, ['1', '2', '2'])
  } finally { view.dispose() }
})

test('workspace activity filters at the server and requests a page after the first 100 events', async () => {
  const originalWindow = globalThis.window
  globalThis.window = { setTimeout: () => 0, clearTimeout() {} }
  const requests = []
  const view = await mount('pages/WorkspaceActivityPage.jsx', 'WorkspaceActivityPage', { workspace: { id: 'w' } }, async (path) => {
    requests.push(new URL(path, 'http://local').searchParams)
    return { items: [], total: 118 }
  })
  try {
    await view.flush()
    const typeFilter = field(view.render(), 'Type')
    assert.ok(!nodes(typeFilter, (node) => node.type === 'option').some((node) => node.props.value === 'notifications'))
    typeFilter.props.onChange({ target: { value: 'executions' } })
    await view.flush()
    nodes(view.render(), (node) => node.type === 'pagination')[0].props.onPageChange(13)
    await view.flush()
    assert.equal(requests.at(-1).get('type'), 'executions')
    assert.equal(requests.at(-1).get('page'), '13')
    assert.equal(requests.at(-1).get('limit'), '9')
  } finally {
    view.dispose()
    if (originalWindow === undefined) delete globalThis.window
    else globalThis.window = originalWindow
  }
})

test('dashboard refreshes statistics and activity from shared updates without hiding existing data', async () => {
  const requests = []
  let finishTrend
  let failTrend
  let completed = false
  const props = { workspace: { id: 'w' }, members: [], canReadWorkflows: true, liveUpdates: {} }
  const view = await mount('pages/WorkspaceDashboardPage.jsx', 'WorkspaceDashboardPage', props, async (path) => {
    requests.push(path)
    if (path.startsWith('/api/analytics/')) return new Promise((resolve, reject) => {
      finishTrend = resolve
      failTrend = reject
    })
    if (path === '/api/workspaces/w/workflow-overview') {
      return { total: 151, published: 123, recent: [{ id: 'old', name: 'Recent workflow', published_version: 2 }] }
    }
    if (path === '/api/workspaces/w/workflows?limit=100') return []
    return { items: [{ id: 'activity', kind: completed ? 'execution.completed' : 'workflow.published', resource_name: 'Invoice follow-up' }], total: 106 }
  })
  try {
    let content = text(await view.flush())
    assert.ok(requests.includes('/api/workspaces/w/activity?type=all&page=1&limit=4'))
    assert.match(content, /Recent activity.*Workflow published.*Invoice follow-up/)
    assert.match(content, /Published workflows123/)
    assert.match(content, /Recently updated workflows.*Recent workflow/)
    assert.ok(!requests.some((path) => path.includes('/workflows?')))
    assert.match(content, /Executions \(30d\)—/)
    const requestsBeforeAnalytics = requests.length
    nodes(view.render(), (node) => node.type === 'button' && text(node).trim() === 'Analytics')[0].props.onClick()
    await view.flush()
    assert.equal(requests.length, requestsBeforeAnalytics + 1)
    assert.equal(requests.at(-1), '/api/workspaces/w/workflows?limit=100')
    finishTrend({ points: [] })
    content = text(await view.flush())
    assert.match(content, /Executions \(30d\)0/)
    const idleRequests = requests.length
    completed = true
    props.liveUpdates = { dashboard: 1, activity: 1 }
    assert.match(text(await view.flush()), /Executions \(30d\)0/)
    assert.equal(requests.length, idleRequests + 2)
    assert.match(text(view.render()), /Recent activity.*Execution completed/)
    finishTrend({ points: [{ total_executions: 7 }] })
    assert.match(text(await view.flush()), /Executions \(30d\)7/)
    props.liveUpdates = { dashboard: 2, activity: 2 }
    await view.flush()
    failTrend(new Error('Analytics service unavailable'))
    assert.match(text(await view.flush()), /Executions \(30d\)7/)
  } finally { view.dispose() }
})

test('credential pagination keeps the kind filter on later requests', async () => {
  const requests = []
  const view = await mount('services/listById.js', 'listById', '/api/workspaces/w/credentials?kind=bearer_token', async (path) => {
    requests.push(path)
    if (path.includes('after=')) return [{ id: 'credential-101' }]
    return Array.from({ length: 100 }, (_, index) => ({ id: `credential-${index + 1}` }))
  })
  const rows = await view.render()
  assert.equal(rows.at(-1).id, 'credential-101')
  assert.deepEqual(requests, [
    '/api/workspaces/w/credentials?kind=bearer_token&limit=100',
    '/api/workspaces/w/credentials?kind=bearer_token&limit=100&after=credential-100',
  ])
})

test('Workflows requests only the selected page and lets the server apply search and folder filters', async () => {
  const props = { workspaceId: 'workspace', active: true, page: 13, limit: 12, search: 'Invoice & Co', folder: 'finance' }
  const requests = []
  const view = await mount('hooks/useWorkspaceWorkflowList.js', 'useWorkspaceWorkflowList', props, async (path) => {
    requests.push(path)
    return path.includes('/workflow-overview') ? { total: 250 } : { total: 151, items: [{ id: 'last-page' }] }
  })
  try {
    const result = await view.flush()
    assert.deepEqual(requests, [
      '/api/workspaces/workspace/workflows?page=13&limit=12&search=Invoice+%26+Co&folder_id=finance',
      '/api/workspaces/workspace/workflow-overview?counts_only=true',
    ])
    assert.equal(result.result.value.total, 151)
    props.page = 12
    await view.flush()
    assert.equal(requests.length, 3)
    assert.match(requests.at(-1), /page=12&limit=12/)
  } finally { view.dispose() }
})

test('the home activity dialog requests one server page with the selected workspace filter', async () => {
  const requests = []
  const view = await mount('components/WorkspaceActivityDialog.jsx', 'WorkspaceActivityDialog', {
    workspaces: [{ id: 'finance', name: 'Finance' }],
  }, async (path) => {
    requests.push(path)
    return { items: [], total: 140 }
  })
  try {
    await view.flush()
    nodes(view.render(), (node) => node.type === 'select')[0].props.onChange({ target: { value: 'finance' } })
    await view.flush()
    nodes(view.render(), (node) => node.type === 'pagination')[0].props.onPageChange(6)
    await view.flush()
    assert.deepEqual(requests, [
      '/api/workspaces/activity?page=1&limit=20',
      '/api/workspaces/activity?page=1&limit=20&workspace_id=finance',
      '/api/workspaces/activity?page=6&limit=20&workspace_id=finance',
    ])
  } finally { view.dispose() }
})

test('AI connections preserve the last loaded list on error and Retry reloads only that list', async (t) => {
  const originalWindow = globalThis.window
  globalThis.window = { setTimeout: () => 0, clearTimeout() {} }
  t.after(() => {
    if (originalWindow === undefined) delete globalThis.window
    else globalThis.window = originalWindow
  })
  const requests = []
  let listRequest = 0
  const path = '/api/workspaces/w/ai/connections'
  const view = await mount('components/WorkspaceCredentials.jsx', 'default', {
    workspaceId: 'w', canManage: true,
  }, async (url) => {
    requests.push(url)
    if (url === path) {
      listRequest += 1
      if (listRequest === 1 || listRequest === 3) throw new Error('The AI service is temporarily unavailable.')
      if (listRequest === 2) return [{ id: 'c', name: 'Saved AI', enabled: true, provider: 'test', model: 'test', revision: 1 }]
      return []
    }
    return []
  })
  try {
    await view.flush()
    assert.match(text(view.render()), /Could not load AI connections.*temporarily unavailable/)
    assert.doesNotMatch(text(view.render()), /No AI connections yet/)

    const beforeRetry = requests.length
    await button(view.render(), 'Retry').props.onClick()
    assert.deepEqual(requests.slice(beforeRetry), [path])
    assert.match(text(view.render()), /Saved AI/)
    assert.doesNotMatch(text(view.render()), /Could not load AI connections/)

    button(view.render(), 'Disable').props.onClick()
    await nodes(view.render(), (node) => node.type === 'confirmation-dialog')[0].props.onConfirm()
    assert.match(text(view.render()), /Showing the last loaded list/)
    assert.match(text(view.render()), /Saved AI/)
    assert.doesNotMatch(text(view.render()), /No AI connections yet/)

    await button(view.render(), 'Retry').props.onClick()
    assert.match(text(view.render()), /No AI connections yet/)
    const aiCard = nodes(view.render(), (node) => node.props.className === 'reference-card credentials-list-card').at(-1)
    assert.doesNotMatch(text(aiCard), /Saved AI|Could not load AI connections/)
  } finally { view.dispose() }
})

test('custom role deletion requires confirmation and explains member and invitation blockers', async () => {
  let requests = 0
  const props = {
    canManage: true,
    roles: [
      { id: 'viewer', name: 'Viewer', builtin: true, permissions: [] },
      { id: 'finance', name: 'Finance', permissions: [] },
    ],
    async onDelete(role) {
      assert.equal(role.id, 'finance')
      requests += 1
      if (requests === 1) {
        throw Object.assign(new Error('Role in use'), {
          code: 'ROLE_IN_USE', details: {
            member_count: 1, members: [{ name: 'Aisha', email: 'aisha@example.test' }],
            pending_invitation_count: 2, pending_invitation_emails: ['sam@example.test'],
          },
        })
      }
    },
  }
  const view = await mount('components/WorkspaceRoleManager.jsx', 'default', props)
  const getConfirmation = () => nodes(view.render(), (node) => node.type === 'confirmation-dialog')[0]
  try {
    assert.ok(!nodes(view.render(), (node) => node.type === 'button' && text(node).includes('Delete')).length)
    assert.ok(!nodes(view.render(), (node) => node.props['aria-label'] === 'Edit Viewer role').length)
    nodes(view.render(), (node) => node.props['aria-label'] === 'Edit Finance role')[0].props.onClick()
    button(view.render(), 'Delete role').props.onClick()
    assert.equal(requests, 0)
    assert.equal(getConfirmation().props.title, 'Delete Finance?')
    await getConfirmation().props.onConfirm()
    assert.equal(getConfirmation(), undefined)
    const blocked = nodes(view.render(), (node) => node.type === 'dialog-shell')[0]
    assert.equal(blocked.props.title, 'Can’t delete “Finance”')
    const body = text(blocked)
    assert.match(body, /Reassign 1 member.*Aisha/)
    assert.match(body, /Resolve 2 pending invitations.*sam@example.test/)
    assert.match(body, /Ask a workspace owner to check the remaining invitations/)
    assert.equal(requests, 1)
    button(blocked, 'Close').props.onClick()
    button(view.render(), 'Delete role').props.onClick()
    await getConfirmation().props.onConfirm()
    assert.equal(requests, 2)
    assert.equal(getConfirmation(), undefined)
  } finally { view.dispose() }
})

test('role deletion keeps successful reassignments and requires a separate delete confirmation', async () => {
  const assignments = []
  let deletes = 0
  const view = await mount('components/WorkspaceRoleManager.jsx', 'default', {
    canManage: true,
    roles: [
      { id: 'owner', name: 'Owner', builtin: true, permissions: [] },
      { id: 'viewer', name: 'Viewer', builtin: true, permissions: [] },
      { id: 'finance', name: 'Finance', permissions: [] },
    ],
    async onDelete() {
      if (++deletes > 1) return
      throw Object.assign(new Error('Role in use'), {
        code: 'ROLE_IN_USE',
        details: {
          member_count: 2,
          members: [
            { user_id: 'aisha', name: 'Aisha', can_reassign: true },
            { user_id: 'sam', name: 'Sam', can_reassign: true },
          ],
          replacement_role_ids: ['viewer'],
          pending_invitation_count: 0,
          pending_invitation_emails: [],
        },
      })
    },
    async onAssignRole(memberId, roleId, expectedRoleId) {
      assignments.push([memberId, roleId, expectedRoleId])
      if (assignments.length === 2) throw new Error('Please retry this role change.')
    },
  })
  const confirmation = () => nodes(view.render(), (node) => node.type === 'confirmation-dialog')[0]
  const selects = () => nodes(view.render(), (node) => node.type === 'select')
  try {
    nodes(view.render(), (node) => node.props['aria-label'] === 'Edit Finance role')[0].props.onClick()
    button(view.render(), 'Delete role').props.onClick()
    await confirmation().props.onConfirm()
    assert.deepEqual(nodes(selects()[0], (node) => node.type === 'option').map((node) => node.props.value), ['', 'viewer'])
    for (const select of selects()) select.props.onChange({ target: { value: 'viewer' } })
    await button(view.render(), 'Save role changes').props.onClick()
    assert.match(text(view.render()), /Please retry this role change/)
    assert.deepEqual(selects().map((node) => node.props['aria-label']), ['New role for Sam'])
    assert.equal(confirmation(), undefined)
    await button(view.render(), 'Save role changes').props.onClick()
    assert.deepEqual(assignments, [
      ['aisha', 'viewer', 'finance'], ['sam', 'viewer', 'finance'], ['sam', 'viewer', 'finance'],
    ])
    assert.equal(deletes, 1)
    await confirmation().props.onConfirm()
    assert.equal(deletes, 2)
  } finally { view.dispose() }
})

test('confirmation dialogs prevent repeated requests while pending and show rejected errors', async () => {
  let calls = 0
  let reject
  const view = await mount('components/ConfirmationDialog.jsx', 'ConfirmationDialog', {
    title: 'Confirm?', onClose() {}, onConfirm: () => { calls += 1; return new Promise((resolve, fail) => { reject = fail }) },
  })
  const confirm = button(view.render(), 'Confirm').props.onClick
  const pending = confirm()
  await confirm()
  assert.equal(calls, 1)
  assert.equal(button(view.render(), 'Working...').props.disabled, true)
  reject(new Error('Please try again'))
  await pending
  assert.ok(text(view.render()).includes('Please try again'))
  assert.equal(button(view.render(), 'Confirm').props.disabled, false)
})

test('shared execution detail keeps warnings, partial metrics, node errors, and outputs visible', async () => {
  const view = await mount('components/ExecutionDetails.jsx', 'ExecutionDetails', {
    execution: { nodes: [{ node_id: 'n', status: 'failed', error_code: 'NODE_FAILED', output: { message: 'kept' } }] },
    progress: { completed_nodes: 1, total_nodes: 2, warnings: ['Partial estimate'] }, analysis: null,
  })
  assert.ok(text(view.render()).includes('1 / 2 completed'))
  assert.ok(text(view.render()).includes('Partial estimate'))
  assert.ok(text(view.render()).includes('NODE_FAILED'))
  assert.ok(text(view.render()).includes('kept'))
})

test('history summarizes the failed step and puts error codes inside collapsed details', async () => {
  const view = await mount('components/ExecutionDetails.jsx', 'ExecutionDetails', {
    execution: { status: 'failed', error_code: 'EXECUTION_FAILED', nodes: [{ node_id: 'mail', status: 'failed', error_code: 'EMAIL_DELIVERY_FAILED' }] },
    nodeSnapshot: { nodes: [{ id: 'mail', name: 'Send invoice' }] },
    summarizeFailure: true,
  })
  const tree = view.render()
  const failure = nodes(tree, (item) => item.props?.className === 'execution-failure')[0]
  assert.equal(failure.props.open, undefined)
  assert.equal(text(nodes(failure, (item) => item.type === 'summary')[0]), 'Send invoice · The mail service did not confirm delivery.')
  assert.deepEqual(nodes(tree, (item) => item.props?.className === 'execution-error-code').map(text), ['EXECUTION_FAILED', 'EMAIL_DELIVERY_FAILED'])
  view.dispose()
})

test('the draft test panel explains failure, opens the affected node and keeps diagnostics collapsed', async () => {
  let openedNode
  const props = {
    execution: {
      id: 'run',
      status: 'failed',
      nodes: [
        { node_id: 'start', status: 'completed', output: {} },
        { node_id: 'send', status: 'failed', error_code: 'EMAIL_DELIVERY_FAILED', output: {} },
      ],
    },
    canvas: { nodes: [{ id: 'start', name: 'Manual Trigger' }, { id: 'send', name: 'Send email' }], edges: [] },
    onClose() {},
    onOpenNode(nodeId) { openedNode = nodeId },
  }
  const result = await mount('components/WorkflowTestResult.jsx', 'WorkflowTestResult', props)
  const sections = nodes(result.render(), (item) => item.type === 'details')
  assert.equal(sections.length, 2)
  assert.ok(sections.every((item) => item.props.open === undefined))
  const failure = nodes(result.render(), (item) => item.props?.['data-test-failed'])[0]
  assert.match(text(failure), /Failed at Send email/)
  assert.match(text(failure), /Check the mail connection/)
  assert.ok(sections.some((section) => text(section).includes('EMAIL_DELIVERY_FAILED')))
  button(result.render(), 'Open node settings').props.onClick()
  assert.equal(openedNode, 'send')

  props.collapsed = true
  assert.equal(nodes(result.render(), (item) => item.type === 'details').length, 0)
  assert.match(text(result.render()), /Draft test: failed/)
  props.collapsed = false
  const panel = await mount('components/WorkflowTestResult.jsx', 'WorkflowDraftTestPanel', props)
  const calls = []
  panel.render().props.ref.current = {
    querySelector(selector) {
      return {
        focus: () => calls.push(`focus ${selector}`),
        scrollIntoView: () => calls.push(`scroll ${selector}`),
      }
    },
  }
  await panel.flush()
  assert.deepEqual(calls.slice(-2), ['focus [data-test-failed]', 'scroll [data-test-failed]'])
  panel.dispose()
  result.dispose()
})

test('draft test preflight groups repeated missing input errors into one action', async () => {
  const summary = await mount('components/WorkflowConfigurationError.jsx', 'draftTestBlocker', {
    canvas: { nodes: [
      { id: 'status', setting: { variable: 'payment_status' } },
      { id: 'summary', bindings: { input: { source: 'template', parts: [
        { source: 'input', field: 'invoice_no' },
        { source: 'input', field: 'customer_name' },
      ] } } },
    ] },
    issues: [
      { node_id: 'status', field: 'variable', code: 'UNDECLARED_CONDITION_INPUT' },
      { node_id: 'summary', field: 'bindings.input', code: 'UNDECLARED_WORKFLOW_INPUT' },
      { node_id: 'summary', field: 'bindings.input', code: 'UNDECLARED_WORKFLOW_INPUT' },
    ],
  })
  assert.deepEqual(summary.render(), {
    message: 'Add these workflow inputs before testing: payment_status, invoice_no, customer_name.',
    editInputs: true,
    missingFields: ['payment_status', 'invoice_no', 'customer_name'],
  })
  summary.dispose()
})

test('workflow inputs shows compact rows and saves values from collapsed fields', async () => {
  const saves = []
  const view = await mount('components/WorkflowInputContractDialog.jsx', 'WorkflowInputContractDialog', {
    inputs: { invoice_no: { label: 'Invoice number', kind: 'string', required: true } },
    suggested: {
      payment_status: { label: 'Payment status', kind: 'string', required: true, suggestedChoices: ['paid', 'overdue'] },
    },
    continueToTest: true,
    onSave: (inputs) => saves.push(inputs),
  })
  try {
    const rows = () => nodes(view.render(), (item) => item.props?.className === 'workflow-input-contract-summary')
    assert.equal(rows().length, 2)
    assert.ok(rows().every((item) => !item.props['aria-expanded']))
    assert.equal(nodes(view.render(), (item) => item.type === 'input').length, 0)
    rows()[0].props.onClick()
    button(view.render(), 'Use suggested choices').props.onClick()
    rows()[1].props.onClick()
    assert.deepEqual(rows().map((item) => item.props['aria-expanded']), [false, true])
    await nodes(view.render(), (item) => item.type === 'form')[0].props.onSubmit({ preventDefault() {} })
    assert.deepEqual(saves[0].payment_status.choices, ['paid', 'overdue'])
    assert.equal(saves[0].invoice_no.label, 'Invoice number')
  } finally {
    view.dispose()
  }
})

test('the run form marks required inputs and omits editing controls when no inputs exist', async () => {
  const props = {
    fields: [
      { name: 'invoice_no', label: 'Invoice number', kind: 'string', required: true },
      { name: 'amount', label: 'Amount', kind: 'number', required: true, default: 10 },
    ],
    input: { mode: 'fields', values: {} },
  }
  const view = await mount('components/WorkflowRunInputFields.jsx', 'WorkflowRunInputFields', props)
  try {
    assert.equal(field(view.render(), 'Invoice number').props['aria-required'], true)
    assert.equal(field(view.render(), 'Amount').props['aria-required'], undefined)
    assert.ok(button(view.render(), 'Edit as JSON'))
    props.allowJson = false
    assert.ok(!nodes(view.render(), (node) => node.type === 'button').length)
    assert.match(text(view.render()), /Default: 10/)
    props.fields = []
    assert.equal(view.render(), null)
  } finally {
    view.dispose()
  }
})

test('analytics paginates versions and scopes analysis, AI suggestions, and PDF export to an older version', async () => {
  const requests = []
  const view = await mount('components/WorkflowAnalyticsPanel.jsx', 'WorkflowAnalyticsPanel', { workflow: { id: 'w', name: 'Workflow', published_version: 102 } }, async (url) => {
    requests.push(url)
    if (url.includes('/report?')) {
      const version = new URLSearchParams(url.split('?')[1]).get('version')
      return new Blob([JSON.stringify({ statistics: { total_executions: 3, version }, nodes: { nodes: [] } })])
    }
    if (url.endsWith('/versions?limit=100')) return Array.from({ length: 100 }, (_, i) => ({ version: 102 - i }))
    if (url.endsWith('/versions?limit=100&before=3')) return [{ version: 2 }, { version: 1 }]
    if (url.includes('/ai/recommendation/')) return []
    if (url.endsWith('/node-types')) return []
    return { nodes: [{ id: 'n', name: 'Manual <Review> & Run', node_type: 'manual', node_type_version: 1 }], node_definitions: [{ node_type: 'manual', version: 1, execution: { kind: 'trigger' } }] }
  })
  await view.flush()
  await view.flush()
  assert.ok(requests.includes('/api/workflows/w/versions/102'))
  assert.equal(nodes(field(view.render(), 'Entry node'), (node) => node.type === 'option').length, 2)
  const version = field(view.render(), 'Version')
  assert.ok(requests.includes('/api/workflows/w/versions?limit=100&before=3'))
  assert.equal(nodes(version, (node) => node.type === 'option').length, 103)
  version.props.onChange({ target: { value: '1' } })
  field(view.render(), 'Entry node').props.onChange({ target: { value: 'n' } })
  await view.flush()
  const latestReportQuery = () => new URLSearchParams(requests.filter((url) => url.includes('/report?')).at(-1).split('?')[1])
  assert.ok(requests.includes('/api/workflows/w/versions/1'))
  assert.equal(latestReportQuery().get('version'), '1')
  const button = (label) => nodes(view.render(), (node) => node.type === 'button' && text(node).includes(label))[0]
  await button('Get AI recommendations').props.onClick()
  assert.ok(requests.includes('/api/analytics/ai/recommendation/w?version=1&entry_node_id=n'))
  const reportCount = requests.filter((url) => url.includes('/report?')).length
  await button('Export PDF').props.onClick()
  assert.equal(requests.filter((url) => url.includes('/report?')).length, reportCount)
  assert.equal(latestReportQuery().get('version'), '1')
  assert.equal(latestReportQuery().get('entry_node_id'), 'n')
  const preview = nodes(view.render(), (node) => node.type === 'iframe')[0]
  assert.match(preview.props.srcDoc, /Workflow analytics/)
  assert.match(preview.props.srcDoc, /Version 1<\/span>/)
  assert.match(preview.props.srcDoc, /Entry node: Manual &lt;Review&gt; &amp; Run<\/span>/)
  assert.equal(button('Print / Save as PDF').props.disabled, true)
  let printed = false
  preview.props.ref.current = { contentWindow: { focus() {}, print() { printed = true } } }
  preview.props.onLoad()
  assert.equal(button('Print / Save as PDF').props.disabled, false)
  button('Print / Save as PDF').props.onClick()
  assert.equal(printed, true)
  nodes(view.render(), (node) => node.type === 'dialog-shell')[0].props.onClose()
  field(view.render(), 'Entry node').props.onChange({ target: { value: '' } })
  await view.flush()
  await button('Export PDF').props.onClick()
  assert.equal(latestReportQuery().has('entry_node_id'), false)
  assert.doesNotMatch(nodes(view.render(), (node) => node.type === 'iframe')[0].props.srcDoc, /Entry node:/)
  nodes(view.render(), (node) => node.type === 'dialog-shell')[0].props.onClose()
  field(view.render(), 'Mode').props.onChange({ target: { value: 'draft' } })
  await view.flush()
  assert.equal(field(view.render(), 'Entry node').props.value, '')
  assert.equal(latestReportQuery().get('mode'), 'draft')
  assert.equal(latestReportQuery().has('version'), false)
  view.dispose()
})

test('menu dismissal protects inside clicks, closes on Escape/outside, and cleans up listeners', async (t) => {
  const listeners = new Map()
  const previous = globalThis.document
  globalThis.document = {
    addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: (name, callback) => { if (listeners.get(name) === callback) listeners.delete(name) },
  }
  t.after(() => { globalThis.document = previous })
  let closed = 0
  const inside = {}
  const props = { open: true, refs: [{ current: { contains: (target) => target === inside } }], onDismiss: () => { closed += 1 } }
  const view = await mount('hooks/useDismissableLayer.js', 'useDismissableLayer', props)
  await view.flush()
  listeners.get('pointerdown')({ target: inside })
  listeners.get('keydown')({ key: 'a' })
  assert.equal(closed, 0)
  listeners.get('pointerdown')({ target: {} })
  listeners.get('keydown')({ key: 'Escape' })
  assert.equal(closed, 2)
  props.open = false
  await view.flush()
  assert.equal(listeners.size, 0)
  view.dispose()
})

test('AI and import previews use the same layout while retaining change markers and compact styling', async () => {
  const workflow = { nodes: [{ id: 'a', node_type: 'text', node_type_version: 1 }, { id: 'b', node_type: 'text', node_type_version: 1 }], edges: [{ id: 'e', source_node_id: 'a', target_node_id: 'b', source_port: 'out', target_port: 'in' }] }
  const props = { workflow, changes: { added_node_ids: ['b'] }, changeSide: 'after' }
  const view = await mount('components/WorkflowGraphPreview.jsx', 'WorkflowGraphPreview', props)
  assert.equal(nodes(view.render(), (node) => node.type === 'path')[0].props.className, 'is-added')
  assert.ok(nodes(view.render(), (node) => node.props?.className === 'ai-workflow-canvas-node is-added').length)
  props.compact = true
  assert.ok(nodes(view.render(), (node) => node.props?.className === 'workflow-import-graph').length)
  props.workflow = {}
  assert.ok(text(view.render()).includes('no nodes to preview'))
})
