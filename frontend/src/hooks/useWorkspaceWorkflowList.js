import { useEffect, useState } from 'react'
import { useDashboardRequest } from './useWorkspaceDashboard'

export function useWorkspaceWorkflowList({ workspaceId, active, page, limit, search, folder, revision }) {
  const [settledSearch, setSettledSearch] = useState(search)
  useEffect(() => {
    const timeout = setTimeout(() => setSettledSearch(search), search ? 200 : 0)
    return () => clearTimeout(timeout)
  }, [search])

  const base = `/api/workspaces/${encodeURIComponent(workspaceId)}`
  const query = new URLSearchParams({ page, limit })
  if (search) query.set('search', search)
  if (folder !== 'all') query.set('folder_id', folder)
  const result = useDashboardRequest(
    active && settledSearch === search ? `${base}/workflows?${query}` : null, revision,
  )
  const overview = useDashboardRequest(
    active ? `${base}/workflow-overview?counts_only=true` : null, revision,
  )?.value
  return { result, overview }
}
