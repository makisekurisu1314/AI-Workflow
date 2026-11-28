import React, { useState } from 'react'
import { Icon } from './Icon'
import { DialogShell } from './DialogShell'
import { formatDate, formatTime, humanizeKind } from '../utils/format'

export function WorkspaceActivityDialog({
  items = [],
  workspaces = [],
  loading = false,
  partialError = false,
  onClose,
}) {
  const [workspaceFilter, setWorkspaceFilter] = useState('all')
  const visibleItems =
    workspaceFilter === 'all'
      ? items
      : items.filter((item) => item.workspace_id === workspaceFilter)

  return (
    <DialogShell
      title="All workspace activity"
      onClose={onClose}
      backdropClassName="workspace-action-backdrop home-activity-backdrop"
      dialogClassName="workspace-action-dialog home-activity-dialog"
    >
      <div className="home-activity-content">
        <div className="home-activity-toolbar">
          <label className="form-field">
            <span>Workspace</span>
            <select
              className="form-control form-control-compact"
              value={workspaceFilter}
              onChange={(event) => setWorkspaceFilter(event.target.value)}
            >
              <option value="all">All workspaces</option>
              {workspaces.map((workspace) => (
                <option value={workspace.id} key={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </select>
          </label>
          <span className="home-activity-count">
            {visibleItems.length}{' '}
            {visibleItems.length === 1 ? 'activity' : 'activities'}
          </span>
        </div>
        {partialError && (
          <p className="home-activity-notice" role="status">
            Activity from some workspaces could not be loaded.
          </p>
        )}
        <div className="home-activity-list">
          {visibleItems.map((item) => {
            const detail =
              item.operation ||
              [item.resource_type?.replaceAll('_', ' '), item.resource_id]
                .filter(Boolean)
                .join(' · ')
            return (
              <article
                className="home-activity-row"
                key={`${item.workspace_id}:${item.id}`}
              >
                <span className="activity-icon">
                  <Icon
                    name={
                      item.kind.toLowerCase().includes('execution')
                        ? 'clock'
                        : 'spark'
                    }
                  />
                </span>
                <div className="home-activity-row-main">
                  <div className="home-activity-title-line">
                    <strong>
                      {humanizeKind(item.kind.replaceAll('.', '_'))}
                    </strong>
                    <span
                      className={`home-activity-outcome is-${item.outcome || 'success'}`}
                    >
                      {item.outcome || 'success'}
                    </span>
                  </div>
                  <p>{detail || 'Workspace activity'}</p>
                  <small>
                    {item.actor_name || 'Unknown'} ·{' '}
                    {item.workspace_name || 'Workspace'} ·{' '}
                    {formatDate(item.created_at)} at{' '}
                    {formatTime(item.created_at)}
                  </small>
                </div>
              </article>
            )
          })}
          {!visibleItems.length && (
            <div className="reference-empty">
              {loading
                ? 'Loading workspace activity…'
                : 'No activity found for this workspace.'}
            </div>
          )}
        </div>
      </div>
    </DialogShell>
  )
}
