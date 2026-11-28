import React, { useEffect, useState } from 'react'
import { Pagination } from '../components/Pagination'
import { LoadingState } from '../components/LoadingState'
import { useDelayedLoading } from '../hooks/useDelayedLoading'
import { formatDate, formatTime, humanizeKind } from '../utils/format'

export function WorkspaceActivityPage({
  notifications,
  activity = [],
  workflows = [],
  workspace,
  members = [],
  currentUser = {},
  loading = false,
}) {
  const [page, setPage] = useState(1)
  const showLoading = useDelayedLoading(loading)
  const pageSize = 9
  const entries = [
    ...notifications.map((item) => ({
      ...item,
      title: humanizeKind(item.kind.replaceAll('.', '_')),
      detail:
        item.resource_type === 'workflow'
          ? workflows.find((workflow) => workflow.id === item.resource_id)
              ?.name || item.resource_id
          : `${item.resource_type.replaceAll('_', ' ')} · ${item.resource_id}`,
    })),
    ...activity.map((item) => ({
      ...item,
      title: humanizeKind(item.kind.replaceAll('.', '_')),
      detail:
        item.details ||
        (item.resource_type === 'workflow'
          ? workflows.find((workflow) => workflow.id === item.resource_id)
              ?.name ||
            item.resource_id ||
            item.operation ||
            'Workflow'
          : item.operation ||
            (item.resource_type
              ? `${item.resource_type.replaceAll('_', ' ')} · ${item.resource_id || ''}`
              : 'Workspace activity')),
    })),
  ].sort(
    (left, right) => new Date(right.created_at) - new Date(left.created_at),
  )
  const pageCount = Math.max(1, Math.ceil(entries.length / pageSize))
  const visibleEntries = entries.slice((page - 1) * pageSize, page * pageSize)

  useEffect(() => {
    setPage((current) => Math.min(current, pageCount))
  }, [pageCount])

  function getMemberName(item) {
    if (item.actor_name) return item.actor_name
    if (item.actor_id) {
      const member = members.find(
        (candidate) =>
          candidate.user_id === item.actor_id || candidate.id === item.actor_id,
      )
      if (member) return member.name || member.email || 'Member'
      if (currentUser.id === item.actor_id) {
        return currentUser.name || currentUser.email || 'You'
      }
      return 'Member'
    }
    return 'Unknown'
  }

  return (
    <section className="reference-section activity-page">
      <div className="reference-card activity-table">
        <div className="activity-table-head">
          <span>Activity</span>
          <span>Member</span>
          <span>Details</span>
          <span>Time / Date</span>
        </div>
        {showLoading ? (
          <LoadingState
            label="Loading activity…"
            className="activity-loading-state"
          />
        ) : (
          visibleEntries.map((item) => (
            <div className="activity-table-row" key={item.id}>
              <strong>{item.title}</strong>
              <span className="activity-member-cell">
                <span className="activity-member-avatar">
                  {getMemberName(item).slice(0, 1).toUpperCase()}
                </span>
                {getMemberName(item)}
              </span>
              <span>{item.detail}</span>
              <div className="activity-time-cell">
                <strong>{formatTime(item.created_at)}</strong>
                <small>{formatDate(item.created_at)}</small>
              </div>
            </div>
          ))
        )}
        {!showLoading && !loading && !entries.length && (
          <div className="reference-empty">
            Workspace activity will appear here.
          </div>
        )}
      </div>
      {!showLoading && !loading && entries.length > 0 && (
        <Pagination
          page={page}
          pageCount={pageCount}
          onPageChange={setPage}
          ariaLabel="Activity pages"
          className="activity-pagination"
          caption={`Showing ${(page - 1) * pageSize + 1} to ${Math.min(page * pageSize, entries.length)} of ${entries.length} activities`}
        />
      )}
    </section>
  )
}
