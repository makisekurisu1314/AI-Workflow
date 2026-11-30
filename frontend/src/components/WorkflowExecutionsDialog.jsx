import { formatDateTime } from '../utils/format'
import { ExecutionRetryDialog } from './ExecutionRetryDialog'
import { ToggleSwitch } from './ToggleSwitch'
import { getTriggerNodes } from '../utils/workflowGraph'
import { FormFeedback } from './FormFeedback'
import { WorkflowActivityList } from './WorkflowActivityList'
import { ExecutionDetails } from './ExecutionDetails'
import { createRequestKey } from '../utils/requestKey'
import { parseJsonObject } from '../utils/json'
import {
  fetchExecutionMetrics,
  cancelExecution as requestCancelExecution,
  retryExecution as requestRetryExecution,
} from '../services/executions'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { DialogShell } from './DialogShell'

export default function WorkflowExecutionsDialog({
  workflow,
  canExecute,
  initialMode = 'history',
  triggerEnabled,
  triggerStatusLoading,
  onToggleWorkflow,
  activity = [],
  onOpenWorkflowVersion,
  onClose,
}) {
  const [retryConfirmationOpen, setRetryConfirmationOpen] = useState(false)
  const [mode, setMode] = useState(initialMode)
  const [activeSection, setActiveSection] = useState('executions')
  const [runs, setRuns] = useState([])
  const [runsLoaded, setRunsLoaded] = useState(false)
  const [selected, setSelected] = useState(null)
  const [progress, setProgress] = useState(null)
  const [analysis, setAnalysis] = useState(null)
  const [input, setInput] = useState('{}')
  const [manualEntries, setManualEntries] = useState([])
  const [hasAutomaticTrigger, setHasAutomaticTrigger] = useState(false)
  const [entry, setEntry] = useState('')
  const [triggerLoading, setTriggerLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [versions, setVersions] = useState([])
  const executionRequestRef = useRef(0)
  const historyRefreshInFlightRef = useRef(false)

  async function toggleActivation() {
    if (
      !onToggleWorkflow ||
      triggerStatusLoading ||
      triggerEnabled == null ||
      busy
    )
      return
    setBusy(true)
    setError('')
    try {
      await onToggleWorkflow()
    } catch (cause) {
      setError(cause.message)
    } finally {
      setBusy(false)
    }
  }

  const refresh = useCallback(async ({ silent = false } = {}) => {
    if (historyRefreshInFlightRef.current) return
    historyRefreshInFlightRef.current = true
    if (!silent) {
      setBusy(true)
      setError('')
    }
    try {
      const nextRuns =
        (await api(
          `/api/workflows/${encodeURIComponent(workflow.id)}/executions?limit=20`,
        )) || []
      setRuns(nextRuns)
      setRunsLoaded(true)
      setSelected((current) => {
        if (!current) return null
        const currentSummary = nextRuns.find((item) => item.id === current.id)
        return currentSummary
          ? {
              ...current,
              status: currentSummary.status,
              error_code: currentSummary.error_code,
            }
          : null
      })
    } catch (cause) {
      if (!silent) setError(cause.message)
    } finally {
      historyRefreshInFlightRef.current = false
      if (!silent) setBusy(false)
    }
  }, [workflow.id])

  useEffect(() => {
    const historyVisible = activeSection === 'executions' && mode === 'history'
    if (!historyVisible) return undefined
    void refresh()
    const interval = window.setInterval(() => {
      void refresh({ silent: true })
    }, 5000)
    return () => window.clearInterval(interval)
  }, [workflow.id, activeSection, mode, refresh])

  useEffect(() => {
    let active = true
    api(`/api/workflows/${encodeURIComponent(workflow.id)}/versions?limit=100`)
      .then((items) => {
        if (active) setVersions(items || [])
      })
      .catch((cause) => {
        if (active) setError(cause.message)
      })
    return () => {
      active = false
    }
  }, [workflow.id])

  useEffect(() => {
    let active = true
    setTriggerLoading(true)
    Promise.all([
      api(`/api/workflows/${encodeURIComponent(workflow.id)}/canvas`),
      api(`/api/workflows/${encodeURIComponent(workflow.id)}/node-types`),
    ])
      .then(([canvas, definitions]) => {
        if (!active) return
        const triggers = getTriggerNodes(canvas, definitions).map((node) => {
          const definition = definitions.find(
            (item) =>
              item.node_type === node.node_type &&
              item.version === node.node_type_version,
          )
          return {
            id: node.id,
            name: node.name || definition.name || node.node_type,
            kind: definition.execution.trigger,
          }
        })
        const manual = triggers.filter((item) => item.kind === 'manual')
        setManualEntries(manual)
        setEntry(manual.length === 1 ? manual[0].id : '')
        setHasAutomaticTrigger(
          triggers.some(
            (item) => item.kind === 'schedule' || item.kind === 'webhook',
          ),
        )
      })
      .catch(() => {
        if (active) {
          setManualEntries([])
          setHasAutomaticTrigger(false)
        }
      })
      .finally(() => {
        if (active) setTriggerLoading(false)
      })
    return () => {
      active = false
    }
  }, [workflow.id])

  async function run(event) {
    event.preventDefault()
    if (
      !canExecute ||
      !workflow.published_version ||
      !manualEntries.length ||
      busy
    )
      return
    setBusy(true)
    setError('')
    try {
      const parsed = parseJsonObject(input)
      const execution = await api(
        `/api/workflows/${encodeURIComponent(workflow.id)}/instances`,
        {
          method: 'POST',
          body: JSON.stringify({
            version: workflow.published_version,
            request_key: createRequestKey(),
            input: parsed,
            entry_node_id: entry || null,
          }),
        },
      )
      setSelected(execution)
      setProgress(null)
      setAnalysis(null)
      setMode('history')
      setRunsLoaded(true)
      setRuns((current) => [
        execution,
        ...current.filter((item) => item.id !== execution.id),
      ])
    } catch (cause) {
      setError(cause.message)
    } finally {
      setBusy(false)
    }
  }

  async function openRun(runSummary) {
    const requestId = ++executionRequestRef.current
    if (selected?.id === runSummary.id) {
      setSelected(null)
      setProgress(null)
      setAnalysis(null)
      return
    }
    setError('')
    setSelected(null)
    setProgress(null)
    setAnalysis(null)
    try {
      const id = runSummary.id
      const execution = await api(`/api/executions/${encodeURIComponent(id)}`)
      if (requestId !== executionRequestRef.current) return
      setSelected(execution)
      const metrics = await fetchExecutionMetrics(id)
      if (requestId !== executionRequestRef.current) return
      setProgress(metrics.progress)
      setAnalysis(metrics.analysis)
      if (metrics.error) setError(metrics.error)
      setRuns((current) =>
        current.map((item) =>
          item.id === execution.id
            ? { ...item, status: execution.status }
            : item,
        ),
      )
    } catch (cause) {
      if (requestId === executionRequestRef.current) setError(cause.message)
    }
  }

  async function cancel() {
    if (!selected || busy) return
    setBusy(true)
    setError('')
    try {
      const execution = await requestCancelExecution(selected)
      setSelected(execution)
      setRuns((current) =>
        current.map((item) =>
          item.id === execution.id
            ? { ...item, status: execution.status }
            : item,
        ),
      )
      const metrics = await fetchExecutionMetrics(execution.id)
      setProgress(metrics.progress)
      setAnalysis(metrics.analysis)
      if (metrics.error) setError(metrics.error)
    } catch (cause) {
      setError(cause.message)
    } finally {
      setBusy(false)
    }
  }

  async function retry() {
    if (!selected || busy) return
    setBusy(true)
    setError('')
    try {
      const execution = await requestRetryExecution(selected)
      setSelected(execution)
      const metrics = await fetchExecutionMetrics(execution.id)
      setProgress(metrics.progress)
      setAnalysis(metrics.analysis)
      if (metrics.error) setError(metrics.error)
      setRunsLoaded(true)
      setRuns((current) => [
        execution,
        ...current.filter((item) => item.id !== execution.id),
      ])
      setRetryConfirmationOpen(false)
    } catch (cause) {
      setError(cause.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <DialogShell
        title={`${workflow.name} ${initialMode === 'controls' ? 'controls' : 'executions'}`}
        onClose={() => !busy && onClose()}
        dialogClassName="workspace-action-dialog workflow-executions-dialog"
      >
        <div
          className={`workflow-executions-content${selected ? ' has-expanded-run' : ''}`}
        >
          <div
            className="workflow-controls-tabs"
            role="tablist"
            aria-label="Workflow controls"
          >
            {[
              ['executions', 'Executions'],
              ['activity', 'Activity log'],
            ].map(([section, label]) => (
              <button
                key={section}
                type="button"
                role="tab"
                aria-selected={activeSection === section}
                className={activeSection === section ? 'selected' : ''}
                onClick={() => setActiveSection(section)}
              >
                {label}
              </button>
            ))}
          </div>
          {activeSection === 'activity' && (
            <WorkflowActivityList
              workflowId={workflow.id}
              activity={activity}
              versions={versions}
              onOpenVersion={(version) => {
                onClose()
                onOpenWorkflowVersion?.(version)
              }}
            />
          )}
          {activeSection === 'executions' && (
            <>
              <div className="filter-tabs">
                {onToggleWorkflow && (
                  <button
                    type="button"
                    className={mode === 'controls' ? 'selected' : ''}
                    onClick={() => setMode('controls')}
                  >
                    Run / enable
                  </button>
                )}
                <button
                  type="button"
                  className={mode === 'history' ? 'selected' : ''}
                  onClick={() => setMode('history')}
                >
                  History
                </button>
              </div>
              <FormFeedback error={error} />
              {mode === 'controls' && hasAutomaticTrigger && (
                <ToggleSwitch
                  className="workflow-control-activation"
                  label="Automatic triggers"
                  description="Enable schedules and webhooks to start the published workflow automatically. Turning this off pauses automatic starts but does not affect manual runs below."
                  checked={Boolean(triggerEnabled)}
                  disabled={
                    busy ||
                    triggerStatusLoading ||
                    triggerEnabled == null ||
                    !onToggleWorkflow
                  }
                  onChange={toggleActivation}
                  aria-label="Enable automatic workflow triggers"
                />
              )}
              {mode === 'controls' || mode === 'run' ? (
                <form
                  className="modal-form workspace-action-form"
                  onSubmit={run}
                >
                  {triggerLoading ? (
                    <p>Checking workflow triggers…</p>
                  ) : manualEntries.length ? (
                    <>
                      {!canExecute && (
                        <p className="muted">
                          You need workflows.execute permission to run this
                          workflow.
                        </p>
                      )}
                      <p>
                        <strong>Run once</strong>
                        <br />
                        Start published version {workflow.published_version} now
                        using a manual trigger. This creates one execution and
                        does not enable schedules or webhooks. Input JSON is
                        optional; leave it blank if this workflow needs no
                        input.
                      </p>
                      {manualEntries.length > 1 && (
                        <label className="form-field">
                          Manual trigger
                          <select
                            className="form-control"
                            value={entry}
                            required
                            onChange={(event) => setEntry(event.target.value)}
                          >
                            <option value="">Choose trigger</option>
                            {manualEntries.map((item) => (
                              <option key={item.id} value={item.id}>
                                {item.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      <label className="form-field">
                        Input JSON
                        <textarea
                          className="form-control"
                          rows={5}
                          spellCheck={false}
                          value={input}
                          onChange={(event) => setInput(event.target.value)}
                        />
                      </label>
                      <div className="modal-actions">
                        <button
                          className="button button-primary button-compact"
                          disabled={
                            busy ||
                            !canExecute ||
                            (manualEntries.length > 1 && !entry)
                          }
                        >
                          {busy ? 'Starting…' : 'Run workflow'}
                        </button>
                      </div>
                    </>
                  ) : (
                    <p>
                      This workflow has no manual trigger, so it cannot be
                      started from this panel. Add a manual trigger in the
                      workflow builder to enable one-time runs here. Scheduled
                      or webhook triggers can still be enabled above.
                    </p>
                  )}
                </form>
              ) : (
                <>
                  {!runsLoaded && !busy && <p>Loading history…</p>}
                  {busy && !runsLoaded && <p>Loading executions…</p>}
                  {runsLoaded && !runs.length && !busy && (
                    <p>No executions yet.</p>
                  )}
                  <div className="workflow-execution-history">
                    {runs.map((item) => (
                      <div
                        className={`workflow-execution-history-item${selected?.id === item.id ? ' is-expanded' : ''}`}
                        key={item.id}
                      >
                        <button
                          type="button"
                          className="workflow-execution-history-row"
                          aria-expanded={selected?.id === item.id}
                          onClick={() => openRun(item)}
                        >
                          <span>{formatDateTime(item.created_at)}</span>
                          <strong>{item.status}</strong>
                          <small>{item.error_code || item.id}</small>
                        </button>
                        {selected?.id === item.id && (
                          <section className="workflow-execution-detail">
                            <div className="workflow-execution-detail-heading">
                              <strong>Execution {selected.status}</strong>
                              <small>{selected.id}</small>
                            </div>
                            {canExecute &&
                              ['queued', 'running'].includes(selected.status) && (
                                <button
                                  className="button button-outline"
                                  type="button"
                                  disabled={busy}
                                  onClick={cancel}
                                >
                                  Cancel execution
                                </button>
                              )}
                            {canExecute &&
                              ['failed', 'cancelled'].includes(selected.status) && (
                                <button
                                  className="button button-outline"
                                  type="button"
                                  disabled={busy}
                                  onClick={() => setRetryConfirmationOpen(true)}
                                >
                                  Retry execution
                                </button>
                              )}
                            <ExecutionDetails
                              execution={selected}
                              progress={progress}
                              analysis={analysis}
                            />
                          </section>
                        )}
                      </div>
                    ))}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </DialogShell>
      {retryConfirmationOpen && (
        <ExecutionRetryDialog
          busy={busy}
          error={error}
          onClose={() => setRetryConfirmationOpen(false)}
          onConfirm={retry}
        />
      )}
    </>
  )
}
