import { useEffect, useRef, useState } from 'react'
import { api } from '../api'

export function useWorkflowPresence(workflowId, nodeId, enabled) {
  const [presence, setPresence] = useState(null)
  const selected = useRef(nodeId)
  selected.current = nodeId

  useEffect(() => {
    if (!enabled || !workflowId) return
    const controller = new AbortController()
    let timer
    const heartbeat = async () => {
      try {
        const response = await api(`/api/workflows/${encodeURIComponent(workflowId)}/canvas/presence`, {
          method: 'PUT',
          signal: controller.signal,
          body: JSON.stringify({ node_id: selected.current?.startsWith('local-') ? null : selected.current || null }),
        })
        if (!controller.signal.aborted) setPresence({ ...response, workflowId })
      } catch {
        if (!controller.signal.aborted) setPresence(null)
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(heartbeat, 2500)
      }
    }
    void heartbeat()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [workflowId, enabled])

  return enabled && presence?.workflowId === workflowId ? presence : null
}
