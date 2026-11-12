import React, { useEffect, useState } from 'react'
import { api } from '../api'
import { DialogShell } from './DialogShell'

function key() {
  return (
    globalThis.crypto?.randomUUID?.().replaceAll('-', '') || `${Date.now()}run`
  )
}

export default function WorkflowExecutionsDialog({
  workflow,
  canExecute,
  initialMode = 'history',
  triggerEnabled,
  triggerStatusLoading,
  onToggleWorkflow,
  onRename,
  activity = [],
  onOpenWorkflowVersion,
  onClose,
}) {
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
  const [name, setName] = useState(workflow.name || '')
  const [description, setDescription] = useState(workflow.description || '')
  const [versions, setVersions] = useState([])
  const [notice, setNotice] = useState('')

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
    setName(workflow.name || '')
    setDescription(workflow.description || '')
  }, [workflow.id, workflow.name, workflow.description])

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

  async function saveSettings(event) {
    event.preventDefault()
    if (!onRename || busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await onRename(name.trim(), description.trim())
      setNotice('Workflow settings saved.')
    } catch (cause) {
      setError(cause.message)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    let active = true
    setTriggerLoading(true)
    Promise.all([
      api(`/api/workflows/${encodeURIComponent(workflow.id)}/canvas`),
      api(`/api/workflows/${encodeURIComponent(workflow.id)}/node-types`),
    ])
      .then(([canvas, definitions]) => {
        if (!active) return
        const nodes = canvas?.nodes || []
        const triggers = nodes.flatMap((node) => {
          const definition = definitions.find(
            (item) =>
              item.node_type === node.node_type &&
              item.version === node.node_type_version,
          )
          const kind = definition?.execution?.trigger
          return definition?.execution?.kind === 'trigger' &&
            ['manual', 'schedule', 'webhook'].includes(kind)
            ? [
                {
                  id: node.id,
                  name: node.name || definition.name || node.node_type,
                  kind,
                },
              ]
            : []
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
      const parsed = JSON.parse(input || '{}')
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new Error('Input must be a JSON object.')
      const execution = await api(
        `/api/workflows/${encodeURIComponent(workflow.id)}/instances`,
        {
          method: 'POST',
          body: JSON.stringify({
            version: workflow.published_version,
            request_key: key(),
            input: parsed,
            entry_node_id: entry || null,
          }),
        },
      )
      setSelected(execution)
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
    try {
      const id = runSummary.id
      setSelected(await api(`/api/executions/${encodeURIComponent(id)}`))
      const [progressResult, analysisResult] = await Promise.allSettled([
        api(`/api/executions/${encodeURIComponent(id)}/progress`),
        api(`/api/executions/${encodeURIComponent(id)}/analysis`),
      ])
      setProgress(
        progressResult.status === 'fulfilled' ? progressResult.value : null,
      )
      setAnalysis(
        analysisResult.status === 'fulfilled' ? analysisResult.value : null,
      )
      const failed = [progressResult, analysisResult].find(
        (result) => result.status === 'rejected',
      )
      if (failed)
        setError(
          failed.reason?.message ||
            'Some execution metrics could not be loaded.',
        )
    } catch (cause) {
      setError(cause.message)
    }
  }

  async function cancel() {
    if (!selected || busy) return
    setBusy(true)
    setError('')
    try {
      setSelected(
        await api(`/api/executions/${encodeURIComponent(selected.id)}/cancel`, {
          method: 'POST',
          body: JSON.stringify({ revision: selected.revision }),
        }),
      )
      setProgress(
        await api(
          `/api/executions/${encodeURIComponent(selected.id)}/progress`,
        ),
      )
      await refresh()
    } catch (cause) {
      setError(cause.message)
    } finally {
      setBusy(false)
    }
  }

  async function retry() {
    if (!selected || busy) return
    if (
      !window.confirm(
        'Retry from the beginning? Completed steps will run again and external effects may repeat.',
      )
    )
      return
    setBusy(true)
    setError('')
    try {
      const execution = await api(
        `/api/executions/${encodeURIComponent(selected.id)}/retry`,
        {
          method: 'POST',
          body: JSON.stringify({
            revision: selected.revision,
            request_key: key(),
          }),
        },
      )
      setSelected(execution)
      const [progressResult, analysisResult] = await Promise.allSettled([
        api(`/api/executions/${encodeURIComponent(execution.id)}/progress`),
        api(`/api/executions/${encodeURIComponent(execution.id)}/analysis`),
      ])
      setProgress(
        progressResult.status === 'fulfilled' ? progressResult.value : null,
      )
      setAnalysis(
        analysisResult.status === 'fulfilled' ? analysisResult.value : null,
      )
      await refresh()
    } catch (cause) {
      setError(cause.message)
    } finally {
      setBusy(false)
    }
  }

  return (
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
            ['settings', 'Settings'],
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
        {notice && (
          <div className="form-notice" role="status">
            {notice}
          </div>
        )}
        {activeSection === 'settings' && (
          <form
            className="modal-form workspace-action-form"
            onSubmit={saveSettings}
          >
            <label>
              Workflow name
              <input
                required
                maxLength={100}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label>
              Description
              <textarea
                rows={4}
                maxLength={500}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </label>
            {error && (
              <div className="form-alert" role="alert">
                {error}
              </div>
            )}
            <div className="modal-actions">
              <button
                className="button button-primary"
                disabled={busy || !onRename}
              >
                {busy ? 'Saving…' : 'Save settings'}
              </button>
            </div>
          </form>
        )}
        {activeSection === 'activity' && (
          <section className="workflow-history-content">
            {activity.length ? (
              <div className="workflow-history-list">
                {activity.map((item) => (
                  <article className="workflow-history-item" key={item.id}>
                    <div>
                      <strong>{item.title}</strong>
                      <small>
                        {item.detail} ·{' '}
                        {new Date(item.created_at).toLocaleString()}
                      </small>
                    </div>
                  </article>
                ))}
              </div>
            ) : !versions.length ? (
              <p className="muted">No recent activity recorded.</p>
            ) : null}
            {versions.length > 0 && (
              <div className="workflow-history-list">
                {versions.map((item) => (
                  <button
                    className="workflow-history-item workflow-history-item-clickable"
                    type="button"
                    key={item.version}
                    onClick={() => {
                      onClose()
                      onOpenWorkflowVersion?.({
                        workflow_id: workflow.id,
                        workflow_version: item.version,
                      })
                    }}
                  >
                    <div>
                      <strong>
                        Version {item.version} · {item.name} published
                      </strong>
                      <small>
                        Draft revision {item.source_revision} ·{' '}
                        {new Date(item.published_at).toLocaleString()}
                      </small>
                      {item.version_note && <p>{item.version_note}</p>}
                    </div>
                    <span className="status-badge status-live">Published</span>
                  </button>
                ))}
              </div>
            )}
          </section>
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
            {error && (
              <div className="form-alert" role="alert">
                {error}
              </div>
            )}
            {mode === 'controls' && hasAutomaticTrigger && (
              <label className="settings-switch-row workflow-control-activation">
                <span>
                  <strong>Automatic triggers</strong>
                  <small>
                    Enable schedules and webhooks to start the published
                    workflow automatically. Turning this off pauses automatic
                    starts but does not affect manual runs below.
                  </small>
                </span>
                <input
                  type="checkbox"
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
              </label>
            )}
            {mode === 'controls' || mode === 'run' ? (
              <form className="modal-form workspace-action-form" onSubmit={run}>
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
                      Start published version {workflow.published_version}{' '}
                      now using a manual trigger. This creates one execution and
                      does not enable schedules or webhooks. Input JSON is
                      optional; leave it blank if this workflow needs no input.
                    </p>
                    {manualEntries.length > 1 && (
                      <label>
                        Manual trigger
                        <select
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
                    <label>
                      Input JSON
                      <textarea
                        rows={5}
                        spellCheck={false}
                        value={input}
                        onChange={(event) => setInput(event.target.value)}
                      />
                    </label>
                    <div className="modal-actions">
                      <button
                        className="button button-primary"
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
                    This workflow has no manual trigger, so it cannot be started
                    from this panel. Add a manual trigger in the workflow
                    builder to enable one-time runs here. Scheduled or webhook
                    triggers can still be enabled above.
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
                      <span>{new Date(item.created_at).toLocaleString()}</span>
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
                          onClick={retry}
                        >
                          Retry execution
                        </button>
                      )}
                    {selected.error_code && (
                      <p className="form-alert">{selected.error_code}</p>
                    )}
                    {progress && (
                      <p>
                        {progress.completed_nodes}/{progress.total_nodes} nodes
                        complete ·{' '}
                        {progress.remaining_expected_ms == null
                          ? 'No remaining-time estimate'
                          : `${(progress.remaining_expected_ms / 1000).toFixed(1)}s remaining`}
                      </p>
                    )}
                    {analysis && (
                      <p>
                        Measured duration:{' '}
                        {analysis.actual_turnaround_ms == null
                          ? 'Pending'
                          : `${(analysis.actual_turnaround_ms / 1000).toFixed(2)}s`}
                        {analysis.estimate?.turnaround?.expected_ms != null
                          ? ` · estimated ${(analysis.estimate.turnaround.expected_ms / 1000).toFixed(2)}s`
                          : ''}
                      </p>
                    )}
                    {selected.nodes?.map((node) => (
                      <details key={node.node_id}>
                        <summary>
                          {node.node_id} · {node.status}
                        </summary>
                        {node.error_code && <p>{node.error_code}</p>}
                        <pre>{JSON.stringify(node.outputs, null, 2)}</pre>
                      </details>
                    ))}
                  </section>
                )}
              </>
            )}
          </>
        )}
      </div>
    </DialogShell>
  )
}
