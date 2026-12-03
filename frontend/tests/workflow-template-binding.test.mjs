import { applyRemoteCanvasPositions, mergeDraftCanvas } from '../src/utils/workflowCanvasMerge.js'
import { canvasRoutingKey, centeredNodePosition, connectionPreviewPath, edgeDragPath, nodeDragAlignment, positionFromPointer, sameCanvasContent } from '../src/utils/workflowCanvasGeometry.js'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import test from 'node:test'
import { buildWorkflowInput, declaredWorkflowInputs, outputMayBeUnavailable, suggestMissingWorkflowInputs, switchWorkflowInputMode } from '../src/utils/workflowRunInputs.js'
import { event, field, mount, nodes, text } from './helpers/component-harness.mjs'
import { draftDeliveryPlan, draftTestAiConnectionIssue, initialDraftTestDelivery } from '../src/utils/draftTestDelivery.js'
import { prepareCanvasSave, prepareParameterSave, removeCanvasNodes, savePendingCanvas } from '../src/utils/workflowCanvasSave.js'
import { fitWorkflowViewport, workflowViewportKey } from '../src/utils/workflowViewport.js'
import {
  fetchRecentNodeOutputs,
  matchesDataReference,
  nestedOutputOptions,
  resolveTextReference,
  textReferenceExpression,
} from '../src/utils/workflowTextReferences.js'

test('first fit waits for dimensions and centers the graph between the actual side panels', () => {
  const items = [{ id: 'trigger', position: { x: 100, y: 100 } }]
  const stage = {
    getBoundingClientRect: () => ({ left: 100, width: 1000, height: 700 }),
    querySelector: (selector) => ({
      getBoundingClientRect: () => selector === '.workflow-node-library'
        ? { width: 252, right: 366 } : { width: 56, left: 1030 },
    }),
    querySelectorAll: () => [],
  }
  assert.equal(fitWorkflowViewport({ getBoundingClientRect: () => ({ width: 0, height: 0 }) }, items), null)
  assert.deepEqual(fitWorkflowViewport(stage, items), { zoom: 1, pan: { x: 403, y: 184 } })
})

test('workflow viewport restores only on refresh and fits on switching or reopening', async (t) => {
  const previous = { window: globalThis.window, sessionStorage: globalThis.sessionStorage, ResizeObserver: globalThis.ResizeObserver }
  const cache = new Map()
  const url = 'http://local/workspace/workflow/a'
  const navigation = { type: 'navigate', name: url }
  globalThis.window = Object.assign(new EventTarget(), {
    innerWidth: 1000,
    location: { href: url },
    performance: { getEntriesByType: () => [navigation] },
  })
  globalThis.sessionStorage = {
    getItem: (key) => cache.get(key) ?? null,
    setItem: (key, value) => cache.set(key, value),
    removeItem: (key) => cache.delete(key),
  }
  let resized
  globalThis.ResizeObserver = class {
    constructor(callback) { resized = callback }
    observe() {}
    disconnect() { resized = undefined }
  }
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key]
      else globalThis[key] = value
    }
  })
  let width = 0
  const stageRef = { current: {
    getBoundingClientRect: () => ({ left: 0, width, height: 700 }),
    querySelector: () => null,
    querySelectorAll: () => [],
  } }
  const keyA = workflowViewportKey('user', 'workspace', 'a', null)
  const keyB = workflowViewportKey('user', 'workspace', 'b', null)
  const props = { key: keyA, stageRef, ready: true, nodes: [] }
  const mountViewport = () => mount('hooks/useWorkflowViewport.js', 'useWorkflowViewport', props)
  const current = await mountViewport()
  try {
    await current.flush()
    assert.equal(cache.size, 0)
    width = 1000
    resized()
    let state = await current.flush()
    assert.deepEqual(state.pan, { x: 500, y: 350 })
    state.setZoom(1.4)
    state.setPan({ x: 310, y: 401 })
    await current.flush()
    window.dispatchEvent(new Event('pagehide'))
    navigation.type = 'reload'
    const reload = await mountViewport()
    try {
      const restored = await reload.flush()
      assert.equal(restored.zoom, 1.4)
      assert.deepEqual(restored.pan, { x: 310, y: 401 })
      assert.equal(cache.size, 0)
    } finally { reload.dispose() }
    current.render().setPan({ x: 318, y: 402 })
    await current.flush()
    props.key = keyB
    await current.flush()
    state = await current.flush()
    assert.equal(state.zoom, 1)
    assert.deepEqual(state.pan, { x: 500, y: 350 })
    props.key = keyA
    await current.flush()
    state = await current.flush()
    assert.equal(state.zoom, 1)
    assert.deepEqual(state.pan, { x: 500, y: 350 })
    state.setZoom(1.4)
    await current.flush()
    const reopened = await mountViewport()
    try {
      const fresh = await reopened.flush()
      assert.equal(fresh.zoom, 1)
      assert.deepEqual(fresh.pan, { x: 500, y: 350 })
    } finally { reopened.dispose() }
    assert.equal(state.fit([]), true)
    state = await current.flush()
    assert.equal(state.zoom, 1)
    assert.deepEqual(state.pan, { x: 500, y: 350 })
  } finally { current.dispose() }
})

test('node alignment snaps nearby edges and centers and releases outside the screen-pixel threshold', () => {
  const box = { left: 100, right: 250, top: 100, bottom: 200 }
  const column = { left: 94, right: 250, top: 260, bottom: 360 }
  const row = { left: 295, right: 445, top: 114, bottom: 194 }
  assert.deepEqual(nodeDragAlignment(box, [column, row]), {
    dx: 0,
    dy: 4,
    guides: [
      { x1: 250, x2: 250, y1: 96, y2: 368 },
      { x1: 92, x2: 453, y1: 154, y2: 154 },
    ],
  })
  const outsideSnapRange = { left: 107, right: 257, top: 260, bottom: 360 }
  const distant = { left: 100, right: 250, top: 500, bottom: 600 }
  assert.deepEqual(nodeDragAlignment(box, [outsideSnapRange, distant]), { dx: 0, dy: 0, guides: [] })
})

test('node drops place the card center under the pointer on a zoomed canvas', () => {
  const stage = { getBoundingClientRect: () => ({ left: 20, top: 30 }) }
  const pointer = positionFromPointer({ clientX: 415, clientY: 291 }, stage, 1.5, { x: 95, y: 36 })
  assert.deepEqual(pointer, { x: 200, y: 150 })
  assert.deepEqual(centeredNodePosition(pointer), { x: 105, y: 84 })
  assert.deepEqual(centeredNodePosition(pointer, 190, 160), { x: 105, y: 70 })
})

test('a dragged connection starts at the output port and ends at the cursor or snap point', () => {
  const output = { x: 120, y: 40 }
  const end = { x: 200, y: 40 }
  assert.equal(connectionPreviewPath(output, end), 'M 120 40 C 160 40 160 40 200 40')
  assert.equal(connectionPreviewPath(output, end, 'left'), 'M 120 40 C 80 40 240 40 200 40')
  assert.match(connectionPreviewPath(output, { x: 160, y: 90 }, 'bottom'), / 160 90$/)
})

test('a moving node uses a fast curve attached to both ports and points the arrow into the target', () => {
  const route = edgeDragPath({ x: 10, y: 20 }, { x: 70, y: 60 }, 'right', 'top', 800, 400)
  assert.equal(route.d, 'M 10 20 C 13 20, 70 54, 70 60')
  assert.equal(Math.abs(route.direction.x), 0)
  assert.equal(route.direction.y, 1)
})

test('collaboration merges edits on separate nodes and parameters against the latest revision', () => {
  const base = {
    workflow: { revision: 5 },
    nodes: [
      { id: 'a', name: 'Email', setting: { subject: 'before', body: 'before' }, bindings: {} },
      { id: 'b', name: 'Discord', setting: { message: 'before' }, bindings: {} },
    ],
    edges: [],
  }
  const local = structuredClone(base)
  const remote = structuredClone(base)
  local.nodes[0].setting.subject = 'local subject'
  remote.nodes[0].setting.body = 'remote body'
  remote.nodes[1].setting.message = 'remote message'
  remote.workflow.revision = 6

  const result = mergeDraftCanvas(base, local, remote)
  assert.deepEqual(result.conflicts, [])
  assert.equal(result.canvas.workflow.revision, 6)
  assert.deepEqual(result.canvas.nodes[0].setting, { subject: 'local subject', body: 'remote body' })
  assert.equal(result.canvas.nodes[1].setting.message, 'remote message')
})

test('collaboration retains the local field on conflict without dropping unrelated remote edits', () => {
  const base = { workflow: { revision: 5 }, nodes: [
    { id: 'mail', name: 'Email', setting: { body: 'before', subject: 'before' }, bindings: {} },
  ], edges: [] }
  const local = structuredClone(base)
  const remote = structuredClone(base)
  local.nodes[0].setting.body = 'local body'
  delete remote.nodes[0].setting.body
  remote.nodes[0].bindings.body = { source: 'input', field: 'message' }
  remote.nodes[0].setting.subject = 'remote subject'
  remote.workflow.revision = 6

  const result = mergeDraftCanvas(base, local, remote)
  assert.deepEqual(result.conflicts.map(({ label }) => label), ['Email · body'])
  assert.deepEqual(result.canvas.nodes[0].setting, { body: 'local body', subject: 'remote subject' })
  assert.equal(result.canvas.nodes[0].bindings.body, undefined)
})

test('a canvas position event merges independent moves and preserves a conflicting local position', () => {
  const base = {
    workflow: { id: 'workflow', revision: 5 },
    nodes: [{ id: 'a', name: 'Send', position: { x: 10, y: 10 } }, { id: 'b', position: { x: 50, y: 10 } }],
    edges: [{ id: 'edge', source_node_id: 'a', target_node_id: 'b' }],
  }
  const update = {
    workflow_id: 'workflow', revision: 6,
    positions: [{ id: 'a', position: { x: 20, y: 20 } }, { id: 'b', position: { x: 50, y: 10 } }],
  }
  const remote = applyRemoteCanvasPositions(base, update)
  assert.deepEqual(remote.edges, base.edges)
  assert.equal(remote.workflow.revision, 6)
  assert.equal(applyRemoteCanvasPositions(base, { ...update, revision: 7 }), null)
  assert.equal(applyRemoteCanvasPositions(base, { ...update, workflow_id: 'different' }), null)
  const local = structuredClone(base)
  local.nodes[1].position.x = 80
  const merged = mergeDraftCanvas(base, local, remote)
  assert.deepEqual(merged.canvas.nodes.map((node) => node.position.x), [20, 80])
  assert.deepEqual(merged.conflicts, [])
  local.nodes[0].position.y = 30
  const conflict = mergeDraftCanvas(base, local, remote)
  assert.deepEqual(conflict.canvas.nodes[0].position, { x: 10, y: 30 })
  assert.deepEqual(conflict.conflicts.map(({ key }) => key), ['node:a:position'])
})

test('consecutive drops save immediately and coalesce to the latest position while saving', async () => {
  const pendingMove = { current: true }
  const submitted = []
  let position = 10
  let finishFirst
  const first = new Promise((resolve) => { finishFirst = resolve })
  const saving = savePendingCanvas(async () => {
    submitted.push(position)
    return submitted.length === 1 ? first : true
  }, pendingMove, () => false)
  assert.deepEqual(submitted, [10])
  position = 20
  pendingMove.current = true
  position = 30
  pendingMove.current = true
  finishFirst(true)
  assert.equal(await saving, true)
  assert.deepEqual(submitted, [10, 30])
})

test('a field-only change creates a revision-checked patch and leaves canvas routing geometry unchanged', () => {
  const base = {
    workflow: { revision: 12 },
    nodes: [{ id: 'mail', name: 'Email', node_type: 'email', node_type_version: 1, position: { x: 5, y: 15 },
      setting: { subject: 'Invoice', body: 'Before', nullable: 'some value' }, bindings: {} }],
    edges: [],
  }
  const desired = structuredClone(base)
  desired.nodes[0].setting.body = 'Latest'
  desired.nodes[0].setting.nullable = null
  assert.deepEqual(prepareParameterSave(base, desired), {
    revision: 12, fields: [
      { node_id: 'mail', field: 'body', change: { set: 'Latest' } },
      { node_id: 'mail', field: 'nullable', change: { set: null } },
    ],
  })
  assert.equal(canvasRoutingKey(base.nodes), canvasRoutingKey(desired.nodes))
  desired.nodes[0].position.x = 16
  assert.notEqual(canvasRoutingKey(base.nodes), canvasRoutingKey(desired.nodes))
  assert.equal(prepareParameterSave(base, desired), null)
})

test('two parameter panels see unsaved previews, keep simultaneous edits, and commit the field on blur', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const firstEvents = new EventTarget()
  const secondEvents = new EventTarget()
  const sent = []
  const committed = []
  const makePanel = (actorId, previewEvents, peer) => mount('components/WorkflowNodeInspector.jsx', 'WorkflowNodeInspector', {
    workflowId: 'invoice', previewEvents,
    node: { id: 'mail', node_type: 'email', setting: { body: 'Before', subject: 'Invoice' } },
    definition: { fields: [{ key: 'body', label: 'Body', kind: 'string' }, { key: 'subject', label: 'Subject', kind: 'string' }] },
    onSave: (_, changes) => sent.push([actorId, changes.setting]),
    onCommit: () => { committed.push(actorId); return true },
  }, async (path, options) => {
    assert.equal(path, '/api/workflows/invoice/canvas/parameter-preview')
    const payload = JSON.parse(options.body)
    peer.dispatchEvent(new CustomEvent('preview', { detail: { ...payload, workflow_id: 'invoice', actor_id: actorId } }))
  })
  const [first, second] = await Promise.all([
    makePanel('a', firstEvents, secondEvents),
    makePanel('b', secondEvents, firstEvents),
  ])
  const editor = (view) => nodes(view.render(), (item) => item.type?.name === 'WorkflowTextEditor' && item.props.label === 'Body')[0]
  try {
    await first.flush()
    await second.flush()
    editor(first).props.onChange('First draft', null)
    t.mock.timers.tick(0)
    await second.flush()
    assert.match(text(second.render()), /Live preview from another editor.*First draft/)
    assert.deepEqual(sent, [])
    editor(second).props.onChange('Second draft', null)
    t.mock.timers.tick(0)
    await first.flush()
    assert.match(text(first.render()), /Another editor is changing this field.*Second draft/)
    assert.match(text(second.render()), /Another editor is changing this field.*First draft/)
    assert.equal(editor(first).props.value, 'First draft')
    assert.equal(editor(second).props.value, 'Second draft')
    const parameter = nodes(first.render(), (node) => node.props?.className === 'workflow-parameter')[0]
    parameter.props.onBlur({ currentTarget: { contains: () => false }, relatedTarget: null })
    await first.flush()
    assert.deepEqual(sent, [['a', { body: 'First draft', subject: 'Invoice' }]])
    assert.deepEqual(committed, ['a'])
    assert.equal(editor(second).props.value, 'Second draft')
    t.mock.timers.tick(599)
    await second.flush()
    assert.deepEqual(committed, ['a'])
    t.mock.timers.tick(1)
    await second.flush()
    assert.deepEqual(committed, ['a', 'b'])
    assert.deepEqual(sent[1], ['b', { body: 'Second draft', subject: 'Invoice' }])
  } finally { first.dispose(); second.dispose() }
})

test('parameter edits stay usable during a canvas save and flush the latest text', async () => {
  const props = {
    node: { id: 'node', node_type: 'format_text', setting: { input: 'Before' } },
    definition: { fields: [{ key: 'input', label: 'Text', kind: 'string' }] },
    saving: true, flushPendingRef: { current: null },
  }
  const saved = []
  props.onSave = (_, changes) => saved.push(changes)
  const view = await mount('components/WorkflowNodeInspector.jsx', 'WorkflowNodeInspector', props)
  const editor = (panel) => nodes(panel, (item) => item.type?.name === 'WorkflowTextEditor')[0]
  try {
    let panel = await view.flush()
    assert.equal(nodes(panel, (item) => item.type === 'form')[0].props.inert, undefined)
    editor(panel).props.onChange('Still typing', null)
    props.node = { ...props.node, position: { x: 15, y: 20 }, setting: { input: 'Older saved value' } }
    panel = await view.flush()
    assert.equal(editor(panel).props.value, 'Still typing')
    assert.equal(await props.flushPendingRef.current(), true)
    assert.equal(saved[0].setting.input, 'Still typing')
    assert.deepEqual(saved[0].position, { x: 15, y: 20 })
  } finally { view.dispose() }
})

test('canvas undo and redo update locally while an earlier save is pending', async () => {
  const initial = { nodes: [{ id: 'a', position: { x: 0, y: 0 } }], edges: [] }
  const noop = () => {}
  const view = await mount('hooks/useWorkflowCanvasHistory.js', 'useWorkflowCanvasHistory', {
    canvas: initial, readOnly: false, saving: true,
    setHasUnsavedChanges: noop, setSelectedNodeId: noop, setSelectedNodeIds: noop,
    setSelectedEdgeId: noop, setPendingConnection: noop, setNodeToDelete: noop, setEdgeToDelete: noop, setError: noop,
  })
  try {
    const history = view.render()
    const moved = (x) => ({ ...initial, nodes: [{ id: 'a', position: { x, y: 0 } }] })
    history.applyCanvasChange(moved(10))
    history.applyCanvasChange(moved(20))
    assert.equal(history.restoreCanvasHistory('undo'), true)
    assert.equal(history.currentCanvasRef.current.nodes[0].position.x, 10)
    assert.equal(history.restoreCanvasHistory('undo'), true)
    assert.equal(history.currentCanvasRef.current.nodes[0].position.x, 0)
    assert.equal(history.restoreCanvasHistory('redo'), true)
    assert.equal(history.currentCanvasRef.current.nodes[0].position.x, 10)
  } finally { view.dispose() }
})

test('receiving a draft with reordered setting keys does not make it dirty again', () => {
  const local = { nodes: [{ id: 'mail', setting: { subject: 'A', body: 'B' } }], edges: [] }
  const remote = { nodes: [{ id: 'mail', setting: { body: 'B', subject: 'A' } }], edges: [] }
  assert.equal(sameCanvasContent(local, remote), true)
})

test('deleting nodes removes only their references from downstream variables', () => {
  const output = (node_id) => ({ source: 'node_output', node_id, field: 'text' })
  const literal = { source: 'literal', value: 'Invoice: ' }
  const input = { source: 'input', field: 'invoice' }
  const target = {
    id: 'target',
    bindings: {
      text: { source: 'template', parts: [literal, output('old'), output('keep'), input] },
      body: { source: 'template', parts: [output('old')] },
      amount: output('old'),
      subject: input,
    },
  }
  const canvas = {
    nodes: [{ id: 'old' }, { id: 'keep' }, target],
    edges: [
      { source_node_id: 'old', target_node_id: 'target' },
      { source_node_id: 'keep', target_node_id: 'target' },
    ],
  }
  const updated = removeCanvasNodes(canvas, new Set(['old']))
  assert.deepEqual(updated.nodes.map(({ id }) => id), ['keep', 'target'])
  assert.deepEqual(updated.edges, [canvas.edges[1]])
  assert.deepEqual(updated.nodes[1].bindings, {
    text: { source: 'template', parts: [literal, output('keep'), input] },
    subject: input,
  })
  assert.equal(canvas.nodes[2].bindings.text.parts.length, 4)
})

test('replacing an upstream node saves the final edges and variable references together', () => {
  const targetId = '01M6BOMTDX9GEYF547TE8G88SH'
  const source = { id: 'local-replacement' }
  const target = {
    id: targetId,
    setting: { body: 'old literal', subject: 'Invoice' },
    bindings: {
      body: { source: 'template', parts: [
        { source: 'literal', value: 'Invoice: ' },
        { source: 'node_output', node_id: source.id, field: 'text' },
      ] },
      amount: { source: 'node_output', node_id: source.id, field: 'total' },
    },
  }
  const canvas = {
    nodes: [source, target],
    edges: [{ id: 'local-edge', source_node_id: source.id, target_node_id: targetId, source_port: 'out', target_port: 'in' }],
  }
  const { body, nodeId, edgeId } = prepareCanvasSave(canvas, 12)
  assert.equal(body.revision, 12)
  assert.equal(body.nodes[1].id, targetId)
  const replacementId = nodeId(source.id)
  assert.match(replacementId, /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/)
  assert.equal(body.nodes[0].id, replacementId)
  assert.equal(body.nodes[1].bindings.body.parts[1].node_id, replacementId)
  assert.equal(body.nodes[1].bindings.amount.node_id, replacementId)
  assert.equal(body.edges[0].source_node_id, replacementId)
  assert.equal(body.edges[0].id, edgeId('local-edge'))
  assert.deepEqual(body.nodes[1].setting, { subject: 'Invoice' })
  assert.equal(target.bindings.amount.node_id, source.id)
})

test('live draft delivery allows fixed public GET nodes and still blocks other HTTP actions', () => {
  const publicGet = { kind: 'http', method: 'GET', url: 'https://example.test' }
  const configuredGet = { ...publicGet, url_field: 'url' }
  const setting = { url: 'https://jsonplaceholder.typicode.com/posts/1' }
  const variants = [
    ['public', publicGet],
    ['configured', configuredGet, { setting }],
    ['bound-url', configuredGet, { setting, bindings: { url: { source: 'input', field: 'address' } } }],
    ['insecure-url', configuredGet, { setting: { url: 'http://example.test' } }],
    ['ip-url', configuredGet, { setting: { url: 'https://127.0.0.1' } }],
    ['embedded-credentials', configuredGet, { setting: { url: 'https://user:pass@example.test' } }],
    ['write', { ...publicGet, method: 'POST' }],
    ['dynamic-method', { ...publicGet, method_field: 'method' }],
    ['missing-url', configuredGet],
    ['credential', { ...publicGet, credential_field: 'connection' }],
    ['custom-header', { ...publicGet, headers: { 'X-Api-Key': {} } }],
    ['body', { ...publicGet, body: {} }],
  ]
  const canvas = {
    nodes: variants.map(([id, , node]) => ({ id, node_type: id, node_type_version: 1, ...node })),
    node_definitions: variants.map(([id, execution]) => ({ node_type: id, version: 1, execution })),
  }
  const plan = draftDeliveryPlan(canvas)
  assert.deepEqual(plan.deliveries, [])
  assert.deepEqual(plan.unsupported.map((node) => node.id), variants.slice(2).map(([id]) => id))
})

test('draft test shows only destinations reachable from the selected trigger', () => {
  const canvas = {
    nodes: [
      { id: 'email', name: 'Send invoice', node_type: 'email_send', node_type_version: 1, setting: { to: 'customer@example.com' } },
      { id: 'discord', name: 'Notify team', node_type: 'discord_send_message', node_type_version: 1, bindings: { channel_id: { source: 'input', field: 'channel' } } },
      { id: 'ai', name: 'Generate text', node_type: 'ai_generate_text', node_type_version: 1, setting: { connection: 'approved-ai' } },
    ],
    edges: [
      { source_node_id: 'invoice-entry', target_node_id: 'email' },
      { source_node_id: 'invoice-entry', target_node_id: 'ai' },
      { source_node_id: 'discord-entry', target_node_id: 'discord' },
    ],
    node_definitions: [
      { node_type: 'email_send', version: 1, execution: { kind: 'email' } },
      { node_type: 'discord_send_message', version: 1, builtin: true, execution: { kind: 'http' } },
      { node_type: 'ai_generate_text', version: 1, builtin: true, execution: { kind: 'ai_text' } },
    ],
  }
  assert.deepEqual(draftDeliveryPlan(canvas, 'invoice-entry').deliveries, [
    { id: 'email', name: 'Send invoice', kind: 'email', target: 'customer@example.com', usesCredential: false },
  ])
  assert.equal(draftDeliveryPlan(canvas, 'discord-entry').deliveries[0].target, null)
  assert.deepEqual(draftDeliveryPlan(canvas, 'invoice-entry').aiNodes.map((node) => node.id), ['ai'])
  assert.deepEqual(draftDeliveryPlan(canvas, 'discord-entry').aiNodes, [])
})

test('draft test distinguishes a default AI connection from an unpublished connection change', () => {
  const node = { id: 'ai', name: 'Generate text', node_type: 'ai_generate_text', node_type_version: 1, setting: { connection: 'draft-ai' } }
  const published = { version: 4, nodes: [{ ...node, setting: { connection: 'published-ai' } }] }
  assert.match(draftTestAiConnectionIssue([{ ...node, setting: {} }], published), /select a named AI connection/)
  assert.match(draftTestAiConnectionIssue([node], published), /missing from published version 4/)
  assert.equal(draftTestAiConnectionIssue(published.nodes, published), '')
})

test('draft test prefills Workspace destinations ahead of remembered addresses', () => {
  const remembered = { email: 'previous@example.com', discordChannel: '7890' }
  assert.deepEqual(initialDraftTestDelivery({ email: 'qa@example.com', discord_channel: '1234' }, remembered, 'user@example.com'), {
    mode: 'test', email: 'qa@example.com', discordChannel: '1234', confirmed: false,
  })
  assert.equal(initialDraftTestDelivery({ email: null }, remembered, 'user@example.com').email, remembered.email)
  assert.equal(initialDraftTestDelivery({}, {}, 'user@example.com').email, 'user@example.com')
})

test('restricted draft test shows approved destinations without a recipient editor', async () => {
  const view = await mount('components/DraftTestDeliveryFields.jsx', 'DraftTestDeliveryFields', {
    plan: { deliveries: [
      { id: 'mail', kind: 'email', name: 'Send email', target: 'customer@example.com' },
      { id: 'discord', kind: 'discord', name: 'Post to Discord', target: '5678' },
    ], unsupported: [] },
    value: { mode: 'test', confirmed: false },
    approvedTargets: { email: 'qa@example.com', discord_channel: '1234' },
  })
  try {
    const panel = await view.flush()
    assert.match(text(panel), /Workspace test destinations/)
    assert.equal(nodes(panel, (node) => node.type === 'select').length, 0)
    assert.match(text(panel), /qa@example.com/)
    assert.match(text(panel), /Channel 1234/)
    assert.doesNotMatch(text(panel), /customer@example.com|5678/)
    const confirmations = nodes(panel, (node) => node.props.type === 'checkbox')
    assert.equal(confirmations.length, 1)
    assert.equal(confirmations[0].props.required, undefined)
  } finally {
    view.dispose()
  }
})

test('AI nodes preserve their connection without fetching the list for a restricted member', async () => {
  const requests = []
  const saves = []
  const view = await mount('components/WorkflowNodeInspector.jsx', 'WorkflowNodeInspector', {
    workspaceId: 'workspace',
    node: { id: 'ai', name: 'Generate text', node_type: 'generate_text', setting: { connection: 'saved-ai' } },
    definition: { category: 'ai', fields: [{ key: 'connection', kind: 'string', label: 'AI connection' }] },
    onSave: (_, changes) => saves.push(changes),
  }, async (path) => {
    requests.push(path)
    return []
  })
  try {
    const panel = await view.flush()
    assert.deepEqual(requests, [])
    assert.match(text(panel), /Saved AI connection/)
    await nodes(panel, (item) => item.type === 'form')[0].props.onSubmit(event)
    assert.equal(saves[0].setting.connection, 'saved-ai')
  } finally {
    view.dispose()
  }
})

test('choosing a named AI connection immediately replaces an old dynamic binding', async () => {
  const saves = []
  const view = await mount('components/WorkflowNodeInspector.jsx', 'WorkflowNodeInspector', {
    workspaceId: 'workspace',
    canListAiConnections: true,
    node: {
      id: 'ai', name: 'Generate text', node_type: 'ai_generate_text', setting: {},
      bindings: { connection: { source: 'input', field: 'legacy_connection' } },
    },
    definition: { category: 'ai', fields: [{ key: 'connection', kind: 'string', label: 'AI connection' }] },
    onSave: (_, changes) => saves.push(changes),
  }, async (path) => path.endsWith('/connections')
    ? [{ id: 'named-ai', name: 'Workspace Gemini', model: 'gemini', enabled: true }]
    : {})
  try {
    const panel = await view.flush()
    const selector = nodes(panel, (node) => node.props.name === 'ai-connection')[0]
    selector.props.onChange({ target: { value: 'named-ai' } })
    assert.equal(saves[0].setting.connection, 'named-ai')
    assert.equal(saves[0].bindings.connection, undefined)
  } finally {
    view.dispose()
  }
})

test('the existing invoice workflow opens in the text editor and retains its binding format', async () => {
  const example = JSON.parse(await fs.readFile(
    new URL('../../docs/examples/sme-invoice-follow-up.workflow.json', import.meta.url),
    'utf8',
  ))
  const node = example.workflow.nodes.find((item) => item.name === 'Prepare Collections Follow-up')
  const definition = JSON.parse(await fs.readFile(
    new URL('../../resources/node-types/format_text.v1.json', import.meta.url),
    'utf8',
  )).definition
  const calls = []
  const props = {
    node,
    definition,
    nodes: example.workflow.nodes,
    edges: example.workflow.edges,
    workflowInputs: example.workflow.inputs,
    onSave: (_, changes) => calls.push(changes),
  }
  const view = await mount('components/WorkflowNodeInspector.jsx', 'WorkflowNodeInspector', props)
  try {
    const textEditor = (panel) => nodes(panel, (item) => item.type?.name === 'WorkflowTextEditor')[0]
    const panel = await view.flush()
    const editor = textEditor(panel)
    assert.deepEqual(editor.props.binding, node.bindings.input)
    const tree = nodes(panel, (item) => item.type?.name === 'WorkflowDataPreview')[0]
    assert.ok(Object.hasOwn(tree.props.inputs, 'invoice_no'))
    assert.equal(tree.props.open, false)
    const inserted = []
    const insert = (part) => inserted.push(part)
    editor.props.onActivate(insert, null, true)
    const picker = () => nodes(view.render(), (item) => item.type?.name === 'WorkflowDataPreview')[0]
    assert.equal(picker().props.open, true)
    assert.equal(picker().props.compact, true)
    picker().props.onPick({ source: 'input', field: 'invoice_no' })
    assert.deepEqual(inserted, [{ source: 'input', field: 'invoice_no' }])
    editor.props.onActivate(insert, null, false)
    assert.equal(picker().props.open, false)
    editor.props.onSearch({ text: 'inv', plain: true })
    const filtered = nodes(view.render(), (item) => item.type?.name === 'WorkflowDataPreview')
    assert.equal(filtered.length, 1)
    assert.deepEqual(filtered[0].props.query, { text: 'inv', plain: true })
    assert.equal(field(panel, 'Action').props.value, 'trim')
    assert.equal(nodes(panel, (item) => item.type === 'summary').length, 0)

    const parts = node.bindings.input.parts.map((part) => ({ ...part }))
    parts[1] = { source: 'input', field: 'invoice', pointer: '/number' }
    editor.props.onChange('', { source: 'template', parts })
    await nodes(view.render(), (item) => item.type === 'form')[0].props.onSubmit(event)
    assert.deepEqual(calls[0].bindings.input, { source: 'template', parts })
    assert.equal(Object.hasOwn(calls[0].setting, 'input'), false)

    props.readOnly = true
    assert.equal(textEditor(view.render()).props.readOnly, true)
  } finally {
    view.dispose()
  }
})

test('the invoice run form uses its declared contract and validates JSON input', async () => {
  const { workflow } = JSON.parse(await fs.readFile(
    new URL('../../docs/examples/sme-invoice-follow-up.workflow.json', import.meta.url),
    'utf8',
  ))
  const fields = declaredWorkflowInputs(workflow)
  const suggestions = suggestMissingWorkflowInputs({ ...workflow, inputs: { customer_name: workflow.inputs.customer_name } },
    ['payment_status', 'invoice_no', 'customer_name'])
  assert.deepEqual(Object.keys(suggestions), ['payment_status', 'invoice_no'])
  assert.deepEqual(suggestions.payment_status.suggestedChoices, ['paid', 'overdue'])
  assert.equal(suggestions.invoice_no.kind, 'string')
  assert.equal(Object.hasOwn(suggestions.payment_status, 'choices'), false)
  assert.deepEqual(fields.filter((field) => field.required).map((field) => field.name).sort(), [
    'amount_myr', 'customer_name', 'due_date', 'invoice_no', 'payment_status',
  ])
  assert.throws(() => buildWorkflowInput(fields, {}), /Payment status/)
  const input = {
    payment_status: 'overdue', invoice_no: 'INV-1', customer_name: 'Example',
    amount_myr: 100.25, due_date: '2026-12-01',
  }
  const json = { mode: 'json', text: JSON.stringify(input) }
  const form = switchWorkflowInputMode(fields, json)
  assert.deepEqual(buildWorkflowInput(fields, form), input)
  const back = switchWorkflowInputMode(fields, form)
  assert.deepEqual(buildWorkflowInput(fields, back), input)
  assert.equal(Object.hasOwn(back, 'values'), false)
  assert.equal(Object.hasOwn(form, 'text'), false)
  assert.throws(() => buildWorkflowInput(fields, { ...form, values: { ...form.values, payment_status: 'overdu' } }), /allowed value/)
  assert.throws(() => buildWorkflowInput(fields, { mode: 'json', text: JSON.stringify({ ...input, extra: true }) }), /Undeclared input/)
})

test('the preview warns when another branch can reach the node without producing the selected output', () => {
  const nodes = ['start', 'condition', 'branch', 'other', 'merge'].map((id) => ({ id, node_type: id }))
  const edges = [['start', 'condition'], ['condition', 'branch'], ['condition', 'other'], ['branch', 'merge'], ['other', 'merge']]
    .map(([source_node_id, target_node_id]) => ({ source_node_id, target_node_id }))
  assert.equal(outputMayBeUnavailable(nodes, edges, 'branch', 'merge'), true)
  assert.equal(outputMayBeUnavailable(nodes, edges, 'condition', 'merge'), false)
})

test('the data tree inserts a safe output in the focused field and marks skipped branches', async () => {
  const picked = []
  const requests = []
  const props = {
    workflowId: 'w',
    activeField: 'Text',
    onPick: (part) => picked.push(part),
    outputs: [
      { value: '["previous","result"]', nodeName: 'Previous', kind: 'string', direct: true },
      { value: '["branch","result"]', nodeName: 'Branch', kind: 'string', mayBeUnavailable: true },
    ],
  }
  const view = await mount('components/WorkflowDataPreview.jsx', 'WorkflowDataPreview', props, async (path) => {
    requests.push(path)
    return []
  })
  try {
    const tree = await view.flush()
    const fields = nodes(tree, (item) => item.type?.name === 'PreviewField')
    const pick = nodes(fields[0].type(fields[0].props), (item) => item.type === 'button')[0]
    pick.props.onClick()
    assert.deepEqual(picked, [{ source: 'node_output', node_id: 'previous', field: 'result' }])
    assert.equal(nodes(fields[1].type(fields[1].props), (item) => item.type === 'button').length, 0)
    assert.equal(nodes(tree, (item) => item.props?.className === 'workflow-data-warning').length, 1)
    props.query = { text: 'Previous' }
    const filtered = await view.flush()
    assert.equal(nodes(filtered, (item) => item.type?.name === 'PreviewField').length, 1)
    assert.equal(requests.length, 2)
  } finally {
    view.dispose()
  }
})

test('the editor serializes variables as template parts and plain text as a setting', async () => {
  const direct = { source: 'input', field: 'invoice', pointer: '/number' }
  const partsView = await mount('components/WorkflowTextEditor.jsx', 'textEditorParts', 'ignored')
  const valueView = await mount('components/WorkflowTextEditor.jsx', 'textEditorValue', [direct])
  assert.deepEqual(partsView.render(), [{ source: 'literal', value: 'ignored' }])
  // The harness supplies one argument. Passing a single variable without a
  // previous binding creates a template, while literal-only text stays plain.
  assert.deepEqual(valueView.render(), ['', { source: 'template', parts: [direct] }])
  const plain = await mount('components/WorkflowTextEditor.jsx', 'textEditorValue', [
    { source: 'literal', value: 'Invoice ' },
    { source: 'literal', value: 'summary' },
  ])
  assert.deepEqual(plain.render(), ['Invoice summary', null])
})

test('typed references can select the previous output or explicitly select a run input', () => {
  const outputs = [
    { value: '["older","result"]', kind: 'string', nodeName: 'Prepare text', label: 'Prepare text → Result' },
    { value: '["previous","result"]', kind: 'string', nodeName: 'Clean text', label: 'Clean text → Result', direct: true },
  ]
  assert.deepEqual(resolveTextReference('result', outputs), {
    source: 'node_output', node_id: 'previous', field: 'result',
  })
  assert.deepEqual(resolveTextReference('output.result', outputs), resolveTextReference('result', outputs))
  assert.equal(resolveTextReference('output.missing', outputs), null)
  assert.deepEqual(resolveTextReference('Prepare text.result', outputs), {
    source: 'node_output', node_id: 'older', field: 'result',
  })
  assert.deepEqual(resolveTextReference('input.result', outputs), { source: 'input', field: 'result' })
  assert.equal(resolveTextReference('Missing step.result', outputs), null)
  assert.equal(resolveTextReference('result', outputs.map((output) => ({ ...output, direct: true }))), null)
  assert.equal(matchesDataReference({ text: 'r', plain: true }, 'result', '', 'node_output'), true)
  assert.equal(matchesDataReference({ text: 'input.re' }, 'result', '', 'node_output'), false)
  assert.equal(matchesDataReference({ text: 'input.re' }, 'result', '', 'input'), true)
  const structured = [{ value: '["previous","record"]', kind: 'object', direct: true, label: 'Record' }]
  assert.equal(resolveTextReference('previous.record', structured), null)
  const nested = { source: 'node_output', node_id: 'previous', field: 'record', pointer: '/customer/name' }
  assert.deepEqual(resolveTextReference('previous.record#/customer/name', structured), nested)
  assert.equal(textReferenceExpression(nested), '${previous.record#/customer/name}')
  assert.deepEqual(resolveTextReference('input.invoice#/customer/name', []), {
    source: 'input', field: 'invoice', pointer: '/customer/name',
  })
})

test('nested output browsing uses declared fields and encodes keys from recent JSON', () => {
  const schema = {
    type: 'object',
    properties: {
      customer: { type: 'object', properties: { name: { type: 'string' } } },
      items: { type: 'array', items: { type: 'integer' } },
    },
  }
  const part = { source: 'node_output', node_id: 'previous', field: 'record' }
  const [customer, items] = nestedOutputOptions({ part, kind: 'object', schema })
  assert.deepEqual(nestedOutputOptions(customer)[0].part, { ...part, pointer: '/customer/name' })
  assert.deepEqual(nestedOutputOptions(items)[0].part, { ...part, pointer: '/items/0' })
  const options = nestedOutputOptions({ part, kind: 'object' }, {
    record: { 'customer/name~legal': 'Example', missing: null },
  })
  assert.deepEqual(options.map((option) => [option.part.pointer, option.kind]), [
    ['/customer~1name~0legal', 'string'],
  ])
})

test('recent output samples skip unexecuted branches and basic test samples', async () => {
  const replies = {
    '/api/workflows/w/test-runs?limit=4': [
      { id: 'preview', status: 'completed', created_at: '2026-11-30', preview: true },
      { id: 'new', status: 'completed', created_at: '2026-11-29' },
    ],
    '/api/executions/preview': { nodes: [{ node_id: 'n', status: 'completed', output: { record: { amount: 99 } } }] },
    '/api/workflows/w/executions?limit=4': [{ id: 'old', status: 'completed', created_at: '2026-11-28' }],
    '/api/executions/new': { nodes: [{ node_id: 'n', status: 'skipped', output: {} }] },
    '/api/executions/old': { nodes: [{ node_id: 'n', status: 'completed', output: { record: { amount: 4 } } }] },
  }
  const samples = await fetchRecentNodeOutputs(async (path) => replies[path], 'w', ['n'])
  assert.deepEqual(samples.get('n'), {
    record: { amount: 4 },
  })
})

test('free text accepts templates and typed parameters bind only compatible previous outputs', async () => {
  const fields = [
    { key: 'to', label: 'Recipient', kind: 'string' },
    { key: 'url', label: 'URL', kind: 'string' },
    { key: 'count', label: 'Count', kind: 'integer' },
    { key: 'enabled', label: 'Enabled', kind: 'boolean' },
    { key: 'body', label: 'JSON body', kind: 'object' },
    { key: 'items', label: 'JSON items', kind: 'array' },
    { key: 'method', label: 'Method', kind: 'string', choices: ['POST'] },
    { key: 'credential_id', label: 'Credential', kind: 'string' },
  ]
  const source = { id: 'previous', name: 'Previous', node_type: 'source', node_type_version: 1 }
  const earlier = { ...source, id: 'earlier', name: 'Earlier' }
  const existing = { source: 'node_output', node_id: 'earlier', field: 'object', pointer: '/body' }
  const node = {
    id: 'target',
    node_type: 'request',
    name: 'Request',
    setting: { count: 10, enabled: false, items: [], method: 'POST', credential_id: 'saved-connection' },
    bindings: { body: existing },
  }
  const calls = []
  const requests = []
  const view = await mount('components/WorkflowNodeInspector.jsx', 'WorkflowNodeInspector', {
    node,
    workspaceId: 'workspace',
    canUseCredentials: false,
    definition: { fields, execution: { credential_field: 'credential_id' } },
    nodes: [earlier, source, node],
    edges: [
      { source_node_id: 'earlier', target_node_id: 'previous' },
      { source_node_id: 'previous', target_node_id: 'target' },
    ],
    nodeDefinitions: [{
      node_type: 'source',
      version: 1,
      data_outputs: ['string', 'integer', 'boolean', 'object', 'array'].map((kind) => ({ key: kind, kind })),
    }, {
      node_type: 'request',
      version: 1,
    }],
    onSave: (_, changes) => calls.push(changes),
  }, async (path) => {
    requests.push(path)
    return []
  })
  try {
    const panel = await view.flush()
    assert.match(text(panel), /You need Use credentials permission to change this/)
    assert.deepEqual(requests, [])
    const editors = nodes(panel, (item) => item.type?.name === 'WorkflowTextEditor')
    assert.deepEqual(editors.map((editor) => editor.props.label), ['Recipient', 'URL'])
    const helpToggle = nodes(panel, (item) => item.props?.className === 'workflow-variable-help-toggle')
    assert.equal(helpToggle.length, 1)
    assert.equal(helpToggle[0].props['aria-expanded'], false)
    nodes(panel, (item) => item.type === 'aside')[0].props.ref.current = {
      getBoundingClientRect: () => ({ left: 560, right: 878, top: 10, bottom: 540 }),
      offsetParent: { getBoundingClientRect: () => ({ left: 0, right: 900, top: 0, bottom: 550 }) },
    }
    helpToggle[0].props.ref.current = { getBoundingClientRect: () => ({ top: 40, bottom: 60 }) }
    editors[0].props.onActivate(() => {}, {
      getBoundingClientRect: () => ({ left: 580, top: 140, bottom: 168 }),
    }, true)
    const suggestions = nodes(view.render(), (item) => item.type?.name === 'WorkflowDataPreview')[0]
    assert.equal(suggestions.props.compact, true)
    assert.deepEqual(suggestions.props.position, { left: 580, top: 172, width: 240, maxHeight: 106 })
    helpToggle[0].props.onClick()
    const preview = nodes(view.render(), (item) => item.type?.name === 'WorkflowDataPreview')[0]
    assert.equal(preview.props.open, false)
    assert.equal(nodes(view.render(), (item) => item.props?.className === 'workflow-variable-guide').length, 1)
    helpToggle[0].props.onClick()
    assert.equal(nodes(view.render(), (item) => item.props?.className === 'workflow-variable-guide').length, 0)
    assert.equal(field(panel, 'Method').type, 'select')
    const picker = (label) => nodes(panel, (item) =>
      item.type === 'select' && item.props['aria-label'] === `${label} source`,
    )[0]
    const keys = (element) => nodes(element, (item) => item.type === 'option')
      .map((item) => item.props.value)
    for (const [label, kind] of [['Count', 'integer'], ['Enabled', 'boolean'], ['JSON items', 'array']]) {
      const output = JSON.stringify(['previous', kind])
      assert.deepEqual(keys(picker(label)), ['', output])
      picker(label).props.onChange({ target: { value: output } })
    }
    assert.deepEqual(keys(picker('JSON body')), ['', '["earlier","object"]', '["previous","object"]'])
    await nodes(view.render(), (item) => item.type === 'form')[0].props.onSubmit(event)
    assert.deepEqual(calls[0].bindings, {
      body: existing,
      count: { source: 'node_output', node_id: 'previous', field: 'integer' },
      enabled: { source: 'node_output', node_id: 'previous', field: 'boolean' },
      items: { source: 'node_output', node_id: 'previous', field: 'array' },
    })
    assert.deepEqual(calls[0].setting, { method: 'POST', credential_id: 'saved-connection' })
  } finally {
    view.dispose()
  }
})
