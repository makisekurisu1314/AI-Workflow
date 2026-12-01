import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import test from 'node:test'
import { buildWorkflowInput, declaredWorkflowInputs, outputMayBeUnavailable, suggestMissingWorkflowInputs, switchWorkflowInputMode } from '../src/utils/workflowRunInputs.js'
import { event, field, mount, nodes } from './helpers/component-harness.mjs'
import {
  fetchRecentNodeOutputs,
  matchesDataReference,
  nestedOutputOptions,
  resolveTextReference,
  textReferenceExpression,
} from '../src/utils/workflowTextReferences.js'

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

test('recent output samples skip unexecuted branches', async () => {
  const replies = {
    '/api/workflows/w/test-runs?limit=4': [{ id: 'new', status: 'completed', created_at: '2026-11-29' }],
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
    setting: { count: 10, enabled: false, items: [], method: 'POST' },
    bindings: { body: existing },
  }
  const calls = []
  const view = await mount('components/WorkflowNodeInspector.jsx', 'WorkflowNodeInspector', {
    node,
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
  })
  try {
    const panel = await view.flush()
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
    assert.deepEqual(calls[0].setting, { method: 'POST' })
  } finally {
    view.dispose()
  }
})
