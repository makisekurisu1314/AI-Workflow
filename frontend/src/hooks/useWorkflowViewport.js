import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { clearWorkflowViewport, fitWorkflowViewport, readWorkflowViewport, writeWorkflowViewport } from '../utils/workflowViewport'

const initialViewport = { zoom: 1, pan: { x: 0, y: 0 } }

export function useWorkflowViewport({ key, stageRef, ready, nodes }) {
  const [state, setState] = useState(() => ({ key, view: readWorkflowViewport(key) }))
  const view = state.key === key ? state.view : null
  const latestView = useRef(null)
  const { zoom, pan } = view ?? initialViewport

  const update = useCallback((change) => {
    setState((current) => ({
      key,
      view: change((current.key === key ? current.view : null) ?? initialViewport),
    }))
  }, [key])

  const setZoom = useCallback((zoom) => update((current) => ({ ...current, zoom })), [update])
  const setPan = useCallback((value) => update((current) => ({
    ...current, pan: typeof value === 'function' ? value(current.pan) : value,
  })), [update])

  const fit = useCallback((items) => {
    const viewport = fitWorkflowViewport(stageRef.current, items, window.innerWidth <= 520)
    if (!viewport) return false
    setState({ key, view: viewport })
    return true
  }, [key, stageRef])

  useLayoutEffect(() => {
    if (state.key !== key) setState({ key, view: null })
  }, [key, state.key])

  useLayoutEffect(() => {
    if (state.key !== key || view || !ready) return
    const stage = stageRef.current
    if (!stage || fit(nodes)) return
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (fit(nodes)) observer.disconnect()
    })
    observer.observe(stage)
    return () => observer.disconnect()
  }, [key, state.key, view, ready, nodes, stageRef, fit])

  useLayoutEffect(() => {
    latestView.current = view
  }, [key, view])
  useLayoutEffect(() => {
    if (!key) return
    clearWorkflowViewport()
    const save = () => writeWorkflowViewport(key, latestView.current)
    window.addEventListener('pagehide', save)
    return () => window.removeEventListener('pagehide', save)
  }, [key])

  return { zoom, pan, setZoom, setPan, fit }
}
