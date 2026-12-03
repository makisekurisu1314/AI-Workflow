import React, { useState } from 'react'
import { Icon } from './Icon'
import { DialogShell } from './DialogShell'
import { Pagination } from './Pagination'
import { useDashboardRequest } from '../hooks/useWorkspaceDashboard'
import { formatDate, formatTime, humanizeKind } from '../utils/format'
import { activityDetail } from '../utils/activityDetails'

export function WorkspaceActivityDialog({
  workspaces = [],
  onClose,
}) {
  const [workspaceFilter, setWorkspaceFilter] = useState('all')
  const [page, setPage] = useState(1)
  const limit = 20
  const query = new URLSearchParams({ page, limit })
  if (workspaceFilter !== 'all') query.set('workspace_id', workspaceFilter)
  const result = useDashboardRequest(`/api/workspaces/activity?${query}`)
  const visibleItems = result?.value?.items ?? []
  const total = result?.value?.total ?? 0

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
              onChange={(event) => {
                setWorkspaceFilter(event.target.value)
                setPage(1)
              }}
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
            {result?.value && `${total} ${total === 1 ? 'activity' : 'activities'}`}
          </span>
        </div>
        <div className="home-activity-list">
          {visibleItems.map((item) => (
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
                  <p>{activityDetail(item)}</p>
                  <small>
                    {item.actor_name || 'Unknown'} ·{' '}
                    {item.workspace_name || 'Workspace'} ·{' '}
                    {formatDate(item.created_at)} at{' '}
                    {formatTime(item.created_at)}
                  </small>
                </div>
              </article>
          ))}
          {!visibleItems.length && (
            <div className="reference-empty">
              {!result
                ? 'Loading workspace activity…'
                : result.error || 'No activity found for this workspace.'}
            </div>
          )}
        </div>
        {total > limit && <Pagination
          page={page}
          pageCount={Math.ceil(total / limit)}
          onPageChange={setPage}
          ariaLabel="Activity pages"
        />}
      </div>
    </DialogShell>
  )
}
