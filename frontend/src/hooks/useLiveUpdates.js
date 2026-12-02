import { useEffect, useState } from 'react'
import { apiStream } from '../api'

const topics = ['inbox', 'activity', 'executions', 'dashboard', 'tasks', 'workflows', 'members', 'credentials', 'webhooks']
const related = {
  execution_finished: ['executions', 'dashboard', 'tasks', 'activity'],
  workflows: ['workflows', 'activity'],
  members: ['members', 'activity'],
  credentials: ['credentials', 'activity'],
}
const workspaceTopics = topics.filter((topic) => topic !== 'inbox')

export function useLiveUpdates({ userId, workspaceId }) {
  const [result, setResult] = useState({})

  useEffect(() => {
    if (!userId) return undefined
    const controller = new AbortController()
    const { signal } = controller
    const query = workspaceId ? `?${new URLSearchParams({ workspace_id: workspaceId })}` : ''
    const pending = new Set()
    let flushTimer
    let reconnectTimer
    let connected = false

    function enqueue(changed) {
      if (signal.aborted) return
      changed.forEach((topic) => pending.add(topic))
      if (document.visibilityState === 'hidden' || flushTimer) return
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
      enqueue(workspaceId ? topics : ['inbox'])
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
            } else if (name === 'update') {
              const data = event.match(/^data: *([^\r\n]+)/m)?.[1]
              if (!data) continue
              try {
                const { topic } = JSON.parse(data)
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
      if (document.visibilityState !== 'hidden') catchUp()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      controller.abort()
      clearTimeout(flushTimer)
      clearTimeout(reconnectTimer)
      clearInterval(fallback)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [userId, workspaceId])

  return result.workspaceId === workspaceId ? result.revisions || {} : {}
}
