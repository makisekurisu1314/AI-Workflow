import React, { useEffect, useRef } from 'react'
import { Icon } from './Icon'
import { orderNodesByFlow, workflowNodeOrder } from '../utils/workflowNodeOrder'

const failureGuidance = {
  SETTING_RESOLUTION_FAILED: 'A value this step needs was missing. Check its run inputs and confirm the step that supplies the value ran on this path.',
  CONDITION_VARIABLE_MISSING: 'This decision needs a text value. Check the value it reads in Parameters, then supply it when you run the test again.',
  FORMAT_TEXT_INPUT_INVALID: 'This step needs text to format. Check that Text contains a value or links to a text output.',
  FORMAT_TEXT_SEARCH_EMPTY: 'Enter the text you want to find before running the replacement.',
  EMAIL_SETTINGS_INVALID: 'Check the recipient, subject, and message in this step’s settings.',
  EMAIL_DELIVERY_FAILED: 'Check the mail connection and whether the message was delivered before running the test again.',
  AI_UNAVAILABLE: 'Check that an AI service is configured for this step and available in the workspace.',
  PREVIEW_STEP_UNSUPPORTED: 'This step needs a live service. Use Live test to verify it.',
  TASK_INPUT_INVALID: 'Enter a task title and choose an assignee in node settings.',
  TASK_ASSIGNMENT_FORBIDDEN: 'The run needs permission to manage tasks, and the assignee must be able to work on tasks in this workspace.',
  TASK_CREATE_FAILED: 'The task could not be saved. Check the execution details and try again.',
  AI_FORBIDDEN: 'This AI connection is unavailable to your role for this run. For a draft test, use the same connection as the published node.',
  TEST_DESTINATION_UNAVAILABLE: 'The approved test destination changed. Run a new test with the current Workspace settings.',
  NODE_TIMEOUT: 'The step took too long to respond. Check the connected service and whether it already processed the request before trying again.',
  EXECUTION_INTERRUPTED: 'The test was interrupted. Check what the completed steps already did before running it again.',
}

export function WorkflowTestResult({
  execution,
  canvas,
  title = 'Draft test',
  className = '',
  collapsed = false,
  onToggle,
  onClose,
  onOpenNode,
}) {
  if (!execution) return null
  const nodes = orderNodesByFlow(
    execution.nodes || [],
    workflowNodeOrder(canvas?.nodes || [], canvas?.edges || []),
  )
  const failed = nodes.find((node) => node.status === 'failed')
  const failedNode = canvas?.nodes?.find((node) => node.id === failed?.node_id)
  const failedTest = execution.status === 'failed'
  const heading = (
    <>
      <strong>{execution.preview ? 'Basic test' : title}: {execution.status}</strong>
      {!collapsed && <small>Execution {execution.id}</small>}
    </>
  )
  return (
    <section
      className={`workflow-test-result ${className}`.trim()}
      aria-live="polite"
    >
      <div className="workflow-test-result-heading">
        {onToggle ? (
          <button className="workflow-test-heading-toggle" type="button"
            aria-expanded={!collapsed} onClick={onToggle}
          >
            <Icon name="chevron" size={13} />
            {heading}
          </button>
        ) : heading}
        {onClose && (
          <button className="workflow-test-dismiss" type="button"
            aria-label="Close draft test results" title="Close draft test results" onClick={onClose}
          ><Icon name="close" size={13} /></button>
        )}
      </div>
      {!collapsed && execution.preview && (
        <small className="workflow-basic-test-note">AI and delivery results are samples.</small>
      )}
      {!collapsed && failedTest && (
        <div className="workflow-test-failure" tabIndex={-1} data-test-failed>
          <strong>{failedNode?.name ? `Failed at ${failedNode.name}` : 'The test stopped before completing'}</strong>
          <p>{failureGuidance[failed?.error_code || execution.error_code] ||
            (failedNode
              ? 'Review this step’s inputs and connection. Open its details below for the error code.'
              : 'Open the technical details below if available, then review the workflow before trying again.')}</p>
          {failedNode && onOpenNode && (
            <button className="workflow-test-recovery-link" type="button"
              onClick={() => onOpenNode(failedNode.id)}
            >Open node settings</button>
          )}
        </div>
      )}
      {!collapsed && execution.error_code && execution.error_code !== failed?.error_code && (
        <details>
          <summary>Technical details</summary>
          <code>{execution.error_code}</code>
        </details>
      )}
      {!collapsed && !!nodes.length && (
        <div key={execution.id} className="workflow-test-node-list">
          {nodes.map((node) => {
            const heading = (
              <span className="workflow-test-node-heading">
                <span>{canvas?.nodes?.find((item) => item.id === node.node_id)?.name || node.node_id}</span>
                <strong className={`test-node-status status-${node.status}`}>{node.status === 'waiting_for_input' ? 'Waiting for input' : node.status === 'waiting_for_approval' ? 'Waiting for approval' : node.status}</strong>
              </span>
            )
            if (node.output == null && !node.error_code) return <div key={node.node_id}>{heading}</div>
            return (
              <details key={node.node_id}>
                <summary>{heading}</summary>
                {node.error_code && <code>{node.error_code}</code>}
                {node.output != null && (
                  <pre className="workflow-test-output">{JSON.stringify(node.output, null, 2)}</pre>
                )}
              </details>
            )
          })}
        </div>
      )}
      {!collapsed && execution.output != null && (
        <details key={execution.id}>
          <summary>Execution output</summary>
          <pre className="workflow-test-output">
            {JSON.stringify(execution.output, null, 2)}
          </pre>
        </details>
      )}
    </section>
  )
}

export function WorkflowDraftTestPanel({ execution, canvas, collapsed, onToggle, onClose, onOpenNode }) {
  const panel = useRef(null)
  const { id, status } = execution
  useEffect(() => {
    if (collapsed || status !== 'failed') return
    const failed = panel.current?.querySelector('[data-test-failed]')
    failed?.focus({ preventScroll: true })
    failed?.scrollIntoView({ block: 'nearest' })
  }, [id, status, collapsed])

  return (
    <div id="workflow-draft-test-panel" className="workflow-draft-test-panel" ref={panel}
      role="region" aria-label="Draft test results"
    >
      <WorkflowTestResult execution={execution} canvas={canvas}
        collapsed={collapsed} onToggle={onToggle} onClose={onClose} onOpenNode={onOpenNode}
      />
    </div>
  )
}
