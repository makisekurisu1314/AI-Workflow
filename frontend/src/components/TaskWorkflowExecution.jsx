import { WorkflowTestResult } from './WorkflowTestResult'
import { FormFeedback } from './FormFeedback'
import { WorkflowRunInputFields } from './WorkflowRunInputFields'
import { createRequestKey } from '../utils/requestKey'
import { buildWorkflowInput, declaredWorkflowInputs } from '../utils/workflowRunInputs'
import { titleCase as label } from '../utils/format'
import { getTriggerNodes } from '../utils/workflowGraph'
import React, { useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import { Icon } from './Icon'

export function TaskWorkflowExecution({
  task,
  canvas,
  canExecute,
  loading,
  onTaskChange,
  testRun,
  liveRevision,
}) {
  const [input, setInput] = useState({ mode: 'fields', values: {} })
  const [entry, setEntry] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [refreshing, setRefreshing] = useState(true)
  const [taskLoaded, setTaskLoaded] = useState(false)
  const [estimate, setEstimate] = useState(null)
  const [estimating, setEstimating] = useState(false)

  useEffect(() => {
    let active = true
    if (!taskLoaded) setRefreshing(true)
    api(`/api/tasks/${encodeURIComponent(task.id)}`)
      .then((latest) => {
        if (!active) return
        onTaskChange(latest)
        setTaskLoaded(true)
      })
      .catch((err) => {
        if (active && !taskLoaded) setError(err.message)
      })
      .finally(() => {
        if (active) setRefreshing(false)
      })
    return () => {
      active = false
    }
  }, [task.id, onTaskChange, liveRevision])

  const entries = useMemo(() => getTriggerNodes(canvas), [canvas])
  const fields = declaredWorkflowInputs(canvas)

  useEffect(() => {
    setEntry(entries.length === 1 ? entries[0].id : '')
  }, [entries])

  useEffect(() => {
    setEstimate(null)
  }, [input, entry, task.revision])

  const runnable =
    taskLoaded &&
    !refreshing &&
    canExecute &&
    ['pending', 'in_progress', 'changes_requested'].includes(task.status) &&
    !task.active_execution_count
  const locked = !runnable || loading || busy || estimating
  const canStart = !locked && (entries.length <= 1 || Boolean(entry))

  async function getEstimate() {
    if (!canStart) return
    setEstimating(true)
    setError('')
    try {
      setEstimate(
        await api(`/api/tasks/${encodeURIComponent(task.id)}/estimate`, {
          method: 'POST',
          body: JSON.stringify({
            revision: task.revision,
            entry_node_id: entry || null,
            input: buildWorkflowInput(fields, input),
          }),
        }),
      )
    } catch (err) {
      setError(err.message)
    } finally {
      setEstimating(false)
    }
  }

  async function execute(event) {
    event.preventDefault()
    if (!canStart) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const execution = await api(
        `/api/tasks/${encodeURIComponent(task.id)}/executions`,
        {
          method: 'POST',
          body: JSON.stringify({
            revision: task.revision,
            request_key: createRequestKey(),
            entry_node_id: entry || null,
            input: buildWorkflowInput(fields, input),
          }),
        },
      )
      onTaskChange({
        ...task,
        status: 'in_progress',
        active_execution_count: 1,
        current_execution_id: execution.id,
      })
      setNotice(
        `Execution started (${execution.status}). Return to Tasks to track the result and submit for review.`,
      )
      try {
        onTaskChange(await api(`/api/tasks/${encodeURIComponent(task.id)}`))
      } catch {
        // The execution has already started successfully.
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <details className="task-workflow-execution">
      <summary className="task-execution-heading">
        <span className="task-execution-icon">
          <Icon name="spark" size={16} />
        </span>
        <span className="task-execution-title">
          <span>Task execution</span>
          <strong>{task.title}</strong>
        </span>
        <span className={`task-execution-status status-${task.status}`}>
          {label(task.status)}
        </span>
        <span className="task-execution-chevron" aria-hidden="true" />
      </summary>

      <form className="task-execution-form" onSubmit={execute}>
        {(entries.length > 1 || fields.length > 0) && (
          <div className="task-execution-fields">
            {entries.length > 1 && (
              <label className="form-field">
                <span>Workflow entry</span>
                <select
                  className="form-control form-control-compact"
                  required
                  disabled={locked}
                  value={entry}
                  onChange={(event) => setEntry(event.target.value)}
                >
                  <option value="">Choose trigger</option>
                  {entries.map((node) => (
                    <option key={node.id} value={node.id}>
                      {node.name || node.node_type}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <WorkflowRunInputFields fields={fields} input={input} onChange={setInput} allowJson={false} disabled={locked} />
          </div>
        )}

        <div className="task-execution-footer">
          <div className="task-execution-availability">
            <span
              className={`task-execution-dot ${runnable ? 'is-ready' : ''}`}
            />
            {refreshing
              ? 'Checking task availability…'
              : runnable
                ? 'Ready to execute this published version'
                : 'Execution is currently unavailable'}
          </div>
          <div className="task-execution-actions">
            <button
              className="button button-outline button-compact"
              type="button"
              disabled={!canStart}
              onClick={getEstimate}
            >
              {estimating ? 'Estimating…' : 'Estimate time'}
            </button>
            <button
              className="button button-primary button-compact"
              disabled={!canStart}
            >
              <Icon name="arrow" size={14} />{' '}
              {busy ? 'Starting…' : 'Execute workflow'}
            </button>
          </div>
        </div>

        {!runnable && !notice && !refreshing && (
          <p className="task-execution-help">
            Only the assignee can execute while the task is Pending, In progress,
            or Changes requested, with no active run.
          </p>
        )}
        {estimate && (
          <div className="task-estimate-result" role="status">
            <div className="task-estimate-summary">
              <span>
                <Icon name="clock" size={16} />
              </span>
              <div>
                <strong>Estimated execution time</strong>
                {estimate.prediction ? (
                  <p>
                    {estimate.prediction.expected_ms != null
                      ? `About ${(estimate.prediction.expected_ms / 1000).toFixed(1)}s expected`
                      : 'Expected time unavailable'}{' '}
                    · {(estimate.prediction.min_ms / 1000).toFixed(1)}–
                    {(estimate.prediction.max_ms / 1000).toFixed(1)}s range ·{' '}
                    {label(estimate.prediction.basis)}
                  </p>
                ) : (
                  <p>Not enough information to estimate the total duration.</p>
                )}
              </div>
            </div>
            {!!estimate.nodes?.length && (
              <div className="task-estimate-nodes">
                {estimate.nodes.map((node) => (
                  <div key={node.node_id}>
                    <span>
                      {canvas?.nodes?.find((item) => item.id === node.node_id)
                        ?.name || node.node_id}
                    </span>
                    <strong>
                      {node.prediction
                        ? `${(node.prediction.min_ms / 1000).toFixed(1)}–${(node.prediction.max_ms / 1000).toFixed(1)}s`
                        : 'No estimate'}
                    </strong>
                    {node.suggestions?.map((suggestion, index) => (
                      <small key={index}>{suggestion}</small>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        <WorkflowTestResult
          execution={testRun}
          canvas={canvas}
          title="Latest workflow test"
          className="task-workflow-test-result"
        />
        <FormFeedback
          error={error}
          notice={notice}
          className="task-execution-message"
        />
      </form>
    </details>
  )
}
