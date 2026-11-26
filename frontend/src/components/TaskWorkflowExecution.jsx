import { WorkflowTestResult } from './WorkflowTestResult'
import { FormFeedback } from './FormFeedback'
import { createRequestKey } from '../utils/requestKey'
import { parseJsonObject } from '../utils/json'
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
}) {
  const [input, setInput] = useState('{}')
  const [inputOpen, setInputOpen] = useState(false)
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
    setRefreshing(true)
    setTaskLoaded(false)
    api(`/api/tasks/${encodeURIComponent(task.id)}`)
      .then((latest) => {
        if (!active) return
        onTaskChange(latest)
        setTaskLoaded(true)
      })
      .catch((err) => {
        if (active) setError(err.message)
      })
      .finally(() => {
        if (active) setRefreshing(false)
      })
    return () => {
      active = false
    }
  }, [task.id, onTaskChange])

  const entries = useMemo(() => getTriggerNodes(canvas), [canvas])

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

  async function getEstimate() {
    if (!runnable || estimating || busy || loading) return
    setEstimating(true)
    setError('')
    try {
      setEstimate(
        await api(`/api/tasks/${encodeURIComponent(task.id)}/estimate`, {
          method: 'POST',
          body: JSON.stringify({
            revision: task.revision,
            entry_node_id: entry || null,
            input: parseJsonObject(input),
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
    if (!runnable || busy || estimating || loading) return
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
            input: parseJsonObject(input),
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
    <form className="task-workflow-execution" onSubmit={execute}>
      <div className="task-execution-heading">
        <span className="task-execution-icon">
          <Icon name="spark" size={16} />
        </span>
        <div className="task-execution-title">
          <span>Task execution</span>
          <strong>{task.title}</strong>
        </div>
        <span className={`task-execution-status status-${task.status}`}>
          {label(task.status)}
        </span>
      </div>

      <div className="task-execution-fields">
        {entries.length > 1 && (
          <label className="form-field">
            <span>Workflow entry</span>
            <select
              className="form-control form-control-compact"
              required
              disabled={!runnable || busy || loading}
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
        <div className="task-execution-input">
          <button
            className="button button-outline task-input-toggle"
            type="button"
            aria-expanded={inputOpen}
            onClick={() => setInputOpen((open) => !open)}
          >
            {inputOpen ? 'Hide workflow input' : 'Add workflow input'}
          </button>
          {inputOpen && (
            <label className="form-field">
              <span>
                Workflow input <small>Optional · JSON object</small>
              </span>
              <textarea
                className="form-control form-control-compact"
                rows={3}
                spellCheck={false}
                disabled={!runnable || busy || loading}
                value={input}
                onChange={(event) => setInput(event.target.value)}
              />
            </label>
          )}
        </div>
      </div>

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
            disabled={
              !runnable ||
              estimating ||
              busy ||
              loading ||
              (entries.length > 1 && !entry)
            }
            onClick={getEstimate}
          >
            {estimating ? 'Estimating…' : 'Estimate time'}
          </button>
          <button
            className="button button-primary button-compact"
            disabled={
              !runnable ||
              busy ||
              estimating ||
              loading ||
              (entries.length > 1 && !entry)
            }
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
  )
}
