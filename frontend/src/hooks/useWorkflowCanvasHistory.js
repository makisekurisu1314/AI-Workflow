import { useCallback, useRef, useState } from 'react'
import { copyCanvas, sameCanvasContent } from '../utils/workflowCanvasGeometry'

export function useWorkflowCanvasHistory({
  canvas,
  readOnly,
  saving,
  setHasUnsavedChanges,
  setSelectedNodeId,
  setSelectedNodeIds,
  setSelectedEdgeId,
  setPendingConnection,
  setNodeToDelete,
  setEdgeToDelete,
  setError,
}) {
  const baselineCanvasRef = useRef(canvas)
  const currentCanvasRef = useRef(canvas)
  const undoStackRef = useRef([])
  const redoStackRef = useRef([])
  const [currentCanvas, setCurrentCanvas] = useState(canvas)
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)

  const clearCanvasHistory = useCallback(() => {
    undoStackRef.current = []
    redoStackRef.current = []
    setCanUndo(false)
    setCanRedo(false)
  }, [])

  const updateCanvasDirtyState = useCallback(
    (nextCanvas) => {
      setHasUnsavedChanges(
        !sameCanvasContent(baselineCanvasRef.current, nextCanvas),
      )
    },
    [setHasUnsavedChanges],
  )

  const applyCanvasChange = useCallback(
    (nextCanvas) => {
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
      setError('')
    },
    [updateCanvasDirtyState, setError],
  )

  const restoreCanvasHistory = useCallback(
    (direction) => {
      if (readOnly || saving) return
      const source = direction === 'undo' ? undoStackRef : redoStackRef
      const destination = direction === 'undo' ? redoStackRef : undoStackRef
      if (!source.current.length) return
      destination.current.push(copyCanvas(currentCanvasRef.current))
      const snapshot = source.current.pop()
      const nextCanvas = { ...baselineCanvasRef.current, nodes: snapshot.nodes, edges: snapshot.edges }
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
    },
    [
      readOnly,
      saving,
      updateCanvasDirtyState,
      setSelectedNodeId,
      setSelectedNodeIds,
      setSelectedEdgeId,
      setPendingConnection,
      setNodeToDelete,
      setEdgeToDelete,
      setError,
    ],
  )

  return {
    baselineCanvasRef,
    currentCanvasRef,
    currentCanvas,
    setCurrentCanvas,
    canUndo,
    canRedo,
    clearCanvasHistory,
    applyCanvasChange,
    restoreCanvasHistory,
  }
}
