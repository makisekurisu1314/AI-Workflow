import { useEffect, useRef, useState } from 'react'
import { api } from '../api'

export function taskVersionPath(workflowId, version) {
  if (!workflowId || !version) return ''
  return `/api/workflows/${encodeURIComponent(workflowId)}/versions/${encodeURIComponent(version)}`
}

export function useTaskAssignmentRequirements(paths) {
  const cache = useRef(new Map())
  const [requirements, setRequirements] = useState({})
  const key = JSON.stringify([...new Set(paths.filter(Boolean))].sort())

  useEffect(() => {
    const controller = new AbortController()
    const queue = JSON.parse(key).filter((path) => !cache.current.has(path))
    async function load() {
      while (queue.length && !controller.signal.aborted) {
        const path = queue.shift()
        setRequirements((current) => ({ ...current, [path]: undefined }))
        let requiresCredentials = null
        try {
          const version = await api(path, { signal: controller.signal })
          if (Array.isArray(version?.credential_ids)) requiresCredentials = version.credential_ids.length > 0
        } catch {
          // Keep assignment closed until its published version can be verified.
        }
        if (controller.signal.aborted) return
        if (requiresCredentials !== null) cache.current.set(path, requiresCredentials)
        setRequirements((current) => ({ ...current, [path]: requiresCredentials }))
      }
    }
    for (let worker = 0, count = Math.min(queue.length, 4); worker < count; worker += 1) void load()
    return () => controller.abort()
  }, [key])

  return requirements
}

export function assignmentCredentialHint(requirement) {
  if (requirement === true) return 'This workflow uses credentials. Only members with Use credentials permission can be assigned.'
  if (requirement === null) return 'Could not check workflow credential requirements. Reselect the workflow or reopen the task to try again.'
  if (requirement === undefined) return 'Checking workflow credential requirements…'
  return ''
}
