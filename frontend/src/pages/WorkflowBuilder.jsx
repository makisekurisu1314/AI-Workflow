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
import { workflowErrorMessage } from '../components/WorkflowConfigurationError'
import { Icon } from '../components/Icon'
import { WorkflowNodeInspector } from '../components/WorkflowNodeInspector'
import { WorkflowNodeLibrary } from '../components/WorkflowNodeLibrary'
import { WorkflowNodeDeleteDialog } from '../components/WorkspaceActionDialogs'

const NODE_TYPE_DRAG = 'application/x-flowpilot-node-type'
const EXISTING_NODE_DRAG = 'application/x-flowpilot-existing-node'
const EDGE_SOURCE_DRAG = 'application/x-flowpilot-edge-source'
const CANVAS_COORDINATE_OFFSET = 500000
const CANVAS_COORDINATE_SCALE = 1000
const MAX_CANVAS_COORDINATE = 1000000000

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value))
}

function roundCoordinateUp(value) {
  return Math.ceil(value * 100 - 1e-10) / 100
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

function edgeIdentity(edge) {
  return [
    edge.source_node_id,
    edge.target_node_id,
    edge.source_port,
    edge.target_port,
  ].join('|')
}

function edgePathBetween(
  sourcePoint,
  targetPoint,
  obstacles,
  sourceSide,
  targetSide,
) {
  const candidates = [0, -8, 8, -16, 16, -28, 28]
  const distance = Math.hypot(
    targetPoint.x - sourcePoint.x,
    targetPoint.y - sourcePoint.y,
  )
  const handle = Math.max(5, Math.min(24, distance * 0.35))
  const directions = {
    top: { x: 0, y: -1 },
    right: { x: 1, y: 0 },
    bottom: { x: 0, y: 1 },
    left: { x: -1, y: 0 },
  }
  const sourceDirection = directions[sourceSide]
  const targetDirection = directions[targetSide]
  const paths = candidates.map((offset) => {
    const control1 = {
      x:
        sourcePoint.x +
        sourceDirection.x * handle +
        (sourceDirection.y ? offset : 0),
      y:
        sourcePoint.y +
        sourceDirection.y * handle +
        (sourceDirection.x ? offset : 0),
    }
    const control2 = {
      x: targetPoint.x + targetDirection.x * handle,
      y: targetPoint.y + targetDirection.y * handle,
    }
    const path = `M ${sourcePoint.x} ${sourcePoint.y} C ${control1.x} ${control1.y}, ${control2.x} ${control2.y}, ${targetPoint.x} ${targetPoint.y}`
    let blocked = false
    for (let step = 1; step < 24 && !blocked; step += 1) {
      const t = step / 24
      const inverse = 1 - t
      const x =
        inverse ** 3 * sourcePoint.x +
        3 * inverse ** 2 * t * control1.x +
        3 * inverse * t ** 2 * control2.x +
        t ** 3 * targetPoint.x
      const y =
        inverse ** 3 * sourcePoint.y +
        3 * inverse ** 2 * t * control1.y +
        3 * inverse * t ** 2 * control2.y +
        t ** 3 * targetPoint.y
      blocked = obstacles.some(
        (box) => x > box.left && x < box.right && y > box.top && y < box.bottom,
      )
    }
    return { path, blocked }
  })
  return paths.find((candidate) => !candidate.blocked)?.path || paths[3].path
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
    readOnly = false,
  },
  ref,
) {
  const canvasRef = useRef(null)
  const panStartRef = useRef(null)
  const movedCanvasRef = useRef(false)
  const baselineCanvasRef = useRef(canvas)
  const [currentCanvas, setCurrentCanvas] = useState(canvas)
  const [definitions, setDefinitions] = useState([])
  const [outputAnchors, setOutputAnchors] = useState({})
  const [selectedNodeId, setSelectedNodeId] = useState('')
  const [selectedEdgeId, setSelectedEdgeId] = useState('')
  const [nodeToDelete, setNodeToDelete] = useState(null)
  const [nodeDeleteError, setNodeDeleteError] = useState('')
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

  const centerCanvasOrigin = useCallback(() => {
    const bounds = canvasRef.current?.getBoundingClientRect()
    setPan({
      x: (bounds?.width || 0) / 2,
      y: (bounds?.height || 0) / 2,
    })
    setZoom(1)
  }, [])

  useEffect(() => {
    baselineCanvasRef.current = canvas
    setCurrentCanvas(canvas)
    setHasUnsavedChanges(false)
  }, [canvas])

  useEffect(() => {
    if (!readOnly) return
    baselineCanvasRef.current = canvas
    setCurrentCanvas(canvas)
    setHasUnsavedChanges(false)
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

  useEffect(() => {
    let active = true
    if (canvas?.node_definitions) {
      setDefinitions(canvas.node_definitions)
      return () => {
        active = false
      }
    }
    setDefinitions([])
    if (!workflowId) return undefined
    api(`/api/workflows/${encodeURIComponent(workflowId)}/node-types`)
      .then((items) => {
        if (active) setDefinitions(items || [])
      })
      .catch((err) => {
        if (active) setError(err.message)
      })
    return () => {
      active = false
    }
  }, [workflowId, canvas?.node_definitions])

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

  useLayoutEffect(() => {
    const stage = canvasRef.current
    if (!stage) return undefined

    function measureOutputAnchors() {
      const bounds = stage.getBoundingClientRect()
      if (!bounds.width || !bounds.height) return
      const nextAnchors = {}
      stage.querySelectorAll('.workflow-canvas-node').forEach((element) => {
        const node = nodes.find((item) => item.id === element.dataset.nodeId)
        if (!node) return
        const side = nodeOutputSide(node, nodes, edges)
        element
          .querySelectorAll('.workflow-node-outputs button[data-output-port]')
          .forEach((button) => {
            const label = button.querySelector('span')
            if (!label) return
            const rect = label.getBoundingClientRect()
            const x =
              side === 'right'
                ? rect.right
                : side === 'left'
                  ? rect.left
                  : rect.left + rect.width / 2
            const y =
              side === 'top'
                ? rect.top
                : side === 'bottom'
                  ? rect.bottom
                  : rect.top + rect.height / 2
            nextAnchors[`${node.id}:${button.dataset.outputPort}`] = {
              x: ((x - bounds.left) / bounds.width) * 100,
              y: ((y - bounds.top) / bounds.height) * 100,
            }
          })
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
  }, [nodes, edges, pan, zoom])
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
    setCurrentCanvas((current) => ({
      ...current,
      nodes: [...(current?.nodes || []), node],
    }))
    setHasUnsavedChanges(true)
    setSelectedNodeId(node.id)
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
    setCurrentCanvas((current) => ({
      ...current,
      nodes: current.nodes.map((item) =>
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
    }))
    setHasUnsavedChanges(true)
    setSelectedNodeId(node.id)
  }

  async function moveNode(nodeId, position) {
    if (readOnly) return
    const node = nodes.find((item) => item.id === nodeId)
    if (!node) return
    await updateNode(node, {
      name: node.name,
      position,
      setting: node.setting,
    })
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
    setCurrentCanvas(nextCanvas)
    setHasUnsavedChanges(true)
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
    const edge = {
      id: `local-${crypto.randomUUID()}`,
      source_node_id: connection.nodeId,
      target_node_id: targetNode.id,
      source_port: connection.port,
      target_port: targetPort,
    }
    setCurrentCanvas((current) => ({
      ...current,
      edges: [...(current?.edges || []), edge],
    }))
    setHasUnsavedChanges(true)
    setPendingConnection(null)
    setSelectedEdgeId('')
    setSelectedNodeId(targetNode.id)
  }

  function selectEdge(edge, event) {
    event.preventDefault()
    event.stopPropagation()
    setSelectedEdgeId(edge.id)
    setSelectedNodeId('')
    setPendingConnection(null)
    setContextMenu(null)
    setInspectorCollapsed(false)
    setError('')
  }

  function disconnectSelectedEdge() {
    if (readOnly || saving || !selectedEdgeId) return
    if (currentCanvas?.workflow?.status !== 'draft') {
      setError(
        'This workflow is published. Only draft workflows can be modified, so this connection cannot be removed here.',
      )
      return
    }
    setCurrentCanvas((current) => ({
      ...current,
      edges: (current?.edges || []).filter(
        (edge) => edge.id !== selectedEdgeId,
      ),
    }))
    setHasUnsavedChanges(true)
    setSelectedEdgeId('')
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
        setSelectedNodeId((id) => replaceId(id))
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
      baselineCanvasRef.current = serverCanvas
      onCanvasChange(serverCanvas)
      setHasUnsavedChanges(false)
      onSaved?.(serverCanvas)
      return true
    } catch (err) {
      setCurrentCanvas(desiredCanvas)
      setHasUnsavedChanges(true)
      setError(workflowErrorMessage(err, desiredCanvas, definitions))
      return false
    } finally {
      setSaving(false)
    }
  }

  function discardChanges() {
    setCurrentCanvas(baselineCanvasRef.current)
    setHasUnsavedChanges(false)
    setSelectedNodeId('')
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
    event.dataTransfer.setData(
      EXISTING_NODE_DRAG,
      JSON.stringify({ nodeId: node.id, grabOffset }),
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
        const { nodeId, grabOffset } = JSON.parse(movingNodeData)
        moveNode(nodeId, {
          x: pointerPosition.x - (grabOffset?.x || 0),
          y: pointerPosition.y - (grabOffset?.y || 0),
        })
      } catch {
        moveNode(movingNodeData, pointerPosition)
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
      addNode(definition, pointerPosition)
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
        '.workflow-canvas-node, .workflow-float-panel, .workflow-editor-error, .workflow-connect-hint, .workflow-zoom-controls',
      )
    ) {
      return
    }
    setSelectedNodeId('')
    setSelectedEdgeId('')
    setPendingConnection(null)
  }

  function handleNodeContextMenu(event, node) {
    event.preventDefault()
    event.stopPropagation()
    if (readOnly) return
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
    if (
      event.button !== 0 ||
      event.target.closest(
        '.workflow-canvas-node, .workflow-edge-hit-target, .workflow-node-context-menu, .workflow-float-panel, .workflow-zoom-controls, .workflow-canvas-empty-state, .workflow-editor-error',
      )
    )
      return
    panStartRef.current = {
      x: event.clientX,
      y: event.clientY,
      panX: pan.x,
      panY: pan.y,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function handleCanvasPointerMove(event) {
    if (!panStartRef.current) return
    const dx = event.clientX - panStartRef.current.x
    const dy = event.clientY - panStartRef.current.y
    if (Math.abs(dx) + Math.abs(dy) > 3) movedCanvasRef.current = true
    setPan({
      x: panStartRef.current.panX + dx,
      y: panStartRef.current.panY + dy,
    })
  }

  function handleCanvasPointerUp() {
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
    setSelectedEdgeId('')
    setSelectedNodeId(node.id)
    setInspectorCollapsed(false)
    setPendingConnection({ nodeId: node.id, port: port.id })
    setError('')
  }

  function handleInputClick(node, port) {
    if (readOnly) return
    if (pendingConnection) {
      connectNodes(node, port.id)
      return
    }
    setSelectedEdgeId('')
    setSelectedNodeId(node.id)
    setInspectorCollapsed(false)
  }

  return (
    <div className="workflow-builder">
      <div
        className={`workflow-canvas-stage ${layerPanelCollapsed ? '' : 'has-open-node-layers'}`}
        ref={canvasRef}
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
            const position = nodeCanvasPosition(node)
            const outputSide = nodeOutputSide(node, nodes, edges)
            const inputSide = nodeInputSide(node, nodes, edges)
            return (
              <article
                className={`workflow-canvas-node category-${definition?.category || 'other'} has-output-${outputSide} has-input-${inputSide} ${selectedNodeId === node.id ? 'is-selected' : ''}`}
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
                  setSelectedEdgeId('')
                  setSelectedNodeId(node.id)
                  setInspectorCollapsed(false)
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
                  <Icon
                    name={
                      definition?.category === 'triggers' ? 'clock' : 'spark'
                    }
                    size={21}
                  />
                </span>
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
          <defs>
            <marker
              id="workflow-edge-arrow"
              markerWidth="5"
              markerHeight="5"
              refX="4"
              refY="2.5"
              orient="auto"
            >
              <path d="M0,0 L5,2.5 L0,5 Z" fill="#8494a3" />
            </marker>
            <marker
              id="workflow-edge-arrow-selected"
              markerWidth="5"
              markerHeight="5"
              refX="4"
              refY="2.5"
              orient="auto"
            >
              <path d="M0,0 L5,2.5 L0,5 Z" fill="#258bc7" />
            </marker>
          </defs>
          {edges.map((edge) => {
            const source = nodes.find((node) => node.id === edge.source_node_id)
            const target = nodes.find((node) => node.id === edge.target_node_id)
            const bounds = canvasRef.current?.getBoundingClientRect()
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
            const targetPoint = {
              x: ((targetX * zoom + pan.x) / bounds.width) * 100,
              y: ((targetY * zoom + pan.y) / bounds.height) * 100,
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
            const path = edgePathBetween(
              sourcePoint,
              targetPoint,
              obstacles,
              sourceSide,
              targetSide,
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
                  d={path}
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
                  d={path}
                  markerEnd={`url(#workflow-edge-arrow${isSelected ? '-selected' : ''})`}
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
          aria-label="Canvas zoom controls"
        >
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
            title="Center coordinate origin and reset zoom"
            onClick={centerCanvasOrigin}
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
              type="button"
              onClick={() => {
                requestDeleteNode(contextMenu.node)
                setSelectedNodeId(contextMenu.node.id)
              }}
            >
              <Icon name="trash" size={15} /> Delete node
            </button>
          </div>
        )}
        <WorkflowNodeLibrary
          definitions={definitions}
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
                const category = definition?.category || 'other'
                const isSelected = selectedNodeId === node.id
                return (
                  <button
                    className={`workflow-node-layer-item ${isSelected ? 'is-selected' : ''}`}
                    type="button"
                    key={node.id}
                    aria-pressed={isSelected}
                    onClick={() => {
                      setSelectedEdgeId('')
                      setSelectedNodeId(node.id)
                      setInspectorCollapsed(false)
                      setPendingConnection(null)
                    }}
                    title={`Open settings for ${node.name || definition?.name || node.node_type}`}
                  >
                    <span
                      className={`workflow-node-glyph category-${category}`}
                    >
                      <Icon
                        name={category === 'triggers' ? 'clock' : 'spark'}
                        size={14}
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
            onClose={() => setSelectedNodeId('')}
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
      </div>
      <div className="workflow-canvas-help">
        {readOnly
          ? 'You can view this workflow, but your role does not allow changes.'
          : 'Drag nodes to reposition them. Click an output, then another node’s input, to connect steps.'}
      </div>
    </div>
  )
})

export default WorkflowBuilder
