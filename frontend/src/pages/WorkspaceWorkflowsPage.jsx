import React, { useEffect, useState } from 'react'
import { Icon } from '../components/Icon'
import { Pagination } from '../components/Pagination'
import { WorkflowActions } from '../components/WorkflowActions'
import { DialogShell } from '../components/DialogShell'
import { api } from '../api'
import { humanizeKind } from '../utils/format'

export default function WorkspaceWorkflowsPage({
  workflows,
  folders,
  assignments,
  folderFilter,
  onFolderFilterChange,
  search,
  onSearchChange,
  canCreateWorkflow,
  onCreateWorkflow,
  onOpenAiBuilder,
  matchedWorkflows,
  visibleWorkflows,
  workflowGridRef,
  triggerStatuses,
  onTriggerStatusChange,
  onOpenWorkflow,
  onOpenWorkflowVersion,
  onRename,
  onDelete,
  onToggle,
  onMoveToFolder,
  onCreateFolder,
  notifications,
  page,
  pageCount,
  pageSize,
  onPageChange,
  onAddFolder,
}) {
  const [analyticsWorkflow, setAnalyticsWorkflow] = useState(null)
  const [analyticsPeriod, setAnalyticsPeriod] = useState('month')
  const [analyticsMode, setAnalyticsMode] = useState('published')
  const [analyticsStats, setAnalyticsStats] = useState(null)
  const [analyticsNodes, setAnalyticsNodes] = useState(null)
  const [analyticsError, setAnalyticsError] = useState('')
  const [analyticsLoading, setAnalyticsLoading] = useState(false)

  useEffect(() => {
    if (!analyticsWorkflow) return undefined
    let active = true
    setAnalyticsLoading(true)
    setAnalyticsError('')
    const to = new Date()
    const days = { day: 1, week: 7, month: 30, year: 365 }[analyticsPeriod] || 30
    const from = new Date(to.getTime() - days * 24 * 60 * 60 * 1000)
    const query = new URLSearchParams({ mode: analyticsMode, from: from.toISOString(), to: to.toISOString() })
    Promise.all([
      api(`/api/analytics/workflows/${encodeURIComponent(analyticsWorkflow.id)}/statistics?${query}`),
      api(`/api/analytics/workflows/${encodeURIComponent(analyticsWorkflow.id)}/nodes?${query}`),
    ]).then(([stats, nodes]) => {
      if (!active) return
      setAnalyticsStats(stats)
      setAnalyticsNodes(nodes?.nodes || [])
    }).catch((error) => { if (active) setAnalyticsError(error.message) })
      .finally(() => { if (active) setAnalyticsLoading(false) })
    return () => { active = false }
  }, [analyticsWorkflow, analyticsPeriod, analyticsMode])

  const selectedFolderName = folders.find(
    (folder) => folder.id === folderFilter,
  )?.name

  return (
    <section className="reference-section workflow-list-section">
      <div className="workflow-folders-row">
        <button
          type="button"
          className={`workflow-folder-card ${folderFilter === 'all' ? 'selected' : ''}`}
          onClick={() => onFolderFilterChange('all')}
        >
          <Icon name="grid" size={20} />
          <span>
            <strong>All workflows</strong>
            <small>{workflows.length} workflows</small>
          </span>
        </button>
        {folders.map((folder) => (
          <button
            type="button"
            className={`workflow-folder-card ${folderFilter === folder.id ? 'selected' : ''}`}
            key={folder.id}
            onClick={() => onFolderFilterChange(folder.id)}
          >
            <Icon name="grid" size={20} />
            <span>
              <strong>{folder.name}</strong>
              <small>
                {
                  workflows.filter((item) => assignments[item.id] === folder.id)
                    .length
                }{' '}
                workflows
              </small>
            </span>
          </button>
        ))}
        <button
          type="button"
          className="workflow-folder-card add-folder-card"
          onClick={onAddFolder}
        >
          <Icon name="plus" size={20} />
          <span>
            <strong>Add New Folder</strong>
            <small>Organize workflows</small>
          </span>
        </button>
      </div>
      <div className="section-heading workflow-list-heading">
        <h2>
          {folderFilter === 'all'
            ? 'Workflows'
            : selectedFolderName || 'Folder'}
        </h2>
        <label className="small-search">
          <Icon name="search" />
          <input
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder="Search workflow…"
          />
        </label>
        {canCreateWorkflow && (
          <div className="workflow-header-actions">
            <button className="button button-outline" onClick={onOpenAiBuilder}>
              <Icon name="spark" /> AI Builder
            </button>
            <button className="button button-outline" onClick={onCreateWorkflow}>
              <Icon name="plus" /> Add New Workflow
            </button>
          </div>
        )}
      </div>
      {matchedWorkflows.length ? (
        <>
          <div className="workflow-card-grid" ref={workflowGridRef}>
            {visibleWorkflows.map((item, index) => {
              let logoColors = {}
              try {
                logoColors = JSON.parse(
                  localStorage.getItem(
                    `ai-workflow-workflow-style:${item.id}`,
                  ) || '{}',
                )
              } catch {
                logoColors = {}
              }
              return (
                <article className="reference-workflow-card" key={item.id}>
                  <button
                    className="workflow-card-open"
                    type="button"
                    onClick={() => onOpenWorkflow(item)}
                  >
                    <span
                      className={`workflow-glyph glyph-${index % 4}`}
                      style={{
                        borderColor: logoColors.borderColor,
                        backgroundColor: logoColors.backgroundColor,
                        color: logoColors.borderColor,
                      }}
                    >
                      <Icon name="spark" />
                    </span>
                    <strong>{item.name}</strong>
                    <small>
                      {item.description ||
                        `${item.published_version ? 'Published' : 'Draft'} · revision ${item.revision}`}
                    </small>
                    <span
                      className={`status-badge ${triggerStatuses[item.id] === true ? 'status-live' : 'status-draft'}`}
                    >
                      <i />
                      {!item.published_version
                        ? 'Draft'
                        : triggerStatuses[item.id] === true
                          ? 'Enabled'
                          : triggerStatuses[item.id] === false
                            ? 'Disabled'
                            : 'Checking…'}
                    </span>
                  </button>
                  <WorkflowActions
                    workflow={item}
                    onAnalytics={(selected) => { setAnalyticsWorkflow(selected); setAnalyticsStats(null); setAnalyticsNodes(null) }}
                    onOpenWorkflowVersion={onOpenWorkflowVersion}
                    onRename={(name, description) =>
                      onRename(item, name, description)
                    }
                    onDelete={onDelete}
                    onToggle={onToggle}
                    onTriggerStatusChange={(enabled) =>
                      onTriggerStatusChange(item.id, enabled)
                    }
                    onFolder={onMoveToFolder}
                    onCreateFolder={onCreateFolder}
                    folders={folders}
                    folderId={assignments[item.id] || ''}
                    activity={notifications
                      .filter((entry) => entry.resource_id === item.id)
                      .map((entry) => ({
                        id: entry.id,
                        title: humanizeKind(entry.kind),
                        detail: entry.resource_type,
                        created_at: entry.created_at,
                      }))}
                  />
                </article>
              )
            })}
          </div>
          <div className="workflow-pagination-wrap">
            <Pagination
              page={page}
              pageCount={pageCount}
              onPageChange={onPageChange}
              ariaLabel="Workflow pages"
              caption={`Showing ${(page - 1) * pageSize + 1} to ${Math.min(page * pageSize, matchedWorkflows.length)} of ${matchedWorkflows.length} workflows`}
            />
          </div>
        </>
      ) : (
        <div className="reference-empty">
          <h3>No workflows yet</h3>
          <p>Create your first workflow to get started.</p>
          {canCreateWorkflow && (
            <div className="my-workspaces-empty-actions">
              <button className="button button-outline" onClick={onOpenAiBuilder}>
                <Icon name="spark" /> AI Builder
              </button>
              <button className="button button-primary" onClick={onCreateWorkflow}>
                <Icon name="plus" /> New Workflow
              </button>
            </div>
          )}
        </div>
      )}
      {analyticsWorkflow && (
        <DialogShell title={`${analyticsWorkflow.name} analytics`} onClose={() => setAnalyticsWorkflow(null)} dialogClassName="workspace-action-dialog workflow-analytics-dialog">
          <div className="workflow-analytics-content">
            <div className="workflow-analytics-filters">
              <label>Period<select value={analyticsPeriod} onChange={(event) => setAnalyticsPeriod(event.target.value)}><option value="day">Last day</option><option value="week">Last 7 days</option><option value="month">Last 30 days</option><option value="year">Last 365 days</option></select></label>
              <label>Mode<select value={analyticsMode} onChange={(event) => setAnalyticsMode(event.target.value)}><option value="published">Published runs</option><option value="draft">Draft test runs</option></select></label>
            </div>
            {analyticsLoading && <p className="muted">Loading analytics…</p>}
            {analyticsError && <div className="form-alert" role="alert">{analyticsError}</div>}
            {analyticsStats && <div className="workflow-analytics-stats">
              <div><small>Executions</small><strong>{analyticsStats.counts?.total_executions ?? 0}</strong></div>
              <div><small>Completed</small><strong>{analyticsStats.counts?.completed_executions ?? 0}</strong></div>
              <div><small>Failed</small><strong>{analyticsStats.counts?.failed_executions ?? 0}</strong></div>
              <div><small>Success rate</small><strong>{analyticsStats.success_rate == null ? '—' : `${Math.round(analyticsStats.success_rate * 100)}%`}</strong></div>
            </div>}
            <section className="workflow-analytics-node-list"><h3>Node performance</h3>
              {analyticsNodes?.length ? analyticsNodes.map((node) => <div className="workflow-analytics-node" key={`${node.version ?? 'draft'}:${node.node_id}`}><div><strong>{node.node_name || node.node_type || 'Node'}</strong><small>{node.total_runs} runs · {node.failed_runs} failed</small></div><span>{node.failure_rate == null ? '—' : `${Math.round(node.failure_rate * 100)}%`}</span></div>) : !analyticsLoading && <p className="muted">No node execution data for this period.</p>}
            </section>
          </div>
        </DialogShell>
      )}
    </section>
  )
}
