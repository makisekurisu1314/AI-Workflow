import { allows } from '../utils/allowedActions'
import { formatDateTime } from '../utils/format'
import { ExecutionRetryDialog } from './ExecutionRetryDialog'
import { ToggleSwitch } from './ToggleSwitch'
import { getTriggerNodes } from '../utils/workflowGraph'
import { FormFeedback } from './FormFeedback'
import { WorkflowActivityList } from './WorkflowActivityList'
import { WorkflowVersionList } from './WorkflowVersionList'
import { WorkflowWebhookSettings } from './WorkflowWebhookSettings'
import { WorkflowWebhookDeliveries } from './WorkflowWebhookDeliveries'
import { ExecutionDetails } from './ExecutionDetails'
import { createRequestKey } from '../utils/requestKey'
import { buildWorkflowInput, declaredWorkflowInputs } from '../utils/workflowRunInputs'
import { WorkflowRunInputFields } from './WorkflowRunInputFields'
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
  liveUpdates = {},
  canExecute,
  canEnableTriggers,
  initialMode = 'history',
  initialSection = 'executions',
  triggerEnabled,
  triggerStatusLoading,
  triggerActivation,
  onSaveWebhook,
  onToggleWorkflow,
  onOpenWorkflowVersion,
  onClose,
}) {
  const [retryConfirmationOpen, setRetryConfirmationOpen] = useState(false)
  const [mode, setMode] = useState(initialMode)
  const [activeSection, setActiveSection] = useState(initialSection)
  const [runs, setRuns] = useState([])
  const [selected, setSelected] = useState(null)
  const [progress, setProgress] = useState(null)
  const [analysis, setAnalysis] = useState(null)
  const [input, setInput] = useState({ mode: 'fields', values: {} })
  const [runCanvas, setRunCanvas] = useState(null)
  const [manualEntries, setManualEntries] = useState([])
  const [hasAutomaticTrigger, setHasAutomaticTrigger] = useState(false)
  const [webhookEntries, setWebhookEntries] = useState([])
  const [entry, setEntry] = useState('')
  const [triggerLoading, setTriggerLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [historyError, setHistoryError] = useState('')
  const [detailError, setDetailError] = useState('')
  const [historyLoading, setHistoryLoading] = useState(true)
  const [activityLog, setActivityLog] = useState(null)
  const [activityType, setActivityType] = useState('all')
  const currentActivityLog = activityLog?.workflowId === workflow.id && activityLog.type === activityType
    ? activityLog
    : null
  const [selectedSnapshot, setSelectedSnapshot] = useState(null)
  const versionRequests = useRef(new Map())
  const inputFields = declaredWorkflowInputs(runCanvas)

  const loadVersion = useCallback((version) => {
    const path = `/api/workflows/${encodeURIComponent(workflow.id)}/versions/${encodeURIComponent(version)}`
    const requests = versionRequests.current
    if (!requests.has(path)) {
      requests.set(path, api(path).catch((error) => {
        requests.delete(path)
        throw error
      }))
    }
    return requests.get(path)
  }, [workflow.id])

  async function toggleActivation() {
    if (
      !onToggleWorkflow ||
      triggerStatusLoading ||
      triggerEnabled == null ||
      (!canEnableTriggers && !triggerEnabled) ||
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

  const viewingHistory = activeSection === 'executions' && mode === 'history'
  const selectedId = selected?.id
  const canCancelSelected = allows(selected, 'cancel')
  const canRetrySelected = allows(selected, 'retry')
  const selectedVersion = selected?.version
  useEffect(() => {
    if (!viewingHistory || selectedVersion == null) return
    let active = true
    loadVersion(selectedVersion)
      .then((snapshot) => {
        if (active) setSelectedSnapshot({ workflowId: workflow.id, version: selectedVersion, snapshot })
      })
      .catch(() => {
        if (active) setSelectedSnapshot(null)
      })
    return () => { active = false }
  }, [workflow.id, selectedVersion, viewingHistory])
  useEffect(() => {
    if (!viewingHistory || busy) return
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      try {
        const rows = await api(`/api/workflows/${encodeURIComponent(workflow.id)}/executions?limit=20`, { signal })
        if (signal.aborted) return
        setRuns(rows || [])
        setHistoryError('')
      } catch (cause) {
        if (!signal.aborted) setHistoryError(cause.message)
      } finally {
        if (!signal.aborted) setHistoryLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [workflow.id, viewingHistory, busy, liveUpdates.executions])

  useEffect(() => {
    if (!selectedId || !viewingHistory || busy) return
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      try {
        const execution = await api(`/api/executions/${encodeURIComponent(selectedId)}`, { signal })
        if (signal.aborted) return false
        setSelected(execution)
        const metrics = await fetchExecutionMetrics(selectedId, { signal })
        if (signal.aborted) return false
        setProgress(metrics.progress)
        setAnalysis(metrics.analysis)
        setDetailError(metrics.error)
      } catch (cause) {
        if (!signal.aborted) setDetailError(cause.message)
      }
    }
    void load()
    return () => controller.abort()
  }, [selectedId, viewingHistory, busy, liveUpdates.executions])

  useEffect(() => {
    if (activeSection !== 'activity') return undefined
    const controller = new AbortController()
    const query = new URLSearchParams({ limit: '100', type: activityType })
    api(`/api/workflows/${encodeURIComponent(workflow.id)}/activity?${query}`, { signal: controller.signal })
      .then((items) => {
        if (!controller.signal.aborted) setActivityLog({ workflowId: workflow.id, type: activityType, items: items || [] })
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setActivityLog({ workflowId: workflow.id, type: activityType, error: cause.message || 'Could not load activity.' })
      })
    return () => controller.abort()
  }, [workflow.id, activeSection, activityType, liveUpdates.activity])

  useEffect(() => {
    if (!workflow.published_version) {
      setRunCanvas(null)
      setManualEntries([])
      setEntry('')
      setHasAutomaticTrigger(false)
      setWebhookEntries([])
      setTriggerLoading(false)
      return
    }
    let active = true
    setTriggerLoading(true)
    loadVersion(workflow.published_version)
      .then((canvas) => {
        if (!active) return
        const definitions = canvas.node_definitions || []
        setRunCanvas({ ...canvas, node_definitions: definitions })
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
        setWebhookEntries(triggers.filter((item) => item.kind === 'webhook'))
        setEntry(manual.length === 1 ? manual[0].id : '')
        setHasAutomaticTrigger(
          triggers.some(
            (item) => item.kind === 'schedule' || item.kind === 'webhook',
          ),
        )
      })
      .catch((cause) => {
        if (active) {
          setManualEntries([])
          setHasAutomaticTrigger(false)
          setWebhookEntries([])
          setError(cause.message)
        }
      })
      .finally(() => {
        if (active) setTriggerLoading(false)
      })
    return () => {
      active = false
    }
  }, [workflow.id, workflow.published_version])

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
      const parsed = buildWorkflowInput(inputFields, input)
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
      setRuns((current) => [execution, ...current.filter((item) => item.id !== execution.id)])
      setProgress(null)
      setAnalysis(null)
      setDetailError('')
      setMode('history')
    } catch (cause) {
      setError(cause.details?.message || cause.message)
    } finally {
      setBusy(false)
    }
  }

  function openRun(runSummary) {
    if (selectedId === runSummary.id) return
    setError('')
    setDetailError('')
    setProgress(null)
    setAnalysis(null)
    setSelected(runSummary)
  }

  function openDeliveryExecution(run) {
    openRun(run)
    setMode('history')
    setActiveSection('executions')
  }

  async function cancel() {
    if (!canCancelSelected || busy) return
    setBusy(true)
    setError('')
    try {
      const execution = await requestCancelExecution(selected)
      setSelected(execution)
      setRuns((current) => current.map((item) => item.id === execution.id ? { ...item, ...execution } : item))
    } catch (cause) {
      setError(cause.message)
    } finally {
      setBusy(false)
    }
  }

  async function retry() {
    if (!canRetrySelected || busy) return
    setBusy(true)
    setError('')
    try {
      const execution = await requestRetryExecution(selected)
      setSelected(execution)
      setRuns((current) => [execution, ...current.filter((item) => item.id !== execution.id)])
      setProgress(null)
      setAnalysis(null)
      setDetailError('')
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
        <div className={`workflow-executions-content${viewingHistory ? ' is-history' : ''}${activeSection !== 'executions' ? ' has-scrollable-list' : ''}`}>
          <div
            className="workflow-controls-tabs"
            role="tablist"
            aria-label="Workflow controls"
          >
            {[
              ['executions', 'Executions'],
              ['versions', 'Workflow versions'],
              ['activity', 'Activity log'],
              ...(workflow.published_version && onSaveWebhook ? [['deliveries', 'Webhook deliveries']] : []),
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
          {activeSection === 'versions' && (
            <WorkflowVersionList workflowId={workflow.id} publishedVersion={workflow.published_version} revision={liveUpdates.workflows} onOpenVersion={(version) => {
              onClose()
              onOpenWorkflowVersion?.(version)
            }} />
          )}
          {activeSection === 'activity' && (
            <>
              <div className="workflow-activity-toolbar">
                <label className="form-field">
                  Type
                  <select className="form-control form-control-compact" value={activityType}
                    onChange={(event) => setActivityType(event.target.value)}>
                    <option value="all">All activity</option>
                    <option value="publications">Publications</option>
                    <option value="workflow_changes">Workflow changes</option>
                    <option value="executions">Executions</option>
                  </select>
                </label>
              </div>
              <WorkflowActivityList
                activity={currentActivityLog?.items}
                loading={!currentActivityLog}
                error={currentActivityLog?.error}
              />
            </>
          )}
          {activeSection === 'deliveries' && onSaveWebhook && (
            <WorkflowWebhookDeliveries
              key={workflow.id}
              workflowId={workflow.id}
              currentVersion={workflow.published_version}
              webhooks={webhookEntries}
              revision={liveUpdates.webhooks}
              loadVersion={loadVersion}
              onOpenExecution={openDeliveryExecution}
            />
          )}
          {activeSection === 'executions' && (
            <>
              <div className="filter-tabs">
                {(initialMode === 'controls' || onToggleWorkflow) && (
                  <button
                    type="button"
                    className={mode === 'controls' ? 'selected' : ''}
                    onClick={() => setMode('controls')}
                  >
                    {onToggleWorkflow ? 'Run / enable' : 'Run'}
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
              <FormFeedback error={error || (viewingHistory ? historyError || detailError : '')} />
              {mode === 'controls' && hasAutomaticTrigger && onToggleWorkflow && (
                <ToggleSwitch
                  className="workflow-control-activation"
                  label="Automatic triggers"
                  description="Enable schedules and webhooks to start the published workflow automatically. Turning this off pauses automatic starts but does not affect manual runs below."
                  checked={Boolean(triggerEnabled)}
                  disabled={
                    busy ||
                    triggerStatusLoading ||
                    triggerEnabled == null ||
                    (!canEnableTriggers && !triggerEnabled)
                  }
                  onChange={toggleActivation}
                  aria-label="Enable automatic workflow triggers"
                />
              )}
              {mode === 'controls' && hasAutomaticTrigger && !onToggleWorkflow && (
                <p className="muted">Managing automatic triggers requires permission to publish workflows.</p>
              )}
              {mode === 'controls' && hasAutomaticTrigger && onToggleWorkflow && !triggerStatusLoading && triggerEnabled == null && (
                <p className="muted">Could not load trigger settings. Close and reopen Workflow controls to retry.</p>
              )}
              {mode === 'controls' && onSaveWebhook && !triggerStatusLoading && triggerEnabled != null && webhookEntries.map((node) => (
                <WorkflowWebhookSettings key={`${workflow.published_version}:${node.id}`} workflowId={workflow.id}
                  node={node} status={triggerActivation?.nodes.find((item) => item.node_id === node.id)}
                  canExecute={canEnableTriggers} onSave={onSaveWebhook} />
              ))}
              {mode === 'controls' || mode === 'run' ? (
                <form
                  className="modal-form workspace-action-form"
                  onSubmit={run}
                >
                  {!workflow.published_version ? (
                    <p>Publish this workflow to run it from Workflow controls.</p>
                  ) : triggerLoading ? (
                    <p>Checking workflow triggers…</p>
                  ) : !canExecute ? (
                    <p>You don’t have permission to run this workflow.</p>
                  ) : manualEntries.length ? (
                    <>
                      <p>
                        <strong>Run once</strong>
                        <br />
                        Start published version {workflow.published_version} now
                        using a manual trigger. This creates one execution and
                        does not enable schedules or webhooks.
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
                      {(manualEntries.length === 1 || entry) && (
                        <WorkflowRunInputFields fields={inputFields} input={input} onChange={setInput} />
                      )}
                      <div className="modal-actions">
                        <button
                          className="button button-primary button-compact"
                          disabled={
                            busy ||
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
                <div className="workflow-history-layout">
                  <section className="workflow-execution-history" aria-label="Recent executions">
                    <h3>Recent executions</h3>
                    <div className="workflow-history-list">
                      {historyLoading && !runs.length && <p>Loading executions…</p>}
                      {!runs.length && !historyLoading && !historyError && <p>No executions yet.</p>}
                      {runs.map((item) => (
                        <button
                          type="button"
                          key={item.id}
                          className="workflow-execution-history-row"
                          aria-pressed={selectedId === item.id}
                          onClick={() => openRun(item)}
                        >
                          <span>{formatDateTime(item.created_at)}</span>
                          <span className={`workflow-execution-status status-${item.status}`}>{item.status === 'waiting_for_input' ? 'Waiting for input' : item.status === 'waiting_for_approval' ? 'Waiting for approval' : item.status}</span>
                          <small title={item.id}>{item.version != null && `v${item.version} · `} {item.id}</small>
                        </button>
                      ))}
                    </div>
                  </section>
                  {selected ? (
                    <section className="workflow-execution-detail" aria-label="Execution details">
                      <header className="workflow-execution-detail-heading">
                        <div className="workflow-execution-detail-title">
                          <h3>Execution details</h3>
                          <span className={`workflow-execution-status status-${selected.status}`}>{selected.status === 'waiting_for_input' ? 'Waiting for input' : selected.status === 'waiting_for_approval' ? 'Waiting for approval' : selected.status}</span>
                        </div>
                        {(canCancelSelected || canRetrySelected) && (
                          <button
                            className="button button-outline button-compact workflow-execution-detail-action"
                            type="button"
                            disabled={busy}
                            onClick={canCancelSelected ? cancel : () => setRetryConfirmationOpen(true)}
                          >
                            {canCancelSelected ? 'Cancel execution' : 'Retry execution'}
                          </button>
                        )}
                        <small>{formatDateTime(selected.created_at)} · <code>{selected.id}</code></small>
                      </header>
                      <div className="workflow-history-detail-body">
                        {!selected.nodes && !detailError && <p>Loading execution details…</p>}
                        <ExecutionDetails execution={selected} progress={progress} analysis={analysis}
                          summarizeFailure
                          nodeSnapshot={selectedSnapshot?.workflowId === workflow.id &&
                            selectedSnapshot.version === selectedVersion ? selectedSnapshot.snapshot : null}
                        />
                      </div>
                    </section>
                  ) : (
                    <div className="workflow-execution-detail workflow-history-placeholder">
                      {runs.length > 0 && <p>Select an execution to see its details.</p>}
                    </div>
                  )}
                </div>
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
