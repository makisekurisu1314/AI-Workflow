import React from 'react'
import { formatDateTime } from '../utils/format'
import { FormFeedback } from './FormFeedback'

export function WorkflowActivityList({
  workflowId,
  activity = [],
  versions = [],
  loading = false,
  error,
  onOpenVersion,
}) {
  return (
    <div className="workflow-history-content">
      {loading && <p className="muted">Loading activity...</p>}
      <FormFeedback error={error} />
      {!loading && !error && !activity.length && !versions.length && (
        <p className="muted">No activity recorded for this workflow yet.</p>
      )}
      {!!activity.length && (
        <div className="workflow-history-list">
          {activity.map((item) => (
            <article className="workflow-history-item" key={item.id}>
              <div>
                <strong>{item.title}</strong>
                <small>
                  {item.detail} · {formatDateTime(item.created_at)}
                </small>
              </div>
            </article>
          ))}
        </div>
      )}
      {!!versions.length && (
        <div className="workflow-history-list">
          {versions.map((item) => (
            <button
              type="button"
              className="workflow-history-item workflow-history-item-clickable"
              key={item.version}
              onClick={() =>
                onOpenVersion?.({
                  workflow_id: workflowId,
                  workflow_version: item.version,
                })
              }
            >
              <div>
                <strong>
                  Version {item.version} · {item.name} published
                </strong>
                <small>
                  Draft revision {item.source_revision} ·{' '}
                  {formatDateTime(item.published_at)}
                </small>
                {item.version_note && <p>{item.version_note}</p>}
              </div>
              <span className="status-badge status-live">Published</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
