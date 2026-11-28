import assert from 'node:assert/strict'
import test from 'node:test'
import { parseJsonObject } from '../src/utils/json.js'
import { createRequestKey } from '../src/utils/requestKey.js'
import { formatDate, formatDateTime, formatDuration, titleCase, toLocalDateTime } from '../src/utils/format.js'
import { getTriggerNodes, layoutWorkflowPreview, roundCoordinateUp, edgeIdentity } from '../src/utils/workflowGraph.js'
import { workflowReportHtml } from '../src/utils/workflowAnalytics.js'
import { readLogoStyle, writeLogoStyle } from '../src/utils/logoStyle.js'
import { downloadBlob } from '../src/utils/download.js'
import { fetchExecutionMetrics, cancelExecution, retryExecution } from '../src/services/executions.js'
import { mount, nodes, text, field, button } from './helpers/component-harness.mjs'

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

test('logo preferences tolerate corrupt storage and preserve workspace/workflow namespaces', (t) => {
  const values = new Map()
  const previous = globalThis.localStorage
  globalThis.localStorage = { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) }
  t.after(() => { globalThis.localStorage = previous })
  for (const bad of ['bad json', 'null', '[]', '4']) {
    values.set('ai-workflow-workflow-style:w', bad)
    assert.deepEqual(readLogoStyle('workflow', 'w'), {})
  }
  writeLogoStyle('workflow', 'w', { icon: 'clock' })
  writeLogoStyle('workspace', 'w', { icon: 'layers' })
  assert.deepEqual(readLogoStyle('workflow', 'w'), { icon: 'clock' })
  assert.deepEqual(readLogoStyle('workspace', 'w'), { icon: 'layers' })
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
  const view = await mount('pages/NotificationsPage.jsx', 'NotificationsPage', { notifications: [] })
  await view.flush()
  let input = field(view.render(), 'Select all on page')
  assert.ok(!input.props.disabled)
  input.props.onChange({ target: { checked: true } })
  assert.equal(field(view.render(), 'Select all on page').props.checked, true)
  field(view.render(), 'Select all on page').props.onChange({ target: { checked: false } })
  assert.equal(field(view.render(), 'Select all on page').props.checked, false)
})

test('notification select all stays scoped to the page and tracks individual selections', async () => {
  const notifications = Array.from({ length: 6 }, (_, index) => ({ id: `n${index}`, kind: 'task_assigned', resource_type: 'task', resource_id: `t${index}`, created_at: '2026-11-22T00:00:00Z' }))
  const view = await mount('pages/NotificationsPage.jsx', 'NotificationsPage', { notifications })
  await view.flush()
  field(view.render(), 'Select all on page').props.onChange({ target: { checked: true } })
  assert.ok(button(view.render(), 'Delete selected (5)'))
  const selection = nodes(view.render(), (node) => node.props?.className === 'filter-checkbox notification-select')[0]
  selection.props.onChange()
  assert.equal(field(view.render(), 'Select all on page').props.checked, false)
  assert.ok(button(view.render(), 'Delete selected (4)'))
  nodes(view.render(), (node) => node.type === 'pagination')[0].props.onPageChange(2)
  assert.equal(field(view.render(), 'Select all on page').props.checked, false)
  field(view.render(), 'Select all on page').props.onChange({ target: { checked: true } })
  assert.ok(button(view.render(), 'Delete selected (5)'))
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
    execution: { nodes: [{ node_id: 'n', status: 'failed', error_code: 'NODE_FAILED', outputs: { message: 'kept' } }] },
    progress: { completed_nodes: 1, total_nodes: 2, warnings: ['Partial estimate'] }, analysis: null,
  })
  assert.ok(text(view.render()).includes('1 / 2 completed'))
  assert.ok(text(view.render()).includes('Partial estimate'))
  assert.ok(text(view.render()).includes('NODE_FAILED'))
  assert.ok(text(view.render()).includes('kept'))
})

test('analytics loads published snapshot definitions and resets version/entry when changing mode', async () => {
  const requests = []
  const view = await mount('components/WorkflowAnalyticsPanel.jsx', 'WorkflowAnalyticsPanel', { workflow: { id: 'w', name: 'Workflow', published_version: 2 } }, async (url) => {
    requests.push(url)
    if (url.includes('/report?')) return new Blob([JSON.stringify({ statistics: { total_executions: 3 }, nodes: { nodes: [] } })])
    if (url.endsWith('/versions?limit=100')) return [{ version: 2 }]
    if (url.endsWith('/node-types')) return []
    return { nodes: [{ id: 'n', node_type: 'manual', node_type_version: 1 }], node_definitions: [{ node_type: 'manual', version: 1, execution: { kind: 'trigger' } }] }
  })
  await view.flush()
  await view.flush()
  assert.ok(requests.includes('/api/workflows/w/versions/2'))
  assert.equal(nodes(field(view.render(), 'Entry node'), (node) => node.type === 'option').length, 2)
  field(view.render(), 'Version').props.onChange({ target: { value: '2' } })
  field(view.render(), 'Entry node').props.onChange({ target: { value: 'n' } })
  await view.flush()
  field(view.render(), 'Mode').props.onChange({ target: { value: 'draft' } })
  await view.flush()
  assert.equal(field(view.render(), 'Entry node').props.value, '')
  const reportRequest = requests.filter((url) => url.includes('/report?')).at(-1)
  assert.equal(new URLSearchParams(reportRequest.split('?')[1]).get('mode'), 'draft')
  assert.equal(new URLSearchParams(reportRequest.split('?')[1]).has('version'), false)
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
