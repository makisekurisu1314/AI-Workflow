import { api } from '../api.js'
import { createRequestKey } from '../utils/requestKey.js'

export function pollExecutionUpdates(update, interval = 5000) {
  const controller = new AbortController()
  const page = globalThis.document
  let timer
  let pending = false
  let finished = false

  async function tick() {
    clearTimeout(timer)
    if (page?.hidden || pending || finished || controller.signal.aborted) return
    pending = true
    try {
      finished = (await update(controller.signal)) === false
    } finally {
      pending = false
      if (!page?.hidden && !finished && !controller.signal.aborted)
        timer = setTimeout(tick, interval)
    }
  }

  page?.addEventListener('visibilitychange', tick)
  void tick()
  return () => {
    controller.abort()
    clearTimeout(timer)
    page?.removeEventListener('visibilitychange', tick)
  }
}

export async function fetchExecutionMetrics(id, { signal } = {}) {
  const path = `/api/executions/${encodeURIComponent(id)}`
  const results = await Promise.allSettled([
    api(`${path}/progress`, { signal }),
    api(`${path}/analysis`, { signal }),
  ])
  const failed = results.find((result) => result.status === 'rejected')
  return {
    progress: results[0].status === 'fulfilled' ? results[0].value : null,
    analysis: results[1].status === 'fulfilled' ? results[1].value : null,
    error: failed
      ? failed.reason?.message || 'Could not load execution metrics.'
      : '',
  }
}

export function cancelExecution(execution) {
  return api(`/api/executions/${encodeURIComponent(execution.id)}/cancel`, {
    method: 'POST',
    body: JSON.stringify({ revision: execution.revision }),
  })
}

export function retryExecution(execution, taskRevision) {
  return api(`/api/executions/${encodeURIComponent(execution.id)}/retry`, {
    method: 'POST',
    body: JSON.stringify({
      revision: execution.revision,
      request_key: createRequestKey(),
      ...(execution.task_id ? { task_revision: taskRevision } : {}),
    }),
  })
}
