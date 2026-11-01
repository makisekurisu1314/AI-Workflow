import React, { useEffect, useState } from 'react'
import { api } from '../api'
import { Icon } from '../components/Icon'
import { DialogShell } from '../components/DialogShell'
import { Pagination } from '../components/Pagination'
import { PageHeader } from '../components/PageHeader'
import { formatDate, formatTime, humanizeKind } from '../utils/format'

export function HomeActivityDialog({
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
          <label>
            <span>Workspace</span>
            <select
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

export function WorkspaceDashboard({
  workspace,
  workflows,
  trend,
  counts,
  notifications,
  members,
  onNavigate,
  onCreate,
}) {
  const [analyticsOpen, setAnalyticsOpen] = useState(false)
  const [analyticsPeriod, setAnalyticsPeriod] = useState('month')
  const [analyticsMode, setAnalyticsMode] = useState('published')
  const [analyticsWorkflow, setAnalyticsWorkflow] = useState('')
  const [analyticsVersion, setAnalyticsVersion] = useState('')
  const [analyticsTrend, setAnalyticsTrend] = useState(trend)
  const [analyticsCounts, setAnalyticsCounts] = useState({ total: 0, completed: 0, failed: 0 })
  const [analyticsError, setAnalyticsError] = useState('')
  const [analyticsLoading, setAnalyticsLoading] = useState(false)
  const selectedAnalyticsWorkflow = workflows.find((item) => item.id === analyticsWorkflow)

  useEffect(() => {
    if (!analyticsOpen) return undefined
    let active = true
    setAnalyticsLoading(true)
    setAnalyticsError('')
    setAnalyticsCounts({ total: 0, completed: 0, failed: 0 })
    const query = new URLSearchParams({ workspace_id: workspace.id, period: analyticsPeriod, mode: analyticsMode })
    if (analyticsWorkflow) query.set('workflow_id', analyticsWorkflow)
    if (analyticsWorkflow && analyticsVersion) query.set('version', analyticsVersion)
    api(`/api/analytics/executions/trend?${query}`)
      .then((result) => {
        if (!active) return
        setAnalyticsTrend(result)
        setAnalyticsCounts((result?.points || []).reduce((sum, point) => ({
          total: sum.total + (point.total_executions || 0),
          completed: sum.completed + (point.completed_executions || 0),
          failed: sum.failed + (point.failed_executions || 0),
        }), { total: 0, completed: 0, failed: 0 }))
      })
      .catch((error) => { if (active) setAnalyticsError(error.message) })
      .finally(() => { if (active) setAnalyticsLoading(false) })
    return () => { active = false }
  }, [analyticsOpen, analyticsPeriod, analyticsMode, analyticsWorkflow, analyticsVersion, workspace.id])

  const publishedCount = workflows.filter((item) =>
    Boolean(item.published_version),
  ).length
  const draftCount = workflows.length - publishedCount
  const recentWorkflows = [...workflows]
    .sort(
      (left, right) => new Date(right.updated_at) - new Date(left.updated_at),
    )
    .slice(0, 5)
  return (
    <section className="reference-section dashboard-view">
      <div className="dashboard-stats">
        <article className="reference-card">
          <span className="stat-icon lavender">
            <Icon name="layers" />
          </span>
          <div>
            <small>Total workflows</small>
            <strong>{workflows.length}</strong>
          </div>
        </article>
        <article className="reference-card">
          <span className="stat-icon mint">
            <Icon name="spark" />
          </span>
          <div>
            <small>Active workflows</small>
            <strong>{publishedCount}</strong>
          </div>
        </article>
        <article className="reference-card">
          <span className="stat-icon orange">
            <Icon name="clock" />
          </span>
          <div>
            <small>Executions (30d)</small>
            <strong>{counts.total}</strong>
          </div>
        </article>
        <article className="reference-card">
          <span className="stat-icon blue">
            <Icon name="arrow" />
          </span>
          <div>
            <small>Success rate</small>
            <strong>
              {counts.total
                ? `${Math.round((counts.completed / counts.total) * 100)}%`
                : '—'}
            </strong>
          </div>
        </article>
        <article className="reference-card">
          <span className="stat-icon red">
            <Icon name="clock" />
          </span>
          <div>
            <small>Failed executions</small>
            <strong>{counts.failed}</strong>
          </div>
        </article>
      </div>
      <div className="dashboard-grid">
        <article className="reference-card chart-card">
          <div className="section-heading">
            <h2>Workflow Executions</h2>
            <span className="muted">Last 30 days</span>
          </div>
          {trend?.points?.length ? (
            <ExecutionTrendChart points={trend.points} />
          ) : (
            <div className="chart-empty">
              Execution analytics will appear here when workflows run.
            </div>
          )}
        </article>
        <article className="reference-card">
          <div className="section-heading">
            <h2>Workflow status</h2>
            <button
              className="text-button"
              onClick={() => onNavigate('workflows')}
            >
              View all
            </button>
          </div>
          <div className="status-overview">
            <strong>{workflows.length}</strong>
          </div>
          {[
            { label: 'Active', count: publishedCount, tone: 'active' },
            { label: 'Draft', count: draftCount, tone: 'draft' },
          ].map(({ label, count, tone }) => (
            <div className={`progress-row ${tone}`} key={label}>
              <span>{label}</span>
              <div>
                <i
                  style={{
                    width: `${workflows.length ? (count / workflows.length) * 100 : 0}%`,
                  }}
                />
              </div>
              <small>{count}</small>
            </div>
          ))}
        </article>
        <article className="reference-card recent-activity-card">
          <div className="section-heading">
            <h2>Recent activity</h2>
            <button
              className="text-button"
              onClick={() => onNavigate('activity')}
            >
              View all
            </button>
          </div>
          {notifications.slice(0, 4).map((item) => (
            <div className="activity-item" key={item.id}>
              <span className="activity-icon">
                <Icon
                  name={item.kind.includes('Execution') ? 'clock' : 'spark'}
                />
              </span>
              <div>
                <strong>{humanizeKind(item.kind)}</strong>
                <small>
                  {item.resource_type.replaceAll('_', ' ')} ·{' '}
                  {formatDate(item.created_at)}
                </small>
              </div>
            </div>
          ))}
          {!notifications.length && (
            <p className="muted">Workspace activity will appear here.</p>
          )}
        </article>
        <article className="reference-card top-workflows-card">
          <div className="section-heading">
            <h2>Recently updated workflows</h2>
            <button
              className="text-button"
              onClick={() => onNavigate('workflows')}
            >
              View all
            </button>
          </div>
          {recentWorkflows.map((item, index) => (
            <div className="ranked-workflow" key={item.id}>
              <span>{index + 1}</span>
              <strong>{item.name}</strong>
              <i
                className={`status-badge ${item.published_version ? 'status-live' : 'status-draft'}`}
              >
                {item.published_version ? 'Published' : 'Draft'}
              </i>
            </div>
          ))}
          {!recentWorkflows.length && (
            <p className="muted">Create your first workflow.</p>
          )}
          {onCreate && (
            <button className="button button-outline" onClick={onCreate}>
              <Icon name="plus" /> New Workflow
            </button>
          )}
        </article>
        <article className="reference-card team-members-card">
          <div className="section-heading">
            <h2>Team members</h2>
            <button
              className="text-button"
              onClick={() => onNavigate('members')}
            >
              View all
            </button>
          </div>
          {members.slice(0, 4).map((member) => (
            <div className="team-member-item" key={member.user_id}>
              <span className="member-avatar">
                {member.name?.slice(0, 1)?.toUpperCase() || 'U'}
              </span>
              <div>
                <strong>{member.name || 'Workspace member'}</strong>
                <small>{member.email}</small>
              </div>
              <span
                className={`role-badge ${member.role?.toLowerCase() === 'owner' ? 'owner-badge' : ''}`}
              >
                {member.role}
              </span>
            </div>
          ))}
          {!members.length && <p className="muted">No team members to show.</p>}
        </article>
        <article className="reference-card workspace-summary-card">
          <span className="eyebrow">WORKSPACE</span>
          <h2>{workspace.name}</h2>
          <p>
            {workspace.description || 'A shared place for your team workflows.'}
          </p>
          <button
            className="text-button"
            onClick={() => onNavigate('settings')}
          >
            Workspace settings <Icon name="chevron" />
          </button>
          <button className="button button-outline workspace-analytics-button" onClick={() => setAnalyticsOpen(true)}>
            <Icon name="layers" size={15} /> Analytics
          </button>
        </article>
      </div>
      {analyticsOpen && (
        <DialogShell
          title="Workspace analytics"
          onClose={() => setAnalyticsOpen(false)}
          dialogClassName="workspace-action-dialog workspace-analytics-dialog"
        >
          <div className="workspace-analytics-content">
            <div className="workspace-analytics-filters">
              <label>Period<select value={analyticsPeriod} onChange={(event) => setAnalyticsPeriod(event.target.value)}><option value="day">Last day</option><option value="week">Last 7 days</option><option value="month">Last 30 days</option><option value="year">Last 365 days</option></select></label>
              <label>Mode<select value={analyticsMode} onChange={(event) => setAnalyticsMode(event.target.value)}><option value="published">Published runs</option><option value="draft">Draft test runs</option></select></label>
              <label>Workflow<select value={analyticsWorkflow} onChange={(event) => { setAnalyticsWorkflow(event.target.value); setAnalyticsVersion('') }}><option value="">All workflows</option>{workflows.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
              {analyticsWorkflow && selectedAnalyticsWorkflow?.published_version && analyticsMode === 'published' && <label>Version<select value={analyticsVersion} onChange={(event) => setAnalyticsVersion(event.target.value)}><option value="">All versions</option><option value={String(selectedAnalyticsWorkflow.published_version)}>v{selectedAnalyticsWorkflow.published_version}</option></select></label>}
            </div>
            <p>{analyticsTrend?.from ? `${formatDate(analyticsTrend.from)} – ${formatDate(analyticsTrend.to)}` : 'Selected execution period'}{analyticsLoading ? ' · Loading…' : ''}</p>
            {analyticsError && <div className="form-alert" role="alert">{analyticsError}</div>}
            <div className="workspace-analytics-stats">
              <div><small>Executions</small><strong>{analyticsCounts.total}</strong></div>
              <div><small>Completed</small><strong>{analyticsCounts.completed}</strong></div>
              <div><small>Failed</small><strong>{analyticsCounts.failed}</strong></div>
              <div><small>Success rate</small><strong>{analyticsCounts.completed + analyticsCounts.failed ? `${Math.round((analyticsCounts.completed / (analyticsCounts.completed + analyticsCounts.failed)) * 100)}%` : '—'}</strong></div>
            </div>
            <section className="workspace-analytics-chart">
              <h3>Execution trend</h3>
              {analyticsTrend?.points?.length ? <ExecutionTrendChart points={analyticsTrend.points} /> : <div className="chart-empty">No execution data for this period.</div>}
            </section>
            <section className="workspace-analytics-workflows">
              <h3>Workflows</h3>
              {(analyticsWorkflow ? workflows.filter((item) => item.id === analyticsWorkflow) : workflows).length ? (analyticsWorkflow ? workflows.filter((item) => item.id === analyticsWorkflow) : workflows).slice(0, 8).map((item) => (
                <div className="workspace-analytics-workflow" key={item.id}>
                  <strong>{item.name}</strong>
                  <span className={`status-badge ${item.published_version ? 'status-live' : 'status-draft'}`}>{item.published_version ? 'Published' : 'Draft'}</span>
                </div>
              )) : <p className="muted">No workflows in this workspace.</p>}
            </section>
          </div>
        </DialogShell>
      )}
    </section>
  )
}

function ExecutionTrendChart({ points }) {
  const width = 600
  const height = 190
  const left = 28
  const right = 590
  const top = 14
  const baseline = 148
  const max = Math.max(1, ...points.map((point) => point.total_executions || 0))
  const xAt = (index) =>
    left +
    (points.length < 2 ? 0 : (index / (points.length - 1)) * (right - left))
  const yAt = (value) => baseline - ((value || 0) / max) * (baseline - top)
  const completedPoints = points.map(
    (point, index) => `${xAt(index)},${yAt(point.completed_executions)}`,
  )
  const failedPoints = points.map(
    (point, index) => `${xAt(index)},${yAt(point.failed_executions)}`,
  )
  const area = `M ${left},${baseline} L ${completedPoints.join(' L ')} L ${right},${baseline} Z`

  return (
    <div className="execution-chart">
      <div className="execution-chart-legend">
        <span>
          <i className="legend-failed" /> Failed
        </span>
        <span>
          <i className="legend-success" /> Success
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Daily successful and failed workflow executions"
      >
        {[0, 1, 2, 3].map((line) => {
          const y = top + ((baseline - top) / 3) * line
          return (
            <line
              key={line}
              x1={left}
              x2={right}
              y1={y}
              y2={y}
              className="chart-grid-line"
            />
          )
        })}
        <path d={area} className="chart-success-area" />
        <polyline
          points={completedPoints.join(' ')}
          className="chart-success-line"
        />
        <polyline
          points={failedPoints.join(' ')}
          className="chart-failed-line"
        />
        {points.map(
          (point, index) =>
            index % Math.max(1, Math.ceil(points.length / 7)) === 0 && (
              <text
                key={point.bucket_start}
                x={xAt(index)}
                y={height - 10}
                className="chart-date-label"
                textAnchor="middle"
              >
                {new Date(point.bucket_start).toLocaleDateString(undefined, {
                  month: 'short',
                  day: 'numeric',
                })}
              </text>
            ),
        )}
      </svg>
    </div>
  )
}

export function NotificationsPage({
  notifications,
  workflows = [],
  workspaces = [],
  showHeader = false,
  reload,
  onReadAll,
}) {
  const [filter, setFilter] = useState('all')
  const [page, setPage] = useState(1)
  const [selectedNotification, setSelectedNotification] = useState(null)
  const [selectedWorkflowName, setSelectedWorkflowName] = useState('')
  const [workflowNameLoading, setWorkflowNameLoading] = useState(false)
  const items = notifications.filter(
    (item) =>
      filter === 'all' ||
      (filter === 'unread'
        ? !item.read_at
        : item.kind.toLowerCase().includes(filter)),
  )
  const pageSize = 5
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize))
  const visibleItems = items.slice((page - 1) * pageSize, page * pageSize)
  useEffect(() => {
    setPage(1)
  }, [filter])
  useEffect(() => {
    setPage((current) => Math.min(current, pageCount))
  }, [pageCount])
  async function markRead(id) {
    await api(`/api/notifications/${encodeURIComponent(id)}/read`, {
      method: 'PUT',
    })
    await reload()
  }
  async function openDetails(item) {
    setSelectedNotification(item)
    setSelectedWorkflowName('')
    setWorkflowNameLoading(true)
    try {
      let workflowId = item.resource_type === 'workflow' ? item.resource_id : ''
      if (item.resource_type === 'execution') {
        const execution = await api(
          `/api/executions/${encodeURIComponent(item.resource_id)}`,
        )
        workflowId = execution?.workflow_id || ''
      } else if (item.resource_type === 'task') {
        const task = await api(
          `/api/tasks/${encodeURIComponent(item.resource_id)}`,
        )
        workflowId = task?.workflow_id || ''
      }
      let workflow = workflows.find((entry) => entry.id === workflowId)
      if (!workflow && workflowId) {
        workflow = await api(`/api/workflows/${encodeURIComponent(workflowId)}`)
      }
      setSelectedWorkflowName(workflow?.name || '')
    } catch {
      setSelectedWorkflowName('')
    } finally {
      setWorkflowNameLoading(false)
    }
    if (!item.read_at) {
      try {
        await markRead(item.id)
        setSelectedNotification({ ...item, read_at: new Date().toISOString() })
      } catch {
        // Keep the detail view available even if marking it read fails.
      }
    }
  }
  return (
    <section className="reference-section">
      {showHeader && (
        <PageHeader
          className="app-page-header"
          eyebrow="YOUR INBOX"
          title="Notifications"
          description="Updates for you across all your workspaces."
        />
      )}
      <div className="notifications-toolbar">
        <div className="filter-tabs">
          {['all', 'unread', 'task', 'execution'].map((item) => (
            <button
              key={item}
              className={filter === item ? 'selected' : ''}
              onClick={() => setFilter(item)}
            >
              {item[0].toUpperCase() + item.slice(1)}
            </button>
          ))}
        </div>
        <button className="text-button" onClick={onReadAll}>
          Mark all as read
        </button>
      </div>
      <div className="notification-list">
        {visibleItems.map((item) => (
          <article
            className={`notification-row ${item.read_at ? '' : 'unread'}`}
            key={item.id}
            role="button"
            tabIndex={0}
            onClick={() => openDetails(item)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                openDetails(item)
              }
            }}
          >
            <span className="notification-mark">
              <Icon
                name={
                  item.kind.includes('Execution')
                    ? 'clock'
                    : item.kind.includes('Task')
                      ? 'grid'
                      : 'spark'
                }
              />
            </span>
            <div>
              <strong>{humanizeKind(item.kind)}</strong>
              <p>
                {item.resource_type.replaceAll('_', ' ')} · {item.resource_id}
              </p>
              {showHeader && (
                <small className="notification-workspace-name">
                  {workspaces.find(
                    (workspace) => workspace.id === item.workspace_id,
                  )?.name || 'Workspace'}
                </small>
              )}
              <small className="notification-timestamp">
                {formatDate(item.created_at)} · {formatTime(item.created_at)}
              </small>
            </div>
            {!item.read_at && <span className="unread-dot" />}
          </article>
        ))}
        {!items.length && (
          <div className="reference-empty">
            You're all caught up. New notifications will appear here.
          </div>
        )}
      </div>
      {items.length > pageSize && (
        <Pagination
          page={page}
          pageCount={pageCount}
          onPageChange={setPage}
          ariaLabel="Notification pages"
          className="notification-pagination"
          caption={`Showing ${(page - 1) * pageSize + 1} to ${Math.min(page * pageSize, items.length)} of ${items.length} notifications`}
        />
      )}
      {selectedNotification && (
        <DialogShell
          title={humanizeKind(selectedNotification.kind)}
          onClose={() => setSelectedNotification(null)}
        >
          <div className="notification-detail">
            <dl>
              <div>
                <dt>Type</dt>
                <dd>{humanizeKind(selectedNotification.kind)}</dd>
              </div>
              <div>
                <dt>Resource</dt>
                <dd>
                  {selectedNotification.resource_type.replaceAll('_', ' ')}
                </dd>
              </div>
              <div>
                <dt>Workflow</dt>
                <dd>
                  {workflowNameLoading
                    ? 'Loading…'
                    : selectedWorkflowName || '-'}
                </dd>
              </div>
              <div>
                <dt>Resource ID</dt>
                <dd>
                  <code>{selectedNotification.resource_id}</code>
                </dd>
              </div>
              <div>
                <dt>Workspace</dt>
                <dd>
                  {workspaces.find(
                    (workspace) =>
                      workspace.id === selectedNotification.workspace_id,
                  )?.name || 'Unavailable'}
                </dd>
              </div>
              <div>
                <dt>Workspace ID</dt>
                <dd>
                  <code>{selectedNotification.workspace_id}</code>
                </dd>
              </div>
              <div>
                <dt>Date and time</dt>
                <dd>
                  {formatDate(selectedNotification.created_at)} ·{' '}
                  {formatTime(selectedNotification.created_at)}
                </dd>
              </div>
              <div>
                <dt>Status</dt>
                <dd>{selectedNotification.read_at ? 'Read' : 'Unread'}</dd>
              </div>
            </dl>
          </div>
        </DialogShell>
      )}
    </section>
  )
}

export function ActivityPage({
  notifications,
  activity = [],
  workflows = [],
  workspace,
  members = [],
  currentUser = {},
}) {
  const [page, setPage] = useState(1)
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
        {visibleEntries.map((item) => (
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
        ))}
        {!entries.length && (
          <div className="reference-empty">
            Workspace activity will appear here.
          </div>
        )}
      </div>
      {entries.length > 0 && (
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
