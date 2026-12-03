import { useEffect, useRef, useState } from 'react'
import { api } from '../api'

const SOLO_HEARTBEAT_MS = 8000
const SHARED_HEARTBEAT_MS = 4000

export function useWorkflowPresence(workflowId, nodeId, enabled) {
  const [presence, setPresence] = useState(null)
  const persistedNode = nodeId?.startsWith('local-') ? null : nodeId || null
  const selected = useRef(persistedNode)
  selected.current = persistedNode
  const send = useRef(null)

  useEffect(() => {
    if (!enabled || !workflowId) return
    const controller = new AbortController()
    const { signal } = controller
    let timer
    let running = false
    let pending = false
    const heartbeat = async () => {
      clearTimeout(timer)
      if (signal.aborted || document.visibilityState === 'hidden') return
      if (running) {
        pending = true
        return
      }
      running = true
      let interval = SOLO_HEARTBEAT_MS
      try {
        const response = await api(`/api/workflows/${encodeURIComponent(workflowId)}/canvas/presence`, {
          method: 'PUT',
          signal,
          body: JSON.stringify({ node_id: selected.current }),
        })
        if (!signal.aborted && document.visibilityState !== 'hidden') {
          setPresence({ ...response, workflowId })
          if (response.editors?.some((editor) => !editor.self)) interval = SHARED_HEARTBEAT_MS
        }
      } catch {
        if (!signal.aborted) setPresence(null)
      } finally {
        running = false
        if (!signal.aborted && document.visibilityState !== 'hidden') {
          if (pending) {
            pending = false
            void heartbeat()
          } else {
            timer = setTimeout(heartbeat, interval)
          }
        }
      }
    }
    function onVisibilityChange() {
      if (document.visibilityState === 'hidden') {
        clearTimeout(timer)
        pending = false
        setPresence(null)
      } else {
        void heartbeat()
      }
    }
    send.current = { heartbeat, node: selected.current }
    document.addEventListener('visibilitychange', onVisibilityChange)
    void heartbeat()
    return () => {
      controller.abort()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      send.current = null
    }
  }, [workflowId, enabled])

  useEffect(() => {
    if (!send.current || send.current.node === persistedNode) return
    send.current.node = persistedNode
    void send.current.heartbeat()
  }, [persistedNode])

  return enabled && presence?.workflowId === workflowId ? presence : null
}
