import React from 'react'
import { FormFeedback } from './FormFeedback'

export function ExecutionDetails({ execution, progress, analysis }) {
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
      {execution?.nodes?.map((node) => (
        <details key={node.node_id}>
          <summary>
            {node.node_id} · {node.status}
          </summary>
          {node.error_code && <p>{node.error_code}</p>}
          <pre className="task-json-output">
            {JSON.stringify(node.outputs, null, 2)}
          </pre>
        </details>
      ))}
    </>
  )
}
