import { edgeIdentity, roundCoordinateUp } from '../utils/workflowGraph'
import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { api } from '../api'
import { DialogShell } from '../components/DialogShell'
import { workflowErrorMessage } from '../components/WorkflowConfigurationError'
import { Icon } from '../components/Icon'
import { NodeIcon } from '../components/NodeIcon'
import { WorkflowNodeInspector } from '../components/WorkflowNodeInspector'
import { WorkflowNodeLibrary } from '../components/WorkflowNodeLibrary'
import {
  WorkflowEdgeDeleteDialog,
  WorkflowNodeDeleteDialog,
} from '../components/WorkspaceActionDialogs'
import { requiredSettingIssues } from '../utils/workflowNodeValidation'

const NODE_TYPE_DRAG = 'application/x-flowpilot-node-type'
const EXISTING_NODE_DRAG = 'application/x-flowpilot-existing-node'
const EDGE_SOURCE_DRAG = 'application/x-flowpilot-edge-source'
const CANVAS_COORDINATE_OFFSET = 500000
const CANVAS_COORDINATE_SCALE = 1000
const MAX_CANVAS_COORDINATE = 1000000000

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value))
}

function nodeCanvasPosition(node) {
  const x = Number(node.position?.x) || 0
  const y = Number(node.position?.y) || 0
  if (Math.abs(x) <= 100 && Math.abs(y) <= 100) {
    return { x: x * 12, y: y * 7 }
  }
  return {
    x: (x - CANVAS_COORDINATE_OFFSET) * CANVAS_COORDINATE_SCALE,
    y: (y - CANVAS_COORDINATE_OFFSET) * CANVAS_COORDINATE_SCALE,
  }
}

function canvasStageBounds(stage) {
  if (!stage) return null
  const rect = stage.getBoundingClientRect()
  return {
    left: rect.left + stage.clientLeft,
    top: rect.top + stage.clientTop,
    width: stage.clientWidth,
    height: stage.clientHeight,
  }
}

function positionFromPointer(event, canvasElement, zoom, offset) {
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

function createsCycle(sourceNodeId, targetNodeId, edges) {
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

function edgePathBetween(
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

function arrowHeadPath(end, direction, canvasWidth, canvasHeight) {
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

function edgeDirectionSide(source, target) {
  const sourcePosition = nodeCanvasPosition(source)
  const targetPosition = nodeCanvasPosition(target)
  const dx = targetPosition.x - sourcePosition.x
  const dy = targetPosition.y - sourcePosition.y
  if (Math.abs(dx) > Math.abs(dy)) return dx >= 0 ? 'right' : 'left'
  return dy >= 0 ? 'bottom' : 'top'
}

function nodeOutputSide(node, nodes, edges) {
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

function nodeInputSide(node, nodes, edges) {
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

function sameNodeContent(left, right) {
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

function copyCanvas(canvas) {
  return canvas == null ? canvas : JSON.parse(JSON.stringify(canvas))
}

function sameCanvasContent(left, right) {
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

const WorkflowBuilder = forwardRef(function WorkflowBuilder(
  {
    workflowId,
    workspaceId,
    canvas,
    canvasLoading = false,
    canvasLoadError = '',
    onRetryCanvasLoad,
    onCanvasChange,
    onDirtyChange,
    onSaved,
    canManageNodeTypes = false,
    readOnly = false,
  },
  ref,
) {
  const canvasRef = useRef(null)
  const panStartRef = useRef(null)
  const selectionBoxRef = useRef(null)
  const movedCanvasRef = useRef(false)
  const centeredCanvasRef = useRef('')
  const baselineCanvasRef = useRef(canvas)
  const currentCanvasRef = useRef(canvas)
  const undoStackRef = useRef([])
  const redoStackRef = useRef([])
  const nodeClipboardRef = useRef(null)
  const pasteCountRef = useRef(0)
  const [currentCanvas, setCurrentCanvas] = useState(canvas)
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)
  const [definitions, setDefinitions] = useState([])
  const [inputAnchors, setInputAnchors] = useState({})
  const [outputAnchors, setOutputAnchors] = useState({})
  const [selectedNodeId, setSelectedNodeId] = useState('')
  const [selectedNodeIds, setSelectedNodeIds] = useState([])
  const [selectionBox, setSelectionBox] = useState(null)
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false)
  const [selectedEdgeId, setSelectedEdgeId] = useState('')
  const [nodeToDelete, setNodeToDelete] = useState(null)
  const [nodeDeleteError, setNodeDeleteError] = useState('')
  const [edgeToDelete, setEdgeToDelete] = useState(null)
  const [edgeDeleteError, setEdgeDeleteError] = useState('')
  const [contextMenu, setContextMenu] = useState(null)
  const [pendingConnection, setPendingConnection] = useState(null)
  const [libraryCollapsed, setLibraryCollapsed] = useState(false)
  const [layerPanelCollapsed, setLayerPanelCollapsed] = useState(true)
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false)
  const [error, setError] = useState('')
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })

  function clearCanvasHistory() {
    undoStackRef.current = []
    redoStackRef.current = []
    setCanUndo(false)
    setCanRedo(false)
  }

  function updateCanvasDirtyState(nextCanvas) {
    setHasUnsavedChanges(
      !sameCanvasContent(baselineCanvasRef.current, nextCanvas),
    )
  }

  function applyCanvasChange(nextCanvas) {
    const previousCanvas = currentCanvasRef.current
    if (!nextCanvas || sameCanvasContent(previousCanvas, nextCanvas)) return
    undoStackRef.current.push(copyCanvas(previousCanvas))
    if (undoStackRef.current.length > 100) undoStackRef.current.shift()
    redoStackRef.current = []
    currentCanvasRef.current = nextCanvas
    setCurrentCanvas(nextCanvas)
    setCanUndo(undoStackRef.current.length > 0)
    setCanRedo(false)
    updateCanvasDirtyState(nextCanvas)
  }

  function restoreCanvasHistory(direction) {
    if (readOnly || saving) return
    const source = direction === 'undo' ? undoStackRef : redoStackRef
    const destination = direction === 'undo' ? redoStackRef : undoStackRef
    if (!source.current.length) return
    destination.current.push(copyCanvas(currentCanvasRef.current))
    const nextCanvas = source.current.pop()
    currentCanvasRef.current = nextCanvas
    setCurrentCanvas(nextCanvas)
    setCanUndo(undoStackRef.current.length > 0)
    setCanRedo(redoStackRef.current.length > 0)
    updateCanvasDirtyState(nextCanvas)
    setSelectedNodeId((id) =>
      nextCanvas?.nodes?.some((node) => node.id === id) ? id : '',
    )
    setSelectedNodeIds((ids) =>
      ids.filter((id) => nextCanvas?.nodes?.some((node) => node.id === id)),
    )
    setSelectedEdgeId((id) =>
      nextCanvas?.edges?.some((edge) => edge.id === id) ? id : '',
    )
    setPendingConnection(null)
    setNodeToDelete(null)
    setEdgeToDelete(null)
    setError('')
  }

  const centerCanvasOrigin = useCallback(() => {
    const bounds = canvasRef.current?.getBoundingClientRect()
    setPan({
      x: (bounds?.width || 0) / 2,
      y: (bounds?.height || 0) / 2,
    })
    setZoom(1)
  }, [])

  const centerCanvasOnNodes = useCallback(
    (items) => {
      const stage = canvasRef.current
      const bounds = stage?.getBoundingClientRect()
      if (!bounds?.width || !bounds?.height || !items?.length) {
        centerCanvasOrigin()
        return
      }

      const positions = items.map((node) => nodeCanvasPosition(node))
      const minX = Math.min(...positions.map((position) => position.x))
      const minY = Math.min(...positions.map((position) => position.y))
      const maxX = Math.max(...positions.map((position) => position.x + 190))
      const maxY = Math.max(...positions.map((position) => position.y + 132))
      const graphWidth = Math.max(1, maxX - minX)
      const graphHeight = Math.max(1, maxY - minY)
      const fitZoom = clamp(
        Math.min(
          1,
          (bounds.width - 96) / graphWidth,
          (bounds.height - 96) / graphHeight,
        ),
        0.5,
        1,
      )
      const graphCenterX = minX + graphWidth / 2
      const graphCenterY = minY + graphHeight / 2

      setZoom(fitZoom)
      setPan({
        x: bounds.width / 2 - graphCenterX * fitZoom,
        y: bounds.height / 2 - graphCenterY * fitZoom,
      })
    },
    [centerCanvasOrigin],
  )

  const centerCanvasOnNode = useCallback(
    (node) => {
      const bounds = canvasRef.current?.getBoundingClientRect()
      if (!bounds?.width || !bounds?.height || !node) return

      const position = nodeCanvasPosition(node)
      setPan({
        x: bounds.width / 2 - (position.x + 95) * zoom,
        y: bounds.height / 2 - (position.y + 66) * zoom,
      })
    },
    [zoom],
  )

  useEffect(() => {
    baselineCanvasRef.current = canvas
    currentCanvasRef.current = canvas
    setCurrentCanvas(canvas)
    setHasUnsavedChanges(false)
    clearCanvasHistory()
  }, [canvas])

  useEffect(() => {
    nodeClipboardRef.current = null
    pasteCountRef.current = 0
  }, [workflowId])

  useEffect(() => {
    if (!readOnly) return
    baselineCanvasRef.current = canvas
    currentCanvasRef.current = canvas
    setCurrentCanvas(canvas)
    setHasUnsavedChanges(false)
    clearCanvasHistory()
    setNodeToDelete(null)
    setContextMenu(null)
    setPendingConnection(null)
    setSelectedEdgeId('')
  }, [readOnly, canvas])

  useEffect(() => {
    onDirtyChange?.(hasUnsavedChanges)
  }, [hasUnsavedChanges, onDirtyChange])

  useLayoutEffect(() => {
    if (!workflowId) return
    centerCanvasOrigin()
  }, [workflowId, centerCanvasOrigin])

  useLayoutEffect(() => {
    if (!workflowId || canvasLoading || !canvas || !Array.isArray(canvas.nodes))
      return

    const viewportKey = readOnly
      ? `${workflowId}:published:${canvas.workflow?.published_version || canvas.workflow?.revision || 'historical'}`
      : `${workflowId}:draft`
    if (centeredCanvasRef.current === viewportKey) return

    centerCanvasOnNodes(canvas.nodes)
    centeredCanvasRef.current = viewportKey
  }, [workflowId, readOnly, canvasLoading, canvas, centerCanvasOnNodes])

  useEffect(() => {
    let active = true
    if (canvas?.node_definitions && !canManageNodeTypes) {
      setDefinitions(canvas.node_definitions)
      return () => {
        active = false
      }
    }
    setDefinitions([])
    if (!workflowId || !workspaceId) return undefined
    const definitionsPath = canManageNodeTypes
      ? `/api/workspaces/${encodeURIComponent(workspaceId)}/node-types?include_unpublished=true`
      : `/api/workflows/${encodeURIComponent(workflowId)}/node-types`
    api(definitionsPath)
      .then((items) => {
        if (active) setDefinitions(items || [])
      })
      .catch((err) => {
        if (active) setError(err.message)
      })
    return () => {
      active = false
    }
  }, [workflowId, workspaceId, canManageNodeTypes, canvas?.node_definitions])

  const nodes = currentCanvas?.nodes || []
  const edges = currentCanvas?.edges || []
  const revision = currentCanvas?.workflow?.revision || 1

  const selectedNode = nodes.find((node) => node.id === selectedNodeId)
  const inspectorNode = selectedNode
    ? { ...selectedNode, position: nodeCanvasPosition(selectedNode) }
    : null
  const selectedDefinition = selectedNode
    ? definitions.find(
        (item) =>
          item.node_type === selectedNode.node_type &&
          item.version === selectedNode.node_type_version,
      )
    : null
  const definitionsByIdentity = useMemo(
    () =>
      new Map(
        definitions.map((item) => [`${item.node_type}:${item.version}`, item]),
      ),
    [definitions],
  )
  const nodeSettingIssuesById = useMemo(
    () =>
      new Map(
        nodes.map((node) => {
          const definition = definitionsByIdentity.get(
            `${node.node_type}:${node.node_type_version}`,
          )
          return [node.id, requiredSettingIssues(node, definition)]
        }),
      ),
    [nodes, definitionsByIdentity],
  )

  useEffect(() => {
    function handleDeleteKey(event) {
      const target = event.target
      const edgeTarget = target.closest?.('.workflow-edge-hit-target')
      const textEntryTarget = target.closest?.(
        'input, textarea, select, [contenteditable="true"], [role="textbox"]',
      )
      const otherControlTarget =
        !edgeTarget && target.closest?.('button, a, [role="button"]')
      if (
        event.key !== 'Delete' ||
        event.repeat ||
        readOnly ||
        saving ||
        nodeToDelete ||
        edgeToDelete ||
        (!selectedNode && !edges.some((edge) => edge.id === selectedEdgeId)) ||
        textEntryTarget ||
        otherControlTarget
      )
        return

      event.preventDefault()
      if (selectedNode) requestDeleteNode(selectedNode)
      else {
        const edge = edges.find((item) => item.id === selectedEdgeId)
        if (edge) requestDeleteEdge(edge)
      }
    }

    window.addEventListener('keydown', handleDeleteKey)
    return () => window.removeEventListener('keydown', handleDeleteKey)
  }, [
    readOnly,
    saving,
    nodeToDelete,
    edgeToDelete,
    selectedNode,
    selectedEdgeId,
    edges,
  ])

  useEffect(() => {
    function handleHistoryKey(event) {
      const target = event.target
      const key = event.key.toLowerCase()
      const hasShortcutModifier = event.ctrlKey || event.metaKey
      if (hasShortcutModifier && key === 's') {
        event.preventDefault()
        if (!readOnly && !saving) void saveChanges()
        return
      }
      const isTyping = target.closest?.(
        'input, textarea, select, [contenteditable="true"], [role="textbox"], [role="dialog"]',
      )
      if (isTyping || event.altKey) return
      if (key === 'escape') {
        if (
          !selectedNodeIds.length &&
          !selectedEdgeId &&
          !pendingConnection &&
          !contextMenu
        )
          return
        event.preventDefault()
        setSelectedNodeIds([])
        setSelectedNodeId('')
        setLayerPanelCollapsed(true)
        setSelectedEdgeId('')
        setPendingConnection(null)
        setContextMenu(null)
        return
      }
      if ((event.ctrlKey || event.metaKey) && key === 'a') {
        event.preventDefault()
        const allNodeIds = nodes.map((node) => node.id)
        setSelectedNodeIds(allNodeIds)
        setSelectedNodeId('')
        setLayerPanelCollapsed(allNodeIds.length <= 1)
        setSelectedEdgeId('')
        setPendingConnection(null)
        setContextMenu(null)
        setInspectorCollapsed(true)
        return
      }
      if (!hasShortcutModifier) return
      if (key === 'c' && selectedNodeIds.length && copySelectedNodes()) {
        event.preventDefault()
        return
      }
      if (key === 'x' && selectedNodeIds.length) {
        event.preventDefault()
        cutSelectedNodes()
        return
      }
      if (key === 'v' && nodeClipboardRef.current?.nodes?.length) {
        event.preventDefault()
        pasteNodes()
        return
      }
      if (key === 'd' && selectedNodeIds.length) {
        event.preventDefault()
        duplicateSelectedNodes()
        return
      }
      if (readOnly || saving) return
      const undo = key === 'z' && !event.shiftKey
      const redo = key === 'y' || (key === 'z' && event.shiftKey)
      if ((!undo || !canUndo) && (!redo || !canRedo)) return
      event.preventDefault()
      restoreCanvasHistory(undo ? 'undo' : 'redo')
    }

    window.addEventListener('keydown', handleHistoryKey)
    return () => window.removeEventListener('keydown', handleHistoryKey)
  }, [
    readOnly,
    saving,
    canUndo,
    canRedo,
    selectedNodeIds,
    selectedEdgeId,
    pendingConnection,
    contextMenu,
    nodes,
    edges,
    currentCanvas,
    saveChanges,
  ])

  useLayoutEffect(() => {
    const stage = canvasRef.current
    if (!stage) return undefined

    function measureOutputAnchors() {
      const bounds = canvasStageBounds(stage)
      if (!bounds.width || !bounds.height) return
      const nextInputAnchors = {}
      const nextAnchors = {}
      stage.querySelectorAll('.workflow-canvas-node').forEach((element) => {
        const nodeId = element.dataset.nodeId
        const inputPort = element.querySelector('.workflow-node-input-port i')
        if (inputPort) {
          const rect = inputPort.getBoundingClientRect()
          nextInputAnchors[nodeId] = {
            x:
              ((rect.left + rect.width / 2 - bounds.left) / bounds.width) * 100,
            y:
              ((rect.top + rect.height / 2 - bounds.top) / bounds.height) * 100,
          }
        }
        element
          .querySelectorAll('.workflow-node-outputs button[data-output-port]')
          .forEach((button) => {
            const port = button.querySelector('i')
            if (!port) return
            const rect = port.getBoundingClientRect()
            const x = rect.left + rect.width / 2
            const y = rect.top + rect.height / 2
            nextAnchors[`${nodeId}:${button.dataset.outputPort}`] = {
              x: ((x - bounds.left) / bounds.width) * 100,
              y: ((y - bounds.top) / bounds.height) * 100,
            }
          })
      })
      setInputAnchors((current) => {
        const currentKeys = Object.keys(current)
        const nextKeys = Object.keys(nextInputAnchors)
        if (
          currentKeys.length === nextKeys.length &&
          nextKeys.every(
            (key) =>
              current[key] &&
              Math.abs(current[key].x - nextInputAnchors[key].x) < 0.001 &&
              Math.abs(current[key].y - nextInputAnchors[key].y) < 0.001,
          )
        )
          return current
        return nextInputAnchors
      })
      setOutputAnchors((current) => {
        const currentKeys = Object.keys(current)
        const nextKeys = Object.keys(nextAnchors)
        if (
          currentKeys.length === nextKeys.length &&
          nextKeys.every(
            (key) =>
              current[key] &&
              Math.abs(current[key].x - nextAnchors[key].x) < 0.001 &&
              Math.abs(current[key].y - nextAnchors[key].y) < 0.001,
          )
        )
          return current
        return nextAnchors
      })
    }

    measureOutputAnchors()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measureOutputAnchors)
    observer.observe(stage)
    return () => observer.disconnect()
  }, [nodes, edges, definitions, pan, zoom])
  const selectedEdge = edges.find((edge) => edge.id === selectedEdgeId)
  const selectedEdgeSource = selectedEdge
    ? nodes.find((node) => node.id === selectedEdge.source_node_id)
    : null
  const selectedEdgeTarget = selectedEdge
    ? nodes.find((node) => node.id === selectedEdge.target_node_id)
    : null
  const selectedEdgeSourceDefinition = selectedEdgeSource
    ? definitionsByIdentity.get(
        `${selectedEdgeSource.node_type}:${selectedEdgeSource.node_type_version}`,
      )
    : null
  const selectedEdgeTargetDefinition = selectedEdgeTarget
    ? definitionsByIdentity.get(
        `${selectedEdgeTarget.node_type}:${selectedEdgeTarget.node_type_version}`,
      )
    : null
  const selectedEdgeSourcePort = selectedEdgeSourceDefinition?.outputs?.find(
    (port) => port.id === selectedEdge?.source_port,
  )
  const selectedEdgeTargetPort = selectedEdgeTargetDefinition?.inputs?.find(
    (port) => port.id === selectedEdge?.target_port,
  )

  function selectSingleNode(nodeId) {
    setSelectedNodeIds(nodeId ? [nodeId] : [])
    setSelectedNodeId(nodeId || '')
    setSelectedEdgeId('')
    setPendingConnection(null)
    if (nodeId) setInspectorCollapsed(false)
  }

  function toggleNodeSelection(nodeId) {
    const next = selectedNodeIds.includes(nodeId)
      ? selectedNodeIds.filter((id) => id !== nodeId)
      : [...selectedNodeIds, nodeId]
    setSelectedNodeIds(next)
    setSelectedNodeId(next.includes(nodeId) ? nodeId : next.at(-1) || '')
    setLayerPanelCollapsed(next.length <= 1)
    setSelectedEdgeId('')
    setPendingConnection(null)
    setInspectorCollapsed(false)
  }

  function addNode(definition, position) {
    if (readOnly || !definition || saving) return
    const x = roundCoordinateUp(position.x)
    const y = roundCoordinateUp(position.y)
    const node = {
      id: `local-${crypto.randomUUID()}`,
      node_type: definition.node_type,
      node_type_version: definition.version,
      name: definition.name,
      position: {
        x: CANVAS_COORDINATE_OFFSET + x / CANVAS_COORDINATE_SCALE,
        y: CANVAS_COORDINATE_OFFSET + y / CANVAS_COORDINATE_SCALE,
      },
      setting: definition.default_setting || {},
      bindings: {},
    }
    applyCanvasChange({
      ...currentCanvas,
      nodes: [...(currentCanvas?.nodes || []), node],
    })
    setSelectedNodeIds([node.id])
    setSelectedNodeId(node.id)
    setLayerPanelCollapsed(true)
    setSelectedEdgeId('')
    setInspectorCollapsed(false)
  }

  function updateNode(node, changes) {
    if (readOnly) return
    const updatedPosition = changes.position
      ? {
          x:
            CANVAS_COORDINATE_OFFSET +
            roundCoordinateUp(changes.position.x) / CANVAS_COORDINATE_SCALE,
          y:
            CANVAS_COORDINATE_OFFSET +
            roundCoordinateUp(changes.position.y) / CANVAS_COORDINATE_SCALE,
        }
      : node.position
    applyCanvasChange({
      ...currentCanvas,
      nodes: currentCanvas.nodes.map((item) =>
        item.id === node.id
          ? {
              ...item,
              name: changes.name ?? item.name,
              position: updatedPosition,
              setting: changes.setting ?? item.setting,
              bindings: changes.bindings ?? item.bindings ?? {},
            }
          : item,
      ),
    })
    setSelectedNodeIds((current) =>
      current.includes(node.id) ? current : [...current, node.id],
    )
    setSelectedNodeId(node.id)
  }

  function moveNodes(nodeIds, anchorNodeId, position) {
    if (readOnly) return
    const anchor = nodes.find((item) => item.id === anchorNodeId)
    if (!anchor) return
    const anchorPosition = nodeCanvasPosition(anchor)
    const dx = position.x - anchorPosition.x
    const dy = position.y - anchorPosition.y
    const selected = new Set(nodeIds)
    applyCanvasChange({
      ...currentCanvas,
      nodes: currentCanvas.nodes.map((node) => {
        if (!selected.has(node.id)) return node
        const currentPosition = nodeCanvasPosition(node)
        return {
          ...node,
          position: {
            x:
              CANVAS_COORDINATE_OFFSET +
              roundCoordinateUp(currentPosition.x + dx) /
                CANVAS_COORDINATE_SCALE,
            y:
              CANVAS_COORDINATE_OFFSET +
              roundCoordinateUp(currentPosition.y + dy) /
                CANVAS_COORDINATE_SCALE,
          },
        }
      }),
    })
  }

  function copySelectedNodes() {
    const selected = new Set(selectedNodeIds)
    if (!selected.size) return false
    nodeClipboardRef.current = copyCanvas({
      workflowId,
      nodes: nodes.filter((node) => selected.has(node.id)),
      edges: edges.filter(
        (edge) =>
          selected.has(edge.source_node_id) &&
          selected.has(edge.target_node_id),
      ),
    })
    pasteCountRef.current = 0
    return true
  }

  function pasteNodes() {
    const clipboard = nodeClipboardRef.current
    if (
      readOnly ||
      saving ||
      clipboard?.workflowId !== workflowId ||
      !clipboard?.nodes?.length ||
      !currentCanvas
    )
      return
    const offset = 32 * (pasteCountRef.current + 1)
    pasteCountRef.current += 1
    const idMap = new Map(
      clipboard.nodes.map((node) => [node.id, `local-${crypto.randomUUID()}`]),
    )
    const remapBinding = (binding) => {
      if (binding?.source === 'node_output' && idMap.has(binding.node_id)) {
        return { ...binding, node_id: idMap.get(binding.node_id) }
      }
      if (binding?.source === 'template') {
        return {
          ...binding,
          parts: (binding.parts || []).map((part) =>
            part?.source === 'node_output' && idMap.has(part.node_id)
              ? { ...part, node_id: idMap.get(part.node_id) }
              : part,
          ),
        }
      }
      return binding
    }
    const pastedNodes = clipboard.nodes.map((node) => {
      const position = nodeCanvasPosition(node)
      return {
        ...copyCanvas(node),
        id: idMap.get(node.id),
        position: {
          x:
            CANVAS_COORDINATE_OFFSET +
            roundCoordinateUp(position.x + offset) / CANVAS_COORDINATE_SCALE,
          y:
            CANVAS_COORDINATE_OFFSET +
            roundCoordinateUp(position.y + offset) / CANVAS_COORDINATE_SCALE,
        },
        bindings: Object.fromEntries(
          Object.entries(node.bindings || {}).map(([key, binding]) => [
            key,
            remapBinding(binding),
          ]),
        ),
      }
    })
    const pastedEdges = clipboard.edges.map((edge) => ({
      ...edge,
      id: `local-${crypto.randomUUID()}`,
      source_node_id: idMap.get(edge.source_node_id),
      target_node_id: idMap.get(edge.target_node_id),
    }))
    const pastedIds = pastedNodes.map((node) => node.id)
    applyCanvasChange({
      ...currentCanvas,
      nodes: [...currentCanvas.nodes, ...pastedNodes],
      edges: [...currentCanvas.edges, ...pastedEdges],
    })
    setSelectedNodeIds(pastedIds)
    setSelectedNodeId(pastedIds.at(-1) || '')
    setSelectedEdgeId('')
    setPendingConnection(null)
    setLayerPanelCollapsed(pastedIds.length <= 1)
    setInspectorCollapsed(pastedIds.length > 1)
  }

  function cutSelectedNodes() {
    if (readOnly || saving || !copySelectedNodes()) return
    const selected = new Set(selectedNodeIds)
    applyCanvasChange({
      ...currentCanvas,
      nodes: currentCanvas.nodes.filter((node) => !selected.has(node.id)),
      edges: currentCanvas.edges.filter(
        (edge) =>
          !selected.has(edge.source_node_id) &&
          !selected.has(edge.target_node_id),
      ),
    })
    setSelectedNodeIds([])
    setSelectedNodeId('')
    setSelectedEdgeId('')
    setPendingConnection(null)
    setLayerPanelCollapsed(true)
    setInspectorCollapsed(true)
  }

  function duplicateSelectedNodes() {
    if (readOnly || saving || !copySelectedNodes()) return
    pasteNodes()
  }

  function deleteNode(node) {
    if (readOnly || saving) return false
    setNodeDeleteError('')
    if (!node?.id || !nodes.some((item) => item.id === node.id)) {
      setNodeDeleteError(
        'This node is no longer on the canvas. Close this dialog and try again.',
      )
      return false
    }
    if (!currentCanvas?.workflow) {
      setNodeDeleteError(
        'The workflow canvas is still loading. Try again in a moment.',
      )
      return false
    }
    if (currentCanvas.workflow.status !== 'draft') {
      setNodeDeleteError(
        'This workflow is published. Only draft workflows can be modified, so this node cannot be deleted here.',
      )
      return false
    }

    const nextCanvas = {
      ...currentCanvas,
      nodes: currentCanvas.nodes.filter((item) => item.id !== node.id),
      edges: currentCanvas.edges.filter(
        (edge) =>
          edge.source_node_id !== node.id && edge.target_node_id !== node.id,
      ),
    }
    applyCanvasChange(nextCanvas)
    const remainingSelection = selectedNodeIds.filter((id) => id !== node.id)
    setSelectedNodeIds(remainingSelection)
    setLayerPanelCollapsed(remainingSelection.length <= 1)
    setSelectedNodeId('')
    setSelectedEdgeId('')
    setPendingConnection(null)
    setContextMenu(null)
    setNodeToDelete(null)
    return true
  }

  function requestDeleteNode(node) {
    if (readOnly) return
    setNodeDeleteError('')
    setNodeToDelete(node)
    setContextMenu(null)
  }

  function requestDeleteEdge(edge) {
    if (readOnly || saving || !edge) return
    setEdgeDeleteError('')
    if (currentCanvas?.workflow?.status !== 'draft') {
      setError(
        'This workflow is published. Only draft workflows can be modified, so this connection cannot be removed here.',
      )
      return
    }
    setEdgeToDelete(edge)
  }

  function deleteEdge(edge) {
    if (readOnly || saving) return false
    if (currentCanvas?.workflow?.status !== 'draft') {
      setEdgeDeleteError(
        'This workflow is published. Only draft workflows can be modified.',
      )
      return false
    }
    if (!edges.some((item) => item.id === edge?.id)) {
      setEdgeDeleteError(
        'This connection is no longer on the canvas. Close this dialog and try again.',
      )
      return false
    }
    applyCanvasChange({
      ...currentCanvas,
      edges: (currentCanvas?.edges || []).filter((item) => item.id !== edge.id),
    })
    setSelectedEdgeId('')
    setEdgeToDelete(null)
    return true
  }

  async function connectNodes(
    targetNode,
    targetPort,
    connection = pendingConnection,
  ) {
    if (readOnly || !connection || saving) return
    if (connection.nodeId === targetNode.id) {
      setPendingConnection(null)
      return
    }
    if (createsCycle(connection.nodeId, targetNode.id, edges)) {
      setError(
        'This connection would create a loop. Workflow connections must stay acyclic.',
      )
      return
    }
    const edge = {
      id: `local-${crypto.randomUUID()}`,
      source_node_id: connection.nodeId,
      target_node_id: targetNode.id,
      source_port: connection.port,
      target_port: targetPort,
    }
    applyCanvasChange({
      ...currentCanvas,
      edges: [...(currentCanvas?.edges || []), edge],
    })
    setPendingConnection(null)
    selectSingleNode(targetNode.id)
    setLayerPanelCollapsed(true)
  }

  function selectEdge(edge, event) {
    event.preventDefault()
    event.stopPropagation()
    setSelectedNodeIds([])
    setSelectedEdgeId(edge.id)
    setSelectedNodeId('')
    setPendingConnection(null)
    setContextMenu(null)
    setInspectorCollapsed(false)
    setError('')
  }

  function disconnectSelectedEdge() {
    if (readOnly || saving || !selectedEdgeId) return
    requestDeleteEdge(selectedEdge)
  }

  async function saveChanges() {
    if (readOnly) return false
    if (!hasUnsavedChanges) return true
    if (saving || !workflowId) return false
    let serverCanvas = baselineCanvasRef.current
    const originalCanvas = serverCanvas
    let desiredCanvas = currentCanvas
    if (!serverCanvas?.workflow || !desiredCanvas?.workflow) {
      setError('The workflow canvas is still loading. Try again in a moment.')
      return false
    }

    setSaving(true)
    setError('')

    async function persist(path, method, body) {
      const updated = await api(path, {
        method,
        body: JSON.stringify({
          ...body,
          revision: serverCanvas.workflow.revision,
        }),
      })
      serverCanvas = updated
      baselineCanvasRef.current = updated
      return updated
    }

    const desiredNodeIds = new Set(desiredCanvas.nodes.map((node) => node.id))
    const desiredEdges = new Set(desiredCanvas.edges.map(edgeIdentity))
    const targetWorkflow = encodeURIComponent(workflowId)

    try {
      for (const edge of serverCanvas.edges) {
        if (!desiredEdges.has(edgeIdentity(edge))) {
          await persist(
            `/api/workflows/${targetWorkflow}/edges/${encodeURIComponent(edge.id)}`,
            'DELETE',
            {},
          )
        }
      }

      for (const node of serverCanvas.nodes) {
        if (!desiredNodeIds.has(node.id)) {
          await persist(
            `/api/workflows/${targetWorkflow}/nodes/${encodeURIComponent(node.id)}`,
            'DELETE',
            {},
          )
        }
      }

      const remappedNodeIds = new Map()
      for (const node of desiredCanvas.nodes) {
        if (!node.id.startsWith('local-')) continue
        const previousIds = new Set(serverCanvas.nodes.map((item) => item.id))
        const setting = { ...(node.setting || {}) }
        for (const field of Object.keys(node.bindings || {})) {
          delete setting[field]
        }
        await persist(`/api/workflows/${targetWorkflow}/nodes`, 'POST', {
          node_type: node.node_type,
          node_type_version: node.node_type_version,
          name: node.name,
          position: node.position,
          setting,
          bindings: {},
        })
        const created = serverCanvas.nodes.find(
          (item) => !previousIds.has(item.id),
        )
        if (!created)
          throw new Error(
            'The new node was saved, but its ID could not be read. Refresh the workflow before continuing.',
          )
        remappedNodeIds.set(node.id, created.id)
      }

      if (remappedNodeIds.size) {
        const replaceId = (id) => remappedNodeIds.get(id) || id
        const remapBinding = (binding) => {
          if (binding?.source === 'node_output') {
            return { ...binding, node_id: replaceId(binding.node_id) }
          }
          if (binding?.source === 'template') {
            return {
              ...binding,
              parts: (binding.parts || []).map((part) =>
                part?.source === 'node_output'
                  ? { ...part, node_id: replaceId(part.node_id) }
                  : part,
              ),
            }
          }
          return binding
        }
        desiredCanvas = {
          ...desiredCanvas,
          nodes: desiredCanvas.nodes.map((node) => ({
            ...node,
            id: replaceId(node.id),
            bindings: Object.fromEntries(
              Object.entries(node.bindings || {}).map(([key, binding]) => [
                key,
                remapBinding(binding),
              ]),
            ),
          })),
          edges: desiredCanvas.edges.map((edge) => ({
            ...edge,
            source_node_id: replaceId(edge.source_node_id),
            target_node_id: replaceId(edge.target_node_id),
          })),
        }
        setCurrentCanvas(desiredCanvas)
        currentCanvasRef.current = desiredCanvas
        setSelectedNodeId((id) => replaceId(id))
        setSelectedNodeIds((ids) => ids.map(replaceId))
      }

      const currentEdgeIdentities = new Set(
        serverCanvas.edges.map(edgeIdentity),
      )
      for (const edge of desiredCanvas.edges) {
        if (currentEdgeIdentities.has(edgeIdentity(edge))) continue
        await persist(`/api/workflows/${targetWorkflow}/edges`, 'POST', {
          source_node_id: edge.source_node_id,
          target_node_id: edge.target_node_id,
          source_port: edge.source_port,
          target_port: edge.target_port,
        })
        currentEdgeIdentities.add(edgeIdentity(edge))
      }

      const createdNodeIds = new Set(remappedNodeIds.values())
      for (const node of desiredCanvas.nodes) {
        const original = originalCanvas.nodes.find(
          (item) => item.id === node.id,
        )
        if (
          !createdNodeIds.has(node.id) &&
          (!original || sameNodeContent(original, node))
        )
          continue
        const setting = { ...(node.setting || {}) }
        for (const field of Object.keys(node.bindings || {})) {
          delete setting[field]
        }
        await persist(
          `/api/workflows/${targetWorkflow}/nodes/${encodeURIComponent(node.id)}`,
          'PUT',
          {
            node_type: node.node_type,
            node_type_version: node.node_type_version,
            name: node.name,
            position: node.position,
            setting,
            bindings: node.bindings || {},
          },
        )
      }

      setCurrentCanvas(serverCanvas)
      currentCanvasRef.current = serverCanvas
      baselineCanvasRef.current = serverCanvas
      onCanvasChange(serverCanvas)
      setHasUnsavedChanges(false)
      clearCanvasHistory()
      onSaved?.(serverCanvas)
      return true
    } catch (err) {
      setCurrentCanvas(desiredCanvas)
      currentCanvasRef.current = desiredCanvas
      setHasUnsavedChanges(true)
      setError(workflowErrorMessage(err, desiredCanvas, definitions))
      return false
    } finally {
      setSaving(false)
    }
  }

  function discardChanges() {
    const baseline = baselineCanvasRef.current
    currentCanvasRef.current = baseline
    setCurrentCanvas(baseline)
    setHasUnsavedChanges(false)
    clearCanvasHistory()
    setSelectedNodeId('')
    setSelectedNodeIds([])
    setLayerPanelCollapsed(true)
    setSelectedEdgeId('')
    setPendingConnection(null)
    setError('')
    return true
  }

  useImperativeHandle(ref, () => ({ saveChanges, discardChanges }), [
    saveChanges,
  ])

  function handlePaletteDragStart(event, definition) {
    if (readOnly) {
      event.preventDefault()
      return
    }
    event.dataTransfer.effectAllowed = 'copy'
    event.dataTransfer.setData(
      NODE_TYPE_DRAG,
      JSON.stringify({
        node_type: definition.node_type,
        version: definition.version,
      }),
    )
  }

  function handleNodeDragStart(event, node) {
    if (readOnly) {
      event.preventDefault()
      return
    }
    event.dataTransfer.effectAllowed = 'move'
    const bounds = event.currentTarget.getBoundingClientRect()
    const grabOffset = {
      x: (event.clientX - bounds.left) / zoom,
      y: (event.clientY - bounds.top) / zoom,
    }
    const movingNodeIds = selectedNodeIds.includes(node.id)
      ? selectedNodeIds
      : [node.id]
    if (!selectedNodeIds.includes(node.id)) {
      setSelectedNodeIds([node.id])
      setSelectedNodeId(node.id)
    }
    event.dataTransfer.setData(
      EXISTING_NODE_DRAG,
      JSON.stringify({ nodeId: node.id, nodeIds: movingNodeIds, grabOffset }),
    )
    event.dataTransfer.setData('text/plain', node.id)
  }

  function handleCanvasDrop(event) {
    event.preventDefault()
    if (readOnly) return
    const edgeData = event.dataTransfer.getData(EDGE_SOURCE_DRAG)
    if (edgeData) {
      const targetElement = event.target.closest('.workflow-canvas-node')
      const targetNode = nodes.find(
        (node) => node.id === targetElement?.dataset.nodeId,
      )
      if (!targetNode) return
      try {
        const source = JSON.parse(edgeData)
        connectNodes(
          targetNode,
          definitionsByIdentity.get(
            `${targetNode.node_type}:${targetNode.node_type_version}`,
          )?.inputs?.[0]?.id || 'in',
          source,
        )
      } catch {
        setError('Could not read the selected connection point.')
      }
      return
    }
    const pointerPosition = positionFromPointer(
      event,
      canvasRef.current,
      zoom,
      pan,
    )
    const movingNodeData = event.dataTransfer.getData(EXISTING_NODE_DRAG)
    if (movingNodeData) {
      try {
        const { nodeId, nodeIds, grabOffset } = JSON.parse(movingNodeData)
        moveNodes(nodeIds || [nodeId], nodeId, {
          x: pointerPosition.x - (grabOffset?.x || 0),
          y: pointerPosition.y - (grabOffset?.y || 0),
        })
      } catch {
        moveNodes([movingNodeData], movingNodeData, pointerPosition)
      }
      return
    }
    const typeData = event.dataTransfer.getData(NODE_TYPE_DRAG)
    if (!typeData) return
    try {
      const identity = JSON.parse(typeData)
      const definition = definitionsByIdentity.get(
        `${identity.node_type}:${identity.version}`,
      )
      addNode(definition, {
        x: pointerPosition.x - 95,
        y: pointerPosition.y - 66,
      })
    } catch {
      setError('Could not read the selected node type.')
    }
  }

  function defaultNodePosition() {
    const bounds = canvasRef.current?.getBoundingClientRect()
    if (!bounds) return { x: 120, y: 120 }
    return {
      x: Math.round(
        (bounds.width / 2 - pan.x) / zoom - 95 + (nodes.length % 4) * 38,
      ),
      y: Math.round(
        (bounds.height / 2 - pan.y) / zoom -
          66 +
          (Math.floor(nodes.length / 4) % 4) * 38,
      ),
    }
  }

  function handleCanvasClick(event) {
    if (contextMenu) setContextMenu(null)
    if (movedCanvasRef.current) {
      movedCanvasRef.current = false
      return
    }
    if (
      event.target.closest(
        '.workflow-canvas-node, .workflow-float-panel, .workflow-editor-error, .workflow-connect-hint, .workflow-zoom-controls, .workflow-shortcut-help-button',
      )
    ) {
      return
    }
    setSelectedNodeId('')
    setSelectedNodeIds([])
    setLayerPanelCollapsed(true)
    setSelectedEdgeId('')
    setPendingConnection(null)
  }

  function handleNodeContextMenu(event, node) {
    event.preventDefault()
    event.stopPropagation()
    if (readOnly) return
    selectSingleNode(node.id)
    setLayerPanelCollapsed(true)
    const bounds = canvasRef.current.getBoundingClientRect()
    setContextMenu({
      node,
      x: clamp(event.clientX - bounds.left, 8, bounds.width - 150),
      y: clamp(event.clientY - bounds.top, 8, bounds.height - 54),
    })
  }

  function handleEdgePointDragStart(event, node, port) {
    event.stopPropagation()
    if (readOnly) {
      event.preventDefault()
      return
    }
    event.dataTransfer.effectAllowed = 'link'
    event.dataTransfer.setData(
      EDGE_SOURCE_DRAG,
      JSON.stringify({ nodeId: node.id, port: port.id }),
    )
  }

  function setCanvasZoom(nextZoom) {
    const boundedZoom = clamp(nextZoom, 0.5, 2)
    const bounds = canvasRef.current?.getBoundingClientRect()
    if (bounds) {
      const centerX = bounds.width / 2
      const centerY = bounds.height / 2
      setPan((current) => ({
        x: centerX - ((centerX - current.x) * boundedZoom) / zoom,
        y: centerY - ((centerY - current.y) * boundedZoom) / zoom,
      }))
    }
    setZoom(boundedZoom)
  }

  function handleCanvasPointerDown(event) {
    if (event.button !== 0) return
    const nodeTarget = event.target.closest('.workflow-canvas-node')
    if (
      event.target.closest(
        '.workflow-canvas-node, .workflow-edge-hit-target, .workflow-node-context-menu, .workflow-float-panel, .workflow-zoom-controls, .workflow-shortcut-help-button, .workflow-canvas-empty-state, .workflow-editor-error',
      ) &&
      !(event.shiftKey && nodeTarget)
    )
      return
    if (event.shiftKey) {
      event.preventDefault()
      const bounds = event.currentTarget.getBoundingClientRect()
      selectionBoxRef.current = {
        startX: event.clientX,
        startY: event.clientY,
        currentX: event.clientX,
        currentY: event.clientY,
      }
      setSelectionBox({
        left: event.clientX - bounds.left,
        top: event.clientY - bounds.top,
        width: 0,
        height: 0,
      })
      event.currentTarget.setPointerCapture(event.pointerId)
      return
    }
    panStartRef.current = {
      x: event.clientX,
      y: event.clientY,
      panX: pan.x,
      panY: pan.y,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function handleCanvasPointerMove(event) {
    if (selectionBoxRef.current) {
      const bounds = canvasRef.current.getBoundingClientRect()
      const box = selectionBoxRef.current
      box.currentX = event.clientX
      box.currentY = event.clientY
      const dx = event.clientX - box.startX
      const dy = event.clientY - box.startY
      if (Math.abs(dx) + Math.abs(dy) > 3) movedCanvasRef.current = true
      setSelectionBox({
        left: Math.min(box.startX, event.clientX) - bounds.left,
        top: Math.min(box.startY, event.clientY) - bounds.top,
        width: Math.abs(dx),
        height: Math.abs(dy),
      })
      return
    }
    if (!panStartRef.current) return
    const dx = event.clientX - panStartRef.current.x
    const dy = event.clientY - panStartRef.current.y
    if (Math.abs(dx) + Math.abs(dy) > 3) movedCanvasRef.current = true
    setPan({
      x: panStartRef.current.panX + dx,
      y: panStartRef.current.panY + dy,
    })
  }

  function handleCanvasPointerUp(event) {
    const box = selectionBoxRef.current
    if (box) {
      selectionBoxRef.current = null
      setSelectionBox(null)
      if (
        event &&
        (Math.abs(event.clientX - box.startX) > 3 ||
          Math.abs(event.clientY - box.startY) > 3)
      ) {
        const left = Math.min(box.startX, event.clientX)
        const right = Math.max(box.startX, event.clientX)
        const top = Math.min(box.startY, event.clientY)
        const bottom = Math.max(box.startY, event.clientY)
        const selected = Array.from(
          canvasRef.current.querySelectorAll('.workflow-canvas-node'),
        )
          .filter((element) => {
            const bounds = element.getBoundingClientRect()
            return (
              bounds.left < right &&
              bounds.right > left &&
              bounds.top < bottom &&
              bounds.bottom > top
            )
          })
          .map((element) => element.dataset.nodeId)
        setSelectedNodeIds(selected)
        setSelectedNodeId('')
        setLayerPanelCollapsed(selected.length <= 1)
        setSelectedEdgeId('')
        setPendingConnection(null)
        if (selected.length) setInspectorCollapsed(true)
        movedCanvasRef.current = true
      }
      return
    }
    panStartRef.current = null
  }

  const handleCanvasWheel = useCallback(
    (event) => {
      if (event.target.closest('.workflow-float-panel, .workflow-editor-error'))
        return
      event.preventDefault()
      const bounds = canvasRef.current?.getBoundingClientRect()
      if (!bounds) return

      const nextZoom = clamp(zoom * (event.deltaY < 0 ? 1.1 : 1 / 1.1), 0.5, 2)
      const cursorX = event.clientX - bounds.left
      const cursorY = event.clientY - bounds.top
      const worldX = (cursorX - pan.x) / zoom
      const worldY = (cursorY - pan.y) / zoom

      setPan({
        x: cursorX - worldX * nextZoom,
        y: cursorY - worldY * nextZoom,
      })
      setZoom(nextZoom)
    },
    [pan, zoom],
  )

  useEffect(() => {
    const stage = canvasRef.current
    if (!stage) return undefined

    stage.addEventListener('wheel', handleCanvasWheel, { passive: false })
    return () => stage.removeEventListener('wheel', handleCanvasWheel)
  }, [handleCanvasWheel])

  function cancelConnection(event) {
    event?.stopPropagation()
    setPendingConnection(null)
  }

  function handleOutputClick(node, port) {
    if (readOnly) return
    if (
      pendingConnection?.nodeId === node.id &&
      pendingConnection?.port === port.id
    ) {
      setPendingConnection(null)
      return
    }
    selectSingleNode(node.id)
    setLayerPanelCollapsed(true)
    setPendingConnection({ nodeId: node.id, port: port.id })
    setError('')
  }

  function handleInputClick(node, port) {
    if (readOnly) return
    if (pendingConnection) {
      connectNodes(node, port.id)
      return
    }
    selectSingleNode(node.id)
    setLayerPanelCollapsed(true)
  }

  const edgesForRouting = [...edges].sort((left, right) => {
    const sourceOrder = left.source_node_id.localeCompare(right.source_node_id)
    if (sourceOrder) return sourceOrder
    const source = nodes.find((node) => node.id === left.source_node_id)
    const definition = source
      ? definitionsByIdentity.get(
          `${source.node_type}:${source.node_type_version}`,
        )
      : null
    const leftPort =
      definition?.outputs?.findIndex((port) => port.id === left.source_port) ??
      -1
    const rightPort =
      definition?.outputs?.findIndex((port) => port.id === right.source_port) ??
      -1
    if (leftPort !== rightPort) return leftPort - rightPort
    const leftTarget = nodes.find((node) => node.id === left.target_node_id)
    const rightTarget = nodes.find((node) => node.id === right.target_node_id)
    const leftY = leftTarget ? nodeCanvasPosition(leftTarget).y : 0
    const rightY = rightTarget ? nodeCanvasPosition(rightTarget).y : 0
    return (
      leftY - rightY || left.target_node_id.localeCompare(right.target_node_id)
    )
  })
  const routedEdgePaths = []

  return (
    <div className="workflow-builder">
      <div
        className={`workflow-canvas-stage ${layerPanelCollapsed ? '' : 'has-open-node-layers'}`}
        ref={canvasRef}
        tabIndex={0}
        onDragOver={(event) => !readOnly && event.preventDefault()}
        onDrop={handleCanvasDrop}
        onClick={handleCanvasClick}
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handleCanvasPointerMove}
        onPointerUp={handleCanvasPointerUp}
        onPointerCancel={handleCanvasPointerUp}
        onDoubleClick={cancelConnection}
      >
        <div
          className="workflow-canvas-grid"
          style={{
            backgroundPosition: `${pan.x}px ${pan.y}px`,
            backgroundSize: `${20 * zoom}px ${20 * zoom}px`,
          }}
        />
        {selectionBox && (
          <div
            className="workflow-selection-box"
            style={selectionBox}
            aria-hidden="true"
          />
        )}
        <div
          className="workflow-canvas-world"
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          }}
        >
          {nodes.map((node) => {
            const definition = definitionsByIdentity.get(
              `${node.node_type}:${node.node_type_version}`,
            )
            const settingIssues = nodeSettingIssuesById.get(node.id) || []
            const position = nodeCanvasPosition(node)
            const outputSide = nodeOutputSide(node, nodes, edges)
            const inputSide = nodeInputSide(node, nodes, edges)
            const sharedPortClass =
              inputSide === outputSide ? `has-shared-ports-${inputSide}` : ''
            return (
              <article
                className={`workflow-canvas-node category-${definition?.category || 'other'} has-output-${outputSide} has-input-${inputSide} ${sharedPortClass} ${selectedNodeIds.includes(node.id) ? 'is-selected' : ''}`}
                key={node.id}
                style={{
                  left: `${position.x}px`,
                  top: `${position.y}px`,
                }}
                draggable={!readOnly && !saving}
                onDragStart={(event) => handleNodeDragStart(event, node)}
                onContextMenu={(event) => handleNodeContextMenu(event, node)}
                onDoubleClick={cancelConnection}
                data-node-id={node.id}
                onClick={(event) => {
                  event.stopPropagation()
                  if (movedCanvasRef.current) {
                    movedCanvasRef.current = false
                    return
                  }
                  if (event.ctrlKey || event.metaKey)
                    toggleNodeSelection(node.id)
                  else {
                    selectSingleNode(node.id)
                    setLayerPanelCollapsed(true)
                  }
                }}
              >
                <button
                  className={`workflow-node-input-port has-input-${inputSide}`}
                  type="button"
                  aria-label={`Connect to ${node.name}`}
                  title={
                    pendingConnection
                      ? 'Click to connect from the selected output'
                      : 'Select node input'
                  }
                  onClick={(event) => {
                    event.stopPropagation()
                    handleInputClick(
                      node,
                      definition?.inputs?.[0] || { id: 'in' },
                    )
                  }}
                  disabled={readOnly}
                >
                  <i />
                </button>
                <span className="workflow-node-card-icon">
                  <NodeIcon
                    icon={definition?.presentation?.icon}
                    category={definition?.category}
                    size={23}
                  />
                </span>
                {!!settingIssues.length && (
                  <span
                    className="workflow-node-setup-warning"
                    title={`${settingIssues.length} required setting${settingIssues.length === 1 ? '' : 's'} need attention`}
                    aria-label={`${settingIssues.length} required settings need attention`}
                  >
                    ! {settingIssues.length}
                  </span>
                )}
                <strong>
                  {node.name || definition?.name || node.node_type}
                </strong>
                <small>{definition?.description || node.node_type}</small>
                <div className="workflow-node-outputs">
                  {(definition?.outputs || []).map((port) => (
                    <button
                      type="button"
                      key={port.id}
                      data-output-port={port.id}
                      draggable={!readOnly && !saving}
                      disabled={readOnly}
                      onDragStart={(event) =>
                        handleEdgePointDragStart(event, node, port)
                      }
                      className={
                        pendingConnection?.nodeId === node.id &&
                        pendingConnection?.port === port.id
                          ? 'is-connecting'
                          : ''
                      }
                      title={
                        pendingConnection?.nodeId === node.id &&
                        pendingConnection?.port === port.id
                          ? 'Click again or double-click to cancel connection'
                          : `Connect ${port.label}`
                      }
                      onClick={(event) => {
                        event.stopPropagation()
                        handleOutputClick(node, port)
                      }}
                    >
                      <span>{port.label}</span>
                      <i />
                    </button>
                  ))}
                </div>
              </article>
            )
          })}
        </div>
        <svg
          className="workflow-edge-layer"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          role="group"
          aria-label="Workflow connections"
        >
          {edgesForRouting.map((edge) => {
            const source = nodes.find((node) => node.id === edge.source_node_id)
            const target = nodes.find((node) => node.id === edge.target_node_id)
            const bounds = canvasStageBounds(canvasRef.current)
            if (!source || !target || !bounds?.width || !bounds?.height)
              return null
            const sourcePosition = nodeCanvasPosition(source)
            const targetPosition = nodeCanvasPosition(target)
            const cardWidth = window.innerWidth <= 520 ? 160 : 190
            const sourceDefinition = definitionsByIdentity.get(
              `${source.node_type}:${source.node_type_version}`,
            )
            const sourcePorts = sourceDefinition?.outputs || []
            const sourcePortIndex = Math.max(
              0,
              sourcePorts.findIndex((port) => port.id === edge.source_port),
            )
            const sourcePortCount = Math.max(sourcePorts.length, 1)
            const sourceSide = nodeOutputSide(source, nodes, edges)
            const sourceX =
              sourceSide === 'right'
                ? sourcePosition.x + cardWidth + 10.5
                : sourceSide === 'left'
                  ? sourcePosition.x - 10.5
                  : sourcePosition.x +
                    (cardWidth * (sourcePortIndex + 0.5)) / sourcePortCount
            const sourceY =
              sourceSide === 'top'
                ? sourcePosition.y - 20
                : sourceSide === 'bottom'
                  ? sourcePosition.y + 132
                  : sourcePosition.y +
                    66 +
                    (sourcePortIndex - (sourcePortCount - 1) / 2) * 23
            const fallbackSourcePoint = {
              x: ((sourceX * zoom + pan.x) / bounds.width) * 100,
              y: ((sourceY * zoom + pan.y) / bounds.height) * 100,
            }
            const sourcePoint =
              outputAnchors[`${source.id}:${edge.source_port}`] ||
              fallbackSourcePoint
            const targetSide = nodeInputSide(target, nodes, edges)
            const targetX =
              targetSide === 'right'
                ? targetPosition.x + cardWidth + 15
                : targetSide === 'left'
                  ? targetPosition.x - 15
                  : targetPosition.x + cardWidth / 2
            const targetY =
              targetSide === 'top'
                ? targetPosition.y - 15
                : targetSide === 'bottom'
                  ? targetPosition.y + 147
                  : targetPosition.y + 58
            const fallbackTargetPoint = {
              x: ((targetX * zoom + pan.x) / bounds.width) * 100,
              y: ((targetY * zoom + pan.y) / bounds.height) * 100,
            }
            const targetAnchor = inputAnchors[target.id] || fallbackTargetPoint
            const targetOutward = {
              left: { x: -1, y: 0 },
              right: { x: 1, y: 0 },
              top: { x: 0, y: -1 },
              bottom: { x: 0, y: 1 },
            }[targetSide]
            const arrowTipOffset = 6.3
            const arrowLength = 8
            const targetPoint = {
              x:
                targetAnchor.x +
                (targetOutward.x * (arrowTipOffset + arrowLength) * 100) /
                  bounds.width,
              y:
                targetAnchor.y +
                (targetOutward.y * (arrowTipOffset + arrowLength) * 100) /
                  bounds.height,
            }
            const obstacles = nodes
              .filter((node) => node.id !== source.id && node.id !== target.id)
              .map((node) => {
                const position = nodeCanvasPosition(node)
                return {
                  left:
                    (((position.x - 12) * zoom + pan.x) / bounds.width) * 100,
                  right:
                    (((position.x + cardWidth + 12) * zoom + pan.x) /
                      bounds.width) *
                    100,
                  top:
                    (((position.y - 12) * zoom + pan.y) / bounds.height) * 100,
                  bottom:
                    (((position.y + 144) * zoom + pan.y) / bounds.height) * 100,
                }
              })
            const routedPath = edgePathBetween(
              sourcePoint,
              targetPoint,
              obstacles,
              sourceSide,
              targetSide,
              routedEdgePaths,
              bounds.width,
              bounds.height,
            )
            const arrowPath = arrowHeadPath(
              targetPoint,
              routedPath.direction,
              bounds.width,
              bounds.height,
            )
            const sourceName =
              source.name || sourceDefinition?.name || source.node_type
            const targetName = target.name || target.node_type
            const sourcePort = sourcePorts.find(
              (port) => port.id === edge.source_port,
            )
            const targetDefinition = definitionsByIdentity.get(
              `${target.node_type}:${target.node_type_version}`,
            )
            const targetPort = targetDefinition?.inputs?.find(
              (port) => port.id === edge.target_port,
            )
            const edgeLabel = `Connect ${sourceName}, ${sourcePort?.label || edge.source_port} to ${targetName}, ${targetPort?.label || edge.target_port}`
            const isSelected = selectedEdgeId === edge.id
            return (
              <g key={edge.id}>
                <path
                  className="workflow-edge-hit-target"
                  d={routedPath.d}
                  role="button"
                  tabIndex={0}
                  aria-label={edgeLabel}
                  onClick={(event) => selectEdge(edge, event)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      selectEdge(edge, event)
                    }
                  }}
                />
                <path
                  className={`workflow-edge-path ${isSelected ? 'is-selected' : ''}`}
                  d={routedPath.d}
                />
                <path
                  className={`workflow-edge-arrow ${isSelected ? 'is-selected' : ''}`}
                  d={arrowPath}
                />
              </g>
            )
          })}
        </svg>
        {canvasLoading && (
          <div className="workflow-canvas-empty-state" role="status">
            <strong>Loading workflow…</strong>
            <p>Fetching the saved canvas.</p>
          </div>
        )}
        {!canvasLoading && canvasLoadError && (
          <div className="workflow-canvas-empty-state is-error" role="alert">
            <strong>Could not load this workflow</strong>
            <p>{canvasLoadError}</p>
            <button
              className="button button-outline"
              type="button"
              onClick={onRetryCanvasLoad}
            >
              Try again
            </button>
          </div>
        )}
        {!canvasLoading &&
          !canvasLoadError &&
          currentCanvas &&
          !nodes.length && (
            <div
              className="workflow-canvas-empty-state"
              onClick={(event) => event.stopPropagation()}
            >
              <span className="canvas-empty-icon">
                <Icon name="spark" size={26} />
              </span>
              <strong>
                {readOnly ? 'Workflow preview' : 'Start building your workflow'}
              </strong>
              <p>
                {readOnly
                  ? 'You have view-only access to this workflow.'
                  : 'Click a node in the library or drag one onto the canvas.'}
              </p>
            </div>
          )}
        {saving && <span className="workflow-saving-indicator">Saving…</span>}
        {error && (
          <div className="workflow-editor-error" role="alert">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => setError('')}
              aria-label="Dismiss error"
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
        {pendingConnection && (
          <div className="workflow-connect-hint">
            Select an input port on another node to connect it.
            <button
              type="button"
              onClick={() => setPendingConnection(null)}
              aria-label="Cancel connection"
            >
              Cancel
            </button>
          </div>
        )}
        <div
          className="workflow-zoom-controls"
          aria-label="Canvas history and zoom controls"
        >
          <button
            type="button"
            className="workflow-history-button"
            aria-label="Undo canvas change"
            title="Undo (Ctrl+Z)"
            disabled={!canUndo || readOnly || saving}
            onClick={() => restoreCanvasHistory('undo')}
          >
            ↶
          </button>
          <button
            type="button"
            className="workflow-history-button"
            aria-label="Redo canvas change"
            title="Redo (Ctrl+Y)"
            disabled={!canRedo || readOnly || saving}
            onClick={() => restoreCanvasHistory('redo')}
          >
            ↷
          </button>
          <button
            type="button"
            aria-label="Zoom out"
            title="Zoom out"
            onClick={() => setCanvasZoom(zoom - 0.1)}
          >
            −
          </button>
          <button
            type="button"
            className="workflow-zoom-level"
            title="Center workflow nodes and reset zoom"
            onClick={() => centerCanvasOnNodes(nodes)}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            aria-label="Zoom in"
            title="Zoom in"
            onClick={() => setCanvasZoom(zoom + 0.1)}
          >
            +
          </button>
        </div>
        <button
          className="workflow-shortcut-help-button"
          type="button"
          aria-label="Shortcut help"
          onClick={() => setShortcutHelpOpen(true)}
        >
          <Icon name="help" size={18} />
          <span>Shortcut Help</span>
        </button>
        {readOnly && (
          <div className="workflow-read-only-notice" role="status">
            You have view-only access to this workflow.
          </div>
        )}
        {contextMenu && (
          <div
            className="workflow-node-context-menu"
            style={{ left: contextMenu.x, top: contextMenu.y }}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
          >
            <button
              className="menu-item menu-item-danger"
              type="button"
              onClick={() => {
                requestDeleteNode(contextMenu.node)
                selectSingleNode(contextMenu.node.id)
              }}
            >
              <Icon name="trash" size={15} /> Delete node
            </button>
          </div>
        )}
        <WorkflowNodeLibrary
          definitions={definitions}
          workspaceId={workspaceId}
          canManageNodeTypes={canManageNodeTypes && !readOnly}
          onDefinitionCreated={(created) =>
            setDefinitions((items) => [
              ...items.filter(
                (item) =>
                  item.node_type !== created.node_type ||
                  item.version !== created.version,
              ),
              created,
            ])
          }
          onDefinitionRemoved={(nodeType, version) =>
            setDefinitions((items) =>
              items.filter(
                (item) =>
                  item.node_type !== nodeType || item.version !== version,
              ),
            )
          }
          readOnly={readOnly}
          collapsed={libraryCollapsed}
          onToggle={() => setLibraryCollapsed((value) => !value)}
          onAdd={(definition) => addNode(definition, defaultNodePosition())}
          onDragStart={handlePaletteDragStart}
        />
        <aside
          className={`workflow-float-panel workflow-node-layer-panel ${layerPanelCollapsed ? 'is-collapsed' : ''}`}
          aria-label="Workflow node layers"
        >
          <div className="workflow-panel-heading">
            {!layerPanelCollapsed && (
              <>
                <div>
                  <strong>Layers</strong>
                  <small>{nodes.length} nodes in workflow</small>
                </div>
                <button
                  className="workflow-panel-toggle"
                  type="button"
                  aria-label="Collapse layers panel"
                  title="Collapse layers panel"
                  onClick={() => setLayerPanelCollapsed(true)}
                >
                  <Icon name="chevron" size={15} />
                </button>
              </>
            )}
            {layerPanelCollapsed && (
              <button
                className="workflow-panel-toggle collapsed-toggle"
                type="button"
                aria-label="Expand layers panel"
                title="Expand layers panel"
                onClick={() => setLayerPanelCollapsed(false)}
              >
                <Icon name="layers" size={17} />
              </button>
            )}
          </div>
          {!layerPanelCollapsed && (
            <div className="workflow-node-layer-list">
              {nodes.map((node, index) => {
                const definition = definitionsByIdentity.get(
                  `${node.node_type}:${node.node_type_version}`,
                )
                const settingIssues = nodeSettingIssuesById.get(node.id) || []
                const category = definition?.category || 'other'
                const isSelected = selectedNodeIds.includes(node.id)
                return (
                  <button
                    className={`workflow-node-layer-item ${isSelected ? 'is-selected' : ''}`}
                    type="button"
                    key={node.id}
                    aria-pressed={isSelected}
                    onClick={() => {
                      selectSingleNode(node.id)
                      setPendingConnection(null)
                      centerCanvasOnNode(node)
                    }}
                    title={`Open settings for ${node.name || definition?.name || node.node_type}`}
                  >
                    <span
                      className={`workflow-node-glyph category-${category}`}
                    >
                      <NodeIcon
                        icon={definition?.presentation?.icon}
                        category={category}
                        size={15}
                      />
                    </span>
                    <span className="workflow-node-layer-copy">
                      <strong>
                        {node.name || definition?.name || node.node_type}
                      </strong>
                      <small>
                        {index + 1}. {node.node_type}
                      </small>
                    </span>
                    {!!settingIssues.length && (
                      <span
                        className="workflow-node-layer-warning"
                        title={`${settingIssues.length} required settings need attention`}
                        aria-label={`${settingIssues.length} required settings need attention`}
                      >
                        ! {settingIssues.length}
                      </span>
                    )}
                  </button>
                )
              })}
              {!nodes.length && (
                <p className="workflow-node-layer-empty">
                  Nodes added to the canvas will appear here.
                </p>
              )}
            </div>
          )}
        </aside>
        {selectedNode && !inspectorCollapsed && (
          <WorkflowNodeInspector
            workspaceId={workspaceId}
            node={inspectorNode}
            definition={selectedDefinition}
            nodes={currentCanvas.nodes}
            edges={currentCanvas.edges}
            nodeDefinitions={definitions}
            saving={saving}
            readOnly={readOnly}
            onToggle={() => setInspectorCollapsed(true)}
            onClose={() => selectSingleNode('')}
            onSave={updateNode}
            onDelete={requestDeleteNode}
          />
        )}
        {selectedEdge && (
          <aside
            className="workflow-float-panel workflow-edge-inspector"
            aria-label="Connection properties"
          >
            <div className="workflow-inspector-heading">
              <div>
                <strong>Connection</strong>
                <small>Edge properties</small>
              </div>
              <button
                className="workflow-panel-close"
                type="button"
                aria-label="Close connection properties"
                onClick={() => setSelectedEdgeId('')}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
            <div className="workflow-edge-properties">
              <span className="workflow-edge-property-label">Direction</span>
              <div className="workflow-edge-direction">
                <div className="workflow-edge-endpoint">
                  <small>From</small>
                  <strong>
                    {selectedEdgeSource?.name ||
                      selectedEdgeSourceDefinition?.name ||
                      selectedEdgeSource?.node_type ||
                      'Source node'}
                  </strong>
                  <span>
                    {selectedEdgeSourcePort?.label || selectedEdge.source_port}
                  </span>
                </div>
                <span
                  className="workflow-edge-direction-arrow"
                  aria-hidden="true"
                >
                  →
                </span>
                <div className="workflow-edge-endpoint">
                  <small>To</small>
                  <strong>
                    {selectedEdgeTarget?.name ||
                      selectedEdgeTargetDefinition?.name ||
                      selectedEdgeTarget?.node_type ||
                      'Target node'}
                  </strong>
                  <span>
                    {selectedEdgeTargetPort?.label || selectedEdge.target_port}
                  </span>
                </div>
              </div>
              <p>
                {readOnly
                  ? 'This connection is view-only.'
                  : 'Disconnect removes this connection when you save the workflow.'}
              </p>
            </div>
            {!readOnly && currentCanvas?.workflow?.status === 'draft' && (
              <div className="workflow-edge-inspector-actions">
                <button
                  className="button button-danger"
                  type="button"
                  disabled={saving}
                  onClick={disconnectSelectedEdge}
                >
                  Disconnect
                </button>
              </div>
            )}
          </aside>
        )}
        {selectedNode && inspectorCollapsed && (
          <button
            className={`workflow-inspector-reopen ${layerPanelCollapsed ? '' : 'beside-node-layers'}`}
            type="button"
            onClick={() => setInspectorCollapsed(false)}
          >
            <Icon name="settings" size={15} /> Open node settings
          </button>
        )}
        {nodeToDelete && !readOnly && (
          <WorkflowNodeDeleteDialog
            node={nodeToDelete}
            busy={saving}
            error={nodeDeleteError}
            onClose={() => setNodeToDelete(null)}
            onConfirm={deleteNode}
          />
        )}
        {edgeToDelete && !readOnly && (
          <WorkflowEdgeDeleteDialog
            edge={edgeToDelete}
            sourceNode={nodes.find(
              (node) => node.id === edgeToDelete.source_node_id,
            )}
            targetNode={nodes.find(
              (node) => node.id === edgeToDelete.target_node_id,
            )}
            busy={saving}
            error={edgeDeleteError}
            onClose={() => setEdgeToDelete(null)}
            onConfirm={deleteEdge}
          />
        )}
      </div>
      <div className="workflow-canvas-help">
        {readOnly
          ? 'You can view this workflow, but your role does not allow changes.'
          : 'Drag nodes to reposition them. Click an output, then another node’s input, to connect steps.'}
      </div>
      {shortcutHelpOpen && (
        <DialogShell
          title="Shortcut Help"
          description="Keyboard shortcuts for the workflow canvas."
          onClose={() => setShortcutHelpOpen(false)}
          backdropClassName="workflow-shortcut-help-backdrop"
          dialogClassName="workflow-shortcut-help-dialog"
        >
          <div className="workflow-shortcut-help-list">
            <h3>Selection</h3>
            <div className="workflow-shortcut-help-row">
              <span>Select a node</span>
              <kbd>Left click</kbd>
            </div>
            <div className="workflow-shortcut-help-row">
              <span>Add or remove node from selection</span>
              <kbd>Ctrl + Left click</kbd>
            </div>
            <div className="workflow-shortcut-help-row">
              <span>Box select nodes</span>
              <kbd>Shift + Drag</kbd>
            </div>
            <div className="workflow-shortcut-help-row">
              <span>Select all nodes</span>
              <kbd>Ctrl + A</kbd>
            </div>
            <div className="workflow-shortcut-help-row">
              <span>Deselect all</span>
              <kbd>Click empty canvas / Esc</kbd>
            </div>
            <div className="workflow-shortcut-help-row">
              <span>Move selected nodes</span>
              <kbd>Drag a selected node</kbd>
            </div>
            <h3>Editing</h3>
            <div className="workflow-shortcut-help-row">
              <span>Undo / Redo</span>
              <kbd>Ctrl + Z / Ctrl + Y</kbd>
            </div>
            <div className="workflow-shortcut-help-row">
              <span>Copy / Cut / Paste</span>
              <kbd>Ctrl + C / X / V</kbd>
            </div>
            <div className="workflow-shortcut-help-row">
              <span>Duplicate selected nodes</span>
              <kbd>Ctrl + D</kbd>
            </div>
            <div className="workflow-shortcut-help-row">
              <span>Save workflow</span>
              <kbd>Ctrl + S</kbd>
            </div>
            <p>
              On Mac, use ⌘ in place of Ctrl. Copy and paste work within this
              workflow.
            </p>
          </div>
        </DialogShell>
      )}
    </div>
  )
})

export default WorkflowBuilder
