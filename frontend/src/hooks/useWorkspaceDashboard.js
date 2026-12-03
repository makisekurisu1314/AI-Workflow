import { useEffect, useRef, useState } from 'react'
import { api } from '../api'

const emptyActivity = []

export function useDashboardRequest(path, revision) {
  const [result, setResult] = useState(null)
  const refresh = useRef(null)
  const previousRevision = useRef(revision)

  useEffect(() => {
    previousRevision.current = revision
    if (!path) return undefined
    const controller = new AbortController()
    const { signal } = controller
    let running = false
    let pending = false

    async function load() {
      if (signal.aborted) return
      if (running) {
        pending = true
        return
      }
      running = true
      try {
        const value = await api(path, { signal })
        if (!signal.aborted) setResult({ path, value, error: '' })
      } catch (error) {
        if (!signal.aborted) {
          setResult((current) => current?.path === path && current.value
            ? current
            : { path, error: error.message })
        }
      } finally {
        running = false
        if (pending) {
          pending = false
          void load()
        }
      }
    }

    refresh.current = load
    void load()
    return () => {
      controller.abort()
      refresh.current = null
    }
  }, [path])

  useEffect(() => {
    if (previousRevision.current === revision) return
    previousRevision.current = revision
    void refresh.current?.()
  }, [revision])

  return result?.path === path ? result : null
}

export function useWorkspaceDashboard(workspaceId, canReadWorkflows, liveUpdates) {
  const activityPath = `/api/workspaces/${encodeURIComponent(workspaceId)}/activity?type=all&page=1&limit=4`
  const query = new URLSearchParams({ workspace_id: workspaceId, period: 'month', interval: 'day' })
  const activity = useDashboardRequest(activityPath, liveUpdates.activity)
  const trendResult = useDashboardRequest(canReadWorkflows ? `/api/analytics/executions/trend?${query}` : null, liveUpdates.dashboard)
  const workflowOverview = useDashboardRequest(canReadWorkflows ? `/api/workspaces/${encodeURIComponent(workspaceId)}/workflow-overview` : null, liveUpdates.workflows)
  return {
    trendResult,
    workflowOverview,
    recentActivity: { items: activity?.value?.items || emptyActivity, loading: !activity, error: activity?.error },
  }
}
