import { useEffect, useState } from 'react'
import { api } from '../api'

import { listById } from '../services/listById'

export function useWorkspaceStats(workspaces) {
  const [workspaceStats, setWorkspaceStats] = useState({})

  useEffect(() => {
    let active = true

    async function loadStats() {
      const results = await Promise.all(
        workspaces.map(async (workspace) => {
          let membership = null
          try {
            membership = await api(
              `/api/workspaces/${encodeURIComponent(workspace.id)}/members/me`,
            )
          } catch {
            return [
              workspace.id,
              { members: null, workflows: null, owner: null, membership: null },
            ]
          }

          const permissions = membership?.permissions || []
          const canReadMembers =
            membership?.is_owner || permissions.includes('members.read')
          const canReadWorkflows =
            membership?.is_owner || permissions.includes('workflows.read')
          const requests = await Promise.all([
            canReadMembers
              ? listById(
                  `/api/workspaces/${encodeURIComponent(workspace.id)}/members`, undefined, 'user_id',
                ).catch(() => null)
              : Promise.resolve(null),
            canReadWorkflows
              ? listById(
                  `/api/workspaces/${encodeURIComponent(workspace.id)}/workflows`,
                ).catch(() => null)
              : Promise.resolve(null),
          ])

          const [members, workflows] = requests
          const owner = members?.find(
            (member) => member.role?.toLowerCase() === 'owner',
          )

          return [workspace.id, { members, workflows, owner, membership }]
        }),
      )

      if (active) setWorkspaceStats(Object.fromEntries(results))
    }

    setWorkspaceStats({})
    if (workspaces.length) loadStats()

    return () => {
      active = false
    }
  }, [workspaces])

  return workspaceStats
}
