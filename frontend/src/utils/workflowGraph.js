export function roundCoordinateUp(value) {
  const coordinate = Number(value)
  if (!Number.isFinite(coordinate)) return value
  return Math.ceil(coordinate * 100 - 1e-10) / 100
}

export function getTriggerNodes(canvas, definitions = canvas?.node_definitions || []) {
  const triggers = new Set(
    definitions.filter((item) => item.execution?.kind === 'trigger')
      .map((item) => `${item.node_type}:${item.version}`),
  )
  return (canvas?.nodes || []).filter((node) =>
    triggers.has(`${node.node_type}:${node.node_type_version}`),
  )
}

export function applyPublishedVersion(workflow, version) {
  if (workflow?.id !== version.workflow_id || workflow.published_version > version.version)
    return workflow
  return {
    ...workflow,
    published_version: version.version,
    allowed_actions: version.allowed_actions,
    revision: Math.max(workflow.revision, version.published_revision),
  }
}

export function edgeIdentity(edge) {
  return [edge.source_node_id, edge.source_port, edge.target_node_id, edge.target_port].join('|')
}

export function layoutWorkflowPreview(nodes, edges, compact = false) {
  const levels = new Map(nodes.map((node) => [node.id, 0]))
  for (let pass = 0; pass < nodes.length; pass += 1) {
    let changed = false
    for (const edge of edges) {
      const source = levels.get(edge.source_node_id)
      const target = levels.get(edge.target_node_id)
      if (source == null || target == null) continue
      // Bound cyclic or malformed preview data so it cannot create a huge canvas.
      const level = Math.min(Math.max(0, nodes.length - 1), Math.max(target, source + 1))
      if (level !== target) {
        levels.set(edge.target_node_id, level)
        changed = true
      }
    }
    if (!changed) break
  }
  const rows = new Map()
  const positions = new Map()
  const xStep = compact ? 230 : 260
  const yStep = compact ? 98 : 142
  for (const node of nodes) {
    const level = levels.get(node.id) || 0
    const row = rows.get(level) || 0
    rows.set(level, row + 1)
    positions.set(node.id, { x: level * xStep + (compact ? 16 : 24), y: row * yStep + (compact ? 16 : 20) })
  }
  return {
    positions,
    width: Math.max(0, ...levels.values()) * xStep + (compact ? 216 : 240),
    height: Math.max(1, ...rows.values()) * yStep + 24,
  }
}
