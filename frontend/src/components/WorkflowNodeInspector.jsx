import React, { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { Icon } from './Icon'

function roundCoordinateUp(value) {
  const coordinate = Number(value)
  if (!Number.isFinite(coordinate)) return value
  return Math.ceil(coordinate * 100 - 1e-10) / 100
}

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
      settings[field.key] = JSON.stringify(settings[field.key] ?? (field.kind === 'array' ? [] : {}), null, 2)
    }
  }
  return settings
}

const scheduleCronFields = [
  { label: 'Minute', placeholder: '0', title: 'Minute (0-59)' },
  { label: 'Hour', placeholder: '9', title: 'Hour (0-23)' },
  { label: 'Day', placeholder: '*', title: 'Day of month (1-31)' },
  { label: 'Month', placeholder: '*', title: 'Month (1-12)' },
  { label: 'Weekday', placeholder: '*', title: 'Weekday (1=Sunday, 7=Saturday)' },
]

function cronParts(expression) {
  const parts = String(expression || '').trim().split(/\s+/).filter(Boolean).slice(0, 5)
  return scheduleCronFields.map((_, index) => parts[index] ?? '*')
}

function ScheduleCronEditor({ value, disabled, onChange }) {
  const [parts, setParts] = useState(() => cronParts(value))
  const lastEmittedValue = useRef(value)

  useEffect(() => {
    if (value !== lastEmittedValue.current) {
      setParts(cronParts(value))
      lastEmittedValue.current = value
    }
  }, [value])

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
    </div>
  )
}

export function WorkflowNodeInspector({
  node,
  definition,
  workspaceId,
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

  const credentialField = definition?.execution?.credential_field
  const credentialMode = definition?.execution?.credential_injection?.mode
  const aiConnectionField = definition?.category === 'ai' && definition.fields?.some((field) => field.key === 'connection')
  useEffect(() => {
    if (workspaceId && aiConnectionField) {
      let active = true
      api(`/api/workspaces/${encodeURIComponent(workspaceId)}/ai/connections`)
        .then((rows) => { if (active) { setAiConnections(rows || []); setAiConnectionsError('') } })
        .catch((err) => { if (active) { setAiConnections([]); setAiConnectionsError(err.message) } })
      return () => { active = false }
    }
    setAiConnections([])
    setAiConnectionsError('')
    if (!workspaceId || !credentialField) {
      setCredentials([])
      setCredentialsError('')
      return
    }
    let active = true
    const kind = credentialMode === 'api_key' ? 'api_key' : 'bearer_token'
    api(`/api/workspaces/${encodeURIComponent(workspaceId)}/credentials?kind=${kind}&limit=100`)
      .then((rows) => { if (active) { setCredentials(rows || []); setCredentialsError('') } })
      .catch((err) => { if (active) { setCredentials([]); setCredentialsError(err.message) } })
    return () => { active = false }
  }, [workspaceId, credentialField, credentialMode, aiConnectionField])

  const nodeService = node?.node_type === 'discord_send_message'
    ? 'Discord:'
    : node?.node_type === 'github_create_issue'
      ? 'GitHub:'
      : node?.node_type === 'ntfy_send_notification'
        ? 'ntfy:'
        : ''
  const taggedCredentials = credentials.filter((credential) => {
    if (!nodeService) return true
    if (nodeService === 'Discord:') return credential.kind === 'api_key'
    return credential.kind === 'bearer_token' && (
      credential.name?.startsWith(nodeService) ||
      (nodeService === 'GitHub:' && credential.oauth?.provider === 'github')
    )
  })
  const matchingCredentials = taggedCredentials.length || nodeService === 'Discord:'
    ? taggedCredentials
    : credentials.filter((credential) => credential.kind === 'bearer_token')
  const activeAiConnections = aiConnections.filter((connection) => connection.enabled)

  useEffect(() => {
    if (!node) return
    setName(node.name || '')
    setPosition(node.position || { x: 20, y: 20 })
    setValues(initialValues(node, definition))
    setError('')
    setActiveTab('parameters')
  }, [node?.id, node?.name, node?.position?.x, node?.position?.y, node?.setting, definition])

  if (!node || collapsed) return null

  function changeValue(key, value) {
    setValues((current) => ({ ...current, [key]: value }))
  }

  async function save(event) {
    event.preventDefault()
    if (readOnly) return
    setError('')
    try {
      const setting = { ...(node.setting || {}) }
      for (const field of definition?.fields || []) {
        const value = values[field.key]
        if (field.kind === 'object' || field.kind === 'array') {
          setting[field.key] = JSON.parse(value || (field.kind === 'array' ? '[]' : '{}'))
        } else if (!field.required && value === '') {
          delete setting[field.key]
        } else if (value !== undefined) {
          setting[field.key] = value
        }
      }
      await onSave(node, {
        name: name.trim(),
        position: {
          x: Number(position.x),
          y: Number(position.y),
        },
        setting,
      })
    } catch (err) {
      setError(err.message || 'Check the JSON values and try again.')
    }
  }

  return (
    <aside className="workflow-float-panel workflow-node-inspector">
      <div className="workflow-inspector-heading">
        <span className="workflow-inspector-icon">
          <Icon name="spark" size={17} />
        </span>
        <div>
          <strong>{definition?.name || node.name || node.node_type}</strong>
          <small>{node.node_type} - v{node.node_type_version}</small>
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
      <form className="workflow-inspector-form" onSubmit={save}>
        {activeTab === 'parameters' && (
          <div className="workflow-inspector-fields">
            {definition?.fields?.length ? (
              definition.fields.map((field) => (
                <label className="workflow-setting-field" key={field.key}>
                  <span>
                    {field.label}
                    {field.required && <b> *</b>}
                  </span>
                  {node.node_type === 'schedule_trigger' && field.key === 'cron' ? (
                    <ScheduleCronEditor
                      key={node.id}
                      value={values.cron ?? field.default}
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
                      required={field.required}
                      disabled={readOnly}
                      value={values[field.key] ?? ''}
                      onChange={(event) =>
                        changeValue(field.key, event.target.value)
                      }
                    >
                      {!field.required && <option value="">Not set</option>}
                      {field.choices.map((choice) => (
                        <option value={choice} key={choice}>
                          {field.choice_labels?.[choice] || choice}
                        </option>
                      ))}
                    </select>
                  ) : field.key === 'connection' && aiConnectionField ? (
                    <select
                      required={field.required}
                      disabled={readOnly || Boolean(aiConnectionsError) || activeAiConnections.length === 0}
                      value={values[field.key] ?? ''}
                      onChange={(event) => changeValue(field.key, event.target.value)}
                    >
                      <option value="">{aiConnectionsError ? 'Could not load connections' : activeAiConnections.length ? 'Choose an AI connection' : 'No AI connections'}</option>
                      {activeAiConnections.map((connection) => (
                        <option value={connection.id} key={connection.id}>{connection.name} ({connection.model})</option>
                      ))}
                    </select>
                  ) : field.key === credentialField && !credentialsError ? (
                    <select
                      required={field.required}
                      disabled={readOnly || matchingCredentials.length === 0}
                      value={values[field.key] ?? ''}
                      onChange={(event) => changeValue(field.key, event.target.value)}
                    >
                      <option value="">{matchingCredentials.length ? 'Choose a saved connection' : 'No saved connections'}</option>
                      {matchingCredentials.map((credential) => (
                        <option value={credential.id} key={credential.id}>{credential.name}</option>
                      ))}
                    </select>
                  ) : field.kind === 'object' || field.kind === 'array' ? (
                    <textarea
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
                      type={field.kind === 'integer' ? 'number' : 'text'}
                      disabled={readOnly}
                      required={field.required}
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
                  {field.key === 'connection' && aiConnectionField && aiConnectionsError && <small>Could not load AI connections: {aiConnectionsError}. Add one in the workspace Credentials tab.</small>}
                  {field.key === 'connection' && aiConnectionField && !aiConnectionsError && activeAiConnections.length === 0 && <small>Add or enable an AI connection in the workspace Credentials tab first.</small>}
                  {field.key === credentialField && credentialsError && <small>Could not load saved connections: {credentialsError}. Add one in the workspace Credentials tab.</small>}
                  {field.key === credentialField && !credentialsError && credentials.length === 0 && <small>Add a connection in the workspace Credentials tab first.</small>}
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
            <label className="workflow-setting-field">
              <span>Node name</span>
              <input
                required
                disabled={readOnly}
                maxLength={100}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <div className="workflow-position-fields">
              <label className="workflow-setting-field">
                <span>Canvas X (px)</span>
                <input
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
              <label className="workflow-setting-field">
                <span>Canvas Y (px)</span>
                <input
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
            <div className="workflow-node-metadata">
              <span>Node type</span>
              <strong>{node.node_type}</strong>
              <span>Version</span>
              <strong>{node.node_type_version}</strong>
              <span>Node ID</span>
              <strong>{node.id}</strong>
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
        {error && (
          <div className="form-alert" role="alert">
            {error}
          </div>
        )}
        <div className="workflow-inspector-actions">
          {readOnly ? (
            <span>View-only access. You cannot edit this node.</span>
          ) : (
            <>
              <span>{saving ? 'Saving...' : 'Save to keep changes in this draft.'}</span>
              <button className="button button-primary" disabled={saving}>
                {saving ? 'Saving...' : 'Save changes'}
              </button>
            </>
          )}
        </div>
      </form>
    </aside>
  )
}
