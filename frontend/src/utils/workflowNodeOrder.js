export function workflowNodeOrder(nodes = [], edges = []) {
  const nodeById = new Map(nodes.map((node) => [node.id, node]))
  const incoming = new Map(nodes.map((node) => [node.id, 0]))
  const outgoing = new Map(nodes.map((node) => [node.id, []]))

  for (const edge of edges) {
    if (!nodeById.has(edge.source_node_id) || !nodeById.has(edge.target_node_id))
      continue
    outgoing.get(edge.source_node_id).push(edge.target_node_id)
    incoming.set(edge.target_node_id, incoming.get(edge.target_node_id) + 1)
  }

  const comparePosition = (leftId, rightId) => {
    const left = nodeById.get(leftId)
    const right = nodeById.get(rightId)
    return (
      (Number(left.position?.x) || 0) - (Number(right.position?.x) || 0) ||
      (Number(left.position?.y) || 0) - (Number(right.position?.y) || 0) ||
      leftId.localeCompare(rightId)
    )
  }
  const ready = [...incoming]
    .filter(([, count]) => count === 0)
    .map(([id]) => id)
    .sort(comparePosition)
  const ordered = []

  while (ready.length) {
    const id = ready.shift()
    ordered.push(id)
    for (const targetId of outgoing.get(id)) {
      const remaining = incoming.get(targetId) - 1
      incoming.set(targetId, remaining)
      if (remaining === 0) {
        ready.push(targetId)
        ready.sort(comparePosition)
      }
    }
  }

  const included = new Set(ordered)
  return [
    ...ordered,
    ...nodes
      .map((node) => node.id)
      .filter((id) => !included.has(id))
      .sort(comparePosition),
  ]
}

export function orderNodesByFlow(analyticsNodes = [], nodeOrder = []) {
  const rank = new Map(nodeOrder.map((id, index) => [id, index]))
  return [...analyticsNodes].sort((left, right) => {
    const leftRank = rank.get(left.node_id)
    const rightRank = rank.get(right.node_id)
    if (leftRank == null && rightRank == null) return 0
    if (leftRank == null) return 1
    if (rightRank == null) return -1
    return leftRank - rightRank
  })
}
