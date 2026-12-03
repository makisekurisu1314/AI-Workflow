import { parseJsonObject } from './json.js'

export function reachable(roots, edges, skip = () => false) {
  const seen = new Set(roots)
  const pending = [...seen]
  for (const id of pending) {
    for (const edge of edges) {
      if (edge.source_node_id !== id || seen.has(edge.target_node_id) || skip(edge)) continue
      seen.add(edge.target_node_id)
      pending.push(edge.target_node_id)
    }
  }
  return seen
}

function rootsOf(nodes, edges) {
  const destinations = new Set(edges.map((edge) => edge.target_node_id))
  return nodes.filter((node) => !destinations.has(node.id)).map((node) => node.id)
}

export function outputMayBeUnavailable(nodes, edges, sourceId, targetId) {
  const conditions = new Set(nodes.filter((node) => node.node_type === 'condition').map((node) => node.id))
  const roots = rootsOf(nodes, edges).filter((id) => id !== sourceId &&
    !reachable([id], edges, (edge) => conditions.has(edge.source_node_id)).has(sourceId))
  return reachable(roots, edges, (edge) => edge.target_node_id === sourceId).has(targetId)
}

export function declaredWorkflowInputs(canvas) {
  return Object.entries(canvas?.inputs || {}).map(([name, field]) => ({ name, ...field }))
}

export function suggestMissingWorkflowInputs(canvas, missingFields) {
  const suggestions = new Map(missingFields.filter((field) => !Object.hasOwn(canvas.inputs || {}, field))
    .map((field) => [field, { kinds: new Set(), choices: new Set() }]))

  for (const node of canvas.nodes || []) {
    if (node.node_type === 'condition') {
      const candidate = suggestions.get(node.setting?.variable)
      if (candidate) {
        candidate.kinds.add('string')
        if (typeof node.setting?.value === 'string' && node.setting.value)
          candidate.choices.add(node.setting.value)
      }
    }
    const definition = canvas.node_definitions?.find((item) =>
      item.node_type === node.node_type && item.version === node.node_type_version,
    )
    for (const [target, binding] of Object.entries(node.bindings || {})) {
      const parts = binding.source === 'template' ? binding.parts : [binding]
      for (const part of parts) {
        if (part.source !== 'input') continue
        const candidate = suggestions.get(part.field)
        if (!candidate) continue
        const kind = part.pointer ? 'object' : binding.source === 'input'
          ? definition?.fields?.find((item) => item.key === target)?.kind
          : null
        if (kind) candidate.kinds.add(kind)
      }
    }
  }

  return Object.fromEntries([...suggestions].map(([name, { kinds, choices }]) => [
    name,
    {
      label: name.replace(/[_-]+/g, ' ').replace(/^./, (letter) => letter.toUpperCase()),
      kind: kinds.size === 1 ? [...kinds][0] : 'string',
      required: true,
      suggestedChoices: [...choices],
    },
  ]))
}

export function buildWorkflowInput(fields, form, requireComplete = true) {
  const rawMode = form?.mode === 'json'
  const input = new Map(Object.entries(rawMode ? parseJsonObject(form.text) : {}))
  const values = form?.values || {}
  const names = new Set(fields.map((field) => field.name))
  for (const name of input.keys()) {
    if (!names.has(name)) throw new Error(`Undeclared input: ${name}.`)
  }
  for (const field of fields) {
    const { name, kind } = field
    if (!rawMode && Object.hasOwn(values, name)) {
      const raw = values[name]
      let value = raw
      try {
        if (kind === 'integer' || kind === 'number') {
          value = Number(raw)
          if (String(raw).trim() === '' || !Number.isFinite(value)) throw new Error()
        } else if (['boolean', 'object', 'array'].includes(kind)) {
          value = JSON.parse(raw)
        }
      } catch {
        throw new Error(`Enter a valid ${kind} for ${name}.`)
      }
      input.set(name, value)
    }
    if (requireComplete && field.required && field.default === undefined && !input.has(name))
      throw new Error(`Enter a value for ${field.label || name}.`)
    if (!input.has(name)) continue
    const value = input.get(name)
    const valid = {
      string: () => typeof value === 'string',
      date: () => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
        && new Date(value).toJSON()?.startsWith(value),
      integer: () => Number.isSafeInteger(value),
      number: () => typeof value === 'number' && Number.isFinite(value),
      boolean: () => typeof value === 'boolean',
      object: () => value !== null && typeof value === 'object' && !Array.isArray(value),
      array: () => Array.isArray(value),
    }[kind]
    if (valid && !valid()) throw new Error(`Enter a valid ${kind} for ${name}.`)
    if (field.choices?.length && !field.choices.includes(value))
      throw new Error(`Choose an allowed value for ${field.label || name}.`)
  }
  return Object.fromEntries(input)
}

export function switchWorkflowInputMode(fields, input) {
  const parsed = buildWorkflowInput(fields, input, false)
  if (input.mode !== 'json') return { mode: 'json', text: JSON.stringify(parsed, null, 2) }
  return {
    mode: 'fields',
    values: Object.fromEntries(Object.entries(parsed).map(([name, value]) => [
      name, typeof value === 'string' ? value : JSON.stringify(value),
    ])),
  }
}
