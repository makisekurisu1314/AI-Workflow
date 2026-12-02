import React, { useEffect, useState } from 'react'
import { api } from '../api'
import { formatDateTime } from '../utils/format'
import { FormFeedback } from './FormFeedback'
import { Icon } from './Icon'

export function WorkflowVersionList({ workflowId, publishedVersion, onOpenVersion, revision }) {
  const [result, setResult] = useState(null)

  useEffect(() => {
    const controller = new AbortController()
    const limit = 100
    const path = `/api/workflows/${encodeURIComponent(workflowId)}/versions?limit=${limit}`
    async function load() {
      const versions = []
      let batch = await api(path, { signal: controller.signal })
      while (batch?.length) {
        versions.push(...batch)
        const oldest = batch.at(-1).version
        if (batch.length < limit || oldest <= 1) break
        batch = await api(`${path}&before=${encodeURIComponent(oldest)}`, { signal: controller.signal })
      }
      if (!controller.signal.aborted) setResult({ workflowId, versions })
    }
    load().catch((cause) => {
      if (!controller.signal.aborted) setResult({ workflowId, error: cause.message || 'Could not load workflow versions.' })
    })
    return () => controller.abort()
  }, [workflowId, revision])

  const current = result?.workflowId === workflowId ? result : null
  return (
    <div className="workflow-activity-content" role="region" aria-label="Workflow versions" tabIndex={0}>
      {!current && <p className="workflow-activity-message muted">Loading versions…</p>}
      <FormFeedback error={current?.error} />
      {current?.versions?.length === 0 && <p className="workflow-activity-message muted">No published versions yet.</p>}
      {!!current?.versions?.length && (
        <ul className="workflow-activity-list">
          {current.versions.map((item) => (
            <li key={item.version}>
              <button className="workflow-activity-row" type="button" onClick={() => onOpenVersion({
                workflow_id: workflowId,
                workflow_version: item.version,
              })}>
                <span className="workflow-activity-copy">
                  <span className="workflow-version-title">
                    <strong>Version {item.version}</strong>
                    {item.version === publishedVersion && (
                      <span className="status-badge status-live">Current</span>
                    )}
                  </span>
                  <small>Published by {item.published_by_name || 'Unknown publisher'}</small>
                  <small>{item.version_note || 'No version note'}</small>
                </span>
                <time dateTime={item.published_at}>{formatDateTime(item.published_at)}</time>
                <Icon name="chevron" size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
