import { api } from '../api'

export async function listWorkflowVersions(workflowId, signal) {
  const limit = 100
  const path = `/api/workflows/${encodeURIComponent(workflowId)}/versions?limit=${limit}`
  const versions = []
  let before
  while (!signal.aborted) {
    const page = await api(before ? `${path}&before=${before}` : path, { signal })
    if (!page?.length) break
    versions.push(...page)
    const oldest = page.at(-1).version
    if (page.length < limit || oldest <= 1 || (before && oldest >= before)) break
    before = oldest
  }
  return versions
}
