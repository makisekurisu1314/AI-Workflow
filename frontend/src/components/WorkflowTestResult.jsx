import React from 'react'
import { orderNodesByFlow, workflowNodeOrder } from '../utils/workflowNodeOrder'

export function WorkflowTestResult({
  execution,
  canvas,
  title = 'Draft test',
  className = '',
}) {
  if (!execution) return null
  const nodes = orderNodesByFlow(
    execution.nodes || [],
    workflowNodeOrder(canvas?.nodes || [], canvas?.edges || []),
  )
  return (
    <section
      className={`workflow-test-result ${className}`.trim()}
      aria-live="polite"
    >
      <div className="workflow-test-result-heading">
        <strong>
          {title}: {execution.status}
        </strong>
        <small>Execution {execution.id}</small>
      </div>
      {execution.error_code && (
        <p className="workflow-test-error">{execution.error_code}</p>
      )}
      {!!nodes.length && (
        <div className="workflow-test-node-list">
          {nodes.map((node) => (
            <div key={node.node_id}>
              <span>
                {canvas?.nodes?.find((item) => item.id === node.node_id)
                  ?.name || node.node_id}
              </span>
              <strong className={`test-node-status status-${node.status}`}>
                {node.status}
              </strong>
              {node.error_code && <small>{node.error_code}</small>}
              {node.output != null && (
                <pre className="workflow-test-output">
                  {JSON.stringify(node.output, null, 2)}
                </pre>
              )}
            </div>
          ))}
        </div>
      )}
      {execution.output != null && (
        <pre className="workflow-test-output">
          {JSON.stringify(execution.output, null, 2)}
        </pre>
      )}
    </section>
  )
}
