import { formatDuration } from './format.js'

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

export function workflowReportHtml(report, workflowName) {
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
    @page{size:A4;margin:16mm}*{box-sizing:border-box}body{font:12px/1.45 Arial,sans-serif;color:#233044;margin:0}h1{font-size:24px;margin:0 0 4px}h2{font-size:16px;margin:24px 0 8px;border-bottom:1px solid #dce4ed;padding-bottom:5px}.meta{color:#64748b;font-size:10px}.cards{display:grid;grid-template-columns:repeat(5,1fr);gap:8px;margin:18px 0}.card{border:1px solid #dce4ed;border-radius:7px;padding:10px}.card span{display:block;color:#64748b;font-size:10px}.card strong{font-size:18px}table{width:100%;border-collapse:collapse;font-size:10px;margin:8px 0 16px}th,td{text-align:left;padding:6px;border-bottom:1px solid #e7edf3;vertical-align:top}th{background:#f2f5f8;color:#475569}.empty{color:#64748b}.recommendation{padding:8px 10px;border:1px solid #dce4ed;border-radius:6px;margin:8px 0;break-inside:avoid}.recommendation strong{color:#3859a6;text-transform:capitalize}.recommendation p{margin:5px 0 0}.footer{margin-top:24px;color:#64748b;font-size:9px}@media print{h2{break-after:avoid}tr,.card{break-inside:avoid}}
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
      ['Average turnaround', formatDuration(stats.average_turnaround_ms)],
    ]
      .map(
        ([label, value]) =>
          `<div class="card"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value ?? 0)}</strong></div>`,
      )
      .join('')}</div>
    <h2>Execution trend (${escapeHtml(report.trend?.interval || '')})</h2><table><thead><tr><th>Bucket</th><th>Total</th><th>Completed</th><th>Failed</th><th>Running</th></tr></thead><tbody>${rows(points, (item) => [item.bucket_start, item.total_executions, item.completed_executions, item.failed_executions, item.running_executions], 5)}</tbody></table>
    <h2>Node performance</h2><table><thead><tr><th>Node</th><th>Runs</th><th>Completed</th><th>Failed</th><th>Failure rate</th><th>Average duration</th></tr></thead><tbody>${rows(nodes, (item) => [item.node_name || item.node_type || item.node_id, item.total_runs, item.completed_runs, item.failed_runs, item.failure_rate == null ? 'N/A' : `${Math.round(item.failure_rate * 100)}%`, formatDuration(item.average_duration_ms)], 6)}</tbody></table>
    <h2>Recommendations</h2>${recommendations.length ? recommendations.map((item) => `<div class="recommendation"><strong>${escapeHtml(item.type)}</strong>${item.node_id ? `<span> · ${escapeHtml(nodes.find((node) => node.node_id === item.node_id)?.node_name || item.node_id)}</span>` : ''}<p>${escapeHtml(item.message)}</p><p>${escapeHtml(item.suggestion)}</p></div>`).join('') : '<p class="empty">No recommendations available.</p>'}
    <div class="footer">Report generated from visible workflow execution data.</div></body></html>`
}


