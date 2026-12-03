import { useEffect, useRef, useState } from 'react'
import { api } from '../api'

const PREVIEW_INTERVAL = 150
const PREVIEW_TTL = 5000

export function useParameterPreview(events, workflowId, nodeId, enabled) {
  const [previews, setPreviews] = useState({})
  const publish = useRef(null)

  useEffect(() => {
    setPreviews({})
    if (!events || !enabled || !workflowId || !nodeId || nodeId.startsWith('local-')) return
    const controller = new AbortController()
    const { signal } = controller
    const pending = new Map()
    const expiry = new Map()
    let scheduled
    let running = false
    let lastSent = -Infinity

    function schedule() {
      if (signal.aborted || running || scheduled !== undefined || !pending.size) return
      const wait = Math.max(0, PREVIEW_INTERVAL - (Date.now() - lastSent))
      scheduled = setTimeout(send, wait)
    }

    async function send() {
      scheduled = undefined
      if (signal.aborted || !pending.size) return
      const [field, text] = pending.entries().next().value
      pending.delete(field)
      running = true
      lastSent = Date.now()
      try {
        await api(`/api/workflows/${encodeURIComponent(workflowId)}/canvas/parameter-preview`, {
          method: 'POST', signal, body: JSON.stringify({ node_id: nodeId, field, text }),
        })
      } catch {
        // Preview availability has no bearing on saving the draft.
      } finally {
        running = false
        schedule()
      }
    }

    function receive({ detail }) {
      if (detail.workflow_id !== workflowId || detail.node_id !== nodeId) return
      const { actor_id: actorId, field, text } = detail
      const key = JSON.stringify([field, actorId])
      clearTimeout(expiry.get(key))
      function remove() {
        expiry.delete(key)
        setPreviews((current) => {
          if (!current[field]?.[actorId]) return current
          const { [actorId]: removed, ...others } = current[field]
          return { ...current, [field]: others }
        })
      }
      if (text === null) {
        remove()
        return
      }
      setPreviews((current) => ({
        ...current,
        [field]: { ...current[field], [actorId]: detail },
      }))
      expiry.set(key, setTimeout(remove, PREVIEW_TTL))
    }

    publish.current = (field, text) => {
      if (text !== null && new TextEncoder().encode(text).length > 8192) return
      pending.set(field, text)
      schedule()
    }
    events.addEventListener('preview', receive)
    return () => {
      controller.abort()
      clearTimeout(scheduled)
      expiry.forEach((timer) => clearTimeout(timer))
      events.removeEventListener('preview', receive)
      publish.current = null
    }
  }, [events, workflowId, nodeId, enabled])

  return { previews, publish }
}
