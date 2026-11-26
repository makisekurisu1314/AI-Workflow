import { FormFeedback } from './FormFeedback'
import { roundCoordinateUp } from '../utils/workflowGraph'
import React, { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { Icon } from './Icon'
import { NodeIcon } from './NodeIcon'
import { requiredSettingIssues } from '../utils/workflowNodeValidation'
import { getSchedulePreview } from '../utils/schedulePreview'

function initialValues(node, definition) {
  const settings = { ...(node.setting || {}) }
  const fields = definition?.fields || []
  for (const field of fields) {
    if (settings[field.key] === undefined && field.default !== undefined) {
      settings[field.key] = field.default
    }
  }
  for (const field of fields) {
    if (field.kind === 'object' || field.kind === 'array') {
      settings[field.key] =
        settings[field.key] === undefined
          ? ''
          : JSON.stringify(settings[field.key], null, 2)
    }
  }
  return settings
}

const scheduleCronFields = [
  { label: 'Minute', placeholder: '0', title: 'Minute (0-59)' },
  { label: 'Hour', placeholder: '9', title: 'Hour (0-23)' },
  { label: 'Day', placeholder: '*', title: 'Day of month (1-31)' },
  { label: 'Month', placeholder: '*', title: 'Month (1-12)' },
  {
    label: 'Weekday',
    placeholder: '*',
    title: 'Weekday (1=Sunday, 7=Saturday)',
  },
]

function cronParts(expression) {
  const parts = String(expression || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 5)
  return scheduleCronFields.map((_, index) => parts[index] ?? '*')
}

function ScheduleCronEditor({ value, timezone, disabled, onChange }) {
  const [parts, setParts] = useState(() => cronParts(value))
  const [preview, setPreview] = useState(() =>
    getSchedulePreview(value, timezone),
  )
  const lastEmittedValue = useRef(value)

  useEffect(() => {
    if (value !== lastEmittedValue.current) {
      setParts(cronParts(value))
      lastEmittedValue.current = value
    }
  }, [value])

  useEffect(() => {
    const timer = window.setTimeout(
      () => setPreview(getSchedulePreview(value, timezone)),
      250,
    )
    return () => window.clearTimeout(timer)
  }, [value, timezone])

  function updatePart(index, nextValue) {
    const nextParts = [...parts]
    nextParts[index] = nextValue
    setParts(nextParts)
    const expression = nextParts.map((part) => part.trim() || '*').join(' ')
    lastEmittedValue.current = expression
    onChange(expression)
  }

  return (
    <div className="workflow-cron-editor">
      <div className="workflow-cron-fields">
        {scheduleCronFields.map((part, index) => (
          <div className="workflow-cron-part" key={part.label}>
            <span>{part.label}</span>
            <input
              className="form-control form-control-compact"
              type="text"
              aria-label={part.title}
              title={part.title}
              disabled={disabled}
              value={parts[index]}
              placeholder={part.placeholder}
              onChange={(event) => updatePart(index, event.target.value)}
            />
          </div>
        ))}
      </div>
      <small>Use *, ranges (1-5), lists (1,15), or steps (*/15).</small>
      <div className="workflow-schedule-preview" aria-live="polite">
        {preview.error ? (
          <small>{preview.error}</small>
        ) : (
          <>
            <strong>{preview.description}</strong>
            <small>Next runs · {timezone}</small>
            <ul>
              {preview.nextRuns.map((run) => (
                <li key={run}>{run}</li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  )
}

export function WorkflowNodeInspector({
  node,
  definition,
  workspaceId,
  nodes = [],
  edges = [],
  nodeDefinitions = [],
  collapsed,
  saving,
  readOnly = false,
  onToggle,
  onClose,
  onSave,
  onDelete,
}) {
  const [activeTab, setActiveTab] = useState('parameters')
  const [name, setName] = useState(node?.name || '')
  const [position, setPosition] = useState(node?.position || { x: 20, y: 20 })
  const [values, setValues] = useState(() =>
    node ? initialValues(node, definition) : {},
  )
  const [error, setError] = useState('')
  const [credentials, setCredentials] = useState([])
  const [credentialsError, setCredentialsError] = useState('')
  const [aiConnections, setAiConnections] = useState([])
  const [aiConnectionsError, setAiConnectionsError] = useState('')
  const [aiDefaults, setAiDefaults] = useState(null)
  const [platformAiDefault, setPlatformAiDefault] = useState(null)
  const [bindingChanges, setBindingChanges] = useState({})
  const autoSaveTimer = useRef(null)
  const latestSave = useRef(null)
  const formRef = useRef(null)

  useEffect(() => () => clearTimeout(autoSaveTimer.current), [])

  const credentialField = definition?.execution?.credential_field
  const credentialMode = definition?.execution?.credential_injection?.mode
  const aiConnectionField =
    definition?.category === 'ai' &&
    definition.fields?.some((field) => field.key === 'connection')
  useEffect(() => {
    if (workspaceId && aiConnectionField) {
      let active = true
      Promise.all([
        api(
          `/api/workspaces/${encodeURIComponent(workspaceId)}/ai/connections`,
        ),
        api(
          `/api/workspaces/${encodeURIComponent(workspaceId)}/ai/defaults`,
        ).catch(() => null),
        api('/api/ai/providers').catch(() => null),
      ])
        .then(([rows, defaults, providers]) => {
          if (!active) return
          setAiConnections(rows || [])
          setAiDefaults(defaults)
          setPlatformAiDefault(providers?.platform_default || null)
          setAiConnectionsError('')
        })
        .catch((err) => {
          if (active) {
            setAiConnections([])
            setAiConnectionsError(err.message)
          }
        })
      return () => {
        active = false
      }
    }
    setAiConnections([])
    setAiConnectionsError('')
    setAiDefaults(null)
    setPlatformAiDefault(null)
    if (!workspaceId || !credentialField) {
      setCredentials([])
      setCredentialsError('')
      return
    }
    let active = true
    const kind = credentialMode === 'api_key' ? 'api_key' : 'bearer_token'
    api(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/credentials?kind=${kind}&limit=100`,
    )
      .then((rows) => {
        if (active) {
          setCredentials(rows || [])
          setCredentialsError('')
        }
      })
      .catch((err) => {
        if (active) {
          setCredentials([])
          setCredentialsError(err.message)
        }
      })
    return () => {
      active = false
    }
  }, [workspaceId, credentialField, credentialMode, aiConnectionField])

  const nodeService =
    node?.node_type === 'discord_send_message'
      ? 'Discord:'
      : node?.node_type?.startsWith('github_')
        ? 'GitHub:'
        : node?.node_type?.startsWith('ntfy_')
          ? 'ntfy:'
          : node?.node_type?.startsWith('google_sheets_')
            ? 'google'
            : node?.node_type?.startsWith('microsoft_365_')
              ? 'microsoft'
              : node?.node_type?.startsWith('hubspot_')
                ? 'HubSpot:'
                : node?.node_type?.startsWith('trello_')
                  ? 'Trello:'
                  : node?.node_type?.startsWith('zoho_')
                    ? 'Zoho:'
                    : ''
  const taggedCredentials = credentials.filter((credential) => {
    if (!nodeService) return true
    if (nodeService === 'Discord:') return credential.kind === 'api_key'
    if (nodeService === 'Zoho:')
      return (
        credential.kind === 'api_key' &&
        credential.name?.startsWith(nodeService)
      )
    if (['google', 'microsoft'].includes(nodeService))
      return credential.oauth?.provider === nodeService
    return (
      credential.kind === 'bearer_token' &&
      (credential.name?.startsWith(nodeService) ||
        (nodeService === 'GitHub:' && credential.oauth?.provider === 'github'))
    )
  })
  const matchingCredentials = nodeService
    ? taggedCredentials
    : credentials.filter((credential) => credential.kind === 'bearer_token')
  const activeAiConnections = aiConnections.filter(
    (connection) => connection.enabled,
  )
  const workspaceDefaultAiConnection = activeAiConnections.find(
    (connection) => connection.id === aiDefaults?.connection_id,
  )
  const platformAiAvailable = Boolean(
    aiDefaults?.platform_enabled && platformAiDefault?.enabled,
  )
  const defaultAiAvailable = Boolean(
    workspaceDefaultAiConnection ||
    (!aiDefaults?.connection_id && platformAiAvailable),
  )
  const defaultAiLabel = workspaceDefaultAiConnection
    ? `Use workspace default: ${workspaceDefaultAiConnection.name}`
    : platformAiAvailable
      ? `Use platform default: ${platformAiDefault.provider} / ${platformAiDefault.model}`
      : 'Use default AI connection'
  const requiredIssues = requiredSettingIssues(
    node,
    definition,
    values,
    bindingChanges,
  )
  const requiredIssueKeys = new Set(requiredIssues.map((field) => field.key))

  const upstreamIds = new Set()
  const pendingIds = [node?.id]
  while (pendingIds.length) {
    const targetId = pendingIds.pop()
    for (const edge of edges) {
      if (
        edge.target_node_id === targetId &&
        !upstreamIds.has(edge.source_node_id)
      ) {
        upstreamIds.add(edge.source_node_id)
        pendingIds.push(edge.source_node_id)
      }
    }
  }
  const upstreamStringOutputs = nodes
    .filter(
      (sourceNode) =>
        sourceNode.id !== node?.id && upstreamIds.has(sourceNode.id),
    )
    .flatMap((sourceNode) => {
      const sourceDefinition = nodeDefinitions.find(
        (item) =>
          item.node_type === sourceNode.node_type &&
          item.version === sourceNode.node_type_version,
      )
      return (sourceDefinition?.data_outputs || [])
        .filter((output) => output.kind === 'string')
        .map((output) => ({
          value: JSON.stringify([sourceNode.id, output.key]),
          label: `${sourceNode.name || sourceDefinition?.name || sourceNode.node_type} → ${output.label || output.key}`,
        }))
    })

  useEffect(() => {
    if (!node) return
    setName(node.name || '')
    setPosition(node.position || { x: 20, y: 20 })
    setValues(initialValues(node, definition))
    setBindingChanges({})
    setError('')
  }, [
    node?.id,
    node?.name,
    node?.position?.x,
    node?.position?.y,
    node?.setting,
    definition,
  ])

  useEffect(() => {
    setActiveTab('parameters')
  }, [node?.id])

  function changeValue(key, value) {
    setValues((current) => ({ ...current, [key]: value }))
  }

  function outputBindingFor(fieldKey) {
    if (Object.prototype.hasOwnProperty.call(bindingChanges, fieldKey))
      return bindingChanges[fieldKey]
    const binding = node?.bindings?.[fieldKey]
    return binding?.source === 'node_output'
      ? JSON.stringify([binding.node_id, binding.field])
      : ''
  }

  async function save(event) {
    event?.preventDefault()
    clearTimeout(autoSaveTimer.current)
    autoSaveTimer.current = null
    if (readOnly || saving || !node) return
    setError('')
    try {
      const setting = { ...(node.setting || {}) }
      for (const field of definition?.fields || []) {
        const value = values[field.key]
        // Missing parameters are valid in a draft; publication checks completeness.
        if (
          value === undefined ||
          (typeof value === 'string' && value.trim() === '')
        ) {
          delete setting[field.key]
        } else if (field.kind === 'object' || field.kind === 'array') {
          setting[field.key] = JSON.parse(value)
        } else if (value !== undefined) {
          setting[field.key] = value
        }
      }
      const bindings = { ...(node.bindings || {}) }
      for (const [fieldKey, selection] of Object.entries(bindingChanges)) {
        if (!selection) {
          delete bindings[fieldKey]
          continue
        }
        const [nodeId, outputField] = JSON.parse(selection)
        bindings[fieldKey] = {
          source: 'node_output',
          node_id: nodeId,
          field: outputField,
          pointer: '',
        }
        delete setting[fieldKey]
      }
      await onSave(node, {
        name: name.trim(),
        position: {
          x: Number(position.x),
          y: Number(position.y),
        },
        setting,
        bindings,
      })
    } catch (err) {
      setError(err.message || 'Check the JSON values and try again.')
    }
  }

  latestSave.current = save

  function scheduleAutoSave() {
    clearTimeout(autoSaveTimer.current)
    autoSaveTimer.current = setTimeout(() => latestSave.current?.(), 600)
  }

  if (!node || collapsed) return null

  return (
    <aside className="workflow-float-panel workflow-node-inspector">
      <div className="workflow-inspector-heading">
        <span
          className={`workflow-inspector-icon category-${definition?.category || 'other'}`}
        >
          <NodeIcon
            icon={definition?.presentation?.icon}
            category={definition?.category}
            size={19}
          />
        </span>
        <div>
          <strong>{definition?.name || node.name || node.node_type}</strong>
          <small>Node settings</small>
        </div>
        <button
          className="workflow-panel-toggle"
          type="button"
          aria-label="Collapse settings panel"
          title="Collapse panel"
          onClick={onToggle}
        >
          <Icon name="chevron" size={15} />
        </button>
        <button
          className="workflow-panel-close"
          type="button"
          aria-label="Close settings panel"
          title="Close settings panel"
          onClick={onClose}
        >
          <Icon name="close" size={14} />
        </button>
      </div>
      {!!requiredIssues.length && (
        <div className="workflow-inspector-incomplete" role="status">
          <strong>
            {requiredIssues.length} setting
            {requiredIssues.length === 1 ? '' : 's'} need attention
          </strong>
          <small>
            This draft can be saved now. Complete these settings before
            publishing.
          </small>
        </div>
      )}
      <div className="workflow-inspector-tabs" role="tablist">
        <button
          className={activeTab === 'parameters' ? 'selected' : ''}
          type="button"
          role="tab"
          aria-selected={activeTab === 'parameters'}
          onClick={() => setActiveTab('parameters')}
        >
          Parameters
        </button>
        <button
          className={activeTab === 'settings' ? 'selected' : ''}
          type="button"
          role="tab"
          aria-selected={activeTab === 'settings'}
          onClick={() => setActiveTab('settings')}
        >
          Settings
        </button>
      </div>
      <form
        ref={formRef}
        className="workflow-inspector-form"
        noValidate
        inert={saving || undefined}
        onSubmit={save}
        onChange={scheduleAutoSave}
        onBlur={(event) => {
          if (
            !event.currentTarget.contains(event.relatedTarget) &&
            autoSaveTimer.current
          ) {
            latestSave.current?.()
          }
        }}
      >
        {activeTab === 'parameters' && (
          <div className="workflow-inspector-fields">
            {definition?.fields?.length ? (
              definition.fields.map((field) => (
                <label
                  className={
                    'form-field ' +
                    `workflow-setting-field${requiredIssueKeys.has(field.key) ? ' is-missing' : ''}`
                  }
                  key={field.key}
                >
                  <span>
                    {field.label}
                    {field.required && <b> *</b>}
                  </span>
                  {node.node_type === 'schedule_trigger' &&
                  field.key === 'cron' ? (
                    <ScheduleCronEditor
                      key={node.id}
                      value={values.cron ?? field.default}
                      timezone={values.timezone ?? 'Asia/Kuala_Lumpur'}
                      disabled={readOnly}
                      onChange={(value) => changeValue('cron', value)}
                    />
                  ) : field.kind === 'boolean' ? (
                    <input
                      type="checkbox"
                      disabled={readOnly}
                      checked={Boolean(values[field.key])}
                      onChange={(event) =>
                        changeValue(field.key, event.target.checked)
                      }
                    />
                  ) : field.choices?.length ? (
                    <select
                      className="form-control form-control-compact"
                      required={field.required}
                      disabled={readOnly}
                      value={values[field.key] ?? ''}
                      onChange={(event) =>
                        changeValue(field.key, event.target.value)
                      }
                    >
                      <option value="">Not set</option>
                      {field.choices.map((choice) => (
                        <option value={choice} key={choice}>
                          {field.choice_labels?.[choice] || choice}
                        </option>
                      ))}
                    </select>
                  ) : field.key === 'connection' && aiConnectionField ? (
                    <select
                      className="form-control form-control-compact"
                      required={field.required}
                      disabled={
                        readOnly ||
                        Boolean(aiConnectionsError) ||
                        (!activeAiConnections.length && !defaultAiAvailable)
                      }
                      value={values[field.key] ?? ''}
                      onChange={(event) =>
                        changeValue(field.key, event.target.value)
                      }
                    >
                      <option value="">
                        {aiConnectionsError
                          ? 'Could not load connections'
                          : defaultAiAvailable
                            ? defaultAiLabel
                            : activeAiConnections.length
                              ? 'Choose an AI connection'
                              : 'No AI connections'}
                      </option>
                      {activeAiConnections.map((connection) => (
                        <option value={connection.id} key={connection.id}>
                          {connection.name} ({connection.model})
                        </option>
                      ))}
                    </select>
                  ) : field.key === credentialField && !credentialsError ? (
                    <select
                      className="form-control form-control-compact"
                      required={field.required}
                      disabled={readOnly || matchingCredentials.length === 0}
                      value={values[field.key] ?? ''}
                      onChange={(event) =>
                        changeValue(field.key, event.target.value)
                      }
                    >
                      <option value="">
                        {matchingCredentials.length
                          ? 'Choose a saved connection'
                          : 'No saved connections'}
                      </option>
                      {matchingCredentials.map((credential) => (
                        <option value={credential.id} key={credential.id}>
                          {credential.name}
                        </option>
                      ))}
                    </select>
                  ) : field.kind === 'object' || field.kind === 'array' ? (
                    <textarea
                      className="form-control form-control-compact"
                      required={field.required}
                      disabled={readOnly}
                      rows={5}
                      value={values[field.key] ?? ''}
                      onChange={(event) =>
                        changeValue(field.key, event.target.value)
                      }
                      spellCheck={false}
                    />
                  ) : (
                    <input
                      className="form-control form-control-compact"
                      type={field.kind === 'integer' ? 'number' : 'text'}
                      disabled={readOnly}
                      required={field.required && !outputBindingFor(field.key)}
                      min={field.minimum ?? undefined}
                      max={field.maximum ?? undefined}
                      minLength={field.min_length ?? undefined}
                      maxLength={field.max_length ?? undefined}
                      value={values[field.key] ?? ''}
                      onChange={(event) =>
                        changeValue(
                          field.key,
                          field.kind === 'integer' && event.target.value !== ''
                            ? Number(event.target.value)
                            : event.target.value,
                        )
                      }
                    />
                  )}
                  {field.description && <small>{field.description}</small>}
                  {requiredIssueKeys.has(field.key) && (
                    <small className="workflow-setting-missing-hint">
                      Complete this setting before publishing.
                    </small>
                  )}
                  {field.kind === 'string' &&
                    field.key !== credentialField &&
                    !(
                      aiConnectionField &&
                      ['connection', 'model', 'schema'].includes(field.key)
                    ) &&
                    upstreamStringOutputs.length > 0 && (
                      <>
                        <small>Or use text from an upstream step:</small>
                        <select
                          className="form-control form-control-compact"
                          aria-label={`${field.label} data source`}
                          disabled={readOnly}
                          value={outputBindingFor(field.key)}
                          onChange={(event) =>
                            setBindingChanges((current) => ({
                              ...current,
                              [field.key]: event.target.value,
                            }))
                          }
                        >
                          <option value="">Use the value above</option>
                          {upstreamStringOutputs.map((output) => (
                            <option value={output.value} key={output.value}>
                              {output.label}
                            </option>
                          ))}
                        </select>
                        {outputBindingFor(field.key) && (
                          <small>
                            The selected output will be used instead of the
                            value above.
                          </small>
                        )}
                      </>
                    )}
                  {field.key === 'connection' &&
                    aiConnectionField &&
                    aiConnectionsError && (
                      <small>
                        Could not load AI connections: {aiConnectionsError}. Add
                        one in the workspace Credentials tab.
                      </small>
                    )}
                  {field.key === 'connection' &&
                    aiConnectionField &&
                    !aiConnectionsError &&
                    activeAiConnections.length === 0 &&
                    !defaultAiAvailable && (
                      <small>
                        Add or enable an AI connection, or enable the platform
                        default in the workspace Credentials tab.
                      </small>
                    )}
                  {field.key === credentialField && credentialsError && (
                    <small>
                      Could not load saved connections: {credentialsError}. Add
                      one in the workspace Credentials tab.
                    </small>
                  )}
                  {field.key === credentialField &&
                    !credentialsError &&
                    credentials.length === 0 && (
                      <small>
                        Add a connection in the workspace Credentials tab first.
                      </small>
                    )}
                </label>
              ))
            ) : (
              <p className="workflow-inspector-empty">
                This node has no parameters.
              </p>
            )}
          </div>
        )}
        {activeTab === 'settings' && (
          <div className="workflow-inspector-fields">
            <label className="workflow-setting-field form-field">
              <span>Node name</span>
              <input
                className="form-control form-control-compact"
                required
                disabled={readOnly}
                maxLength={100}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <div className="workflow-position-fields">
              <label className="workflow-setting-field form-field">
                <span>Canvas X (px)</span>
                <input
                  className="form-control form-control-compact"
                  type="number"
                  disabled={readOnly}
                  min="-1000000000"
                  max="1000000000"
                  step="0.01"
                  value={roundCoordinateUp(position.x)}
                  onBlur={() =>
                    setPosition((current) => ({
                      ...current,
                      x: roundCoordinateUp(current.x),
                    }))
                  }
                  onChange={(event) =>
                    setPosition((current) => ({
                      ...current,
                      x: event.target.value,
                    }))
                  }
                />
              </label>
              <label className="workflow-setting-field form-field">
                <span>Canvas Y (px)</span>
                <input
                  className="form-control form-control-compact"
                  type="number"
                  disabled={readOnly}
                  min="-1000000000"
                  max="1000000000"
                  step="0.01"
                  value={roundCoordinateUp(position.y)}
                  onBlur={() =>
                    setPosition((current) => ({
                      ...current,
                      y: roundCoordinateUp(current.y),
                    }))
                  }
                  onChange={(event) =>
                    setPosition((current) => ({
                      ...current,
                      y: event.target.value,
                    }))
                  }
                />
              </label>
            </div>
            {!readOnly && (
              <button
                className="button button-danger workflow-node-delete"
                type="button"
                onClick={() => onDelete(node)}
              >
                <Icon name="trash" size={15} /> Delete node
              </button>
            )}
          </div>
        )}
        <FormFeedback error={error} />
        <div className="workflow-inspector-actions">
          {readOnly ? (
            <span>View-only access. You cannot edit this node.</span>
          ) : (
            <>
              <span role="status">
                {saving
                  ? 'Saving...'
                  : 'Fields update the draft automatically. Click Save in the workflow toolbar to save your changes.'}
              </span>
            </>
          )}
        </div>
      </form>
    </aside>
  )
}
