import React, { useEffect, useState } from 'react'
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

export function WorkflowNodeInspector({
  node,
  definition,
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
          <small>{node.node_type} · v{node.node_type_version}</small>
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
                  {field.kind === 'boolean' ? (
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
              <span>{saving ? 'Saving…' : 'Save to keep changes in this draft.'}</span>
              <button className="button button-primary" disabled={saving}>
                {saving ? 'Saving…' : 'Save changes'}
              </button>
            </>
          )}
        </div>
      </form>
    </aside>
  )
}
