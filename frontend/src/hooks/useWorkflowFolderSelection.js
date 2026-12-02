import { useCallback, useMemo, useState } from 'react'

export function useWorkflowFolderSelection({ userId, workspaceId }) {
  const key = userId && workspaceId
    ? `workflow-folder:${encodeURIComponent(userId)}:${encodeURIComponent(workspaceId)}`
    : ''
  const [selections, setSelections] = useState({})
  const saved = useMemo(() => {
    if (!key) return 'all'
    try {
      return localStorage.getItem(key) || 'all'
    } catch {
      return 'all'
    }
  }, [key])

  const selectFolder = useCallback((folderId) => {
    if (!key) return
    setSelections((current) => ({ ...current, [key]: folderId }))
    try {
      if (folderId === 'all') localStorage.removeItem(key)
      else localStorage.setItem(key, folderId)
    } catch {
      // The current page can still use the selection.
    }
  }, [key])

  return [selections[key] ?? saved, selectFolder]
}
