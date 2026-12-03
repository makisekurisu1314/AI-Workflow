import { TaskResponseActions, taskResponseStatus } from '../components/TaskResponseActions'
import { formatDateTime, titleCase } from '../utils/format'
import { createPortal } from 'react-dom'
import { useWorkflowPointerDrag } from '../hooks/useWorkflowPointerDrag'
import { applyRemoteCanvasPositions, mergeDraftCanvas } from '../utils/workflowCanvasMerge'
import { useWorkflowPresence } from '../hooks/useWorkflowPresence'
import { roundCoordinateUp } from '../utils/workflowGraph'
import { newCanvasId, prepareCanvasSave, prepareParameterSave, remapOutputBinding, removeCanvasNodes, savePendingCanvas } from '../utils/workflowCanvasSave'
import { workflowNodeOrder } from '../utils/workflowNodeOrder'
import {
  MAX_CANVAS_COORDINATE,
  arrowHeadPath,
  canvasStageBounds,
  canvasRoutingKey,
  clamp,
  centeredNodePosition,
  connectionPreviewPath,
  copyCanvas,
  createsCycle,
  edgePathBetween,
  edgeDragPath,
  normalizeCanvasPositions,
  nodeCanvasPosition,
  nodeDragAlignment,
  nodeInputSide,
  nodeOutputSide,
  orderOutputPorts,
  positionFromPointer,
  sameCanvasContent,
} from '../utils/workflowCanvasGeometry'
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
import { WorkflowCollaborators, WorkflowNodeCollaborators } from '../components/WorkflowCollaborators'
import { WorkflowBuilderTaskActionForm } from '../components/WorkflowBuilderTaskActionForm'
import {
  WorkflowEdgeDeleteDialog,
  WorkflowNodeDeleteDialog,
} from '../components/WorkspaceActionDialogs'
import { requiredSettingIssues } from '../utils/workflowNodeValidation'
import { useWorkflowCanvasHistory } from '../hooks/useWorkflowCanvasHistory'
import { useWorkflowViewport } from '../hooks/useWorkflowViewport'
import { workflowViewportKey } from '../utils/workflowViewport'

const WorkflowBuilder = forwardRef(function WorkflowBuilder(
  {
    workflowId,
    workspaceId,
    viewportUserId,
    viewportVersion,
    workflowRevision,
    canvasUpdate,
    parameterPreviewEvents,
    canvas,
    testRun,
    canvasLoading = false,
    canvasLoadError = '',
    onNodeDefinitionsLoadingChange,
    onRetryCanvasLoad,
    onCanvasChange,
    onDirtyChange,
    onSaved,
    canManageNodeTypes = false,
    canUseCredentials = false,
    canListAiConnections = false,
    taskRevision,
    executionRevision,
    onViewTaskWorkflow,
    readOnly = false,
    readOnlyMessage = 'You have view-only access to this workflow.',
  },
  ref,
) {
  const canvasRef = useRef(null)
  const nodeDefinitionsLoadingChangeRef = useRef(onNodeDefinitionsLoadingChange)
  nodeDefinitionsLoadingChangeRef.current = onNodeDefinitionsLoadingChange
  const { preview: dragPreview, startDrag, activeKind, cancelDrag } = useWorkflowPointerDrag()
  const nodeDrag = dragPreview?.kind === 'node' ? dragPreview : null
  const draggingNode = Boolean(nodeDrag)
  const panStartRef = useRef(null)
  const canvasTouches = useRef(new Map())
  const canvasPinch = useRef(null)
  const suppressPinchClick = useRef(false)
  const selectionBoxRef = useRef(null)
  const movedCanvasRef = useRef(false)
  const nodeClipboardRef = useRef(null)
  const pasteCountRef = useRef(0)
  const [definitions, setDefinitions] = useState([])
  const [routingCanvasSize, setRoutingCanvasSize] = useState(null)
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
  const [onlinePanelOpen, setOnlinePanelOpen] = useState(false)
  const [tasksPanelOpen, setTasksPanelOpen] = useState(false)
  const [userTasks, setUserTasks] = useState([])
  const [userTasksLoading, setUserTasksLoading] = useState(false)
  const [userTasksError, setUserTasksError] = useState('')
  const [userTasksCursor, setUserTasksCursor] = useState('')
  const [userTasksHasMore, setUserTasksHasMore] = useState(false)
  const [taskDetailId, setTaskDetailId] = useState('')
  const [taskDetail, setTaskDetail] = useState(null)
  const [taskDetailExecutions, setTaskDetailExecutions] = useState([])
  const [taskDetailTab, setTaskDetailTab] = useState('overview')
  const [taskDetailLoading, setTaskDetailLoading] = useState(false)
  const [taskDetailError, setTaskDetailError] = useState('')
  const taskDetailRequest = useRef(0)
  const previousTaskRevision = useRef(taskRevision)
  const taskHasHistory = taskDetail?.task_type === 'input_required' && !taskDetail.source_execution_id
  const [saving, setSaving] = useState(false)
  const saveInFlight = useRef(false)
  const savePromiseRef = useRef(null)
  const pendingImmediateSaveRef = useRef(false)
  const saveAbortRef = useRef(null)
  const inspectorFlushRef = useRef(null)
  const latestSaveRef = useRef(null)
  const latestRemoteRef = useRef(null)
  const syncedWorkflowEventRef = useRef(null)
  const attemptedAutoSaveRef = useRef(null)
  const conflictRef = useRef([])
  const [conflicts, setConflicts] = useState([])

  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false)
  const [error, setError] = useState('')
  const canvasIsLoading =
    canvasLoading ||
    (Boolean(workflowId) && canvas?.workflow?.id !== workflowId && !canvasLoadError)
  const { zoom, pan, setZoom, setPan, fit: centerCanvasOnNodes } = useWorkflowViewport({
    key: workflowViewportKey(viewportUserId, workspaceId, workflowId, viewportVersion),
    stageRef: canvasRef,
    ready: !canvasIsLoading && canvas?.workflow?.id === workflowId && Array.isArray(canvas?.nodes),
    nodes: canvas?.nodes,
  })

  const canvasHistory = useWorkflowCanvasHistory({
    canvas,
    readOnly,
    setHasUnsavedChanges,
    setSelectedNodeId,
    setSelectedNodeIds,
    setSelectedEdgeId,
    setPendingConnection,
    setNodeToDelete,
    setEdgeToDelete,
    setError,
  })
  const {
    baselineCanvasRef,
    currentCanvasRef,
    currentCanvas,
    setCurrentCanvas,
    canUndo,
    canRedo,
    clearCanvasHistory,
    applyCanvasChange,
    restoreCanvasHistory,
  } = canvasHistory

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
    [setPan, zoom],
  )

  const presence = useWorkflowPresence(
    workflowId,
    layerPanelCollapsed && !inspectorCollapsed ? selectedNodeId : null,
    !readOnly && canvas?.workflow?.status === 'draft',
  )
  const collaborators = useMemo(
    () => (presence?.editors || []).filter((editor) => !editor.self),
    [presence],
  )
  const collaboratorsByNode = useMemo(() => {
    const byNode = new Map()
    for (const editor of collaborators) {
      if (!editor.node_id) continue
      const editors = byNode.get(editor.node_id) || []
      editors.push(editor)
      byNode.set(editor.node_id, editors)
    }
    return byNode
  }, [collaborators])

  useEffect(() => {
    const normalized = normalizeCanvasPositions(canvas)
    const previous = baselineCanvasRef.current
    if (normalized?.workflow?.id && previous?.workflow?.id === normalized.workflow.id && !readOnly) {
      if (normalized.workflow.revision > previous.workflow.revision) {
        void latestRemoteRef.current?.(normalized)
      }
      return
    }
    baselineCanvasRef.current = normalized
    currentCanvasRef.current = normalized
    setCurrentCanvas(normalized)
    setHasUnsavedChanges(false)
    clearCanvasHistory()
  }, [canvas, readOnly, clearCanvasHistory])

  useEffect(() => {
    nodeClipboardRef.current = null
    pasteCountRef.current = 0
    return () => saveAbortRef.current?.abort()
  }, [workflowId])

  useEffect(() => {
    if (readOnly || saving || activeKind.current === 'node' || !workflowId || !canvas?.workflow?.id) return
    const baseRevision = baselineCanvasRef.current?.workflow?.revision || 0
    const eventPending = workflowRevision && workflowRevision !== syncedWorkflowEventRef.current
    const hasCanvasUpdate = canvasUpdate?.workflow_id === workflowId && canvasUpdate.revision > baseRevision
    if (!eventPending && !hasCanvasUpdate && (presence?.revision || 0) <= baseRevision) return
    const controller = new AbortController()
    async function refresh() {
      const { signal } = controller
      const target = hasCanvasUpdate && applyRemoteCanvasPositions(baselineCanvasRef.current, canvasUpdate)
      if (target && await latestRemoteRef.current?.(target, { signal }) && !eventPending &&
        (presence?.revision || 0) <= target.workflow.revision) return
      if (signal.aborted || activeKind.current === 'node') return
      const latest = await api(`/api/workflows/${encodeURIComponent(workflowId)}/canvas`, { signal })
      if (signal.aborted) return
      await latestRemoteRef.current?.(latest, { signal })
      if (!signal.aborted && latest.workflow.revision <= (baselineCanvasRef.current?.workflow?.revision || 0)) {
        syncedWorkflowEventRef.current = workflowRevision
      }
    }
    void refresh().catch(() => {})
    return () => controller.abort()
  }, [workflowId, workflowRevision, canvasUpdate, presence, canvas?.workflow?.id, readOnly, saving, draggingNode, activeKind])

  useEffect(() => {
    if (!hasUnsavedChanges || readOnly || saving || conflicts.length ||
      attemptedAutoSaveRef.current === currentCanvas) return
    const timer = setTimeout(() => {
      if (inspectorFlushRef.current?.hasPending()) return
      attemptedAutoSaveRef.current = currentCanvas
      void latestSaveRef.current?.()
    }, 850)
    return () => clearTimeout(timer)
  }, [currentCanvas, hasUnsavedChanges, readOnly, saving, conflicts])

  useEffect(() => {
    onDirtyChange?.(hasUnsavedChanges)
  }, [hasUnsavedChanges, onDirtyChange])

  useEffect(() => {
    let active = true
    nodeDefinitionsLoadingChangeRef.current?.(true)
    const hasCanvasDefinitions = Array.isArray(canvas?.node_definitions)
    if (
      hasCanvasDefinitions &&
      !canManageNodeTypes &&
      (canvas.node_definitions.length > 0 || !canvas.nodes?.length)
    ) {
      setDefinitions(canvas.node_definitions)
      nodeDefinitionsLoadingChangeRef.current?.(false)
      return () => {
        active = false
      }
    }
    setDefinitions([])
    if (!workflowId || !workspaceId) {
      nodeDefinitionsLoadingChangeRef.current?.(false)
      return undefined
    }
    const definitionsPath = canManageNodeTypes
      ? `/api/workspaces/${encodeURIComponent(workspaceId)}/node-types?include_unpublished=true`
      : `/api/workflows/${encodeURIComponent(workflowId)}/node-types`
    api(definitionsPath)
      .then((items) => {
        if (active) {
          setDefinitions(items || [])
          nodeDefinitionsLoadingChangeRef.current?.(false)
        }
      })
      .catch((err) => {
        if (active) {
          setError(`Could not load node types. ${err.message}`)
          nodeDefinitionsLoadingChangeRef.current?.(false)
        }
      })
    return () => {
      active = false
    }
  }, [workflowId, workspaceId, canManageNodeTypes, canvas?.node_definitions])

  const nodes = currentCanvas?.nodes || []
  const edges = currentCanvas?.edges || []
  const nodesById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes])
  const routingKey = useMemo(() => canvasRoutingKey(nodes), [nodes])
  const routingNodes = useMemo(() => JSON.parse(routingKey), [routingKey])
  const routingEdgesKey = useMemo(() => JSON.stringify(edges), [edges])
  const routingEdges = useMemo(() => JSON.parse(routingEdgesKey), [routingEdgesKey])
  const routingPortsKey = useMemo(() => JSON.stringify(definitions.map(({ node_type, version, inputs, outputs }) =>
    [`${node_type}:${version}`, { inputs, outputs }])), [definitions])
  const routingPorts = useMemo(() => new Map(JSON.parse(routingPortsKey)), [routingPortsKey])
  const outputLayouts = useMemo(() => {
    const nodesById = new Map(routingNodes.map((node) => [node.id, node]))
    const outgoingByNode = new Map()
    for (const edge of routingEdges) {
      const outgoing = outgoingByNode.get(edge.source_node_id) || []
      outgoing.push(edge)
      outgoingByNode.set(edge.source_node_id, outgoing)
    }
    return new Map(routingNodes.map((node) => {
      const outgoing = outgoingByNode.get(node.id) || []
      const defaultSide = nodeOutputSide(node, routingNodes, outgoing)
      const ports = routingPorts.get(`${node.node_type}:${node.node_type_version}`)?.outputs || []
      const bySide = new Map()
      for (const port of ports) {
        const destinations = outgoing.filter((edge) => edge.source_port === port.id)
        const side = ports.length > 1 && destinations.length
          ? nodeOutputSide(node, routingNodes, destinations)
          : defaultSide
        const group = bySide.get(side) || []
        group.push(port)
        bySide.set(side, group)
      }
      const groups = Array.from(bySide, ([side, group]) => ({
        side,
        ports: orderOutputPorts(group, side, outgoing, nodesById),
      }))
      const byPort = new Map(groups.flatMap(({ side, ports: group }) =>
        group.map((port, index) => [port.id, { side, index, count: group.length }])))
      return [node.id, { defaultSide, groups, byPort, multiple: ports.length > 1 }]
    }))
  }, [routingNodes, routingEdges, routingPorts])
  const layerNodes = useMemo(() => {
    if (layerPanelCollapsed) return []
    const nodesById = new Map(nodes.map((node) => [node.id, node]))
    return workflowNodeOrder(nodes, edges).map((id) => nodesById.get(id))
  }, [layerPanelCollapsed, nodes, edges])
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
        [
          ...(Array.isArray(canvas?.node_definitions)
            ? canvas.node_definitions
            : []),
          ...definitions,
        ].map((item) => [`${item.node_type}:${item.version}`, item]),
      ),
    [canvas?.node_definitions, definitions],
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
      const undo = key === 'z' && !event.shiftKey
      const redo = key === 'y' || (key === 'z' && event.shiftKey)
      if ((undo || redo) && restoreAndSaveCanvas(undo ? 'undo' : 'redo')) event.preventDefault()
    }

    window.addEventListener('keydown', handleHistoryKey)
    return () => window.removeEventListener('keydown', handleHistoryKey)
  }, [
    readOnly,
    saving,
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
      const width = stage.clientWidth
      const height = stage.clientHeight
      setRoutingCanvasSize((current) => current?.width === width && current?.height === height
        ? current
        : { width, height })
      const nextInputAnchors = {}
      const nextAnchors = {}
      stage.querySelectorAll('.workflow-canvas-node').forEach((element) => {
        const nodeId = element.dataset.nodeId
        const card = element.getBoundingClientRect()
        const inputPort = element.querySelector('.workflow-node-input-port i')
        if (inputPort) {
          const rect = inputPort.getBoundingClientRect()
          nextInputAnchors[nodeId] = {
            x: rect.left + rect.width / 2 - card.left,
            y: rect.top + rect.height / 2 - card.top,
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
              x: x - card.left,
              y: y - card.top,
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
  }, [routingNodes, routingEdges, routingPorts, zoom])
  const selectedEdge = edges.find((edge) => edge.id === selectedEdgeId)
  const rightPanelTab = !layerPanelCollapsed
    ? 'layers'
    : selectedNode && !inspectorCollapsed
      ? 'node'
      : tasksPanelOpen
        ? 'tasks'
        : onlinePanelOpen && collaborators.length > 0
          ? 'online'
          : selectedEdge
            ? 'connection'
            : null

  useEffect(() => {
    if (onlinePanelOpen && rightPanelTab !== 'online') setOnlinePanelOpen(false)
  }, [onlinePanelOpen, rightPanelTab])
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

  async function openRightPanel(tab) {
    if (rightPanelTab === 'node' && tab !== 'node' && await inspectorFlushRef.current?.() === false) return
    setLayerPanelCollapsed(tab !== 'layers')
    setInspectorCollapsed(tab !== 'node')
    setOnlinePanelOpen(tab === 'online')
    setTasksPanelOpen(tab === 'tasks')
    if (!tab && selectedEdge) setSelectedEdgeId('')
  }

  async function loadUserTasks(before = '') {
    if (!workspaceId || userTasksLoading) return
    setUserTasksLoading(true)
    setUserTasksError('')
    try {
      const query = new URLSearchParams({
        workspace_id: workspaceId,
        limit: '100',
        status: 'pending',
      })
      if (before) query.set('before', before)
      const result = await api(`/api/tasks/my?${query}`)
      const rows = Array.isArray(result) ? result : result?.items || []
      setUserTasks((current) =>
        before
          ? [...current, ...rows.filter((row) => !current.some((item) => item.id === row.id))]
          : rows,
      )
      setUserTasksCursor(rows.at(-1)?.id || '')
      setUserTasksHasMore(rows.length === 100)
    } catch (err) {
      setUserTasksError(err.message)
    } finally {
      setUserTasksLoading(false)
    }
  }

  async function openTaskDetail(taskId) {
    const request = ++taskDetailRequest.current
    setTaskDetailId(taskId)
    setTaskDetail(null)
    setTaskDetailExecutions([])
    setTaskDetailTab('overview')
    setTaskDetailError('')
    setTaskDetailLoading(true)
    try {
      const detail = await api(`/api/tasks/${encodeURIComponent(taskId)}`)
      if (request === taskDetailRequest.current) {
        setTaskDetail(detail)
        if (detail.task_type === 'input_required' && !detail.source_execution_id) {
          try {
            const rows = await api(
              `/api/tasks/${encodeURIComponent(taskId)}/executions?limit=20`,
            )
            if (request === taskDetailRequest.current)
              setTaskDetailExecutions(Array.isArray(rows) ? rows : rows?.items || [])
          } catch {
            // Task details remain available if execution history cannot load.
          }
        }
      }
    } catch (err) {
      if (request === taskDetailRequest.current) setTaskDetailError(err.message)
    } finally {
      if (request === taskDetailRequest.current) setTaskDetailLoading(false)
    }
  }

  function updateTaskDetail(updated) {
    setTaskDetail((current) => current?.id === updated.id && current.revision <= updated.revision ? updated : current)
    setUserTasks((current) => updated.status === 'pending'
      ? current.map((task) => task.id === updated.id ? { ...task, ...updated } : task)
      : current.filter((task) => task.id !== updated.id))
  }

  useEffect(() => {
    if (previousTaskRevision.current === taskRevision) return undefined
    previousTaskRevision.current = taskRevision
    if (!taskDetailId) return undefined
    const controller = new AbortController()
    api(`/api/tasks/${encodeURIComponent(taskDetailId)}`, { signal: controller.signal })
      .then((updated) => {
        if (!controller.signal.aborted) updateTaskDetail(updated)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [taskDetailId, taskRevision])

  function closeTaskDetail() {
    taskDetailRequest.current += 1
    setTaskDetailId('')
    setTaskDetail(null)
    setTaskDetailExecutions([])
    setTaskDetailError('')
  }

  useEffect(() => {
    if (!tasksPanelOpen) return
    setUserTasks([])
    setUserTasksCursor('')
    void loadUserTasks()
  }, [tasksPanelOpen, workspaceId, taskRevision])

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
    const latestCanvas = currentCanvasRef.current
    const x = roundCoordinateUp(position.x)
    const y = roundCoordinateUp(position.y)
    const node = {
      id: newCanvasId(),
      node_type: definition.node_type,
      node_type_version: definition.version,
      name: definition.name,
      position: {
        x,
        y,
      },
      setting: definition.default_setting || {},
      bindings: {},
    }
    applyCanvasChange({
      ...latestCanvas,
      nodes: [...(latestCanvas?.nodes || []), node],
    })
    setSelectedNodeIds([node.id])
    setSelectedNodeId(node.id)
    setLayerPanelCollapsed(true)
    setSelectedEdgeId('')
    setInspectorCollapsed(false)
  }

  function updateNode(node, changes) {
    if (readOnly) return
    const latestCanvas = currentCanvasRef.current
    const updatedPosition = changes.position
      ? {
          x: roundCoordinateUp(changes.position.x),
          y: roundCoordinateUp(changes.position.y),
        }
      : node.position
    applyCanvasChange({
      ...latestCanvas,
      nodes: latestCanvas.nodes.map((item) =>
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

  function moveNodes(startPositions, { x: dx, y: dy }) {
    if (readOnly || (!dx && !dy)) return
    const latestCanvas = currentCanvasRef.current
    const conflicts = new Map(conflictRef.current.map((conflict) => [conflict.key, conflict]))
    applyCanvasChange({
      ...latestCanvas,
      nodes: latestCanvas.nodes.map((node) => {
        const position = startPositions.get(node.id)
        if (!position) return node
        const next = {
          x: roundCoordinateUp(clamp(position.x + dx, -MAX_CANVAS_COORDINATE, MAX_CANVAS_COORDINATE)),
          y: roundCoordinateUp(clamp(position.y + dy, -MAX_CANVAS_COORDINATE, MAX_CANVAS_COORDINATE)),
        }
        const current = nodeCanvasPosition(node)
        if ((current.x !== position.x || current.y !== position.y) &&
          (current.x !== next.x || current.y !== next.y)) {
          const key = `node:${node.id}:position`
          conflicts.set(key, { key, label: `${node.name} · position` })
        }
        return { ...node, position: next }
      }),
    })
    if (conflicts.size > conflictRef.current.length) updateConflicts([...conflicts.values()])
    saveCanvasImmediately()
  }

  function restoreAndSaveCanvas(direction) {
    if (!restoreCanvasHistory(direction)) return false
    saveCanvasImmediately()
    return true
  }

  function saveCanvasImmediately() {
    pendingImmediateSaveRef.current = true
    return latestSaveRef.current?.({ flushInspector: false })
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
      clipboard.nodes.map((node) => [node.id, newCanvasId()]),
    )
    const pastedNodes = clipboard.nodes.map((node) => {
      const position = nodeCanvasPosition(node)
      return {
        ...copyCanvas(node),
        id: idMap.get(node.id),
        position: {
          x: roundCoordinateUp(position.x + offset),
          y: roundCoordinateUp(position.y + offset),
        },
        bindings: Object.fromEntries(
          Object.entries(node.bindings || {}).map(([key, binding]) => [
            key,
            remapOutputBinding(binding, (id) => idMap.get(id) ?? id),
          ]),
        ),
      }
    })
    const pastedEdges = clipboard.edges.map((edge) => ({
      ...edge,
      id: newCanvasId(),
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
    applyCanvasChange(removeCanvasNodes(currentCanvas, selected))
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

    const nextCanvas = removeCanvasNodes(currentCanvas, new Set([node.id]))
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
    const latestCanvas = currentCanvasRef.current
    const latestTarget = latestCanvas?.nodes.find((node) => node.id === targetNode.id)
    if (!latestTarget || !latestCanvas.nodes.some((node) => node.id === connection.nodeId)) return
    const targetDefinition = definitionsByIdentity.get(
      `${latestTarget.node_type}:${latestTarget.node_type_version}`,
    )
    if (!targetDefinition?.inputs?.some((port) => port.id === targetPort)) return
    const currentEdges = latestCanvas.edges || []
    if (connection.nodeId === targetNode.id) {
      setPendingConnection(null)
      return
    }
    if (createsCycle(connection.nodeId, targetNode.id, currentEdges)) {
      setError(
        'This connection would create a loop. Workflow connections must stay acyclic.',
      )
      return
    }
    const edge = {
      id: newCanvasId(),
      source_node_id: connection.nodeId,
      target_node_id: targetNode.id,
      source_port: connection.port,
      target_port: targetPort,
    }
    if (!currentEdges.some((item) =>
      item.source_node_id === edge.source_node_id && item.source_port === edge.source_port &&
      item.target_node_id === edge.target_node_id && item.target_port === edge.target_port)) {
      applyCanvasChange({ ...latestCanvas, edges: [...currentEdges, edge] })
    }
    setPendingConnection(null)
    selectSingleNode(targetNode.id)
    setLayerPanelCollapsed(true)
  }

  function selectEdge(edge, event) {
    event.preventDefault()
    event.stopPropagation()
    setSelectedNodeIds([])
    setSelectedEdgeId(edge.id)
    setOnlinePanelOpen(false)
    setLayerPanelCollapsed(true)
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

  function updateConflicts(next) {
    conflictRef.current = next
    setConflicts(next)
  }

  async function acceptRemoteCanvas(server, { signal, duringSave = false } = {}) {
    const blocked = () => signal?.aborted ||
      (!duringSave && (saveInFlight.current || activeKind.current === 'node'))
    if (blocked()) return
    if (server.workflow.revision <= (baselineCanvasRef.current?.workflow?.revision || 0)) return
    if (await inspectorFlushRef.current?.() === false) return
    if (blocked()) return
    const base = baselineCanvasRef.current
    if (server.workflow.id !== base?.workflow?.id || server.workflow.revision <= base.workflow.revision) return
    const remote = normalizeCanvasPositions(server)
    const { canvas: merged, conflicts: newConflicts } = mergeDraftCanvas(base, currentCanvasRef.current, remote)
    const combined = new Map([...conflictRef.current, ...newConflicts].map((conflict) => [conflict.key, conflict]))
    const dirty = !sameCanvasContent(remote, merged)
    updateConflicts(dirty ? [...combined.values()] : [])
    baselineCanvasRef.current = remote
    currentCanvasRef.current = merged
    setCurrentCanvas(merged)
    setHasUnsavedChanges(dirty)
    if (!sameCanvasContent(base, remote)) clearCanvasHistory()
    onCanvasChange(remote)
    return true
  }
  latestRemoteRef.current = acceptRemoteCanvas

  function saveChanges({ flushInspector = true } = {}) {
    if (readOnly || conflictRef.current.length) return Promise.resolve(false)
    if (savePromiseRef.current) return savePromiseRef.current
    let shouldFlush = flushInspector
    const pending = savePendingCanvas((retries) => {
      attemptedAutoSaveRef.current = currentCanvasRef.current
      const attempt = persistCanvas(retries, shouldFlush)
      shouldFlush = false
      return attempt
    }, pendingImmediateSaveRef, () => conflictRef.current.length > 0)
    savePromiseRef.current = pending
    const clear = () => { if (savePromiseRef.current === pending) savePromiseRef.current = null }
    void pending.then(clear, clear)
    return pending
  }

  async function persistCanvas(retries, flushInspector) {
    saveInFlight.current = true
    const controller = new AbortController()
    saveAbortRef.current = controller
    let submittedCanvas = currentCanvasRef.current
    const path = `/api/workflows/${encodeURIComponent(workflowId)}/canvas`
    try {
      if (flushInspector && await inspectorFlushRef.current?.() === false) return false
      if (controller.signal.aborted) return false
      const savedCanvas = baselineCanvasRef.current
      const desiredCanvas = currentCanvasRef.current
      if (sameCanvasContent(savedCanvas, desiredCanvas)) return true
      if (!workflowId || !savedCanvas?.workflow || !desiredCanvas?.workflow) {
        setError('The workflow canvas is still loading. Try again in a moment.')
        return false
      }
      setSaving(true)
      setError('')
      const parameterPatch = prepareParameterSave(savedCanvas, desiredCanvas)
      const parameterBody = parameterPatch && JSON.stringify(parameterPatch)
      const patchFits = parameterBody && new TextEncoder().encode(parameterBody).length <= 16 * 1024
      const { body, nodeId, edgeId } = patchFits
        ? { body: parameterPatch, nodeId: (id) => id, edgeId: (id) => id }
        : prepareCanvasSave(desiredCanvas, savedCanvas.workflow.revision)
      submittedCanvas = body
      const updated = await api(patchFits ? `${path}/parameters` : path, {
        method: patchFits ? 'PATCH' : 'PUT',
        body: patchFits ? parameterBody : JSON.stringify(body),
        signal: controller.signal,
      })
      if (controller.signal.aborted) return false
      const normalizedCanvas = normalizeCanvasPositions(updated)
      const local = currentCanvasRef.current
      const rebase = local === desiredCanvas ? null : mergeDraftCanvas(desiredCanvas, local, normalizedCanvas)
      const rebased = rebase?.canvas || normalizedCanvas
      if (rebase?.conflicts.length) updateConflicts(rebase.conflicts)
      setCurrentCanvas(rebased)
      currentCanvasRef.current = rebased
      baselineCanvasRef.current = normalizedCanvas
      setSelectedNodeId(nodeId)
      setSelectedNodeIds((ids) => ids.map(nodeId))
      setSelectedEdgeId(edgeId)
      setPendingConnection(null)
      onCanvasChange(normalizedCanvas)
      setHasUnsavedChanges(!sameCanvasContent(normalizedCanvas, rebased))
      onSaved?.(normalizedCanvas)
      return !rebase?.conflicts.length
    } catch (err) {
      if (controller.signal.aborted) return false
      if (err.code === 'WORKFLOW_CONFLICT' || err.status === 409) {
        const latest = await api(path, { signal: controller.signal }).catch(() => null)
        if (controller.signal.aborted) return false
        if (latest && await acceptRemoteCanvas(latest, { duringSave: true, signal: controller.signal })) {
          return conflictRef.current.length ? false : 'rebased'
        }
        if (latest && latest.workflow.revision === baselineCanvasRef.current?.workflow?.revision && retries < 2) {
          await new Promise((resolve) => setTimeout(resolve, 50))
          return controller.signal.aborted ? false : 'rebased'
        }
      }
      const message = workflowErrorMessage(err, submittedCanvas, definitions)
      if (err.status !== 409 || !conflictRef.current.length) {
        setError(typeof message === 'string' ? `Could not save workflow. ${message}` : message)
      }
      return false
    } finally {
      saveInFlight.current = false
      if (saveAbortRef.current === controller) saveAbortRef.current = null
      setSaving(false)
    }
  }
  latestSaveRef.current = saveChanges

  function keepLocalChanges() {
    updateConflicts([])
    attemptedAutoSaveRef.current = null
    setError('')
  }

  function discardChanges() {
    const baseline = baselineCanvasRef.current
    currentCanvasRef.current = baseline
    setCurrentCanvas(baseline)
    setHasUnsavedChanges(false)
    updateConflicts([])
    clearCanvasHistory()
    setSelectedNodeId('')
    setSelectedNodeIds([])
    setLayerPanelCollapsed(true)
    setSelectedEdgeId('')
    setPendingConnection(null)
    setError('')
    return true
  }

  useImperativeHandle(ref, () => ({
    saveChanges,
    savedRevision: () => baselineCanvasRef.current?.workflow?.revision,
    discardChanges,
    openNode(nodeId) {
      const node = currentCanvasRef.current?.nodes?.find((item) => item.id === nodeId)
      if (!node) return
      selectSingleNode(nodeId)
      centerCanvasOnNode(node)
    },
  }), [
    saveChanges,
    centerCanvasOnNode,
  ])

  function nodeDropStage(pointer) {
    const target = document.elementFromPoint(pointer.clientX, pointer.clientY)
    const stage = canvasRef.current
    if (!stage || target?.closest('.workflow-canvas-stage') !== stage ||
      target.closest('.workflow-float-panel, .workflow-zoom-controls, .workflow-node-context-menu')) return null
    return stage
  }

  function handlePalettePointerDown(event, definition) {
    if (readOnly || saving) return
    startDrag(event, { kind: 'palette', name: definition.name, definition, zoom }, (pointer) => {
      const stage = nodeDropStage(pointer)
      if (stage) addNode(definition, centeredNodePosition(positionFromPointer(pointer, stage, zoom, pan)))
    })
  }

  function handleNodePointerDown(event, node) {
    if (readOnly || event.target.closest('button')) return
    const bounds = event.currentTarget.getBoundingClientRect()
    const startPosition = nodeCanvasPosition(node)
    const startX = event.clientX
    const startY = event.clientY
    const movingNodeIds = selectedNodeIds.includes(node.id) ? selectedNodeIds : [node.id]
    const movingIds = new Set(movingNodeIds)
    const startPositions = new Map(currentCanvasRef.current.nodes
      .filter((item) => movingIds.has(item.id))
      .map((item) => [item.id, nodeCanvasPosition(item)]))
    let alignmentTargets
    function placement(pointer) {
      const stage = nodeDropStage(pointer)
      const origin = canvasStageBounds(stage)
      if (stage) {
        alignmentTargets ??= Array.from(stage.querySelectorAll('.workflow-canvas-node'))
          .filter((card) => !movingIds.has(card.dataset.nodeId))
          .map((card) => card.getBoundingClientRect())
          .filter((card) => card.right >= origin.left && card.left <= origin.left + origin.width &&
            card.bottom >= origin.top && card.top <= origin.top + origin.height)
      }
      const pointerDx = pointer.clientX - startX
      const pointerDy = pointer.clientY - startY
      const { dx, dy, guides } = nodeDragAlignment({
        left: bounds.left + pointerDx,
        right: bounds.right + pointerDx,
        top: bounds.top + pointerDy,
        bottom: bounds.bottom + pointerDy,
      }, stage ? alignmentTargets : [])
      const position = {
        x: roundCoordinateUp(clamp(startPosition.x + (pointerDx + dx) / zoom, -MAX_CANVAS_COORDINATE, MAX_CANVAS_COORDINATE)),
        y: roundCoordinateUp(clamp(startPosition.y + (pointerDy + dy) / zoom, -MAX_CANVAS_COORDINATE, MAX_CANVAS_COORDINATE)),
      }
      return {
        stage, guides, guideOrigin: origin,
        displacement: { x: position.x - startPosition.x, y: position.y - startPosition.y },
      }
    }

    startDrag(event, { kind: 'node', movingIds }, (pointer) => {
      const target = placement(pointer)
      if (!target.stage) return
      moveNodes(startPositions, target.displacement)
      if (!selectedNodeIds.includes(node.id)) {
        setSelectedNodeIds([node.id])
        setSelectedNodeId(node.id)
      }
    }, (pointer) => {
      const { displacement, guides, guideOrigin } = placement(pointer)
      return { displacement, guides, guideOrigin }
    })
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

  function handleEdgePointerDown(event, node, port, side) {
    if (readOnly || saving) return
    const indicator = event.currentTarget.querySelector('i') || event.currentTarget
    const origin = indicator.getBoundingClientRect()
    const source = { nodeId: node.id, port: port.id }

    function resolveTarget(pointer) {
      const card = document.elementFromPoint(pointer.clientX, pointer.clientY)?.closest('.workflow-canvas-node')
      if (!card || card.closest('.workflow-canvas-stage') !== canvasRef.current) return null
      const latest = currentCanvasRef.current
      const target = latest?.nodes.find((item) => item.id === card.dataset.nodeId)
      const input = target && definitionsByIdentity.get(`${target.node_type}:${target.node_type_version}`)?.inputs?.[0]
      if (!input || target.id === node.id || createsCycle(node.id, target.id, latest.edges)) return null
      const handle = card.querySelector('.workflow-node-input-port i')
      if (!handle) return null
      const bounds = handle.getBoundingClientRect()
      return { target, port: input.id, point: {
        x: bounds.left + bounds.width / 2,
        y: bounds.top + bounds.height / 2,
      } }
    }

    startDrag(event, {
      kind: 'connection',
      origin: { x: origin.left + origin.width / 2, y: origin.top + origin.height / 2 },
      side,
    }, (pointer) => {
      setPendingConnection(null)
      const input = resolveTarget(pointer)
      if (input) void connectNodes(input.target, input.port, source)
    }, (pointer) => {
      const input = resolveTarget(pointer)
      return { targetId: input?.target.id, targetPoint: input?.point }
    })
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

  function trackCanvasTouch(event) {
    if (event.isPrimary) {
      canvasTouches.current.clear()
      canvasPinch.current = null
      suppressPinchClick.current = false
    }
    if (event.pointerType !== 'touch') return
    if (event.target !== event.currentTarget && !event.target.closest(
      '.workflow-canvas-grid, .workflow-canvas-node, .workflow-edge-hit-target',
    )) return

    const touches = canvasTouches.current
    touches.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (touches.size < 2) return
    event.preventDefault()
    event.stopPropagation()
    if (canvasPinch.current) {
      event.currentTarget.setPointerCapture(event.pointerId)
      return
    }

    cancelDrag()
    panStartRef.current = null
    setPendingConnection(null)
    suppressPinchClick.current = true
    const [firstId, secondId] = touches.keys()
    const first = touches.get(firstId)
    const second = touches.get(secondId)
    const bounds = event.currentTarget.getBoundingClientRect()
    const centerX = (first.x + second.x) / 2 - bounds.left
    const centerY = (first.y + second.y) / 2 - bounds.top
    canvasPinch.current = {
      firstId,
      secondId,
      distance: Math.max(1, Math.hypot(first.x - second.x, first.y - second.y)),
      zoom,
      worldX: (centerX - pan.x) / zoom,
      worldY: (centerY - pan.y) / zoom,
    }
    for (const id of touches.keys()) event.currentTarget.setPointerCapture(id)
  }

  function handleCanvasPointerDown(event) {
    if (event.button !== 0 || !event.isPrimary) return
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
    const touches = canvasTouches.current
    if (event.pointerType === 'touch' && touches.has(event.pointerId)) {
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY })
      const pinch = canvasPinch.current
      if (pinch) {
        const first = touches.get(pinch.firstId)
        const second = touches.get(pinch.secondId)
        if (!first || !second) return
        const bounds = event.currentTarget.getBoundingClientRect()
        const distance = Math.hypot(first.x - second.x, first.y - second.y)
        const nextZoom = clamp(pinch.zoom * distance / pinch.distance, 0.5, 2)
        setZoom(nextZoom)
        setPan({
          x: (first.x + second.x) / 2 - bounds.left - pinch.worldX * nextZoom,
          y: (first.y + second.y) / 2 - bounds.top - pinch.worldY * nextZoom,
        })
        return
      }
    }
    if (!event.isPrimary) return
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
    if (event?.pointerType === 'touch') {
      canvasTouches.current.delete(event.pointerId)
      if (canvasPinch.current) {
        if (!canvasTouches.current.size) canvasPinch.current = null
        return
      }
    }
    if (event && !event.isPrimary) return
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

  const isMovingNodes = Boolean(nodeDrag)
  const handleCanvasWheel = useCallback(
    (event) => {
      if (event.target.closest('.workflow-float-panel, .workflow-editor-error, .workflow-data-preview'))
        return
      event.preventDefault()
      if (isMovingNodes) return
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
    [isMovingNodes, pan, zoom, setPan, setZoom],
  )

  useEffect(() => {
    const stage = canvasRef.current
    if (!stage) return undefined

    stage.addEventListener('wheel', handleCanvasWheel, { passive: false })
    return () => stage.removeEventListener('wheel', handleCanvasWheel)
  }, [handleCanvasWheel])

  useEffect(() => {
    const stage = canvasRef.current
    if (!stage) return undefined

    // Safari can expose native page zoom as a gesture event.
    const preventPageZoom = (event) => {
      if (event.cancelable) event.preventDefault()
    }
    const preventNativePinch = (event) => {
      if (canvasPinch.current && event.touches.length > 1) preventPageZoom(event)
    }
    stage.addEventListener('gesturestart', preventPageZoom, { passive: false })
    stage.addEventListener('gesturechange', preventPageZoom, { passive: false })
    stage.addEventListener('touchmove', preventNativePinch, { passive: false })
    return () => {
      stage.removeEventListener('gesturestart', preventPageZoom)
      stage.removeEventListener('gesturechange', preventPageZoom)
      stage.removeEventListener('touchmove', preventNativePinch)
    }
  }, [])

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

  function displayedNodePosition(node) {
    const position = nodeCanvasPosition(node)
    if (!nodeDrag?.movingIds.has(node.id)) return position
    return {
      x: position.x + nodeDrag.displacement.x,
      y: position.y + nodeDrag.displacement.y,
    }
  }

  const routedEdges = useMemo(() => {
    const nodes = routingNodes
    const edges = routingEdges
    const definitionsByIdentity = routingPorts
    const bounds = routingCanvasSize
    if (!bounds?.width || !bounds.height) return []
    const cardWidth = window.innerWidth <= 520 ? 160 : 190
    const nodesById = new Map(nodes.map((node) => [node.id, node]))
    const nodeObstacles = nodes.map((node) => {
      const { x, y } = nodeCanvasPosition(node)
      return {
        id: node.id,
        left: ((x - 12) * zoom + pan.x) * 100 / bounds.width,
        right: ((x + cardWidth + 12) * zoom + pan.x) * 100 / bounds.width,
        top: ((y - 12) * zoom + pan.y) * 100 / bounds.height,
        bottom: ((y + 144) * zoom + pan.y) * 100 / bounds.height,
      }
    })
    const edgesForRouting = [...edges].sort((left, right) => {
      const sourceOrder = left.source_node_id.localeCompare(right.source_node_id)
      if (sourceOrder) return sourceOrder
      const ports = outputLayouts.get(left.source_node_id)?.byPort
      const leftPort = ports?.get(left.source_port)
      const rightPort = ports?.get(right.source_port)
      const sideOrder = (leftPort?.side || '').localeCompare(rightPort?.side || '')
      if (sideOrder) return sideOrder
      const portOrder = (leftPort?.index ?? 0) - (rightPort?.index ?? 0)
      if (portOrder) return portOrder
      const leftTarget = nodesById.get(left.target_node_id)
      const rightTarget = nodesById.get(right.target_node_id)
      const leftY = leftTarget ? nodeCanvasPosition(leftTarget).y : 0
      const rightY = rightTarget ? nodeCanvasPosition(rightTarget).y : 0
      return (
        leftY - rightY || left.target_node_id.localeCompare(right.target_node_id)
      )
    })
    const routedEdgePaths = []
    return edgesForRouting.map((edge) => {
      const source = nodesById.get(edge.source_node_id)
      const target = nodesById.get(edge.target_node_id)
      if (!source || !target)
        return null
      const sourcePosition = nodeCanvasPosition(source)
      const targetPosition = nodeCanvasPosition(target)
      const layout = outputLayouts.get(source.id)
      const { side: sourceSide, index: sourcePortIndex, count: sourcePortCount } =
        layout.byPort.get(edge.source_port) || { side: layout.defaultSide, index: 0, count: 1 }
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
      const measuredSource = outputAnchors[`${source.id}:${edge.source_port}`]
      const sourcePoint = measuredSource ? {
        x: ((sourcePosition.x * zoom + pan.x + measuredSource.x) / bounds.width) * 100,
        y: ((sourcePosition.y * zoom + pan.y + measuredSource.y) / bounds.height) * 100,
      } : fallbackSourcePoint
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
            : targetPosition.y + 66
      const fallbackTargetPoint = {
        x: ((targetX * zoom + pan.x) / bounds.width) * 100,
        y: ((targetY * zoom + pan.y) / bounds.height) * 100,
      }
      const measuredTarget = inputAnchors[target.id]
      const targetAnchor = measuredTarget ? {
        x: ((targetPosition.x * zoom + pan.x + measuredTarget.x) / bounds.width) * 100,
        y: ((targetPosition.y * zoom + pan.y + measuredTarget.y) / bounds.height) * 100,
      } : fallbackTargetPoint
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
      const obstacles = nodeObstacles.filter((box) => box.id !== source.id && box.id !== target.id)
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
      const sourcePort = definitionsByIdentity.get(`${source.node_type}:${source.node_type_version}`)
        ?.outputs?.find((port) => port.id === edge.source_port)
      const targetDefinition = definitionsByIdentity.get(
        `${target.node_type}:${target.node_type_version}`,
      )
      const targetPort = targetDefinition?.inputs?.find(
        (port) => port.id === edge.target_port,
      )
      return { edge, sourcePoint, targetPoint, sourceSide, targetSide, path: routedPath.d, arrowPath,
        sourcePortLabel: sourcePort?.label || edge.source_port, targetPortLabel: targetPort?.label || edge.target_port }
    }).filter(Boolean)
  }, [routingCanvasSize, routingNodes, routingEdges, routingPorts, outputLayouts, inputAnchors, outputAnchors, pan, zoom])

  return (
    <div className="workflow-builder">
      {dragPreview?.kind === 'connection' && createPortal(
        <svg className="workflow-connection-drag-preview" aria-hidden="true">
          <path d={connectionPreviewPath(dragPreview.origin, dragPreview.targetPoint || dragPreview, dragPreview.side)} />
          <circle cx={(dragPreview.targetPoint || dragPreview).x}
            cy={(dragPreview.targetPoint || dragPreview).y} r="4" />
        </svg>,
        document.body,
      )}
      {dragPreview?.kind === 'palette' && createPortal(
        <div className={`workflow-node-drag-preview${dragPreview.dark ? ' is-dark' : ''}`} aria-hidden="true" style={{
          left: dragPreview.x,
          top: dragPreview.y,
          width: 190,
          height: 132,
          transform: `translate(-50%, -50%) scale(${dragPreview.zoom})`,
        }}>
          <NodeIcon icon={dragPreview.definition?.presentation?.icon}
            category={dragPreview.definition?.category} size={24} />
          <strong>{dragPreview.name}</strong>
        </div>,
        document.body,
      )}
      {conflicts.length > 0 && (
        <div className="workflow-collaboration-conflict" role="status">
          <div>
            <strong>Draft edit conflict</strong>
            <p>{conflicts.slice(0, 4).map(({ label }) => label).join(', ')}{conflicts.length > 4 ? ` +${conflicts.length - 4} more` : ''}</p>
            <small>Your edits are kept in this editor until you choose to save them.</small>
          </div>
          <button type="button" className="button button-outline button-compact" onClick={keepLocalChanges}>Keep my edits</button>
        </div>
      )}
      <div
        className="workflow-canvas-stage"
        ref={canvasRef}
        tabIndex={0}
        onClick={handleCanvasClick}
        onClickCapture={(event) => {
          if (!suppressPinchClick.current || event.detail === 0) return
          event.preventDefault()
          event.stopPropagation()
        }}
        onPointerDownCapture={trackCanvasTouch}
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
        {dragPreview?.guides?.length > 0 && (
          <svg className="workflow-alignment-guides" aria-hidden="true">
            <g transform={`translate(${-dragPreview.guideOrigin.left} ${-dragPreview.guideOrigin.top})`}>
              {dragPreview.guides.map((line) => (
                <line key={line.x1 === line.x2 ? 'vertical' : 'horizontal'} {...line} />
              ))}
            </g>
          </svg>
        )}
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
            const editingThisNode = collaboratorsByNode.get(node.id) || []
            const position = displayedNodePosition(node)
            const { groups: outputGroups, multiple: multipleOutputs } = outputLayouts.get(node.id)
            const inputSide = nodeInputSide(node, nodes, edges)
            const inputPort = definition?.inputs?.[0]
            return (
              <article
                className={`workflow-canvas-node category-${definition?.category || 'other'} has-input-${inputSide} ${selectedNodeIds.includes(node.id) ? 'is-selected' : ''}`}
                key={node.id}
                style={{
                  left: `${position.x}px`,
                  top: `${position.y}px`,
                }}
                onPointerDown={(event) => handleNodePointerDown(event, node)}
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
                {editingThisNode.length > 0 && <WorkflowNodeCollaborators editors={editingThisNode} />}
                {inputPort && (
                  <button
                    className={`workflow-node-input-port has-input-${inputSide}${dragPreview?.targetId === node.id ? ' is-drop-target' : ''}`}
                    type="button"
                    aria-label={`Connect to ${node.name}`}
                    title={pendingConnection ? 'Click to connect from the selected output' : 'Select node input'}
                    onClick={(event) => {
                      event.stopPropagation()
                      handleInputClick(node, inputPort)
                    }}
                    disabled={readOnly}
                  >
                    <i />
                  </button>
                )}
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
                {outputGroups.map(({ side, ports }) => (
                  <div key={side} className={`workflow-node-outputs is-${side}${inputPort && inputSide === side ? ' shares-input' : ''}${multipleOutputs ? ' has-branches' : ''}`}>
                  {ports.map((port) => (
                    <button
                      type="button"
                      key={port.id}
                      data-output-port={port.id}
                      aria-label={`Connect ${port.label}`}
                      disabled={readOnly}
                      onPointerDown={(event) => handleEdgePointerDown(event, node, port, side)}
                      className={
                        pendingConnection?.nodeId === node.id &&
                        pendingConnection?.port === port.id
                          ? 'is-connecting'
                          : ''
                      }
                      title={
                        pendingConnection?.nodeId === node.id &&
                        pendingConnection?.port === port.id
                          ? `${port.label} · Click again or double-click to cancel connection`
                          : `Connect ${port.label}`
                      }
                      onClick={(event) => {
                        event.stopPropagation()
                        handleOutputClick(node, port)
                      }}
                    >
                      <span aria-hidden="true">{multipleOutputs || port.label.length <= 5 ? port.label : 'out'}</span>
                      <i />
                    </button>
                  ))}
                  </div>
                ))}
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
          {routedEdges.map(({ edge, sourcePoint, targetPoint, sourceSide, targetSide, path, arrowPath, sourcePortLabel, targetPortLabel }) => {
            const source = nodesById.get(edge.source_node_id)
            const target = nodesById.get(edge.target_node_id)
            const edgeLabel = `Connect ${source?.name || source?.node_type}, ${sourcePortLabel} to ${target?.name || target?.node_type}, ${targetPortLabel}`
            if (nodeDrag && (nodeDrag.movingIds.has(edge.source_node_id) || nodeDrag.movingIds.has(edge.target_node_id))) {
              const { width, height } = routingCanvasSize
              const { x, y } = nodeDrag.displacement
              const movePoint = (point, nodeId) => nodeDrag.movingIds.has(nodeId)
                ? { x: point.x + x * zoom * 100 / width, y: point.y + y * zoom * 100 / height }
                : point
              const start = movePoint(sourcePoint, edge.source_node_id)
              const end = movePoint(targetPoint, edge.target_node_id)
              const preview = edgeDragPath(start, end, sourceSide, targetSide, width, height)
              path = preview.d
              arrowPath = arrowHeadPath(end, preview.direction, width, height)
            }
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
                />
                <path
                  className={`workflow-edge-arrow ${isSelected ? 'is-selected' : ''}`}
                  d={arrowPath}
                />
              </g>
            )
          })}
        </svg>
        {canvasIsLoading && (
          <div className="workflow-canvas-empty-state is-loading" role="status">
            <span className="workflow-canvas-loading-spinner" aria-hidden="true" />
            <strong>Loading workflow…</strong>
            <p>Loading nodes and preparing the canvas.</p>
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
        {!canvasIsLoading &&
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
                  ? readOnlyMessage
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
            disabled={!canUndo || readOnly}
            onClick={() => restoreAndSaveCanvas('undo')}
          >
            ↶
          </button>
          <button
            type="button"
            className="workflow-history-button"
            aria-label="Redo canvas change"
            title="Redo (Ctrl+Y)"
            disabled={!canRedo || readOnly}
            onClick={() => restoreAndSaveCanvas('redo')}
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
            title="Fit workflow to the visible canvas"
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
            {readOnlyMessage}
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
          onNodePointerDown={handlePalettePointerDown}
        />
        <aside
          className={`workflow-float-panel workflow-right-dock ${rightPanelTab ? '' : 'is-collapsed'}`}
          aria-label="Workflow editor panel"
        >
          <div className="workflow-right-dock-bar">
            <button
              type="button"
              aria-pressed={rightPanelTab === 'layers'}
              onClick={() => openRightPanel('layers')}
            >
              <Icon name="layers" size={15} /> Layers
            </button>
            {selectedNode && (
              <button
                type="button"
                aria-pressed={rightPanelTab === 'node'}
                onClick={() => openRightPanel('node')}
              >
                <Icon name="settings" size={15} /> Node
              </button>
            )}
            <button
              type="button"
              aria-pressed={rightPanelTab === 'tasks'}
              onClick={() => openRightPanel('tasks')}
            >
              <Icon name="grid" size={15} /> Tasks
            </button>
            {selectedEdge && (
              <button
                type="button"
                aria-pressed={rightPanelTab === 'connection'}
                onClick={() => openRightPanel('connection')}
              >
                Connection
              </button>
            )}
            {collaborators.length > 0 && (
              <button
                type="button"
                title="Online collaborators"
                aria-label={`Online collaborators: ${collaborators.length}`}
                aria-pressed={rightPanelTab === 'online'}
                onClick={() => openRightPanel('online')}
              >
                <Icon name="user" size={14} /> {collaborators.length}
              </button>
            )}
            {rightPanelTab && (
              <button
                className="workflow-panel-toggle"
                type="button"
                aria-label="Collapse editor panel"
                title="Collapse editor panel"
                onClick={() => openRightPanel(null)}
              >
                <Icon name="chevron" size={15} />
              </button>
            )}
          </div>
          {rightPanelTab === 'online' && (
            <WorkflowCollaborators editors={collaborators} nodes={nodes} onLocate={centerCanvasOnNode} />
          )}
          {rightPanelTab === 'layers' && (
            <div className="workflow-node-layer-list">
              {layerNodes.map((node, index) => {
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
                      setLayerPanelCollapsed(true)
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
          {rightPanelTab === 'tasks' && (
            <div className="workflow-task-list" aria-label="Tasks related to you">
              <div className="workflow-task-list-heading">
                <strong>Your tasks</strong>
                <button
                  type="button"
                  disabled={userTasksLoading}
                  onClick={() => {
                    setUserTasks([])
                    setUserTasksCursor('')
                    void loadUserTasks()
                  }}
                >
                  Refresh
                </button>
              </div>
              {userTasksError && <p className="workflow-task-list-error" role="alert">{userTasksError}</p>}
              {userTasksLoading && !userTasks.length && <p className="workflow-node-layer-empty">Loading tasks…</p>}
              {!userTasksLoading && !userTasksError && !userTasks.length && (
                <p className="workflow-node-layer-empty">No pending tasks assigned to you.</p>
              )}
              {userTasks.map((task) => (
                <button
                  className="workflow-task-list-item"
                  key={task.id}
                  type="button"
                  onClick={() => openTaskDetail(task.id)}
                >
                  <div className="workflow-task-list-item-heading">
                    <strong title={task.title}>{task.title}</strong>
                    <span className={`workspace-task-status status-${task.status}`}>
                      {taskResponseStatus(task)}
                    </span>
                  </div>
                  <small>
                    {task.assigned_to === viewportUserId ? 'Assigned to you' : 'Your review'}
                    {' · '}
                    {(task.task_type || 'general_task').replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())}
                  </small>
                </button>
              ))}
              {userTasksHasMore && (
                <button
                  className="workflow-task-list-more"
                  type="button"
                  disabled={userTasksLoading || !userTasksCursor}
                  onClick={() => void loadUserTasks(userTasksCursor)}
                >
                  {userTasksLoading ? 'Loading…' : 'Load more tasks'}
                </button>
              )}
            </div>
          )}
          {rightPanelTab === 'node' && (
            <WorkflowNodeInspector
              docked
              workflowId={workflowId}
              workspaceId={workspaceId}
              node={inspectorNode}
              definition={selectedDefinition}
              nodes={currentCanvas.nodes}
              edges={currentCanvas.edges}
              nodeDefinitions={definitions}
              workflowInputs={currentCanvas.inputs}
              testRun={testRun}
              saving={saving}
              readOnly={readOnly}
              flushPendingRef={inspectorFlushRef}
              previewEvents={parameterPreviewEvents}
              onCommit={saveCanvasImmediately}
              canUseCredentials={canUseCredentials}
              canListAiConnections={canListAiConnections}
              onSave={updateNode}
              onDelete={requestDeleteNode}
            />
          )}
          {rightPanelTab === 'connection' && (
            <aside
              className="workflow-edge-inspector"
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
        </aside>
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
      {taskDetailId && (
        <DialogShell
          title="Task details"
          backdropClassName="workspace-action-backdrop task-detail-backdrop"
          dialogClassName="workspace-action-dialog task-detail-window workflow-task-detail-window"
          onClose={closeTaskDetail}
        >
          {taskDetailLoading ? (
            <div className="task-window-loading" role="status">Loading task details…</div>
          ) : taskDetailError ? (
            <div className="task-window-loading">
              <p className="form-alert" role="alert">{taskDetailError}</p>
              <button className="button button-outline" type="button" onClick={() => openTaskDetail(taskDetailId)}>
                Retry
              </button>
            </div>
          ) : taskDetail && (
            <div className="workspace-task-detail">
              <div className="task-window-hero">
                <div className="task-window-title">
                  <span className="task-window-eyebrow">
                    {taskDetail.input_request ? 'Input request' : taskDetail.approval ? 'Approval request' : `Workflow · Version ${taskDetail.workflow_version}`}
                  </span>
                  <h3>{taskDetail.title}</h3>
                  <span className={`workspace-task-status status-${taskDetail.status}`}>
                    {taskResponseStatus(taskDetail)}
                  </span>
                </div>
              </div>
              {taskHasHistory && (
              <div className="task-window-tabs" role="tablist" aria-label="Task details">
                {['overview', 'executions', 'submissions'].map((tab) => (
                  <button
                    key={tab}
                    id={`workflow-task-tab-${tab}`}
                    type="button"
                    role="tab"
                    aria-selected={taskDetailTab === tab}
                    aria-controls="workflow-task-detail-panel"
                    onClick={() => setTaskDetailTab(tab)}
                  >
                    {tab.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())}
                    {tab === 'submissions' && <span>{taskDetail.submissions?.length || 0}</span>}
                  </button>
                ))}
              </div>
              )}
              <div
                className="task-window-body"
                id={taskHasHistory ? 'workflow-task-detail-panel' : undefined}
                role={taskHasHistory ? 'tabpanel' : undefined}
                aria-labelledby={taskHasHistory ? `workflow-task-tab-${taskDetailTab}` : undefined}
                tabIndex={0}
              >
                {taskDetailTab === 'overview' && (
                  <section className="task-overview-panel">
                    <p className="task-window-description">
                      {taskDetail.description || 'No description provided.'}
                    </p>
                    <dl className="task-window-meta">
                      <div><dt>Task type</dt><dd>{titleCase(taskDetail.task_type || 'general_task')}</dd></div>
                      <div><dt>Priority</dt><dd>{titleCase(taskDetail.priority)}</dd></div>
                      <div><dt>Due date</dt><dd>{formatDateTime(taskDetail.due_at, 'No due date')}</dd></div>
                      <div><dt>Workflow version</dt><dd>v{taskDetail.workflow_version}</dd></div>
                      <div><dt>Created</dt><dd>{formatDateTime(taskDetail.created_at)}</dd></div>
                      <div><dt>Updated</dt><dd>{formatDateTime(taskDetail.updated_at)}</dd></div>
                    </dl>
                    <TaskResponseActions key={taskDetail.id} task={taskDetail} onTaskUpdated={updateTaskDetail} />
                    {taskDetail.completion_comment && (
                      <div className="workspace-task-completion-comment">
                        <strong>{taskDetail.task_type === 'review' ? 'Review message' : 'Completion comments'}</strong>
                        <p>{taskDetail.completion_comment}</p>
                      </div>
                    )}
                    {typeof taskDetail.decision_approved === 'boolean' && (
                      <div className="workspace-task-completion-comment">
                        <strong>Decision</strong>
                        <p>{taskDetail.decision_approved ? 'Approved' : 'Rejected'}</p>
                      </div>
                    )}
                    {taskDetail.task_type === 'file_upload' && (
                      <section className="task-tools-section">
                        <h4>Uploaded files</h4>
                        {taskDetail.attachments?.length ? taskDetail.attachments.map((file) => (
                          <div className="task-attachment-row" key={file.id}>
                            <strong>{file.filename}</strong>
                            <small>{Math.ceil(file.size / 1024)} KB</small>
                          </div>
                        )) : <p>No files uploaded yet.</p>}
                      </section>
                    )}
                  </section>
                )}
                {taskDetailTab === 'executions' && (
                  <section className="task-tools-section">
                    <h4>Execution history</h4>
                    {taskDetailExecutions.length ? taskDetailExecutions.map((execution) => (
                      <div className="task-execution-row" key={execution.id}>
                        <span>{new Intl.DateTimeFormat('en-GB', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(execution.created_at))}</span>
                        <strong>{execution.status.replaceAll('_', ' ')}</strong>
                      </div>
                    )) : <p>No executions yet.</p>}
                  </section>
                )}
                {taskDetailTab === 'submissions' && (
                  <section className="task-submissions-panel">
                    {taskDetail.submissions?.length ? taskDetail.submissions.map((submission, index) => (
                      <div className="workspace-task-submission" key={submission.execution_id}>
                        <div className="task-submission-heading">
                          <strong>Submission {index + 1}</strong>
                          <span>{submission.approved === true ? 'Approved' : submission.approved === false ? 'Changes requested' : 'Awaiting review'}</span>
                        </div>
                        <p>{submission.result}</p>
                        {submission.feedback && <small>Reviewer feedback: {submission.feedback}</small>}
                      </div>
                    )) : <p>No submissions yet.</p>}
                  </section>
                )}
                {taskDetailTab === 'overview' && !taskDetail.approval && !taskDetail.input_request && (
                  <WorkflowBuilderTaskActionForm
                    task={taskDetail}
                    executionRevision={executionRevision}
                    onTaskUpdated={updateTaskDetail}
                    onViewWorkflow={onViewTaskWorkflow}
                  />
                )}
              </div>
              <div className="task-window-footer">
                <small>Revision {taskDetail.revision}</small>
                <button className="button button-subtle button-compact" type="button" onClick={closeTaskDetail}>Done</button>
              </div>
            </div>
          )}
        </DialogShell>
      )}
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
