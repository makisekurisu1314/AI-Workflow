import React from 'react'
import { formatDateTime, humanizeKind } from '../utils/format'
import { FormFeedback } from './FormFeedback'

export function WorkflowActivityList({
  activity = [],
  loading = false,
  error,
}) {
  return (
    <div className="workflow-activity-content" role="region" aria-label="Workflow activity" tabIndex={0}>
      {loading && <p className="workflow-activity-message muted">Loading activity…</p>}
      <FormFeedback error={error} />
      {!loading && !error && !activity.length && (
        <p className="workflow-activity-message muted">No activity recorded for this workflow yet.</p>
      )}
      {!!activity.length && (
        <ul className="workflow-activity-list">
          {activity.map((item) => {
            const isPublication = item.kind === 'workflow.published' && item.outcome === 'success' && item.workflow_version != null
            return (
              <li key={item.id}>
                <div className="workflow-activity-row">
                  <span className="workflow-activity-copy">
                    <strong>{isPublication ? `Version ${item.workflow_version} published` : humanizeKind(item.kind.replaceAll('.', '_'))}</strong>
                    <small>{[item.actor_name, item.outcome !== 'success' && humanizeKind(item.outcome)].filter(Boolean).join(' · ')}</small>
                  </span>
                  <time dateTime={item.created_at}>{formatDateTime(item.created_at)}</time>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
