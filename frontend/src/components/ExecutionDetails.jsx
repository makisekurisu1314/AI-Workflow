import React from 'react'
import { FormFeedback } from './FormFeedback'

export function ExecutionDetails({ execution, progress, analysis, nodeSnapshot }) {
  const showNodeNames = nodeSnapshot !== undefined
  const snapshotNodes = new Map((nodeSnapshot?.nodes || []).map((node) => [node.id, node]))
  const types = new Map((nodeSnapshot?.node_definitions || []).map((definition) => [
    `${definition.node_type}:${definition.version}`, definition.name,
  ]))
  const nameCounts = new Map()
  for (const node of snapshotNodes.values()) {
    const name = node.name?.trim().toLowerCase()
    if (name) nameCounts.set(name, (nameCounts.get(name) || 0) + 1)
  }
  return (
    <>
      <FormFeedback error={execution?.error_code} />
      {progress && (
        <section className="execution-metrics">
          <strong>Progress</strong>
          <p>
            {progress.completed_nodes ?? 0} / {progress.total_nodes ?? 0}{' '}
            completed · {progress.running_nodes ?? 0} running ·{' '}
            {progress.pending_nodes ?? 0} pending · {progress.failed_nodes ?? 0}{' '}
            failed
          </p>
          {progress.remaining_expected_ms != null && (
            <small>
              Estimated remaining:{' '}
              {(progress.remaining_expected_ms / 1000).toFixed(1)}s
            </small>
          )}
          {progress.warnings?.map((warning, index) => (
            <small key={index}>{warning}</small>
          ))}
        </section>
      )}
      {analysis && (
        <section className="execution-metrics">
          <strong>Duration analysis</strong>
          <p>
            Measured turnaround:{' '}
            {analysis.actual_turnaround_ms == null
              ? 'Pending'
              : `${(analysis.actual_turnaround_ms / 1000).toFixed(2)}s`}
          </p>
          {analysis.estimate?.turnaround?.expected_ms != null && (
            <small>
              Estimate:{' '}
              {(analysis.estimate.turnaround.expected_ms / 1000).toFixed(2)}s
            </small>
          )}
        </section>
      )}
      {execution?.nodes?.map((node, index) => {
        const definition = snapshotNodes.get(node.node_id)
        const name = definition?.name?.trim()
        const type = definition && (types.get(`${definition.node_type}:${definition.node_type_version}`) ||
          definition.node_type?.replaceAll('_', ' '))
        const duplicate = name && nameCounts.get(name.toLowerCase()) > 1
        return (
          <details key={node.node_id}>
            <summary>
              {showNodeNames ? name || type || `Step ${index + 1}` : node.node_id}
              {showNodeNames && duplicate && type && ` · ${type}`} · {node.status}
            </summary>
            {showNodeNames && <p><small>Node ID <code>{node.node_id}</code></small></p>}
            {node.error_code && <p>{node.error_code}</p>}
            <small>Output JSON</small>
            <pre className="task-json-output">
              {JSON.stringify({ status: node.status, output: node.output ?? {} }, null, 2)}
            </pre>
          </details>
        )
      })}
    </>
  )
}
