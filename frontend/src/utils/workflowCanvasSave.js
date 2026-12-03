import { sameCanvasValue } from './workflowCanvasGeometry.js'

const ulidAlphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

export function newCanvasId() {
  let value = BigInt(Date.now())
  for (const byte of crypto.getRandomValues(new Uint8Array(10))) {
    value = (value << 8n) | BigInt(byte)
  }
  let id = ''
  for (let i = 0; i < 26; i += 1) {
    id = ulidAlphabet[Number(value & 31n)] + id
    value >>= 5n
  }
  return id
}

export function remapOutputBinding(binding, nodeId) {
  if (binding?.source === 'node_output') {
    return { ...binding, node_id: nodeId(binding.node_id) }
  }
  if (binding?.source === 'template') {
    return { ...binding, parts: (binding.parts || []).map((part) => remapOutputBinding(part, nodeId)) }
  }
  return binding
}

export function removeCanvasNodes(canvas, removedIds) {
  const nodes = canvas.nodes.filter((node) => !removedIds.has(node.id)).map((node) => {
    const bindings = { ...(node.bindings || {}) }
    let changed = false
    for (const [field, binding] of Object.entries(bindings)) {
      if (binding?.source === 'node_output' && removedIds.has(binding.node_id)) {
        delete bindings[field]
        changed = true
      } else if (binding?.source === 'template') {
        const parts = binding.parts.filter((part) =>
          part.source !== 'node_output' || !removedIds.has(part.node_id))
        if (parts.length === binding.parts.length) continue
        changed = true
        if (parts.length) bindings[field] = { ...binding, parts }
        else delete bindings[field]
      }
    }
    return changed ? { ...node, bindings } : node
  })
  const edges = canvas.edges.filter((edge) =>
    !removedIds.has(edge.source_node_id) && !removedIds.has(edge.target_node_id))
  return { ...canvas, nodes, edges }
}

export function prepareCanvasSave(canvas, revision) {
  const nodeIds = new Map(canvas.nodes.filter((node) => node.id.startsWith('local-')).map((node) => [node.id, newCanvasId()]))
  const edgeIds = new Map(canvas.edges.filter((edge) => edge.id.startsWith('local-')).map((edge) => [edge.id, newCanvasId()]))
  const nodeId = (id) => nodeIds.get(id) ?? id
  const edgeId = (id) => edgeIds.get(id) ?? id

  const nodes = canvas.nodes.map((node) => {
    const setting = { ...(node.setting || {}) }
    const bindings = Object.fromEntries(Object.entries(node.bindings || {}).map(([key, binding]) => {
      delete setting[key]
      return [key, remapOutputBinding(binding, nodeId)]
    }))
    return { ...node, id: nodeId(node.id), setting, bindings }
  })
  const edges = canvas.edges.map((edge) => ({
    ...edge,
    id: edgeId(edge.id),
    source_node_id: nodeId(edge.source_node_id),
    target_node_id: nodeId(edge.target_node_id),
  }))
  return { body: { revision, nodes, edges }, nodeId, edgeId }
}
export async function savePendingCanvas(persist, pendingSave, hasConflicts) {
  let retries = 0
  do {
    pendingSave.current = false
    const result = await persist(retries)
    if (result === 'rebased' && retries < 2) {
      retries += 1
      continue
    }
    if (result !== true) return false
    if (!pendingSave.current) return true
    retries = 0
  } while (!hasConflicts())
  return false
}
export function prepareParameterSave(base, desired) {
  if (!base || base.nodes.length !== desired.nodes.length || !sameCanvasValue(base.edges, desired.edges)) return null
  const fields = []
  for (const [index, node] of desired.nodes.entries()) {
    const old = base.nodes[index]
    if (old.id !== node.id || old.name !== node.name || old.node_type !== node.node_type ||
      old.node_type_version !== node.node_type_version || !sameCanvasValue(old.position, node.position)) return null
    if (old === node) continue
    const keys = new Set([old.setting, old.bindings, node.setting, node.bindings].flatMap((group) => Object.keys(group || {})))
    for (const field of keys) {
      const value = node.setting?.[field]
      const binding = node.bindings?.[field]
      if (sameCanvasValue(old.setting?.[field], value) && sameCanvasValue(old.bindings?.[field], binding)) continue
      fields.push({
        node_id: node.id, field,
        change: binding !== undefined ? { bind: binding } : value !== undefined ? { set: value } : 'unset',
      })
    }
  }
  return fields.length && fields.length <= 64 ? { revision: base.workflow.revision, fields } : null
}
