import React, { useEffect, useRef, useState } from 'react'
import { Icon } from '../components/Icon'
import { Pagination } from '../components/Pagination'
import { WorkflowActions } from '../components/WorkflowActions'
import { DialogShell } from '../components/DialogShell'
import { api } from '../api'
import { humanizeKind } from '../utils/format'

function formatAnalyticsDuration(value) {
  if (value == null) return '—'
  return value >= 1000
    ? `${(value / 1000).toFixed(2)} s`
    : `${Math.round(value)} ms`
}

function escapeHtml(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (character) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[character],
  )
}

function workflowReportHtml(report, workflowName) {
  const stats = report.statistics || {}
  const nodes = report.nodes?.nodes || []
  const points = report.trend?.points || []
  const recommendations = report.recommendations || []
  const rows = (items, renderCells, columnCount) =>
    items.length
      ? items
          .map(
            (item) =>
              `<tr>${renderCells(item)
                .map((cell) => `<td>${escapeHtml(cell)}</td>`)
                .join('')}</tr>`,
          )
          .join('')
      : `<tr><td colspan="${columnCount}" class="empty">No data</td></tr>`
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(workflowName)} analytics</title><style>
    @page{size:A4;margin:16mm}*{box-sizing:border-box}body{font:12px/1.45 Arial,sans-serif;color:#233044;margin:0}h1{font-size:24px;margin:0 0 4px}h2{font-size:16px;margin:24px 0 8px;border-bottom:1px solid #dce4ed;padding-bottom:5px}.meta{color:#64748b;font-size:10px}.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:18px 0}.card{border:1px solid #dce4ed;border-radius:7px;padding:10px}.card span{display:block;color:#64748b;font-size:10px}.card strong{font-size:18px}table{width:100%;border-collapse:collapse;font-size:10px;margin:8px 0 16px}th,td{text-align:left;padding:6px;border-bottom:1px solid #e7edf3;vertical-align:top}th{background:#f2f5f8;color:#475569}.empty{color:#64748b}.recommendation{padding:8px 10px;border:1px solid #dce4ed;border-radius:6px;margin:8px 0;break-inside:avoid}.recommendation strong{color:#3859a6;text-transform:capitalize}.recommendation p{margin:5px 0 0}.footer{margin-top:24px;color:#64748b;font-size:9px}@media print{h2{break-after:avoid}tr,.card{break-inside:avoid}}
    </style></head><body><h1>${escapeHtml(workflowName)} analytics</h1>
    <div class="meta">${escapeHtml(stats.mode || '')} · ${escapeHtml(stats.from || '')} to ${escapeHtml(stats.to || '')} · Generated ${escapeHtml(report.generated_at || '')}</div>
    <div class="cards">${[
      ['Executions', stats.total_executions],
      ['Completed', stats.completed_executions],
      ['Failed', stats.failed_executions],
      [
        'Success rate',
        stats.success_rate == null
          ? 'N/A'
          : `${Math.round(stats.success_rate * 100)}%`,
      ],
    ]
      .map(
        ([label, value]) =>
          `<div class="card"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value ?? 0)}</strong></div>`,
      )
      .join('')}</div>
    <h2>Execution trend (${escapeHtml(report.trend?.interval || '')})</h2><table><thead><tr><th>Bucket</th><th>Total</th><th>Completed</th><th>Failed</th><th>Running</th></tr></thead><tbody>${rows(points, (item) => [item.bucket_start, item.total_executions, item.completed_executions, item.failed_executions, item.running_executions], 5)}</tbody></table>
    <h2>Node performance</h2><table><thead><tr><th>Node</th><th>Runs</th><th>Completed</th><th>Failed</th><th>Failure rate</th><th>Average duration</th></tr></thead><tbody>${rows(nodes, (item) => [item.node_name || item.node_type || item.node_id, item.total_runs, item.completed_runs, item.failed_runs, item.failure_rate == null ? 'N/A' : `${Math.round(item.failure_rate * 100)}%`, formatAnalyticsDuration(item.average_duration_ms)], 6)}</tbody></table>
    <h2>Recommendations</h2>${recommendations.length ? recommendations.map((item) => `<div class="recommendation"><strong>${escapeHtml(item.type)}</strong>${item.node_id ? `<span> · ${escapeHtml(nodes.find((node) => node.node_id === item.node_id)?.node_name || item.node_id)}</span>` : ''}<p>${escapeHtml(item.message)}</p><p>${escapeHtml(item.suggestion)}</p></div>`).join('') : '<p class="empty">No recommendations available.</p>'}
    <div class="footer">Report generated from visible workflow execution data.</div></body></html>`
}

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
  onDuplicateWorkflow,
  canExecuteWorkflow = false,
  notifications,
  page,
  pageCount,
  pageSize,
  onPageChange,
  onAddFolder,
  workspaceId,
  onImported,
}) {
  const [analyticsWorkflow, setAnalyticsWorkflow] = useState(null)
  const [analyticsPeriod, setAnalyticsPeriod] = useState('month')
  const [analyticsMode, setAnalyticsMode] = useState('published')
  const [analyticsVersion, setAnalyticsVersion] = useState('')
  const [analyticsEntryNodeId, setAnalyticsEntryNodeId] = useState('')
  const [analyticsVersions, setAnalyticsVersions] = useState([])
  const [analyticsEntryNodes, setAnalyticsEntryNodes] = useState([])
  const [analyticsStats, setAnalyticsStats] = useState(null)
  const [analyticsNodes, setAnalyticsNodes] = useState(null)
  const [analyticsError, setAnalyticsError] = useState('')
  const [analyticsLoading, setAnalyticsLoading] = useState(false)
  const [analyticsReportBusy, setAnalyticsReportBusy] = useState(false)
  const [recommendationType, setRecommendationType] = useState('performance')
  const [recommendations, setRecommendations] = useState(null)
  const [recommendationBusy, setRecommendationBusy] = useState(false)
  const [recommendationError, setRecommendationError] = useState('')
  const [importPreview, setImportPreview] = useState(null)
  const [importBusy, setImportBusy] = useState(false)
  const [importError, setImportError] = useState('')
  const importFileRef = useRef(null)

  async function readImportFile(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setImportBusy(true)
    setImportError('')
    try {
      let packageData
      try {
        packageData = JSON.parse(await file.text())
      } catch {
        throw new Error(
          'This file is not valid workflow JSON. Export the workflow again, then choose the new .json file.',
        )
      }
      const preview = await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/workflows/import/preview`,
        {
          method: 'POST',
          body: JSON.stringify(packageData),
        },
      )
      setImportPreview({ packageData, preview })
    } catch (error) {
      setImportError(error.message || 'Could not read this workflow file.')
    } finally {
      setImportBusy(false)
    }
  }

  async function importWorkflow() {
    if (!importPreview?.preview?.can_import || importBusy) return
    setImportBusy(true)
    setImportError('')
    try {
      await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/workflows/import`,
        {
          method: 'POST',
          body: JSON.stringify(importPreview.packageData),
        },
      )
      setImportPreview(null)
      await onImported?.()
    } catch (error) {
      setImportError(error.message)
    } finally {
      setImportBusy(false)
    }
  }

  useEffect(() => {
    if (!analyticsWorkflow) return undefined
    let active = true
    api(
      `/api/workflows/${encodeURIComponent(analyticsWorkflow.id)}/versions?limit=100`,
    )
      .then((versions) => {
        if (active) setAnalyticsVersions(versions || [])
      })
      .catch(() => {
        if (active) setAnalyticsVersions([])
      })
    return () => {
      active = false
    }
  }, [analyticsWorkflow])

  useEffect(() => {
    if (!analyticsWorkflow) return undefined
    let active = true
    const workflowId = encodeURIComponent(analyticsWorkflow.id)
    const version =
      analyticsMode === 'published'
        ? analyticsVersion || String(analyticsWorkflow.published_version || '')
        : ''
    const snapshotRequest = version
      ? api(
          `/api/workflows/${workflowId}/versions/${encodeURIComponent(version)}`,
        )
      : api(`/api/workflows/${workflowId}/canvas`).then(async (canvas) => ({
          ...canvas,
          node_definitions: await api(
            `/api/workflows/${workflowId}/node-types`,
          ),
        }))
    snapshotRequest
      .then((snapshot) => {
        if (!active) return
        const triggerTypes = new Set(
          (snapshot.node_definitions || [])
            .filter((definition) => definition.category === 'triggers')
            .map(
              (definition) => `${definition.node_type}:${definition.version}`,
            ),
        )
        setAnalyticsEntryNodes(
          (snapshot.nodes || [])
            .filter((node) =>
              triggerTypes.has(`${node.node_type}:${node.node_type_version}`),
            )
            .map((node) => ({
              id: node.id,
              name: node.name || node.node_type,
            })),
        )
      })
      .catch(() => {
        if (active) setAnalyticsEntryNodes([])
      })
    return () => {
      active = false
    }
  }, [analyticsWorkflow, analyticsMode, analyticsVersion])

  useEffect(() => {
    if (!analyticsWorkflow) return undefined
    let active = true
    setAnalyticsLoading(true)
    setAnalyticsError('')
    const query = buildAnalyticsQuery()
    Promise.all([
      api(
        `/api/analytics/workflows/${encodeURIComponent(analyticsWorkflow.id)}/statistics?${query}`,
      ),
      api(
        `/api/analytics/workflows/${encodeURIComponent(analyticsWorkflow.id)}/nodes?${query}`,
      ),
    ])
      .then(([stats, nodes]) => {
        if (!active) return
        setAnalyticsStats(stats)
        setAnalyticsNodes(nodes?.nodes || [])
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
    analyticsWorkflow,
    analyticsPeriod,
    analyticsMode,
    analyticsVersion,
    analyticsEntryNodeId,
  ])

  const selectedFolderName = folders.find(
    (folder) => folder.id === folderFilter,
  )?.name

  function buildAnalyticsQuery() {
    const to = new Date()
    const days =
      { day: 1, week: 7, month: 30, year: 365 }[analyticsPeriod] || 30
    const from = new Date(to.getTime() - days * 24 * 60 * 60 * 1000)
    const query = new URLSearchParams({
      mode: analyticsMode,
      from: from.toISOString(),
      to: to.toISOString(),
    })
    if (analyticsMode === 'published' && analyticsVersion)
      query.set('version', analyticsVersion)
    if (analyticsEntryNodeId) query.set('entry_node_id', analyticsEntryNodeId)
    return query
  }

  async function downloadAnalyticsReport() {
    if (!analyticsWorkflow || analyticsReportBusy) return
    const printFrame = document.createElement('iframe')
    printFrame.setAttribute('aria-hidden', 'true')
    printFrame.title = 'Workflow analytics PDF print view'
    printFrame.style.position = 'fixed'
    printFrame.style.width = '0'
    printFrame.style.height = '0'
    printFrame.style.border = '0'
    printFrame.style.right = '0'
    printFrame.style.bottom = '0'
    document.body.appendChild(printFrame)
    setAnalyticsReportBusy(true)
    setAnalyticsError('')
    try {
      const blob = await api(
        `/api/analytics/workflows/${encodeURIComponent(analyticsWorkflow.id)}/report?${buildAnalyticsQuery()}`,
        { responseType: 'blob' },
      )
      const report = JSON.parse(await blob.text())
      const frameWindow = printFrame.contentWindow
      frameWindow.document.open()
      frameWindow.document.write(
        workflowReportHtml(report, analyticsWorkflow.name),
      )
      frameWindow.document.close()
      const cleanup = () => window.setTimeout(() => printFrame.remove(), 1000)
      frameWindow.addEventListener('afterprint', cleanup, { once: true })
      window.setTimeout(() => {
        frameWindow.focus()
        frameWindow.print()
      }, 350)
    } catch (error) {
      printFrame.remove()
      setAnalyticsError(error.message)
    } finally {
      setAnalyticsReportBusy(false)
    }
  }

  async function generateRecommendations() {
    if (!analyticsWorkflow || recommendationBusy) return
    setRecommendationBusy(true)
    setRecommendationError('')
    try {
      const query = new URLSearchParams()
      if (analyticsEntryNodeId) query.set('entry_node_id', analyticsEntryNodeId)
      const queryString = query.toString()
      const suffix = queryString ? `?${queryString}` : ''
      const result = await api(
        `/api/analytics/ai/recommendation/${encodeURIComponent(analyticsWorkflow.id)}${suffix}`,
        {
          method: 'POST',
          body: JSON.stringify({ analysis_type: recommendationType }),
        },
      )
      setRecommendations(result || [])
    } catch (error) {
      setRecommendationError(error.message)
    } finally {
      setRecommendationBusy(false)
    }
  }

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
            <input
              ref={importFileRef}
              className="workflow-import-file"
              type="file"
              accept="application/json,.json"
              onChange={readImportFile}
            />
            <button
              className="button button-outline"
              type="button"
              disabled={importBusy}
              onClick={() => importFileRef.current?.click()}
            >
              <Icon name="upload" /> {importBusy ? 'Checking…' : 'Import'}
            </button>
            <button className="button button-outline" onClick={onOpenAiBuilder}>
              <Icon name="spark" /> AI Builder
            </button>
            <button
              className="button button-outline"
              onClick={onCreateWorkflow}
            >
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
                    <strong title={item.name}>{item.name}</strong>
                    <small
                      title={
                        item.description ||
                        `${item.published_version ? 'Published' : 'Draft'} · revision ${item.revision}`
                      }
                    >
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
                    onAnalytics={() => setAnalyticsWorkflow(item)}
                    onOpenWorkflowVersion={onOpenWorkflowVersion}
                    onRename={(name, description) =>
                      onRename(item, name, description)
                    }
                    onDelete={onDelete}
                    onDuplicate={
                      canCreateWorkflow ? onDuplicateWorkflow : undefined
                    }
                    canExecuteWorkflow={canExecuteWorkflow}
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
              <button
                className="button button-outline"
                onClick={onOpenAiBuilder}
              >
                <Icon name="spark" /> AI Builder
              </button>
              <button
                className="button button-primary"
                onClick={onCreateWorkflow}
              >
                <Icon name="plus" /> New Workflow
              </button>
            </div>
          )}
        </div>
      )}
      {analyticsWorkflow && (
        <DialogShell
          title={`${analyticsWorkflow.name} analytics`}
          onClose={() => setAnalyticsWorkflow(null)}
          dialogClassName="workspace-action-dialog workflow-analytics-dialog"
        >
          <div className="workflow-analytics-content">
            <div className="workflow-analytics-filters">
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
                  onChange={(event) => {
                    setAnalyticsMode(event.target.value)
                    setAnalyticsVersion('')
                    setAnalyticsEntryNodeId('')
                  }}
                >
                  <option value="published">Published runs</option>
                  <option value="draft">Draft test runs</option>
                </select>
              </label>
              {analyticsMode === 'published' && (
                <label>
                  Version
                  <select
                    value={analyticsVersion}
                    onChange={(event) => {
                      setAnalyticsVersion(event.target.value)
                      setAnalyticsEntryNodeId('')
                    }}
                  >
                    <option value="">All versions</option>
                    {analyticsVersions.map((version) => (
                      <option
                        value={String(version.version)}
                        key={version.version}
                      >
                        v{version.version}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                Entry node
                <select
                  value={analyticsEntryNodeId}
                  onChange={(event) =>
                    setAnalyticsEntryNodeId(event.target.value)
                  }
                  disabled={!analyticsEntryNodes.length}
                >
                  <option value="">All entry nodes</option>
                  {analyticsEntryNodes.map((node) => (
                    <option value={node.id} key={node.id}>
                      {node.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="workflow-analytics-actions">
              <button
                className="button button-outline"
                type="button"
                onClick={downloadAnalyticsReport}
                disabled={analyticsReportBusy}
              >
                <Icon name="download" size={15} />{' '}
                {analyticsReportBusy ? 'Preparing PDF…' : 'Export PDF'}
              </button>
              <label>
                Recommendation type
                <select
                  value={recommendationType}
                  onChange={(event) =>
                    setRecommendationType(event.target.value)
                  }
                >
                  <option value="performance">Performance</option>
                  <option value="reliability">Reliability</option>
                  <option value="bottlenecks">Bottlenecks</option>
                  <option value="optimization">Optimization</option>
                </select>
              </label>
              <button
                className="button button-primary"
                type="button"
                onClick={generateRecommendations}
                disabled={recommendationBusy}
              >
                <Icon name="spark" size={15} />{' '}
                {recommendationBusy ? 'Analyzing…' : 'Get AI recommendations'}
              </button>
            </div>
            {analyticsLoading && <p className="muted">Loading analytics…</p>}
            {analyticsError && (
              <div className="form-alert" role="alert">
                {analyticsError}
              </div>
            )}
            {analyticsStats && (
              <div className="workflow-analytics-stats">
                <div>
                  <small>Executions</small>
                  <strong>
                    {analyticsStats.counts?.total_executions ?? 0}
                  </strong>
                </div>
                <div>
                  <small>Completed</small>
                  <strong>
                    {analyticsStats.counts?.completed_executions ?? 0}
                  </strong>
                </div>
                <div>
                  <small>Failed</small>
                  <strong>
                    {analyticsStats.counts?.failed_executions ?? 0}
                  </strong>
                </div>
                <div>
                  <small>Success rate</small>
                  <strong>
                    {analyticsStats.success_rate == null
                      ? '—'
                      : `${Math.round(analyticsStats.success_rate * 100)}%`}
                  </strong>
                </div>
              </div>
            )}
            {recommendationError && (
              <div className="form-alert" role="alert">
                {recommendationError}
              </div>
            )}
            {recommendations && (
              <section className="workflow-analytics-recommendations">
                <h3>AI recommendations</h3>
                {recommendations.length ? (
                  recommendations.map((item, index) => (
                    <article
                      key={`${item.type}:${item.node_id || 'workflow'}:${index}`}
                    >
                      <strong>{item.type.replaceAll('_', ' ')}</strong>
                      {item.node_id && (
                        <small>
                          {analyticsNodes?.find(
                            (node) => node.node_id === item.node_id,
                          )?.node_name || item.node_id}
                        </small>
                      )}
                      <p>{item.message}</p>
                      <p>{item.suggestion}</p>
                    </article>
                  ))
                ) : (
                  <p className="muted">No recommendations returned.</p>
                )}
              </section>
            )}
            <section className="workflow-analytics-node-list">
              <h3>Node performance</h3>
              {analyticsNodes?.length
                ? analyticsNodes.map((node) => (
                    <div
                      className="workflow-analytics-node"
                      key={`${node.version ?? 'draft'}:${node.node_id}`}
                    >
                      <div>
                        <strong>
                          {node.node_name || node.node_type || 'Node'}
                        </strong>
                        <small>
                          {node.total_runs} runs · {node.failed_runs} failed
                        </small>
                        <small>
                          Avg{' '}
                          {formatAnalyticsDuration(node.average_duration_ms)} ·
                          Min {formatAnalyticsDuration(node.min_duration_ms)} ·
                          Max {formatAnalyticsDuration(node.max_duration_ms)} ·{' '}
                          {node.duration_samples ?? 0} samples
                        </small>
                      </div>
                      <span>
                        {node.failure_rate == null
                          ? '—'
                          : `${Math.round(node.failure_rate * 100)}%`}
                      </span>
                    </div>
                  ))
                : !analyticsLoading && (
                    <p className="muted">
                      No node execution data for this period.
                    </p>
                  )}
            </section>
          </div>
        </DialogShell>
      )}
      {importPreview && (
        <DialogShell
          title="Import workflow"
          onClose={() => !importBusy && setImportPreview(null)}
          dialogClassName="workspace-action-dialog"
        >
          <div className="workflow-import-preview">
            <p>
              <strong>{importPreview.preview.workflow?.name}</strong>
            </p>
            <p>
              {importPreview.preview.workflow?.description || 'No description'}
            </p>
            <p>
              {importPreview.preview.nodes} nodes ·{' '}
              {importPreview.preview.edges} connections
            </p>
            <p>
              Node types to install:{' '}
              {importPreview.preview.node_definitions?.to_install?.length || 0}
            </p>
            {!!importPreview.preview.reconfigure_required?.length && (
              <p>
                Some settings need to be reconfigured after import (
                {importPreview.preview.reconfigure_required.length}).
              </p>
            )}
            {!!importPreview.preview.issues?.length && (
              <ul>
                {importPreview.preview.issues.map((issue, index) => (
                  <li key={index}>
                    {issue.message || issue.code || JSON.stringify(issue)}
                  </li>
                ))}
              </ul>
            )}
            {!!importPreview.preview.required_settings?.length && (
              <ul>
                {importPreview.preview.required_settings.map((issue, index) => (
                  <li key={index}>
                    {issue.message || issue.code || JSON.stringify(issue)}
                  </li>
                ))}
              </ul>
            )}
            {importError && (
              <div className="form-alert" role="alert">
                {importError}
              </div>
            )}
            <div className="modal-actions">
              <button
                className="button button-outline"
                type="button"
                disabled={importBusy}
                onClick={() => setImportPreview(null)}
              >
                Cancel
              </button>
              <button
                className="button button-primary"
                type="button"
                disabled={importBusy || !importPreview.preview.can_import}
                onClick={importWorkflow}
              >
                {importBusy ? 'Importing…' : 'Import workflow'}
              </button>
            </div>
          </div>
        </DialogShell>
      )}
      {importError && !importPreview && (
        <div className="form-alert workflow-import-error" role="alert">
          {importError}
        </div>
      )}
    </section>
  )
}
