import { formatDateTime, formatDuration } from './format.js'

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

// Analytics keeps a separate record for each published version or draft
// revision. Combine those records by canvas node ID so one node is shown once.
export function aggregateNodePerformance(nodes = []) {
  const grouped = new Map()
  for (const node of nodes) {
    const key = node.node_id || `${node.node_type || 'node'}:${node.node_name || ''}`
    const current = grouped.get(key)
    if (!current) {
      grouped.set(key, {
        ...node,
        _durationTotal: (node.average_duration_ms ?? 0) * (node.duration_samples ?? 0),
        _versions: new Set(node.version == null ? [] : [node.version]),
        _revisions: new Set(node.source_revision == null ? [] : [node.source_revision]),
      })
      continue
    }
    current.node_name = node.node_name || current.node_name
    current.node_type = node.node_type || current.node_type
    for (const field of [
      'total_runs', 'started_runs', 'pending_runs', 'running_runs',
      'completed_runs', 'failed_runs', 'skipped_runs', 'cancelled_runs',
      'duration_samples',
    ]) {
      current[field] = (current[field] ?? 0) + (node[field] ?? 0)
    }
    current._durationTotal += (node.average_duration_ms ?? 0) * (node.duration_samples ?? 0)
    if (node.min_duration_ms != null) {
      current.min_duration_ms = current.min_duration_ms == null
        ? node.min_duration_ms
        : Math.min(current.min_duration_ms, node.min_duration_ms)
    }
    if (node.max_duration_ms != null) {
      current.max_duration_ms = current.max_duration_ms == null
        ? node.max_duration_ms
        : Math.max(current.max_duration_ms, node.max_duration_ms)
    }
    if (node.version != null) current._versions.add(node.version)
    if (node.source_revision != null) current._revisions.add(node.source_revision)
  }
  return [...grouped.values()].map((node) => {
    const { _durationTotal, _versions, _revisions, ...result } = node
    result.average_duration_ms = result.duration_samples
      ? _durationTotal / result.duration_samples
      : null
    result.success_rate = result.completed_runs + result.failed_runs
      ? result.completed_runs / (result.completed_runs + result.failed_runs)
      : null
    result.versions_count = _versions.size
    result.revisions_count = _revisions.size
    return result
  }).sort((left, right) => (right.total_runs ?? 0) - (left.total_runs ?? 0))
}

export function workflowReportHtml(report, workflowName, entryNodeName) {
  const stats = report.statistics || {}
  const nodes = aggregateNodePerformance(report.nodes?.nodes || [])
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
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(workflowName)} analytics</title><style>
    @page { size: A4; margin: 16mm }
    * { box-sizing: border-box }
    body { margin: 0; color: #233044; font: 13px/1.5 system-ui, sans-serif; overflow-wrap: anywhere }
    h1 { margin: 0 0 6px; font-size: 25px; line-height: 1.2 }
    h2 { margin: 24px 0 8px; font-size: 16px }
    .report { background: white }
    .meta { display: flex; flex-wrap: wrap; gap: 4px 14px; color: #536178; font-size: 11px }
    .mode { text-transform: capitalize; font-weight: 600 }
    .cards { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 8px; margin: 18px 0 }
    .card { display: flex; flex-direction: column; justify-content: space-between; gap: 4px; border: 1px solid #dce4ed; border-radius: 7px; padding: 9px 10px }
    .card span { color: #536178; font-size: 11px }
    .card strong { font-size: 19px; line-height: 1.2 }
    table { width: 100%; table-layout: fixed; border-collapse: collapse; font-size: 11px; font-variant-numeric: tabular-nums }
    th, td { padding: 7px 6px; text-align: right; border-bottom: 1px solid #e3e9f1; vertical-align: top }
    th:first-child, td:first-child { width: 32%; text-align: left }
    th { background: #eef2f7; color: #475569 }
    .empty { color: #536178 }
    .recommendation { padding: 8px 10px; border: 1px solid #dce4ed; border-radius: 6px; margin: 8px 0; break-inside: avoid }
    .recommendation strong { color: #3859a6; text-transform: capitalize }
    .recommendation p { margin: 5px 0 0 }
    .footer { margin-top: 20px; color: #536178; font-size: 10px }
    @media screen {
      body { background: #eef2f7; padding: clamp(8px, 2.5vw, 22px) }
      .report { max-width: 760px; margin: auto; padding: clamp(12px, 4vw, 30px); border: 1px solid #dce4ed; border-radius: 8px }
      .table-scroll { overflow-x: auto }
      table { min-width: 420px }
    }
    @media screen and (max-width: 520px) {
      .cards { grid-template-columns: repeat(2, minmax(0, 1fr)) }
      h1 { font-size: 20px }
    }
    @media print {
      h2 { break-after: avoid }
      thead { display: table-header-group }
      tr, .cards { break-inside: avoid }
    }
    </style></head><body><main class="report"><h1>${escapeHtml(workflowName)} analytics</h1>
    <div class="meta">
      ${stats.mode ? `<span class="mode">${escapeHtml(stats.mode)}</span>` : ''}
      ${stats.version != null ? `<span>Version ${escapeHtml(stats.version)}</span>` : ''}
      ${entryNodeName ? `<span>Entry node: ${escapeHtml(entryNodeName)}</span>` : ''}
      ${stats.from && stats.to ? `<span>${escapeHtml(formatDateTime(stats.from))} – ${escapeHtml(formatDateTime(stats.to))}</span>` : ''}
      ${report.generated_at ? `<span>Generated ${escapeHtml(formatDateTime(report.generated_at))}</span>` : ''}
    </div>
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
      ['Average turnaround', formatDuration(stats.average_turnaround_ms)],
    ]
      .map(
        ([label, value]) =>
          `<div class="card"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value ?? 0)}</strong></div>`,
      )
      .join('')}</div>
    <h2>Execution trend${report.trend?.interval ? ` (${escapeHtml(report.trend.interval)})` : ''}</h2><div class="table-scroll"><table><thead><tr><th>Bucket</th><th>Total</th><th>Completed</th><th>Failed</th><th>Running</th></tr></thead><tbody>${rows(points, (item) => [item.bucket_start, item.total_executions, item.completed_executions, item.failed_executions, item.running_executions], 5)}</tbody></table></div>
    <h2>Node performance</h2><div class="table-scroll"><table><thead><tr><th>Node</th><th>Runs</th><th>Completed</th><th>Failed</th><th>Success rate</th><th>Avg. duration</th></tr></thead><tbody>${rows(nodes, (item) => [item.node_name || item.node_type || item.node_id, item.total_runs, item.completed_runs, item.failed_runs, item.success_rate == null ? 'N/A' : `${Math.round(item.success_rate * 100)}%`, formatDuration(item.average_duration_ms)], 6)}</tbody></table></div>
    <h2>Recommendations</h2>${recommendations.length ? recommendations.map((item) => `<div class="recommendation"><strong>${escapeHtml(item.type)}</strong>${item.node_id ? `<span> · ${escapeHtml(nodes.find((node) => node.node_id === item.node_id)?.node_name || item.node_id)}</span>` : ''}<p>${escapeHtml(item.message)}</p><p>${escapeHtml(item.suggestion)}</p></div>`).join('') : '<p class="empty">No recommendations available.</p>'}
    <div class="footer">Report generated from visible workflow execution data.</div></main></body></html>`
}
