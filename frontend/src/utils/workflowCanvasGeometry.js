import { edgeIdentity, roundCoordinateUp } from './workflowGraph.js'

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

export function centeredNodePosition(pointer, width = 190, height = 132) {
  return {
    x: roundCoordinateUp(clamp(pointer.x - width / 2, -MAX_CANVAS_COORDINATE, MAX_CANVAS_COORDINATE)),
    y: roundCoordinateUp(clamp(pointer.y - height / 2, -MAX_CANVAS_COORDINATE, MAX_CANVAS_COORDINATE)),
  }
}

export function nodeDragAlignment(box, targets) {
  const snapDistance = 6
  const guidePadding = 8
  const nearbyDistance = 240
  const anchors = (start, end) => [start, (start + end) / 2, end]
  function match(start, end, crossStart, crossEnd) {
    const movingAnchors = anchors(box[start], box[end])
    let best = null
    for (const target of targets) {
      const gap = Math.max(0, target[crossStart] - box[crossEnd], box[crossStart] - target[crossEnd])
      if (gap > nearbyDistance) continue
      const targetAnchors = anchors(target[start], target[end])
      for (const [index, value] of targetAnchors.entries()) {
        const offset = value - movingAnchors[index]
        const distance = Math.abs(offset)
        if (distance > snapDistance) continue
        if (!best || distance < best.distance || (distance === best.distance && gap < best.gap)) {
          best = { value, offset, distance, gap, target }
        }
      }
    }
    return best
  }

  const vertical = match('left', 'right', 'top', 'bottom')
  const horizontal = match('top', 'bottom', 'left', 'right')
  const dx = vertical?.offset ?? 0
  const dy = horizontal?.offset ?? 0
  const guides = []
  if (vertical) guides.push({
    x1: vertical.value,
    x2: vertical.value,
    y1: Math.min(box.top + dy, vertical.target.top) - guidePadding,
    y2: Math.max(box.bottom + dy, vertical.target.bottom) + guidePadding,
  })
  if (horizontal) guides.push({
    x1: Math.min(box.left + dx, horizontal.target.left) - guidePadding,
    x2: Math.max(box.right + dx, horizontal.target.right) + guidePadding,
    y1: horizontal.value,
    y2: horizontal.value,
  })
  return { dx, dy, guides }
}

export function connectionPreviewPath(source, target, side = 'right') {
  const bend = Math.min(120, Math.max(16, Math.hypot(target.x - source.x, target.y - source.y) / 2))
  const horizontal = side === 'left' || side === 'right'
  const sign = side === 'left' || side === 'top' ? -1 : 1
  const controlX = horizontal ? bend * sign : 0
  const controlY = horizontal ? 0 : bend * sign
  return `M ${source.x} ${source.y} C ${source.x + controlX} ${source.y + controlY} ${target.x - controlX} ${target.y - controlY} ${target.x} ${target.y}`
}

const edgeDirections = {
  top: { x: 0, y: -1 },
  right: { x: 1, y: 0 },
  bottom: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
}

export function edgeDragPath(source, target, sourceSide, targetSide, width, height) {
  const dx = (target.x - source.x) * width / 100
  const dy = (target.y - source.y) * height / 100
  const handle = clamp(Math.hypot(dx, dy) * 0.35, 4, 24)
  const from = edgeDirections[sourceSide]
  const to = edgeDirections[targetSide]
  const startControl = { x: source.x + from.x * handle * 100 / width, y: source.y + from.y * handle * 100 / height }
  const endControl = { x: target.x + to.x * handle * 100 / width, y: target.y + to.y * handle * 100 / height }
  return {
    d: `M ${source.x} ${source.y} C ${startControl.x} ${startControl.y}, ${endControl.x} ${endControl.y}, ${target.x} ${target.y}`,
    direction: { x: -to.x, y: -to.y },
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
  const sourceDirection = edgeDirections[sourceSide]
  const targetDirection = edgeDirections[targetSide]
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

export function orderOutputPorts(ports, side, outgoingEdges, nodesById) {
  if (ports.length < 2 || outgoingEdges.length < 2) return ports

  const axis = side === 'left' || side === 'right' ? 'y' : 'x'
  const destinations = new Map()
  for (const edge of outgoingEdges) {
    const target = nodesById.get(edge.target_node_id)
    if (!target) continue
    const position = nodeCanvasPosition(target)[axis]
    const entry = destinations.get(edge.source_port) || { sum: 0, count: 0 }
    destinations.set(edge.source_port, { sum: entry.sum + position, count: entry.count + 1 })
  }

  const connected = ports.filter((port) => destinations.has(port.id))
  const averagePosition = (port) => {
    const { sum, count } = destinations.get(port.id)
    return sum / count
  }
  connected.sort((left, right) => averagePosition(left) - averagePosition(right))
  let index = 0
  return ports.map((port) => destinations.has(port.id) ? connected[index++] : port)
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

export function sameCanvasValue(left, right) {
  if (left === right) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  if (Array.isArray(left) !== Array.isArray(right)) return false
  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && sameCanvasValue(left[key], right[key]))
}

export function sameNodeContent(left, right) {
  return (
    left.name === right.name &&
    left.node_type === right.node_type &&
    left.node_type_version === right.node_type_version &&
    sameCanvasValue(left.position, right.position) &&
    sameCanvasValue(left.setting || {}, right.setting || {}) &&
    sameCanvasValue(left.bindings || {}, right.bindings || {})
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
export function canvasRoutingKey(nodes) {
  return JSON.stringify(nodes.map(({ id, node_type, node_type_version, position }) =>
    ({ id, node_type, node_type_version, position })))
}
