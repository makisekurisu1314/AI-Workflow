import { edgeIdentity } from './workflowGraph.js'
import { sameCanvasValue as equal } from './workflowCanvasGeometry.js'

export function mergeDraftCanvas(base, local, remote) {
  const conflicts = []
  function field(before, mine, theirs, key, label) {
    if (equal(before, mine)) return theirs
    if (equal(before, theirs) || equal(mine, theirs)) return mine
    conflicts.push({ key, label })
    return mine
  }

  function mergeNode(before, mine, theirs) {
    const result = { ...theirs }
    const setting = []
    const bindings = []
    const name = mine.name || theirs.name || mine.node_type
    for (const key of ['name', 'position', 'node_type', 'node_type_version']) {
      result[key] = field(before[key], mine[key], theirs[key], `node:${mine.id}:${key}`, `${name} · ${key}`)
    }
    const parameterKeys = new Set([before, mine, theirs].flatMap((node) =>
      [...Object.keys(node.setting || {}), ...Object.keys(node.bindings || {})]))
    for (const key of parameterKeys) {
      const value = (node) => ({ setting: node.setting?.[key], binding: node.bindings?.[key] })
      const parameter = field(value(before), value(mine), value(theirs), `node:${mine.id}:parameter:${key}`, `${name} · ${key}`)
      if (parameter.setting !== undefined) setting.push([key, parameter.setting])
      if (parameter.binding !== undefined) bindings.push([key, parameter.binding])
    }
    return { ...result, setting: Object.fromEntries(setting), bindings: Object.fromEntries(bindings) }
  }

  function entities(key) {
    const maps = [base, local, remote].map((canvas) => new Map(canvas[key].map((item) => [item.id, item])))
    const ids = new Set([...maps[2].keys(), ...maps[1].keys(), ...maps[0].keys()])
    return [...ids].map((id) => {
      const [before, mine, theirs] = maps.map((map) => map.get(id))
      if (key === 'nodes' && before && mine && theirs) return mergeNode(before, mine, theirs)
      const label = key === 'nodes' ? (mine?.name || theirs?.name || before?.name || 'Node') : 'Connection'
      return field(before, mine, theirs, `${key}:${id}`, label)
    }).filter(Boolean)
  }

  const nodes = entities('nodes')
  const seenEdges = new Set()
  const edges = entities('edges').filter((edge) => {
    const key = edgeIdentity(edge)
    if (seenEdges.has(key)) return false
    seenEdges.add(key)
    return true
  })
  const ids = new Set(nodes.map((node) => node.id))
  const localNodes = new Map(local.nodes.map((node) => [node.id, node]))
  const remoteNodes = new Map(remote.nodes.map((node) => [node.id, node]))
  // Keep a locally used node visible when the other editor deleted it.
  function retainSource(id, owner) {
    if (ids.has(id)) return
    const node = localNodes.get(id) || remoteNodes.get(id)
    if (!node) return
    ids.add(id)
    nodes.push(node)
    conflicts.push({ key: `deleted-source:${id}`, label: `${owner} · ${node.name || 'source node'} was deleted` })
  }
  for (const edge of edges) {
    retainSource(edge.source_node_id, 'Connection')
    retainSource(edge.target_node_id, 'Connection')
  }
  for (const node of nodes) {
    for (const binding of Object.values(node.bindings || {})) {
      for (const part of binding.source === 'template' ? binding.parts : [binding]) {
        if (part.source === 'node_output') retainSource(part.node_id, node.name)
      }
    }
  }

  return { canvas: { ...remote, nodes, edges }, conflicts }
}

export function applyRemoteCanvasPositions(base, update) {
  if (!base?.workflow || base.workflow.id !== update?.workflow_id ||
    update.revision !== base.workflow.revision + 1 || !Array.isArray(update.positions)) return null
  const positions = new Map(update.positions.map(({ id, position }) => [id, position]))
  if (positions.size !== base.nodes.length ||
    base.nodes.some(({ id }) => !Number.isFinite(positions.get(id)?.x) || !Number.isFinite(positions.get(id)?.y))) return null
  return {
    ...base,
    workflow: { ...base.workflow, revision: update.revision },
    nodes: base.nodes.map((node) => ({ ...node, position: positions.get(node.id) })),
  }
}
