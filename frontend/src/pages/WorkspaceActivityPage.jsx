import { ProfileAvatar } from '../components/ProfileAvatar'
import React, { useEffect, useState } from 'react'
import { Pagination } from '../components/Pagination'
import { LoadingState } from '../components/LoadingState'
import { FormFeedback } from '../components/FormFeedback'
import { useDelayedLoading } from '../hooks/useDelayedLoading'
import { useServerPage } from '../hooks/useServerPage'
import { formatDate, formatTime, humanizeKind } from '../utils/format'
import { activityDetail } from '../utils/activityDetails'

export function WorkspaceActivityPage({
  workflows = [],
  folders = [],
  workspace,
  members = [],
  currentUser = {},
  liveRevision,
}) {
  const [page, setPage] = useState(1)
  const [type, setType] = useState('all')
  const pageSize = 9
  const path = `/api/workspaces/${encodeURIComponent(workspace.id)}/activity?type=${type}`
  const { items: visibleEntries, total, loading, error } = useServerPage(path, page, pageSize, page === 1 ? liveRevision : undefined)
  const showLoading = useDelayedLoading(loading)
  const pageCount = Math.max(1, Math.ceil(total / pageSize))

  useEffect(() => {
    if (!loading && !error) setPage((current) => Math.min(current, pageCount))
  }, [loading, error, pageCount])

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
      <FormFeedback error={error} />
      <div className="reference-card activity-table">
        <div className="activity-table-toolbar">
          <label className="activity-type-filter">
            Type
            <select className="form-control form-control-compact" value={type} onChange={(event) => {
              setType(event.target.value)
              setPage(1)
            }}>
              <option value="all">All activity</option>
              <option value="workflows">Workflows</option>
              <option value="executions">Executions</option>
              <option value="tasks">Tasks</option>
              <option value="workspace">Workspace</option>
              <option value="credentials">Credentials</option>
            </select>
          </label>
        </div>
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
          <div className="activity-table-body"
            style={{ '--activity-row-count': total > pageSize ? pageSize : visibleEntries.length }}>
            {visibleEntries.map((item) => {
              const title = humanizeKind(item.kind.replaceAll('.', '_'))
              const name = getMemberName(item)
              const detail = activityDetail(item, { workflows, folders, workspace })
              return (
                <div className="activity-table-row" key={item.id}>
                  <strong title={title}>{title}</strong>
                  <span className="activity-member-cell" title={name}>
                    <ProfileAvatar className="activity-member-avatar" name={name} avatar={item.actor_avatar} />
                    {name}
                  </span>
                  <span title={detail}>{detail}</span>
                  <div className="activity-time-cell">
                    <strong>{formatTime(item.created_at)}</strong>
                    <small>{formatDate(item.created_at)}</small>
                  </div>
                </div>
              )
            })}
          </div>
        )}
        {!showLoading && !loading && !error && !visibleEntries.length && (
          <div className="reference-empty">
            Workspace activity will appear here.
          </div>
        )}
      </div>
      {total > 0 && (
        <Pagination
          page={page}
          pageCount={pageCount}
          onPageChange={setPage}
          ariaLabel="Activity pages"
          className="activity-pagination"
          caption={`Showing ${(page - 1) * pageSize + 1} to ${Math.min(page * pageSize, total)} of ${total} activities`}
        />
      )}
    </section>
  )
}
