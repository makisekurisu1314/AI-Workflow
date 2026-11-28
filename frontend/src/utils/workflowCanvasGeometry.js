import { edgeIdentity, roundCoordinateUp } from './workflowGraph'

export const NODE_TYPE_DRAG = 'application/x-flowpilot-node-type'
export const EXISTING_NODE_DRAG = 'application/x-flowpilot-existing-node'
export const EDGE_SOURCE_DRAG = 'application/x-flowpilot-edge-source'
const LEGACY_CANVAS_COORDINATE_OFFSET = 500000
const LEGACY_CANVAS_COORDINATE_SCALE = 1000
const LEGACY_CANVAS_COORDINATE_RANGE = 1000
export const MAX_CANVAS_COORDINATE = 1000000

export function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value))
}

export function nodeCanvasPosition(node) {
  const x = Number(node.position?.x) || 0
  const y = Number(node.position?.y) || 0
  if (
    Math.abs(x - LEGACY_CANVAS_COORDINATE_OFFSET) <=
      LEGACY_CANVAS_COORDINATE_RANGE &&
    Math.abs(y - LEGACY_CANVAS_COORDINATE_OFFSET) <=
      LEGACY_CANVAS_COORDINATE_RANGE
  ) {
    return {
      x: (x - LEGACY_CANVAS_COORDINATE_OFFSET) * LEGACY_CANVAS_COORDINATE_SCALE,
      y: (y - LEGACY_CANVAS_COORDINATE_OFFSET) * LEGACY_CANVAS_COORDINATE_SCALE,
    }
  }
  return { x, y }
}

export function normalizeCanvasPositions(canvas) {
  if (!canvas || !Array.isArray(canvas.nodes)) return canvas
  return {
    ...canvas,
    nodes: canvas.nodes.map((node) => ({
      ...node,
      position: nodeCanvasPosition(node),
    })),
  }
}

export function canvasStageBounds(stage) {
  if (!stage) return null
  const rect = stage.getBoundingClientRect()
  return {
    left: rect.left + stage.clientLeft,
    top: rect.top + stage.clientTop,
    width: stage.clientWidth,
    height: stage.clientHeight,
  }
}

export function positionFromPointer(event, canvasElement, zoom, offset) {
  const bounds = canvasElement.getBoundingClientRect()
  const x = (event.clientX - bounds.left - offset.x) / zoom
  const y = (event.clientY - bounds.top - offset.y) / zoom
  return {
    x: roundCoordinateUp(
      clamp(x, -MAX_CANVAS_COORDINATE, MAX_CANVAS_COORDINATE),
    ),
    y: roundCoordinateUp(
      clamp(y, -MAX_CANVAS_COORDINATE, MAX_CANVAS_COORDINATE),
    ),
  }
}

export function createsCycle(sourceNodeId, targetNodeId, edges) {
  const pending = [targetNodeId]
  const visited = new Set()

  while (pending.length) {
    const current = pending.pop()
    if (current === sourceNodeId) return true
    if (visited.has(current)) continue
    visited.add(current)
    for (const edge of edges) {
      if (edge.source_node_id === current) pending.push(edge.target_node_id)
    }
  }

  return false
}

export function edgePathBetween(
  sourcePoint,
  targetPoint,
  obstacles,
  sourceSide,
  targetSide,
  routedPaths = [],
  canvasWidth,
  canvasHeight,
) {
  const offsets = [0, -6, 6, -12, 12]
  const toPixels = (point) => ({
    x: (point.x * canvasWidth) / 100,
    y: (point.y * canvasHeight) / 100,
  })
  const toCanvas = (point) => ({
    x: (point.x * 100) / canvasWidth,
    y: (point.y * 100) / canvasHeight,
  })
  const start = toPixels(sourcePoint)
  const end = toPixels(targetPoint)
  const pixelObstacles = obstacles.map((box) => ({
    left: (box.left * canvasWidth) / 100,
    right: (box.right * canvasWidth) / 100,
    top: (box.top * canvasHeight) / 100,
    bottom: (box.bottom * canvasHeight) / 100,
  }))
  const distance = Math.hypot(end.x - start.x, end.y - start.y)
  const handle = Math.max(4, Math.min(24, distance * 0.35))
  const directions = {
    top: { x: 0, y: -1 },
    right: { x: 1, y: 0 },
    bottom: { x: 0, y: 1 },
    left: { x: -1, y: 0 },
  }
  const sourceDirection = directions[sourceSide]
  const targetDirection = directions[targetSide]
  const sourcePerpendicular = { x: -sourceDirection.y, y: sourceDirection.x }
  const pointsFor = (control1, control2) =>
    Array.from({ length: 25 }, (_, step) => {
      const t = step / 24
      const inverse = 1 - t
      return {
        x:
          inverse ** 3 * start.x +
          3 * inverse ** 2 * t * control1.x +
          3 * inverse * t ** 2 * control2.x +
          t ** 3 * end.x,
        y:
          inverse ** 3 * start.y +
          3 * inverse ** 2 * t * control1.y +
          3 * inverse * t ** 2 * control2.y +
          t ** 3 * end.y,
      }
    })
  const linePoints = Array.from({ length: 25 }, (_, index) => {
    const t = index / 24
    return {
      x: start.x + (end.x - start.x) * t,
      y: start.y + (end.y - start.y) * t,
    }
  })
  const scorePoints = (points) => {
    let score = 0
    for (let step = 2; step < points.length - 2; step += 1) {
      const point = points[step]
      if (
        pixelObstacles.some(
          (box) =>
            point.x > box.left &&
            point.x < box.right &&
            point.y > box.top &&
            point.y < box.bottom,
        )
      ) {
        score += 1000
      }
      for (const routed of routedPaths) {
        for (let index = 2; index < routed.length - 2; index += 1) {
          const dx = point.x - routed[index].x
          const dy = point.y - routed[index].y
          const distanceSquared = dx * dx + dy * dy
          if (distanceSquared < 64) score += 100 * (1 - distanceSquared / 64)
        }
      }
    }
    return score
  }

  if (distance <= 88) {
    const lineAlignment =
      distance > 0
        ? ((start.x - end.x) * targetDirection.x +
            (start.y - end.y) * targetDirection.y) /
          distance
        : 0
    if (
      distance < 20 &&
      lineAlignment > 0.98 &&
      scorePoints(linePoints) === 0
    ) {
      routedPaths.push(linePoints)
      return {
        d: `M ${sourcePoint.x} ${sourcePoint.y} L ${targetPoint.x} ${targetPoint.y}`,
        direction: { x: end.x - start.x, y: end.y - start.y },
      }
    }

    const normal = {
      x: -(end.y - start.y) / distance,
      y: (end.x - start.x) / distance,
    }
    const baseBend = Math.min((distance * distance) / 900, 10)
    const largerBend = Math.min(baseBend * 1.5, 10)
    const closeBends = [baseBend, -baseBend, largerBend, -largerBend]
    const closeHandle = Math.min(distance * 0.35, 14)
    let bestClose = null

    for (const bend of closeBends) {
      const control1 = {
        x: start.x + sourceDirection.x * closeHandle + normal.x * bend,
        y: start.y + sourceDirection.y * closeHandle + normal.y * bend,
      }
      const control2 = {
        x: end.x + targetDirection.x * closeHandle,
        y: end.y + targetDirection.y * closeHandle,
      }
      const points = pointsFor(control1, control2)
      const score = scorePoints(points) + Math.abs(bend - baseBend) * 0.1
      if (!bestClose || score < bestClose.score) {
        bestClose = { control1, control2, points, score }
      }
    }

    routedPaths.push(bestClose.points)
    const control1 = toCanvas(bestClose.control1)
    const control2 = toCanvas(bestClose.control2)
    return {
      d: `M ${sourcePoint.x} ${sourcePoint.y} C ${control1.x} ${control1.y}, ${control2.x} ${control2.y}, ${targetPoint.x} ${targetPoint.y}`,
      direction: {
        x: end.x - bestClose.control2.x,
        y: end.y - bestClose.control2.y,
      },
    }
  }

  let best = null

  for (const sourceOffset of offsets) {
    const control1 = {
      x:
        start.x +
        sourceDirection.x * handle +
        sourcePerpendicular.x * sourceOffset,
      y:
        start.y +
        sourceDirection.y * handle +
        sourcePerpendicular.y * sourceOffset,
    }
    const control2 = {
      x: end.x + targetDirection.x * handle,
      y: end.y + targetDirection.y * handle,
    }
    const points = pointsFor(control1, control2)
    const score = scorePoints(points) + Math.abs(sourceOffset) * 0.8

    if (!best || score < best.score)
      best = { control1, control2, points, score }
  }

  routedPaths.push(best.points)
  const control1 = toCanvas(best.control1)
  const control2 = toCanvas(best.control2)
  return {
    d: `M ${sourcePoint.x} ${sourcePoint.y} C ${control1.x} ${control1.y}, ${control2.x} ${control2.y}, ${targetPoint.x} ${targetPoint.y}`,
    direction: {
      x: end.x - best.control2.x,
      y: end.y - best.control2.y,
    },
  }
}

export function arrowHeadPath(end, direction, canvasWidth, canvasHeight) {
  const directionLength = Math.hypot(direction.x, direction.y) || 1
  const unit = {
    x: direction.x / directionLength,
    y: direction.y / directionLength,
  }
  const perpendicular = { x: -unit.y, y: unit.x }
  const base = {
    x: (end.x * canvasWidth) / 100,
    y: (end.y * canvasHeight) / 100,
  }
  const tip = { x: base.x + unit.x * 8, y: base.y + unit.y * 8 }
  const left = {
    x: base.x + perpendicular.x * 3.5,
    y: base.y + perpendicular.y * 3.5,
  }
  const right = {
    x: base.x - perpendicular.x * 3.5,
    y: base.y - perpendicular.y * 3.5,
  }
  const toViewX = (value) => (value * 100) / canvasWidth
  const toViewY = (value) => (value * 100) / canvasHeight
  return `M ${toViewX(tip.x)} ${toViewY(tip.y)} L ${toViewX(left.x)} ${toViewY(left.y)} L ${toViewX(right.x)} ${toViewY(right.y)} Z`
}

export function edgeDirectionSide(source, target) {
  const sourcePosition = nodeCanvasPosition(source)
  const targetPosition = nodeCanvasPosition(target)
  const dx = targetPosition.x - sourcePosition.x
  const dy = targetPosition.y - sourcePosition.y
  if (Math.abs(dx) > Math.abs(dy)) return dx >= 0 ? 'right' : 'left'
  return dy >= 0 ? 'bottom' : 'top'
}

export function nodeOutputSide(node, nodes, edges) {
  const counts = { top: 0, right: 0, bottom: 0, left: 0 }
  edges
    .filter((edge) => edge.source_node_id === node.id)
    .forEach((edge) => {
      const target = nodes.find((item) => item.id === edge.target_node_id)
      if (target) counts[edgeDirectionSide(node, target)] += 1
    })
  const [side, count] = Object.entries(counts).sort(
    (left, right) => right[1] - left[1],
  )[0]
  return count ? side : 'bottom'
}

export function nodeInputSide(node, nodes, edges) {
  const counts = { top: 0, right: 0, bottom: 0, left: 0 }
  edges
    .filter((edge) => edge.target_node_id === node.id)
    .forEach((edge) => {
      const source = nodes.find((item) => item.id === edge.source_node_id)
      if (source) counts[edgeDirectionSide(node, source)] += 1
    })
  const [side, count] = Object.entries(counts).sort(
    (left, right) => right[1] - left[1],
  )[0]
  return count ? side : 'left'
}

export function sameNodeContent(left, right) {
  return (
    left.name === right.name &&
    left.node_type === right.node_type &&
    left.node_type_version === right.node_type_version &&
    JSON.stringify(left.position) === JSON.stringify(right.position) &&
    JSON.stringify(left.setting || {}) ===
      JSON.stringify(right.setting || {}) &&
    JSON.stringify(left.bindings || {}) === JSON.stringify(right.bindings || {})
  )
}

export function copyCanvas(canvas) {
  return canvas == null ? canvas : JSON.parse(JSON.stringify(canvas))
}

export function sameCanvasContent(left, right) {
  if (!left || !right) return left === right
  const leftNodes = left.nodes || []
  const rightNodesList = right.nodes || []
  const leftEdges = left.edges || []
  const rightEdgesList = right.edges || []
  if (
    leftNodes.length !== rightNodesList.length ||
    leftEdges.length !== rightEdgesList.length
  )
    return false
  const rightNodes = new Map(rightNodesList.map((node) => [node.id, node]))
  if (
    !leftNodes.every((node) => {
      const candidate = rightNodes.get(node.id)
      return candidate && sameNodeContent(node, candidate)
    })
  )
    return false
  const rightEdges = new Set(rightEdgesList.map(edgeIdentity))
  return leftEdges.every((edge) => rightEdges.has(edgeIdentity(edge)))
}
