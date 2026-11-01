import React, { useEffect, useState } from 'react'
import { api } from '../api'
import { Icon } from '../components/Icon'
import { DialogShell } from '../components/DialogShell'
import { ExecutionTrendChart } from '../components/ExecutionTrendChart'
import { formatDate, humanizeKind } from '../utils/format'

export function WorkspaceDashboardPage({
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
  const [analyticsCounts, setAnalyticsCounts] = useState({
    total: 0,
    completed: 0,
    failed: 0,
  })
  const [analyticsError, setAnalyticsError] = useState('')
  const [analyticsLoading, setAnalyticsLoading] = useState(false)
  const selectedAnalyticsWorkflow = workflows.find(
    (item) => item.id === analyticsWorkflow,
  )

  useEffect(() => {
    if (!analyticsOpen) return undefined
    let active = true
    setAnalyticsLoading(true)
    setAnalyticsError('')
    setAnalyticsCounts({ total: 0, completed: 0, failed: 0 })
    const query = new URLSearchParams({
      workspace_id: workspace.id,
      period: analyticsPeriod,
      mode: analyticsMode,
    })
    if (analyticsWorkflow) query.set('workflow_id', analyticsWorkflow)
    if (analyticsWorkflow && analyticsVersion)
      query.set('version', analyticsVersion)
    api(`/api/analytics/executions/trend?${query}`)
      .then((result) => {
        if (!active) return
        setAnalyticsTrend(result)
        setAnalyticsCounts(
          (result?.points || []).reduce(
            (sum, point) => ({
              total: sum.total + (point.total_executions || 0),
              completed: sum.completed + (point.completed_executions || 0),
              failed: sum.failed + (point.failed_executions || 0),
            }),
            { total: 0, completed: 0, failed: 0 },
          ),
        )
      })
      .catch((error) => {
        if (active) setAnalyticsError(error.message)
      })
      .finally(() => {
        if (active) setAnalyticsLoading(false)
      })
    return () => {
      active = false
    }
  }, [
    analyticsOpen,
    analyticsPeriod,
    analyticsMode,
    analyticsWorkflow,
    analyticsVersion,
    workspace.id,
  ])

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
              <span
                className={`status-badge ${item.published_version ? 'status-live' : 'status-draft'}`}
              >
                <i />
                {item.published_version ? 'Published' : 'Draft'}
              </span>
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
          <button
            className="button button-outline workspace-analytics-button"
            onClick={() => setAnalyticsOpen(true)}
          >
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
              <label>
                Period
                <select
                  value={analyticsPeriod}
                  onChange={(event) => setAnalyticsPeriod(event.target.value)}
                >
                  <option value="day">Last day</option>
                  <option value="week">Last 7 days</option>
                  <option value="month">Last 30 days</option>
                  <option value="year">Last 365 days</option>
                </select>
              </label>
              <label>
                Mode
                <select
                  value={analyticsMode}
                  onChange={(event) => setAnalyticsMode(event.target.value)}
                >
                  <option value="published">Published runs</option>
                  <option value="draft">Draft test runs</option>
                </select>
              </label>
              <label>
                Workflow
                <select
                  value={analyticsWorkflow}
                  onChange={(event) => {
                    setAnalyticsWorkflow(event.target.value)
                    setAnalyticsVersion('')
                  }}
                >
                  <option value="">All workflows</option>
                  {workflows.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              {analyticsWorkflow &&
                selectedAnalyticsWorkflow?.published_version &&
                analyticsMode === 'published' && (
                  <label>
                    Version
                    <select
                      value={analyticsVersion}
                      onChange={(event) =>
                        setAnalyticsVersion(event.target.value)
                      }
                    >
                      <option value="">All versions</option>
                      <option
                        value={String(
                          selectedAnalyticsWorkflow.published_version,
                        )}
                      >
                        v{selectedAnalyticsWorkflow.published_version}
                      </option>
                    </select>
                  </label>
                )}
            </div>
            <p>
              {analyticsTrend?.from
                ? `${formatDate(analyticsTrend.from)} – ${formatDate(analyticsTrend.to)}`
                : 'Selected execution period'}
              {analyticsLoading ? ' · Loading…' : ''}
            </p>
            {analyticsError && (
              <div className="form-alert" role="alert">
                {analyticsError}
              </div>
            )}
            <div className="workspace-analytics-stats">
              <div>
                <small>Executions</small>
                <strong>{analyticsCounts.total}</strong>
              </div>
              <div>
                <small>Completed</small>
                <strong>{analyticsCounts.completed}</strong>
              </div>
              <div>
                <small>Failed</small>
                <strong>{analyticsCounts.failed}</strong>
              </div>
              <div>
                <small>Success rate</small>
                <strong>
                  {analyticsCounts.completed + analyticsCounts.failed
                    ? `${Math.round((analyticsCounts.completed / (analyticsCounts.completed + analyticsCounts.failed)) * 100)}%`
                    : '—'}
                </strong>
              </div>
            </div>
            <section className="workspace-analytics-chart">
              <h3>Execution trend</h3>
              {analyticsTrend?.points?.length ? (
                <ExecutionTrendChart points={analyticsTrend.points} />
              ) : (
                <div className="chart-empty">
                  No execution data for this period.
                </div>
              )}
            </section>
            <section className="workspace-analytics-workflows">
              <h3>Workflows</h3>
              {(analyticsWorkflow
                ? workflows.filter((item) => item.id === analyticsWorkflow)
                : workflows
              ).length ? (
                (analyticsWorkflow
                  ? workflows.filter((item) => item.id === analyticsWorkflow)
                  : workflows
                )
                  .slice(0, 8)
                  .map((item) => (
                    <div className="workspace-analytics-workflow" key={item.id}>
                      <strong>{item.name}</strong>
                      <span
                        className={`status-badge ${item.published_version ? 'status-live' : 'status-draft'}`}
                      >
                        {item.published_version ? 'Published' : 'Draft'}
                      </span>
                    </div>
                  ))
              ) : (
                <p className="muted">No workflows in this workspace.</p>
              )}
            </section>
          </div>
        </DialogShell>
      )}
    </section>
  )
}
