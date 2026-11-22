import React, { useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import { ExecutionTrendChart } from './ExecutionTrendChart'

function duration(value) {
  if (value == null) return '—'
  return value >= 1000
    ? `${(value / 1000).toFixed(2)} s`
    : `${Math.round(value)} ms`
}

function esc(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        char
      ],
  )
}

export default function WorkflowAnalyticsPanel({ workflow }) {
  const [period, setPeriod] = useState('month')
  const [mode, setMode] = useState('published')
  const [version, setVersion] = useState('')
  const [entry, setEntry] = useState('')
  const [versions, setVersions] = useState([])
  const [entries, setEntries] = useState([])
  const [stats, setStats] = useState(null)
  const [nodes, setNodes] = useState([])
  const [trend, setTrend] = useState(null)
  const [ruleRecommendations, setRuleRecommendations] = useState([])
  const [recommendationType, setRecommendationType] = useState('performance')
  const [recommendations, setRecommendations] = useState(null)
  const [busy, setBusy] = useState(false)
  const [recommendationBusy, setRecommendationBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    api(`/api/workflows/${encodeURIComponent(workflow.id)}/versions?limit=100`)
      .then((items) => {
        if (active) setVersions(items || [])
      })
      .catch(() => {
        if (active) setVersions([])
      })
    return () => {
      active = false
    }
  }, [workflow.id])

  useEffect(() => {
    let active = true
    const path =
      version && mode === 'published'
        ? `/api/workflows/${encodeURIComponent(workflow.id)}/versions/${encodeURIComponent(version)}`
        : `/api/workflows/${encodeURIComponent(workflow.id)}/canvas`
    Promise.all([
      api(path),
      api(`/api/workflows/${encodeURIComponent(workflow.id)}/node-types`),
    ])
      .then(([snapshot, definitions]) => {
        if (!active) return
        const triggerDefinitions = new Set(
          (definitions || [])
            .filter((item) => item.execution?.kind === 'trigger')
            .map((item) => `${item.node_type}:${item.version}`),
        )
        setEntries(
          (snapshot.nodes || [])
            .filter((node) =>
              triggerDefinitions.has(
                `${node.node_type}:${node.node_type_version}`,
              ),
            )
            .map((node) => ({
              id: node.id,
              name: node.name || node.node_type,
            })),
        )
      })
      .catch(() => {
        if (active) setEntries([])
      })
    return () => {
      active = false
    }
  }, [workflow.id, mode, version])

  const query = useMemo(() => {
    const to = new Date()
    const from = new Date(
      to.getTime() -
        ({ day: 1, week: 7, month: 30, year: 365 }[period] || 30) * 86400000,
    )
    const params = new URLSearchParams({
      mode,
      from: from.toISOString(),
      to: to.toISOString(),
    })
    if (mode === 'published' && version) params.set('version', version)
    if (entry) params.set('entry_node_id', entry)
    return params.toString()
  }, [period, mode, version, entry])

  useEffect(() => {
    let active = true
    setBusy(true)
    setError('')
    setStats(null)
    setNodes([])
    setTrend(null)
    setRuleRecommendations([])
    setRecommendations(null)
    api(
      `/api/analytics/workflows/${encodeURIComponent(workflow.id)}/report?${query}`,
      { responseType: 'blob' },
    )
      .then(async (blob) => JSON.parse(await blob.text()))
      .then((report) => {
        if (!active) return
        setStats(report.statistics || null)
        setNodes(report.nodes?.nodes || [])
        setTrend(report.trend || null)
        setRuleRecommendations(report.recommendations || [])
      })
      .catch((cause) => {
        if (active) setError(cause.message)
      })
      .finally(() => {
        if (active) setBusy(false)
      })
    return () => {
      active = false
    }
  }, [workflow.id, query])

  async function getRecommendations() {
    setRecommendationBusy(true)
    setError('')
    try {
      const params = new URLSearchParams()
      if (entry) params.set('entry_node_id', entry)
      const suffix = params.toString() ? `?${params}` : ''
      setRecommendations(
        (await api(
          `/api/analytics/ai/recommendation/${encodeURIComponent(workflow.id)}${suffix}`,
          {
            method: 'POST',
            body: JSON.stringify({ analysis_type: recommendationType }),
          },
        )) || [],
      )
    } catch (cause) {
      setError(cause.message)
    } finally {
      setRecommendationBusy(false)
    }
  }

  async function exportPdf() {
    const frame = document.createElement('iframe')
    frame.title = 'Workflow analytics PDF print view'
    Object.assign(frame.style, {
      position: 'fixed',
      width: '0',
      height: '0',
      border: '0',
      right: '0',
      bottom: '0',
    })
    document.body.appendChild(frame)
    try {
      const blob = await api(
        `/api/analytics/workflows/${encodeURIComponent(workflow.id)}/report?${query}`,
        { responseType: 'blob' },
      )
      const report = JSON.parse(await blob.text())
      const snapshot = report.statistics || {}
      const reportNodes = report.nodes?.nodes || []
      const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(workflow.name)} analytics</title><style>@page{size:A4;margin:16mm}body{font:12px Arial;color:#263449}h1{font-size:22px}h2{font-size:15px;margin-top:24px}small{color:#64748b}table{width:100%;border-collapse:collapse;font-size:10px}td,th{text-align:left;padding:7px;border-bottom:1px solid #dce4ed}th{background:#f1f5f9}.item{padding:10px;border:1px solid #dce4ed;margin:8px 0;break-inside:avoid}</style></head><body><h1>${esc(workflow.name)} analytics</h1><small>${esc(snapshot.from)} - ${esc(snapshot.to)} · ${esc(snapshot.mode)}</small><h2>Statistics</h2><table>${[
        ['Total executions', snapshot.total_executions],
        ['Completed', snapshot.completed_executions],
        ['Failed', snapshot.failed_executions],
        [
          'Success rate',
          snapshot.success_rate == null
            ? 'N/A'
            : `${Math.round(snapshot.success_rate * 100)}%`,
        ],
        ['Average turnaround', duration(snapshot.average_turnaround_ms)],
      ]
        .map(
          ([name, value]) =>
            `<tr><th>${esc(name)}</th><td>${esc(value ?? 0)}</td></tr>`,
        )
        .join(
          '',
        )}</table><h2>Node performance</h2><table><tr><th>Node</th><th>Runs</th><th>Failed</th><th>Failure rate</th><th>Average</th></tr>${reportNodes.map((node) => `<tr><td>${esc(node.node_name || node.node_type || node.node_id)}</td><td>${esc(node.total_runs)}</td><td>${esc(node.failed_runs)}</td><td>${node.failure_rate == null ? 'N/A' : `${Math.round(node.failure_rate * 100)}%`}</td><td>${esc(duration(node.average_duration_ms))}</td></tr>`).join('')}</table><h2>Recommendations</h2>${(report.recommendations || []).map((item) => `<div class="item"><b>${esc(item.type)}</b><p>${esc(item.message)}</p><p>${esc(item.suggestion)}</p></div>`).join('') || '<p>No recommendations available.</p>'}</body></html>`
      const win = frame.contentWindow
      win.document.open()
      win.document.write(html)
      win.document.close()
      win.addEventListener(
        'afterprint',
        () => setTimeout(() => frame.remove(), 1000),
        { once: true },
      )
      setTimeout(() => {
        win.focus()
        win.print()
      }, 250)
    } catch (cause) {
      frame.remove()
      setError(cause.message)
    }
  }

  return (
    <div className="workflow-analytics-content">
      <div className="workflow-analytics-filters">
        <label>
          Period
          <select
            value={period}
            onChange={(event) => setPeriod(event.target.value)}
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
            value={mode}
            onChange={(event) => {
              setMode(event.target.value)
              setVersion('')
              setEntry('')
            }}
          >
            <option value="published">Published runs</option>
            <option value="draft">Draft test runs</option>
          </select>
        </label>
        {mode === 'published' && (
          <label>
            Version
            <select
              value={version}
              onChange={(event) => {
                setVersion(event.target.value)
                setEntry('')
              }}
            >
              <option value="">All versions</option>
              {versions.map((item) => (
                <option key={item.version} value={String(item.version)}>
                  v{item.version}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Entry node
          <select
            value={entry}
            onChange={(event) => setEntry(event.target.value)}
            disabled={!entries.length}
          >
            <option value="">All entry nodes</option>
            {entries.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="workflow-analytics-actions">
        <button
          className="button button-outline"
          type="button"
          onClick={exportPdf}
        >
          Export PDF
        </button>
        <label>
          Recommendation type
          <select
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
          onClick={getRecommendations}
          disabled={recommendationBusy}
        >
          {recommendationBusy ? 'Analyzing…' : 'Get AI recommendations'}
        </button>
      </div>
      <p className="muted workflow-analytics-ai-scope">
        AI suggestions analyze published runs from the last 30 days and do not follow the selected filters.
      </p>
      {busy && <p className="muted">Loading analytics…</p>}
      {error && (
        <div className="form-alert" role="alert">
          {error}
        </div>
      )}
      {stats && (
        <div className="workflow-analytics-stats">
          {[
            ['Executions', stats.total_executions],
            ['Completed', stats.completed_executions],
            ['Failed', stats.failed_executions],
            [
              'Success rate',
              stats.success_rate == null
                ? '—'
                : `${Math.round(stats.success_rate * 100)}%`,
            ],
          ].map(([label, value]) => (
            <div key={label}>
              <small>{label}</small>
              <strong>{value ?? 0}</strong>
            </div>
          ))}
          <div>
            <small>Average turnaround</small>
            <strong>{duration(stats.average_turnaround_ms)}</strong>
          </div>
        </div>
      )}
      {trend && (
        <section className="workflow-analytics-trend">
          <h3>Execution trend</h3>
          {trend.points?.length ? (
            <ExecutionTrendChart points={trend.points} />
          ) : (
            <p className="muted">No execution trend data for this period.</p>
          )}
        </section>
      )}
      <section className="workflow-analytics-recommendations">
        <h3>Recommendations</h3>
        {ruleRecommendations.length ? (
          ruleRecommendations.map((item, index) => (
            <article key={`${item.type}:${item.node_id || 'workflow'}:${index}`}>
              <strong>{item.type.replaceAll('_', ' ')}</strong>
              <p>{item.message}</p>
              <p>{item.suggestion}</p>
            </article>
          ))
        ) : (
          <p className="muted">
            No rule based recommendations for this period. More execution data may reveal slow or unreliable steps.
          </p>
        )}
      </section>
      {recommendations && (
        <section className="workflow-analytics-recommendations">
          <h3>AI recommendations</h3>
          {recommendations.length ? (
            recommendations.map((item, index) => (
              <article
                key={`${item.type}:${item.node_id || 'workflow'}:${index}`}
              >
                <strong>{item.type.replaceAll('_', ' ')}</strong>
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
        {nodes.length
          ? nodes.map((node) => (
              <div
                className="workflow-analytics-node"
                key={`${node.version ?? 'draft'}:${node.node_id}`}
              >
                <div>
                  <strong>
                    {node.node_name || node.node_type || node.node_id}
                  </strong>
                  <small>
                    {node.total_runs} runs · {node.failed_runs} failed
                  </small>
                  <small>
                    Avg {duration(node.average_duration_ms)} · Min{' '}
                    {duration(node.min_duration_ms)} · Max{' '}
                    {duration(node.max_duration_ms)} ·{' '}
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
          : !busy && (
              <p className="muted">No node execution data for this period.</p>
            )}
      </section>
    </div>
  )
}
