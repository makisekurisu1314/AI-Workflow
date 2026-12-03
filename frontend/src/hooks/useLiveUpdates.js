import { useEffect, useRef, useState } from 'react'
import { apiStream } from '../api'

const topics = ['inbox', 'activity', 'executions', 'dashboard', 'tasks', 'workflows', 'members', 'credentials', 'webhooks']
const related = {
  execution_finished: ['executions', 'dashboard', 'tasks', 'activity'],
  workflows: ['workflows', 'activity'],
  members: ['members', 'activity'],
  credentials: ['credentials', 'activity'],
}
const workspaceTopics = topics.filter((topic) => topic !== 'inbox')

const workspaceViewTopics = {
  dashboard: ['dashboard', 'activity', 'workflows', 'members'],
  workflows: ['workflows', 'executions', 'activity', 'webhooks'],
  tasks: ['tasks', 'executions', 'members'],
  activity: ['activity'],
  members: ['members'],
  credentials: ['credentials'],
  settings: [],
  notifications: [],
  editor: ['workflows', 'executions', 'activity', 'webhooks'],
}

export function useLiveUpdates({ userId, workspaceId, workflowId, view, onParameterPreview }) {
  const [result, setResult] = useState({})
  const [canvasEvent, setCanvasEvent] = useState(null)
  const viewRef = useRef(view)
  viewRef.current = view
  const previewCallback = useRef(onParameterPreview)
  previewCallback.current = onParameterPreview

  useEffect(() => {
    if (!userId) return undefined
    const controller = new AbortController()
    const { signal } = controller
    const params = new URLSearchParams()
    if (workspaceId) params.set('workspace_id', workspaceId)
    if (workspaceId && workflowId) params.set('workflow_id', workflowId)
    const query = params.size ? `?${params}` : ''
    const pending = new Set()
    let flushTimer
    let reconnectTimer
    let connected = false

    function enqueue(changed) {
      if (signal.aborted) return
      changed.forEach((topic) => pending.add(topic))
      if (!pending.size || document.visibilityState === 'hidden' || flushTimer) return
      flushTimer = setTimeout(() => {
        flushTimer = undefined
        if (signal.aborted || document.visibilityState === 'hidden') return
        const batch = [...pending]
        pending.clear()
        setResult((current) => {
          const revisions = { ...current.revisions }
          for (const topic of batch) revisions[topic] = (revisions[topic] || 0) + 1
          return { workspaceId, revisions }
        })
      }, 180)
    }

    function catchUp() {
      enqueue(workspaceId ? ['inbox', ...(workspaceViewTopics[viewRef.current] || workspaceTopics)] : ['inbox'])
    }

    async function connect() {
      let reader
      try {
        const response = await apiStream(`/api/updates/stream${query}`, { signal })
        reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        while (!signal.aborted) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const events = buffer.split(/\r?\n\r?\n/)
          buffer = events.pop() || ''
          for (const event of events) {
            const name = event.match(/^event: *([^\r\n]+)/m)?.[1]
            if (name === 'ready') {
              connected = true
              catchUp()
            } else if (name === 'update' || name === 'canvas_update' || name === 'parameter_preview') {
              const data = event.match(/^data: *([^\r\n]+)/m)?.[1]
              if (!data) continue
              try {
                const eventData = JSON.parse(data)
                if (name === 'parameter_preview') {
                  if (!signal.aborted && workflowId && eventData.workflow_id === workflowId && eventData.actor_id !== userId) {
                    previewCallback.current?.(eventData)
                  }
                  continue
                }
                if (name === 'canvas_update') {
                  if (workspaceId && workflowId && eventData.workflow_id === workflowId) {
                    setCanvasEvent((current) => current?.workspaceId === workspaceId
                      && current.event.workflow_id === workflowId && current.event.revision >= eventData.revision
                      ? current : { workspaceId, event: eventData })
                  }
                  continue
                }
                const { topic } = eventData
                if (topic === 'inbox') enqueue(['inbox'])
                else if (workspaceId && Object.hasOwn(related, topic)) enqueue(related[topic])
                else if (workspaceId && workspaceTopics.includes(topic)) enqueue([topic])
              } catch {
                // Ignore malformed events without disconnecting the stream.
              }
            }
          }
        }
      } catch {
        // A single fallback covers all surfaces while the connection is unavailable.
      } finally {
        reader?.releaseLock()
        connected = false
        if (!signal.aborted) reconnectTimer = setTimeout(connect, 5000)
      }
    }

    void connect()
    const fallback = setInterval(() => {
      if (!connected && document.visibilityState !== 'hidden') catchUp()
    }, 15000)
    function onVisible() {
      if (document.visibilityState === 'hidden') return
      if (connected) enqueue([])
      else catchUp()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      controller.abort()
      clearTimeout(flushTimer)
      clearTimeout(reconnectTimer)
      clearInterval(fallback)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [userId, workspaceId, workflowId])

  const revisions = result.workspaceId === workspaceId ? result.revisions : undefined
  const canvasUpdate = canvasEvent && canvasEvent.workspaceId === workspaceId && canvasEvent.event.workflow_id === workflowId
    ? canvasEvent.event : undefined
  return canvasUpdate ? { ...revisions, canvasUpdate } : revisions || {}
}
