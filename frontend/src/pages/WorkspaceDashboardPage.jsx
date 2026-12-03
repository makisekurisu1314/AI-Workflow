import { ProfileAvatar } from '../components/ProfileAvatar'
import { AnalyticsScopeFields } from '../components/AnalyticsScopeFields'
import { FormFeedback } from '../components/FormFeedback'
import React, { useEffect, useState } from 'react'
import { api } from '../api'
import { Icon } from '../components/Icon'
import { DialogShell } from '../components/DialogShell'
import { ExecutionTrendChart } from '../components/ExecutionTrendChart'
import { formatDate, humanizeKind } from '../utils/format'
import { useWorkspaceDashboard } from '../hooks/useWorkspaceDashboard'
import { activityDetail } from '../utils/activityDetails'
import { listById } from '../services/listById'

function executionCounts(trend) {
  return trend?.points?.reduce((counts, point) => ({
    total: counts.total + (point.total_executions || 0),
    completed: counts.completed + (point.completed_executions || 0),
    failed: counts.failed + (point.failed_executions || 0),
  }), { total: 0, completed: 0, failed: 0 }) ?? null
}

export function WorkspaceDashboardPage({
  workspace,
  canReadWorkflows,
  liveUpdates = {},
  folders,
  members,
  onNavigate,
  onCreate,
}) {
  const { trendResult, recentActivity, workflowOverview } = useWorkspaceDashboard(workspace.id, canReadWorkflows, liveUpdates)
  const [analyticsOpen, setAnalyticsOpen] = useState(false)
  const [analyticsPeriod, setAnalyticsPeriod] = useState('month')
  const [analyticsMode, setAnalyticsMode] = useState('published')
  const [analyticsWorkflow, setAnalyticsWorkflow] = useState('')
  const [analyticsVersion, setAnalyticsVersion] = useState('')
  const [analyticsResult, setAnalyticsResult] = useState(null)
  const [workflowOptions, setWorkflowOptions] = useState(null)
  const options = workflowOptions?.workspaceId === workspace.id ? workflowOptions : null
  const workflows = options?.items ?? []
  const trend = canReadWorkflows ? trendResult?.value : null
  const usesDashboardTrend = canReadWorkflows && !trendResult?.error && analyticsPeriod === 'month'
    && analyticsMode === 'published' && !analyticsWorkflow
  const analyticsQuery = new URLSearchParams({
    workspace_id: workspace.id,
    period: analyticsPeriod,
    mode: analyticsMode,
  })
  if (analyticsWorkflow) {
    analyticsQuery.set('workflow_id', analyticsWorkflow)
    if (analyticsVersion) analyticsQuery.set('version', analyticsVersion)
  }
  const analyticsPath = analyticsOpen && !usesDashboardTrend
    ? `/api/analytics/executions/trend?${analyticsQuery}` : null
  const activeAnalytics = usesDashboardTrend
    ? trendResult : analyticsResult?.path === analyticsPath ? analyticsResult : null
  const analyticsTrend = activeAnalytics?.value
  const analyticsError = activeAnalytics?.error
  const analyticsLoading = !activeAnalytics
  const trendLoading = canReadWorkflows && !trendResult
  const emptyStat = trendLoading ? '—' : 'Unavailable'
  const counts = executionCounts(trend)
  const analyticsCounts = executionCounts(analyticsTrend)
  const selectedAnalyticsWorkflow = workflows.find(
    (item) => item.id === analyticsWorkflow,
  )

  useEffect(() => {
    if (!analyticsOpen || !canReadWorkflows) return undefined
    const controller = new AbortController()
    listById(`/api/workspaces/${encodeURIComponent(workspace.id)}/workflows`, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) setWorkflowOptions({ workspaceId: workspace.id, items })
      })
      .catch((error) => {
        if (!controller.signal.aborted) setWorkflowOptions({ workspaceId: workspace.id, error: error.message })
      })
    return () => controller.abort()
  }, [analyticsOpen, canReadWorkflows, workspace.id, liveUpdates.workflows])

  useEffect(() => {
    setAnalyticsResult(null)
    if (!analyticsPath) return undefined
    const controller = new AbortController()
    const { signal } = controller
    api(analyticsPath, { signal })
      .then((value) => {
        if (!signal.aborted) setAnalyticsResult({ path: analyticsPath, value })
      })
      .catch((error) => {
        if (!signal.aborted) setAnalyticsResult({ path: analyticsPath, error: error.message })
      })
    return () => controller.abort()
  }, [analyticsPath])

  const overview = workflowOverview?.value
  const totalWorkflows = overview?.total
  const publishedCount = overview?.published
  const draftCount = totalWorkflows - publishedCount
  const recentWorkflows = overview?.recent ?? []
  const workflowPlaceholder = canReadWorkflows && !workflowOverview ? '—' : 'Unavailable'
  return (
    <section className="reference-section dashboard-view">
      <div className="dashboard-stats" aria-busy={trendLoading || undefined}>
        <article className="reference-card">
          <span className="stat-icon lavender">
            <Icon name="layers" />
          </span>
          <div>
            <small>Total workflows</small>
            <strong>{totalWorkflows ?? workflowPlaceholder}</strong>
          </div>
        </article>
        <article className="reference-card">
          <span className="stat-icon mint">
            <Icon name="spark" />
          </span>
          <div>
            <small>Published workflows</small>
            <strong>{publishedCount ?? workflowPlaceholder}</strong>
          </div>
        </article>
        <article className="reference-card">
          <span className="stat-icon orange">
            <Icon name="clock" />
          </span>
          <div>
            <small>Executions (30d)</small>
            <strong>{counts?.total ?? emptyStat}</strong>
          </div>
        </article>
        <article className="reference-card">
          <span className="stat-icon blue">
            <Icon name="arrow" />
          </span>
          <div>
            <small>Success rate</small>
            <strong>
              {!counts ? emptyStat : counts.total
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
            <strong>{counts?.failed ?? emptyStat}</strong>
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
              {counts ? 'Execution analytics will appear here when workflows run.' : trendLoading ? 'Loading execution data…' : 'Execution analytics unavailable.'}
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
            <strong>{totalWorkflows ?? workflowPlaceholder}</strong>
          </div>
          {overview && [
            { label: 'Published', count: publishedCount, tone: 'active' },
            { label: 'Draft', count: draftCount, tone: 'draft' },
          ].map(({ label, count, tone }) => (
            <div className={`progress-row ${tone}`} key={label}>
              <span>{label}</span>
              <div>
                <i
                  style={{
                    width: `${totalWorkflows ? (count / totalWorkflows) * 100 : 0}%`,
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
          {recentActivity.items.map((item) => (
            <div className="activity-item" key={item.id}>
              <span className="activity-icon">
                <Icon
                  name={item.kind.startsWith('execution.') ? 'clock' : 'spark'}
                />
              </span>
              <div>
                <strong>{humanizeKind(item.kind.replaceAll('.', '_'))}</strong>
                <small>
                  {[activityDetail(item, { workflows: recentWorkflows, folders, workspace }), formatDate(item.created_at)].filter(Boolean).join(' · ')}
                </small>
              </div>
            </div>
          ))}
          {!recentActivity.items.length && <p className="muted">
            {recentActivity.loading ? 'Loading activity…' : recentActivity.error ? 'Activity unavailable.' : 'Workspace activity will appear here.'}
          </p>}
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
            <p className="muted">{overview ? 'Create your first workflow.' : workflowPlaceholder === '—' ? 'Loading workflows…' : 'Workflows unavailable.'}</p>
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
              <ProfileAvatar className="member-avatar" name={member.name} avatar={member.avatar} fallback="U" />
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
              <AnalyticsScopeFields
                period={analyticsPeriod}
                mode={analyticsMode}
                onPeriodChange={setAnalyticsPeriod}
                onModeChange={setAnalyticsMode}
              />
              <label className="form-field">
                Workflow
                <select
                  className="form-control form-control-compact"
                  value={analyticsWorkflow}
                  disabled={canReadWorkflows && !options}
                  onChange={(event) => {
                    setAnalyticsWorkflow(event.target.value)
                    setAnalyticsVersion('')
                  }}
                >
                  <option value="">{canReadWorkflows && !options ? 'Loading workflows…' : 'All workflows'}</option>
                  {workflows.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              {options?.error && <FormFeedback error={options.error} />}
              {analyticsWorkflow &&
                selectedAnalyticsWorkflow?.published_version &&
                analyticsMode === 'published' && (
                  <label className="form-field">
                    Version
                    <select
                      className="form-control form-control-compact"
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
            <FormFeedback error={analyticsError} />
            <div className="workspace-analytics-stats">
              <div>
                <small>Executions</small>
                <strong>{analyticsCounts?.total ?? (analyticsLoading ? '—' : 'Unavailable')}</strong>
              </div>
              <div>
                <small>Completed</small>
                <strong>{analyticsCounts?.completed ?? (analyticsLoading ? '—' : 'Unavailable')}</strong>
              </div>
              <div>
                <small>Failed</small>
                <strong>{analyticsCounts?.failed ?? (analyticsLoading ? '—' : 'Unavailable')}</strong>
              </div>
              <div>
                <small>Success rate</small>
                <strong>
                  {!analyticsCounts ? (analyticsLoading ? '—' : 'Unavailable') : analyticsCounts.completed + analyticsCounts.failed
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
                  {analyticsCounts ? 'No execution data for this period.' : analyticsLoading ? 'Loading execution data…' : 'Execution analytics unavailable.'}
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
