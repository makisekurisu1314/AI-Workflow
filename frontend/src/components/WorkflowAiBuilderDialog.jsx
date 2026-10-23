import React, { useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import { Icon } from './Icon'
import { DialogShell } from './DialogShell'

const MAX_NODE_TYPES = 8

function describeAiError(error) {
  if (error?.code === 'AI_DRAFT_UNSUPPORTED') {
    return 'This request cannot be built from the selected node types. Select nodes that cover each step, or simplify the request.'
  }
  const details = error?.details
  const attempts = details?.attempts
  const lastAttempt = Array.isArray(attempts) ? attempts[attempts.length - 1] : null
  const detailCode = details?.last_error?.code || lastAttempt?.error?.code
  const suffix = detailCode && detailCode !== error?.code ? `; last attempt: ${detailCode}` : ''
  return error?.code
    ? `${error.message || 'AI request failed'} (${error.code}${suffix})`
    : error?.message || 'Could not generate the workflow draft.'
}

function requestKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  return `${Date.now()}-${Math.random().toString(36).slice(2, 14)}`
}

export default function WorkflowAiBuilderDialog({ workspaceId, onClose, onCreated }) {
  const [prompt, setPrompt] = useState('')
  const [nodeTypes, setNodeTypes] = useState([])
  const [selectedTypes, setSelectedTypes] = useState([])
  const [connections, setConnections] = useState([])
  const [defaults, setDefaults] = useState(null)
  const [platformDefault, setPlatformDefault] = useState(null)
  const [connectionId, setConnectionId] = useState('')
  const [preview, setPreview] = useState(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    Promise.all([
      api(`/api/workspaces/${encodeURIComponent(workspaceId)}/node-types`),
      api(`/api/workspaces/${encodeURIComponent(workspaceId)}/ai/connections`).catch(() => []),
      api(`/api/workspaces/${encodeURIComponent(workspaceId)}/ai/defaults`).catch(() => null),
      api('/api/ai/providers').catch(() => null),
    ]).then(([types, aiConnections, aiDefaults, providerInfo]) => {
      if (!active) return
      const executable = (types || []).filter((item) => item.executable)
      const enabledConnections = (aiConnections || []).filter((item) => item.enabled)
      const initialSelection = executable.slice(0, MAX_NODE_TYPES).map((item) => `${item.node_type}:${item.version}`)
      setNodeTypes(executable)
      setSelectedTypes(initialSelection)
      setConnections(enabledConnections)
      setDefaults(aiDefaults)
      const platformIsAvailable = Boolean(aiDefaults?.platform_enabled && providerInfo?.platform_default?.enabled)
      setPlatformDefault(providerInfo?.platform_default || null)
      const defaultId = aiDefaults?.connection_id || ''
      setConnectionId(
        enabledConnections.find((item) => item.id === defaultId)?.id
          || (platformIsAvailable ? 'platform' : enabledConnections[0]?.id || ''),
      )
    }).catch((err) => {
      if (active) setError(err.message)
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => { active = false }
  }, [workspaceId])

  const selectedNodes = useMemo(() => nodeTypes.filter((item) => selectedTypes.includes(`${item.node_type}:${item.version}`)), [nodeTypes, selectedTypes])
  const platformAvailable = Boolean(defaults?.platform_enabled && platformDefault?.enabled)
  const aiAvailable = connections.length > 0 || platformAvailable
  const selectedAiAvailable = connectionId === 'platform'
    ? platformAvailable
    : connections.some((item) => item.id === connectionId)

  function toggleNode(item) {
    const key = `${item.node_type}:${item.version}`
    setPreview(null)
    setSelectedTypes((current) => {
      if (current.includes(key)) return current.filter((value) => value !== key)
      if (current.length >= MAX_NODE_TYPES) return current
      return [...current, key]
    })
  }

  async function generate(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setPreview(null)
    try {
      const result = await api(`/api/workspaces/${encodeURIComponent(workspaceId)}/ai/workflow-drafts`, {
        method: 'POST',
        body: JSON.stringify({
          request_key: requestKey(),
          prompt: prompt.trim(),
          connection_id: connectionId && connectionId !== 'platform' ? connectionId : null,
          use_platform_default: connectionId === 'platform',
          max_repairs: 2,
          node_types: selectedNodes.map(({ node_type, version }) => ({ node_type, version })),
        }),
      })
      setPreview(result)
    } catch (err) {
      setError(describeAiError(err))
    } finally {
      setBusy(false)
    }
  }

  async function confirmDraft() {
    if (!preview?.valid || !preview.proposal) return
    setBusy(true)
    setError('')
    try {
      const created = await api(`/api/workspaces/${encodeURIComponent(workspaceId)}/ai/workflow-drafts/confirm`, {
        method: 'POST',
        body: JSON.stringify(preview.proposal),
      })
      onCreated(created.workflow)
    } catch (err) {
      setError(describeAiError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <DialogShell
      title="AI workflow builder"
      onClose={onClose}
      dialogClassName="workflow-action-dialog ai-workflow-dialog"
    >
      <form className="workspace-action-form ai-workflow-form" onSubmit={generate}>
        <p>Describe what you want to automate. AI will build a draft using the node types you select.</p>

        <label>
          What should this workflow do?
          <textarea required maxLength={4000} rows={4} value={prompt} onChange={(event) => { setPrompt(event.target.value); setPreview(null) }} placeholder="For example: Every weekday, get new GitHub issues and send a summary to Slack." />
        </label>

        <label>
          AI connection
          <select value={connectionId} onChange={(event) => setConnectionId(event.target.value)}>
            {platformAvailable && <option value="platform">Platform default · {platformDefault.provider} / {platformDefault.model}</option>}
            {!platformAvailable && <option value="" disabled>Select a connection</option>}
            {connections.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.provider} / {item.model}</option>)}
          </select>
        </label>

        <fieldset className="ai-workflow-node-types">
          <legend>Available node types <span>{selectedTypes.length}/{MAX_NODE_TYPES}</span></legend>
          {loading ? <small>Loading node types…</small> : nodeTypes.length ? (
            <div className="ai-workflow-node-options">
              {nodeTypes.map((item) => {
                const key = `${item.node_type}:${item.version}`
                return (
                  <label key={key}>
                    <input type="checkbox" checked={selectedTypes.includes(key)} disabled={!selectedTypes.includes(key) && selectedTypes.length >= MAX_NODE_TYPES} onChange={() => toggleNode(item)} />
                    <span><strong>{item.name}</strong><small>{item.description || item.node_type}</small></span>
                  </label>
                )
              })}
            </div>
          ) : <small>No executable node types are available in this workspace.</small>}
        </fieldset>

        {!loading && !aiAvailable && <p className="ai-workflow-hint">Set up an AI connection in Credentials before using the builder.</p>}
        {error && <div className="form-alert" role="alert">{error}</div>}

        {preview && (
          <section className="ai-workflow-preview" aria-live="polite">
            <div className="ai-workflow-preview-heading">
              <div><strong>{preview.proposal.name}</strong><small>{preview.proposal.description || 'AI generated workflow draft'}</small></div>
              <span className={preview.valid ? 'is-valid' : 'is-invalid'}>{preview.valid ? 'Ready to create' : 'Needs changes'}</span>
            </div>
            <p>{preview.proposal.nodes.length} nodes · {preview.proposal.edges.length} connections · {preview.model}</p>
            <ol>{preview.proposal.nodes.map((node) => <li key={node.id}>{node.name}</li>)}</ol>
            {!!preview.issues?.length && <ul className="ai-workflow-issues">{preview.issues.map((issue, index) => <li key={`${issue.node_id}-${issue.field}-${index}`}>{issue.message}</li>)}</ul>}
            {preview.limitations?.map((item) => <small className="ai-workflow-limitation" key={item}>{item}</small>)}
          </section>
        )}

        <div className="modal-actions">
          <button type="button" className="button button-subtle" onClick={onClose} disabled={busy}>Cancel</button>
          {preview ? (
            <>
              <button type="button" className="button button-outline" onClick={() => setPreview(null)} disabled={busy}>Edit request</button>
              <button type="button" className="button button-primary" onClick={confirmDraft} disabled={busy || !preview.valid}>{busy ? 'Creating…' : 'Create workflow'}</button>
            </>
          ) : (
            <button className="button button-primary" disabled={busy || loading || !aiAvailable || !selectedAiAvailable || !nodeTypes.length || !selectedTypes.length}>{busy ? 'Generating…' : <><Icon name="spark" size={15} /> Generate draft</>}</button>
          )}
        </div>
      </form>
    </DialogShell>
  )
}
