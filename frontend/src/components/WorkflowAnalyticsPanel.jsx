import { AnalyticsScopeFields } from './AnalyticsScopeFields'
import { WorkflowRecommendations } from './WorkflowRecommendations'
import { getTriggerNodes } from '../utils/workflowGraph'
import { FormFeedback } from './FormFeedback'
import { DialogShell } from './DialogShell'
import React, { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { Icon } from './Icon'
import { ExecutionTrendChart } from './ExecutionTrendChart'
import { formatDuration } from '../utils/format'
import { workflowReportHtml } from '../utils/workflowAnalytics'
import { listWorkflowVersions } from '../services/workflowVersions'

export default function WorkflowAnalyticsPanel({ workflow }) {
  const analyticsWorkflow = workflow
  const [analyticsPeriod, setAnalyticsPeriod] = useState('month')
  const [analyticsMode, setAnalyticsMode] = useState('published')
  const [analyticsVersion, setAnalyticsVersion] = useState('')
  const [analyticsEntryNodeId, setAnalyticsEntryNodeId] = useState('')
  const [versionResult, setVersionResult] = useState(null)
  const [analyticsEntryNodes, setAnalyticsEntryNodes] = useState([])
  const [analyticsStats, setAnalyticsStats] = useState(null)
  const [analyticsNodes, setAnalyticsNodes] = useState(null)
  const [analyticsTrend, setAnalyticsTrend] = useState(null)
  const [ruleRecommendations, setRuleRecommendations] = useState([])
  const [analyticsError, setAnalyticsError] = useState('')
  const [analyticsLoading, setAnalyticsLoading] = useState(false)
  const [analyticsReportBusy, setAnalyticsReportBusy] = useState(false)
  const [reportPreview, setReportPreview] = useState('')
  const [reportPreviewReady, setReportPreviewReady] = useState(false)
  const [printError, setPrintError] = useState('')
  const reportFrame = useRef(null)
  const [recommendationType, setRecommendationType] = useState('performance')
  const [recommendations, setRecommendations] = useState(null)
  const [recommendationBusy, setRecommendationBusy] = useState(false)
  const [recommendationError, setRecommendationError] = useState('')
  const workflowId = analyticsWorkflow?.id
  const publishedVersion = analyticsWorkflow?.published_version
  const currentVersions = versionResult?.workflowId === workflowId ? versionResult : null
  const scope = JSON.stringify([workflowId, analyticsPeriod, analyticsMode, analyticsVersion, analyticsEntryNodeId])
  const currentScope = useRef(scope)
  currentScope.current = scope

  useEffect(() => {
    if (!workflowId) return undefined
    const controller = new AbortController()
    listWorkflowVersions(workflowId, controller.signal)
      .then((versions) => {
        if (!controller.signal.aborted) setVersionResult({ workflowId, versions })
      })
      .catch((error) => {
        if (!controller.signal.aborted) setVersionResult({ workflowId, error: error.message || 'Could not load workflow versions.' })
      })
    return () => controller.abort()
  }, [workflowId, publishedVersion])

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
        setAnalyticsEntryNodes(
          getTriggerNodes(snapshot).map((node) => ({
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
    setAnalyticsStats(null)
    setAnalyticsNodes(null)
    setAnalyticsTrend(null)
    setRuleRecommendations([])
    const query = buildAnalyticsQuery()
    setRecommendations(null)
    setRecommendationError('')
    api(
      `/api/analytics/workflows/${encodeURIComponent(analyticsWorkflow.id)}/report?${query}`,
      { responseType: 'blob' },
    )
      .then(async (blob) => JSON.parse(await blob.text()))
      .then((report) => {
        if (!active) return
        setAnalyticsStats(report.statistics || null)
        setAnalyticsNodes(report.nodes?.nodes || [])
        setAnalyticsTrend(report.trend || null)
        setRuleRecommendations(report.recommendations || [])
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
    setAnalyticsReportBusy(true)
    setAnalyticsError('')
    try {
      const blob = await api(
        `/api/analytics/workflows/${encodeURIComponent(analyticsWorkflow.id)}/report?${buildAnalyticsQuery()}`,
        { responseType: 'blob' },
      )
      const report = JSON.parse(await blob.text())
      if (currentScope.current !== scope) return
      setReportPreviewReady(false)
      setPrintError('')
      const entryNodeName = analyticsEntryNodes.find((node) => node.id === analyticsEntryNodeId)?.name
      setReportPreview(workflowReportHtml(report, analyticsWorkflow.name, entryNodeName || analyticsEntryNodeId))
    } catch (error) {
      if (currentScope.current === scope) setAnalyticsError(error.message || 'Could not prepare the PDF report.')
    } finally {
      setAnalyticsReportBusy(false)
    }
  }

  function printAnalyticsReport() {
    setPrintError('')
    try {
      const frameWindow = reportFrame.current.contentWindow
      frameWindow.focus()
      frameWindow.print()
    } catch {
      setPrintError('Could not open the print dialog. Please try again.')
    }
  }

  async function generateRecommendations() {
    if (!analyticsWorkflow || recommendationBusy) return
    setRecommendationBusy(true)
    setRecommendationError('')
    try {
      const query = new URLSearchParams()
      if (analyticsMode === 'published' && analyticsVersion) query.set('version', analyticsVersion)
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
      if (currentScope.current === scope) setRecommendations(result || [])
    } catch (error) {
      if (currentScope.current === scope) setRecommendationError(error.message)
    } finally {
      setRecommendationBusy(false)
    }
  }

  return (
    <div className="workflow-analytics-content">
      <div className="workflow-analytics-filters">
        <AnalyticsScopeFields
          period={analyticsPeriod}
          mode={analyticsMode}
          onPeriodChange={setAnalyticsPeriod}
          onModeChange={(value) => {
            setAnalyticsMode(value)
            setAnalyticsVersion('')
            setAnalyticsEntryNodeId('')
          }}
        />
        {analyticsMode === 'published' && (
          <label className="form-field">
            Version
            <select
              className="form-control form-control-compact"
              value={analyticsVersion}
              onChange={(event) => {
                setAnalyticsVersion(event.target.value)
                setAnalyticsEntryNodeId('')
              }}
            >
              <option value="">All versions</option>
              {currentVersions?.versions?.map((version) => (
                <option value={String(version.version)} key={version.version}>
                  v{version.version}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="form-field">
          Entry node
          <select
            className="form-control form-control-compact"
            value={analyticsEntryNodeId}
            onChange={(event) => setAnalyticsEntryNodeId(event.target.value)}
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
        <label className="form-field">
          Recommendation type
          <select
            className="form-control form-control-compact"
            value={recommendationType}
            onChange={(event) => setRecommendationType(event.target.value)}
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
      <p className="muted workflow-analytics-ai-scope">
        AI suggestions use published runs from the last 30 days and follow the version and entry node filters.
      </p>
      {analyticsMode === 'published' && <FormFeedback error={currentVersions?.error} />}
      {analyticsLoading && <p className="muted">Loading analytics…</p>}
      <FormFeedback error={analyticsError} />
      {analyticsStats && (
        <div className="workflow-analytics-stats">
          <div>
            <small>Executions</small>
            <strong>{analyticsStats.total_executions ?? 0}</strong>
          </div>
          <div>
            <small>Completed</small>
            <strong>{analyticsStats.completed_executions ?? 0}</strong>
          </div>
          <div>
            <small>Failed</small>
            <strong>{analyticsStats.failed_executions ?? 0}</strong>
          </div>
          <div>
            <small>Success rate</small>
            <strong>
              {analyticsStats.success_rate == null
                ? '—'
                : `${Math.round(analyticsStats.success_rate * 100)}%`}
            </strong>
          </div>
          <div>
            <small>Average turnaround</small>
            <strong>
              {formatDuration(analyticsStats.average_turnaround_ms)}
            </strong>
          </div>
        </div>
      )}
      {analyticsTrend && (
        <section className="workflow-analytics-trend">
          <h3>Execution trend</h3>
          {analyticsTrend.points?.length ? (
            <ExecutionTrendChart points={analyticsTrend.points} />
          ) : (
            <p className="muted">No execution trend data for this period.</p>
          )}
        </section>
      )}
      <WorkflowRecommendations
        items={ruleRecommendations}
        nodes={analyticsNodes || []}
        emptyMessage="No rule based recommendations for this period. More execution data may reveal slow or unreliable steps."
      />
      <FormFeedback error={recommendationError} />
      {recommendations && (
        <WorkflowRecommendations
          title="AI recommendations"
          items={recommendations}
          nodes={analyticsNodes || []}
          emptyMessage="No recommendations returned."
        />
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
                  <strong>{node.node_name || node.node_type || 'Node'}</strong>
                  <small>
                    {node.total_runs} runs · {node.failed_runs} failed
                  </small>
                  <small>
                    Avg {formatDuration(node.average_duration_ms)} · Min{' '}
                    {formatDuration(node.min_duration_ms)} · Max{' '}
                    {formatDuration(node.max_duration_ms)} ·{' '}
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
              <p className="muted">No node execution data for this period.</p>
            )}
      </section>
      {reportPreview && (
        <DialogShell
          title="Analytics report"
          description="Choose Save as PDF in your browser’s print dialog."
          dialogClassName="workspace-action-dialog workflow-report-dialog"
          onClose={() => setReportPreview('')}
        >
          <iframe ref={reportFrame} className="workflow-report-preview" title="Analytics report preview"
            srcDoc={reportPreview} onLoad={() => setReportPreviewReady(true)} />
          <div className="workflow-report-actions">
            <FormFeedback error={printError} />
            <button className="button button-primary" type="button" disabled={!reportPreviewReady}
              onClick={printAnalyticsReport}>
              Print / Save as PDF
            </button>
          </div>
        </DialogShell>
      )}
    </div>
  )
}
