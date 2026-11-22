import React, { useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import { Icon } from './Icon'
import { NodeIcon } from './NodeIcon'
import { DialogShell } from './DialogShell'

const MAX_NODE_TYPES = 16
const MAX_DRAFT_NODES = 20
const MAX_DRAFT_EDGES = 50

function describeAiError(error) {
  const code = error?.code
  const messages = {
    AI_DRAFT_UNSUPPORTED:
      'The request could not be represented with the available workflow nodes. Try describing a smaller set of steps.',
    AI_DRAFT_NODE_UNAVAILABLE:
      'One of the selected node types is no longer available. Refresh the node catalog and try again.',
    AI_DRAFT_CATALOG_TOO_LARGE:
      'The workflow and node catalog exceed the AI context limit. Choose fewer node types or simplify the workflow, then try again.',
    AI_CAPABILITY_UNSUPPORTED:
      'The selected AI model does not support the structured output required by the workflow builder.',
    AI_DAILY_LIMIT:
      'The workspace has reached its AI usage limit. Try again after the limit resets.',
    AI_CONCURRENCY_LIMIT:
      'The workspace is currently using all available AI slots. Try again shortly.',
    AI_DRAFT_RATE_LIMITED:
      'Too many draft requests were made recently. Wait a little before trying again.',
    AI_REPAIR_FAILED:
      'The AI could not produce a valid graph within the selected repair attempts.',
  }
  if (code === 'AI_REPAIR_FAILED') {
    const detail = error?.details?.last_error
    const attempts = error?.details?.attempts
    const issues = Array.isArray(detail?.issues) ? detail.issues : []
    const issueSummary = issues.slice(0, 4).map((issue) => {
      const target = [issue.node_id, issue.field].filter(Boolean).join(' · ')
      return `${target ? `${target}: ` : ''}${issue.message || issue.code || 'Invalid node setting'}`
    })
    const details = [
      detail?.code,
      detail?.message,
      ...issueSummary,
      attempts?.length
        ? `${attempts.length} generation attempt${attempts.length === 1 ? '' : 's'} recorded`
        : null,
    ].filter(Boolean)
    return `${messages[code]}${details.length ? ` ${details.join(' · ')}` : ''}`
  }
  if (messages[code]) return messages[code]
  const attempts = error?.details?.attempts
  const lastAttempt = Array.isArray(attempts) ? attempts.at(-1) : null
  const detailCode =
    error?.details?.last_error?.code || lastAttempt?.error?.code
  const suffix = detailCode && detailCode !== code ? ` · ${detailCode}` : ''
  return code
    ? `${error.message || 'AI request failed'} (${code}${suffix})`
    : error?.message || 'Could not generate the workflow draft.'
}

function requestKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  return `${Date.now()}-${Math.random().toString(36).slice(2, 14)}`
}

function nodeKey(item) {
  return `${item.node_type}:${item.version}`
}

function usageSummary(usage) {
  if (!usage) return ''
  const parts = []
  if (usage.input_tokens != null)
    parts.push(`${usage.input_tokens.toLocaleString()} input`)
  if (usage.output_tokens != null)
    parts.push(`${usage.output_tokens.toLocaleString()} output`)
  return parts.join(' · ')
}

export default function WorkflowAiBuilderDialog({
  workspaceId,
  onClose,
  onCreated,
}) {
  const [prompt, setPrompt] = useState('')
  const [nodeTypes, setNodeTypes] = useState([])
  const [selectedTypes, setSelectedTypes] = useState([])
  const [nodeSelectionMode, setNodeSelectionMode] = useState('automatic')
  const [connections, setConnections] = useState([])
  const [usageHistory, setUsageHistory] = useState([])
  const [defaults, setDefaults] = useState(null)
  const [platformDefault, setPlatformDefault] = useState(null)
  const [connectionId, setConnectionId] = useState('')
  const [semanticReview, setSemanticReview] = useState(true)
  const [maxRepairs, setMaxRepairs] = useState(1)
  const [preview, setPreview] = useState(null)
  const [refinePrompt, setRefinePrompt] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    Promise.all([
      api(`/api/workspaces/${encodeURIComponent(workspaceId)}/node-types`),
      api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/ai/connections`,
      ).catch(() => []),
      api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/ai/defaults`,
      ).catch(() => null),
      api('/api/ai/providers').catch(() => null),
      api(`/api/workspaces/${encodeURIComponent(workspaceId)}/ai/usage`).catch(
        () => [],
      ),
    ])
      .then(([types, aiConnections, aiDefaults, providerInfo, usage]) => {
        if (!active) return
        const executable = (types || []).filter((item) => item.executable)
        const enabledConnections = (aiConnections || []).filter(
          (item) => item.enabled,
        )
        setNodeTypes(executable)
        setConnections(enabledConnections)
        setUsageHistory(usage || [])
        setDefaults(aiDefaults)
        const platformIsAvailable = Boolean(
          aiDefaults?.platform_enabled &&
          providerInfo?.platform_default?.enabled,
        )
        setPlatformDefault(providerInfo?.platform_default || null)
        const defaultId = aiDefaults?.connection_id || ''
        setConnectionId(
          enabledConnections.find((item) => item.id === defaultId)?.id ||
            (platformIsAvailable
              ? 'platform'
              : enabledConnections[0]?.id || ''),
        )
      })
      .catch((err) => {
        if (active)
          setError(err.message || 'Could not load workspace AI settings.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [workspaceId])

  const selectedNodes = useMemo(
    () => nodeTypes.filter((item) => selectedTypes.includes(nodeKey(item))),
    [nodeTypes, selectedTypes],
  )
  const platformAvailable = Boolean(
    defaults?.platform_enabled && platformDefault?.enabled,
  )
  const aiAvailable = connections.length > 0 || platformAvailable
  const selectedAiAvailable =
    connectionId === 'platform'
      ? platformAvailable
      : connections.some((item) => item.id === connectionId)
  const promptBytes = new TextEncoder().encode(prompt).length

  function changeRequest(update) {
    setPreview(null)
    update()
  }

  function toggleNode(item) {
    const key = nodeKey(item)
    setPreview(null)
    setSelectedTypes((current) => {
      if (current.includes(key)) return current.filter((value) => value !== key)
      if (current.length >= MAX_NODE_TYPES) return current
      return [...current, key]
    })
  }

  async function generate(event) {
    event.preventDefault()
    if (promptBytes > 4000) {
      setError(
        'Keep the request within the backend limit of 4,000 UTF-8 bytes.',
      )
      return
    }
    if (nodeSelectionMode === 'manual' && !selectedNodes.length) {
      setError(
        'Select at least one node type, or switch to automatic selection.',
      )
      return
    }
    setBusy(true)
    setError('')
    setPreview(null)
    try {
      const result = await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/ai/workflow-drafts`,
        {
          method: 'POST',
          body: JSON.stringify({
            request_key: requestKey(),
            prompt: prompt.trim(),
            connection_id:
              connectionId && connectionId !== 'platform' ? connectionId : null,
            use_platform_default: connectionId === 'platform',
            semantic_review: semanticReview,
            max_repairs: Number(maxRepairs),
            node_types:
              nodeSelectionMode === 'manual'
                ? selectedNodes.map(({ node_type, version }) => ({
                    node_type,
                    version,
                  }))
                : [],
          }),
        },
      )
      setPreview(result)
    } catch (err) {
      setError(describeAiError(err))
    } finally {
      setBusy(false)
    }
  }

  async function confirmDraft() {
    if (!preview?.proposal) return
    setBusy(true)
    setError('')
    try {
      const created = await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/ai/workflow-drafts/confirm`,
        {
          method: 'POST',
          body: JSON.stringify(preview.proposal),
        },
      )
      onCreated(created.workflow)
    } catch (err) {
      setError(describeAiError(err))
    } finally {
      setBusy(false)
    }
  }

  async function refineDraft() {
    if (!preview?.proposal || !refinePrompt.trim()) return
    const combinedPrompt = `Original request:\n${prompt.trim()}\n\nRequested changes:\n${refinePrompt.trim()}`
    const promptSize = new TextEncoder().encode(combinedPrompt).length
    if (promptSize > 4000) {
      setError(
        'Keep the change request within the backend limit of 4,000 UTF-8 bytes.',
      )
      return
    }
    setBusy(true)
    setError('')
    try {
      const result = await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/ai/workflow-drafts/refine`,
        {
          method: 'POST',
          body: JSON.stringify({
            request_key: requestKey(),
            prompt: combinedPrompt,
            connection_id:
              connectionId && connectionId !== 'platform' ? connectionId : null,
            use_platform_default: connectionId === 'platform',
            proposal: preview.proposal,
          }),
        },
      )
      setPreview(result)
      setRefinePrompt('')
    } catch (err) {
      setError(describeAiError(err))
    } finally {
      setBusy(false)
    }
  }

  function issueNodeName(nodeId) {
    return (
      preview?.proposal?.nodes?.find((node) => node.id === nodeId)?.name ||
      nodeId
    )
  }

  return (
    <DialogShell
      title="AI workflow builder"
      onClose={busy ? () => {} : onClose}
      dialogClassName="workflow-action-dialog ai-workflow-dialog"
    >
      <form
        className="workspace-action-form ai-workflow-form"
        onSubmit={generate}
      >
        {!preview ? (
          <>
            <div className="ai-workflow-intro">
              <span className="ai-workflow-intro-icon">
                <Icon name="spark" size={18} />
              </span>
              <div>
                <strong>Describe the outcome you want</strong>
                <p>
                  The builder selects supported nodes, connects their data, and
                  returns an editable draft for review.
                </p>
              </div>
            </div>

            <label className="ai-workflow-prompt-field">
              What should this workflow do?
              <textarea
                required
                rows={4}
                value={prompt}
                onChange={(event) =>
                  changeRequest(() => setPrompt(event.target.value))
                }
                placeholder="Example: When I run this workflow, summarize the input text and send the summary to Slack. Leave the channel for me to configure."
              />
              <small className={promptBytes > 4000 ? 'is-over-limit' : ''}>
                {promptBytes.toLocaleString()} / 4,000 UTF-8 bytes
              </small>
            </label>

            <div className="ai-workflow-settings-grid">
              <label>
                AI connection
                <select
                  value={connectionId}
                  onChange={(event) =>
                    changeRequest(() => setConnectionId(event.target.value))
                  }
                  disabled={loading || !aiAvailable}
                >
                  {platformAvailable && (
                    <option value="platform">
                      Platform default · {platformDefault.provider} /{' '}
                      {platformDefault.model}
                    </option>
                  )}
                  {!platformAvailable && !connections.length && (
                    <option value="">No enabled AI connection</option>
                  )}
                  {connections.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} · {item.provider} / {item.model}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Validation repairs
                <select
                  value={maxRepairs}
                  onChange={(event) =>
                    changeRequest(() => setMaxRepairs(event.target.value))
                  }
                >
                  <option value={0}>None · 1 generation pass</option>
                  <option value={1}>1 repair attempt</option>
                  <option value={2}>2 repair attempts</option>
                </select>
              </label>
            </div>

            <label className="ai-workflow-option-card">
              <input
                type="checkbox"
                checked={semanticReview}
                onChange={(event) =>
                  changeRequest(() => setSemanticReview(event.target.checked))
                }
              />
              <span>
                <strong>Review whether the draft matches my request</strong>
                <small>
                  Checks for missing steps, wrong nodes, order, connections, and
                  unsupported requirements. Adds an extra AI call.
                </small>
              </span>
            </label>

            <fieldset className="ai-workflow-node-types">
              <legend>Node selection</legend>
              <div className="ai-workflow-mode-options">
                <label
                  className={
                    nodeSelectionMode === 'automatic' ? 'is-selected' : ''
                  }
                >
                  <input
                    type="radio"
                    name="node-selection-mode"
                    checked={nodeSelectionMode === 'automatic'}
                    onChange={() =>
                      changeRequest(() => setNodeSelectionMode('automatic'))
                    }
                  />
                  <span>
                    <strong>Automatic</strong>
                    <small>
                      Recommended · finds matching node types, or expands to the
                      available catalog when no direct match is found.
                    </small>
                  </span>
                </label>
                <label
                  className={
                    nodeSelectionMode === 'manual' ? 'is-selected' : ''
                  }
                >
                  <input
                    type="radio"
                    name="node-selection-mode"
                    checked={nodeSelectionMode === 'manual'}
                    onChange={() =>
                      changeRequest(() => setNodeSelectionMode('manual'))
                    }
                  />
                  <span>
                    <strong>Choose node types</strong>
                    <small>
                      Restrict generation to 1–16 types you select below.
                    </small>
                  </span>
                </label>
              </div>
              {nodeSelectionMode === 'manual' && (
                <>
                  <div className="ai-workflow-node-count">
                    {selectedNodes.length} / {MAX_NODE_TYPES} selected
                  </div>
                  {loading ? (
                    <small>Loading available node types…</small>
                  ) : nodeTypes.length ? (
                    <div className="ai-workflow-node-options">
                      {nodeTypes.map((item) => {
                        const key = nodeKey(item)
                        return (
                          <label key={key}>
                            <input
                              type="checkbox"
                              checked={selectedTypes.includes(key)}
                              disabled={
                                !selectedTypes.includes(key) &&
                                selectedTypes.length >= MAX_NODE_TYPES
                              }
                              onChange={() => toggleNode(item)}
                            />
                            <span>
                              <strong>{item.name}</strong>
                              <small>
                                {item.category} ·{' '}
                                {item.description || item.node_type}
                              </small>
                            </span>
                          </label>
                        )
                      })}
                    </div>
                  ) : (
                    <small>
                      No executable node types are available in this workspace.
                    </small>
                  )}
                </>
              )}
            </fieldset>

            {!loading && !aiAvailable && (
              <p className="ai-workflow-hint">
                No enabled AI connection is available. Add one in Workspace →
                Credentials, or enable the platform default.
              </p>
            )}
            {!loading && aiAvailable && !selectedAiAvailable && (
              <p className="ai-workflow-hint">
                The selected AI connection is unavailable. Choose another
                enabled connection.
              </p>
            )}
            {!loading && !nodeTypes.length && (
              <p className="ai-workflow-hint">
                No executable node types are available in this workspace.
                Publish at least one executable node type before generating a
                workflow.
              </p>
            )}
          </>
        ) : (
          <section className="ai-workflow-review" aria-live="polite">
            <div className="ai-workflow-review-header">
              <span className={preview.valid ? 'is-valid' : 'is-warning'}>
                <Icon name={preview.valid ? 'spark' : 'help'} size={16} />{' '}
                {preview.valid
                  ? 'Configuration checks passed'
                  : preview.can_apply
                    ? preview.issues.some(
                        (issue) => issue.code === 'REQUIRED_SETTING',
                      )
                      ? 'Draft can be created; finish required settings before publishing'
                      : 'Draft can be created; review the listed items before publishing'
                    : 'Draft cannot be created'}
              </span>
              <small>{preview.model}</small>
            </div>
            <div className="ai-workflow-preview-heading">
              <div>
                <strong>{preview.proposal.name}</strong>
                <small>
                  {preview.proposal.description ||
                    'AI generated workflow draft'}
                </small>
              </div>
            </div>
            <div className="ai-workflow-preview-meta">
              <span>
                {preview.proposal.nodes.length} / {MAX_DRAFT_NODES} nodes
              </span>
              <span>
                {preview.proposal.edges.length} / {MAX_DRAFT_EDGES} connections
              </span>
              <span>
                {preview.validation_scope?.replaceAll('_', ' ') ||
                  'graph validation'}
              </span>
            </div>
            <WorkflowProposalPreview
              proposal={preview.proposal}
              nodeTypes={nodeTypes}
            />
            <ol className="ai-workflow-proposal-nodes">
              {preview.proposal.nodes.map((node) => (
                <li key={node.id}>
                  <strong>{node.name || node.node_type}</strong>
                  <small>
                    {node.node_type} · {node.node_type_version} ·{' '}
                    {Object.keys(node.bindings || {}).length} data bindings
                  </small>
                </li>
              ))}
            </ol>
            {!!preview.proposal.edges.length && (
              <div className="ai-workflow-proposal-edges">
                <strong>Connections</strong>
                {preview.proposal.edges.map((edge) => (
                  <small key={edge.id}>
                    {issueNodeName(edge.source_node_id)} →{' '}
                    {issueNodeName(edge.target_node_id)}
                  </small>
                ))}
              </div>
            )}
            {!!preview.issues?.length && (
              <div className="ai-workflow-validation-issues">
                <strong>Configuration items to review</strong>
                <ul>
                  {preview.issues.map((issue, index) => (
                    <li key={`${issue.node_id}-${issue.field}-${index}`}>
                      <b>
                        {issueNodeName(issue.node_id)}
                        {issue.field ? ` · ${issue.field}` : ''}
                      </b>
                      : {issue.message}
                    </li>
                  ))}
                </ul>
                <small>
                  The backend allows incomplete settings in a saved draft.
                  Complete these before publishing or testing.
                </small>
              </div>
            )}
            {preview.semantic_review && (
              <div
                className={`ai-workflow-semantic-review ${preview.semantic_review.passed ? 'is-passed' : 'is-flagged'}`}
              >
                <strong>
                  {preview.semantic_review.passed
                    ? 'Request review passed'
                    : 'Request review found items to check'}
                </strong>
                {!!preview.semantic_review.issues?.length && (
                  <ul>
                    {preview.semantic_review.issues.map((issue, index) => (
                      <li key={`${issue.code}-${index}`}>
                        {issue.summary}
                        {issue.node_ids?.length
                          ? ` · ${issue.node_ids.map(issueNodeName).join(', ')}`
                          : ''}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {!!preview.limitations?.length && (
              <div className="ai-workflow-limitations">
                <strong>Runtime checks still apply</strong>
                {preview.limitations.map((item) => (
                  <small key={item}>{item}</small>
                ))}
              </div>
            )}
            <div className="ai-workflow-usage">
              <span>
                {preview.attempts?.length || 1} generation attempt
                {(preview.attempts?.length || 1) === 1 ? '' : 's'}
              </span>
              {usageSummary(preview.usage) && (
                <span>{usageSummary(preview.usage)}</span>
              )}
              {preview.semantic_review &&
                usageSummary(preview.semantic_review.usage) && (
                  <span>
                    Review · {usageSummary(preview.semantic_review.usage)}
                  </span>
                )}
            </div>
            <p className="ai-workflow-final-note">
              This creates an editable draft only. Nothing is published or run
              automatically.
            </p>
            <label className="ai-workflow-refine-field">
              Change this workflow
              <textarea
                rows={3}
                value={refinePrompt}
                onChange={(event) => setRefinePrompt(event.target.value)}
                placeholder="Example: Add a step that filters out rows with an empty email before sending the message."
              />
              <small>
                Describe what to add, remove, or change. The current proposal
                stays unsaved until you create the draft.
              </small>
            </label>
          </section>
        )}

        {error && (
          <div className="form-alert" role="alert">
            {error}
          </div>
        )}
        <section className="ai-workflow-usage-history">
          <strong>Workspace AI usage</strong>
          {usageHistory.length ? (
            usageHistory.slice(0, 5).map((entry) => (
              <div key={entry.id}>
                <span>
                  {entry.provider} · {entry.model}
                </span>
                <small>
                  {entry.status} · {new Date(entry.created_at).toLocaleString()}
                </small>
                {usageSummary(entry.usage) && (
                  <small>{usageSummary(entry.usage)}</small>
                )}
              </div>
            ))
          ) : (
            <small>
              No usage records available, or you need credentials.manage
              permission to view them.
            </small>
          )}
        </section>
        {busy && !preview && (
          <div
            className="ai-workflow-progress"
            role="status"
            aria-live="polite"
          >
            <div>
              <strong>Generating workflow draft</strong>
              <small>Checking the proposed nodes and connections…</small>
            </div>
            <div className="ai-workflow-progress-track" aria-hidden="true">
              <span />
            </div>
          </div>
        )}

        <div className="modal-actions">
          <button
            type="button"
            className="button button-subtle"
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </button>
          {preview ? (
            <>
              <button
                type="button"
                className="button button-outline"
                onClick={() => {
                  setError('')
                  setPreview(null)
                }}
                disabled={busy}
              >
                Edit request
              </button>
              <button
                type="button"
                className="button button-outline"
                onClick={refineDraft}
                disabled={busy || !refinePrompt.trim()}
              >
                {busy ? 'Updating…' : 'Update workflow'}
              </button>
              <button
                type="button"
                className="button button-primary"
                onClick={confirmDraft}
                disabled={busy}
              >
                {busy ? 'Creating…' : 'Create draft'}
              </button>
            </>
          ) : (
            <button
              className="button button-primary"
              disabled={
                busy ||
                loading ||
                !nodeTypes.length ||
                !aiAvailable ||
                !selectedAiAvailable ||
                !prompt.trim() ||
                promptBytes > 4000 ||
                (nodeSelectionMode === 'manual' && !selectedNodes.length)
              }
            >
              {busy ? (
                'Generating…'
              ) : (
                <>
                  <Icon name="spark" size={15} /> Generate draft
                </>
              )}
            </button>
          )}
        </div>
      </form>
    </DialogShell>
  )
}

export function WorkflowProposalPreview({
  proposal,
  nodeTypes,
  changes,
  changeSide,
  otherEdges = [],
}) {
  const levels = new Map(proposal.nodes.map((node) => [node.id, 0]))
  for (let pass = 0; pass < proposal.nodes.length; pass += 1) {
    for (const edge of proposal.edges) {
      const sourceLevel = levels.get(edge.source_node_id)
      if (sourceLevel != null && levels.has(edge.target_node_id)) {
        levels.set(
          edge.target_node_id,
          Math.max(levels.get(edge.target_node_id), sourceLevel + 1),
        )
      }
    }
  }
  const rows = new Map()
  const positions = new Map()
  for (const node of proposal.nodes) {
    const level = levels.get(node.id) || 0
    const row = rows.get(level) || 0
    rows.set(level, row + 1)
    positions.set(node.id, { x: level * 260 + 24, y: row * 142 + 20 })
  }
  const maxLevel = Math.max(0, ...levels.values())
  const maxRows = Math.max(1, ...rows.values())
  const width = maxLevel * 260 + 240
  const height = maxRows * 142 + 24
  const edgeKey = (edge) =>
    [
      edge.source_node_id,
      edge.source_port,
      edge.target_node_id,
      edge.target_port,
    ].join('|')
  const otherEdgeKeys = new Set(otherEdges.map(edgeKey))

  return (
    <section
      className="ai-workflow-canvas-preview"
      aria-label="Workflow graph preview"
    >
      <div
        className="ai-workflow-canvas-preview-inner"
        style={{ width, height }}
      >
        <svg width={width} height={height} aria-hidden="true">
          {proposal.edges.map((edge) => {
            const source = positions.get(edge.source_node_id)
            const target = positions.get(edge.target_node_id)
            if (!source || !target) return null
            const changedEdge = changeSide && !otherEdgeKeys.has(edgeKey(edge))
            const edgeChangeType = changedEdge
              ? changeSide === 'before'
                ? 'removed'
                : 'added'
              : ''
            const startX = source.x + 190
            const startY = source.y + 48
            const endX = target.x
            const endY = target.y + 48
            const control = Math.max(36, (endX - startX) * 0.45)
            return (
              <path
                key={edge.id}
                className={edgeChangeType ? `is-${edgeChangeType}` : ''}
                d={`M ${startX} ${startY} C ${startX + control} ${startY}, ${endX - control} ${endY}, ${endX} ${endY}`}
              >
                <title>{`${edge.source_port} → ${edge.target_port}`}</title>
              </path>
            )
          })}
        </svg>
        {proposal.nodes.map((node, index) => {
          const position = positions.get(node.id)
          const changeType =
            changeSide === 'before'
              ? changes?.removed_node_ids?.includes(node.id)
                ? 'removed'
                : changes?.updated_node_ids?.includes(node.id)
                  ? 'updated'
                  : ''
              : changes?.added_node_ids?.includes(node.id)
                ? 'added'
                : changes?.updated_node_ids?.includes(node.id)
                  ? 'updated'
                  : ''
          const definition = nodeTypes.find(
            (item) =>
              item.node_type === node.node_type &&
              item.version === node.node_type_version,
          )
          return (
            <article
              className={`ai-workflow-canvas-node${changeType ? ` is-${changeType}` : ''}`}
              key={node.id}
              style={{ left: position.x, top: position.y }}
            >
              <div className="ai-workflow-canvas-node-marker">
                <NodeIcon
                  icon={definition?.presentation?.icon}
                  category={definition?.category}
                  size={18}
                />
                <span>{index + 1}</span>
              </div>
              <strong>{node.name || node.node_type}</strong>
              <small>{node.node_type}</small>
            </article>
          )
        })}
      </div>
    </section>
  )
}
