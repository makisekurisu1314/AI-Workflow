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
import React, { useEffect, useState } from 'react'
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

  async function refresh() {
    setBusy(true)
    setError('')
    try {
      setRuns(
        (await api(
          `/api/workflows/${encodeURIComponent(workflow.id)}/executions?limit=20`,
        )) || [],
      )
    } catch (cause) {
      setError(cause.message)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    void refresh()
  }, [workflow.id])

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
      await refresh()
    } catch (cause) {
      setError(cause.message)
    } finally {
      setBusy(false)
    }
  }

  async function openRun(runSummary) {
    setError('')
    setProgress(null)
    setAnalysis(null)
    try {
      const id = runSummary.id
      setSelected(await api(`/api/executions/${encodeURIComponent(id)}`))
      const metrics = await fetchExecutionMetrics(id)
      setProgress(metrics.progress)
      setAnalysis(metrics.analysis)
      if (metrics.error) setError(metrics.error)
    } catch (cause) {
      setError(cause.message)
    }
  }

  async function cancel() {
    if (!selected || busy) return
    setBusy(true)
    setError('')
    try {
      setSelected(await requestCancelExecution(selected))
      const metrics = await fetchExecutionMetrics(selected.id)
      setProgress(metrics.progress)
      setAnalysis(metrics.analysis)
      if (metrics.error) setError(metrics.error)
      await refresh()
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
      await refresh()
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
        <div className="workflow-executions-content">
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
                <button
                  type="button"
                  className="text-button"
                  onClick={refresh}
                  disabled={busy}
                >
                  Refresh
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
                  {busy && !runs.length && <p>Loading executions…</p>}
                  {!runs.length && !busy && <p>No executions yet.</p>}
                  <div className="workflow-execution-history">
                    {runs.map((item) => (
                      <button
                        type="button"
                        key={item.id}
                        className="workflow-execution-history-row"
                        onClick={() => openRun(item)}
                      >
                        <span>{formatDateTime(item.created_at)}</span>
                        <strong>{item.status}</strong>
                        <small>{item.error_code || item.id}</small>
                      </button>
                    ))}
                  </div>
                  {selected && (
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
