import React from 'react'
import { FormFeedback } from './FormFeedback'

const failureReasons = {
  SETTING_RESOLUTION_FAILED: 'A required input value was missing.',
  BRANCH_OUTPUT_UNAVAILABLE: 'The branch that supplies a required value did not run.',
  CONDITION_VARIABLE_MISSING: 'The condition did not receive a text value.',
  INVALID_CONDITION: 'The condition could not be evaluated.',
  FORMAT_TEXT_INPUT_INVALID: 'The step did not receive valid text to format.',
  FORMAT_TEXT_SEARCH_EMPTY: 'The text to find was empty.',
  EMAIL_SETTINGS_INVALID: 'The email settings are incomplete or invalid.',
  EMAIL_DELIVERY_FAILED: 'The mail service did not confirm delivery.',
  AI_UNAVAILABLE: 'The configured AI service was unavailable.',
  EXECUTOR_UNAVAILABLE: 'This step could not run because its service was unavailable.',
  NODE_TIMEOUT: 'The step took too long to respond.',
  EXECUTION_INTERRUPTED: 'The execution was interrupted before it finished.',
  INVALID_EXECUTION_DEFINITION: 'The workflow configuration could not be run.',
}

export function ExecutionDetails({ execution, progress, analysis, nodeSnapshot, summarizeFailure = false }) {
  const duration = analysis?.actual_turnaround_ms
  const estimate = analysis?.estimate?.turnaround?.expected_ms
  const remaining = progress?.remaining_expected_ms
  const pendingCounts = [
    [progress?.running_nodes, 'running'],
    [progress?.pending_nodes, 'pending'],
    [progress?.failed_nodes, 'failed'],
  ].filter(([count]) => count > 0)
  const showNodeNames = nodeSnapshot !== undefined
  const snapshotNodes = new Map((nodeSnapshot?.nodes || []).map((node) => [node.id, node]))
  const failedNode = execution?.nodes?.find((node) => node.status === 'failed')
  const failedName = snapshotNodes.get(failedNode?.node_id)?.name?.trim()
  const errorCode = execution?.error_code || failedNode?.error_code
  const failureReason = failureReasons[failedNode?.error_code] || failureReasons[errorCode] ||
    (failedNode ? 'This step did not complete. Check its details below.' : 'The workflow stopped before it finished.')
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
      {summarizeFailure ? (
        errorCode ? (
          <details className="execution-failure">
            <summary>{failedName && <strong>{failedName} · </strong>}{failureReason}</summary>
            <code className="execution-error-code">{errorCode}</code>
          </details>
        ) : execution?.status === 'failed' && (
          <span className="execution-failure">{failureReason}</span>
        )
      ) : <FormFeedback error={execution?.error_code} />}
      {(progress || duration != null || estimate != null) && (
        <section className="execution-metrics" aria-label="Execution summary">
          <div className="execution-metrics-summary">
            {progress && <strong>{progress.completed_nodes ?? 0} / {progress.total_nodes ?? 0} completed</strong>}
            {pendingCounts.map(([count, label]) => <span key={label}>{count} {label}</span>)}
            {remaining > 0 && !['completed', 'failed', 'cancelled', 'waiting_for_approval', 'waiting_for_input'].includes(execution?.status) && (
              <span>≈ {(remaining / 1000).toFixed(1)}s remaining</span>
            )}
            {duration != null && <span>Duration {(duration / 1000).toFixed(2)}s</span>}
            {estimate != null && <span>Estimated {(estimate / 1000).toFixed(2)}s</span>}
          </div>
          {progress?.warnings?.map((warning, index) => <small key={index}>{warning}</small>)}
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
              {showNodeNames && duplicate && type && ` · ${type}`} · {node.status === 'waiting_for_input' ? 'Waiting for input' : node.status === 'waiting_for_approval' ? 'Waiting for approval' : node.status}
              {node.reused_from && ' · Reused from a previous run'}
            </summary>
            {showNodeNames && <p><small>Node ID <code>{node.node_id}</code></small></p>}
            {node.error_code && <p>{summarizeFailure
              ? <code className="execution-error-code">{node.error_code}</code>
              : node.error_code}</p>}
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
