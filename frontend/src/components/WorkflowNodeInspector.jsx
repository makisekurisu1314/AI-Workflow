import { FormFeedback } from './FormFeedback'
import { roundCoordinateUp } from '../utils/workflowGraph'
import React, { useEffect, useRef, useState } from 'react'
import { listById } from '../services/listById'
import { api } from '../api'
import { Icon } from './Icon'
import { NodeIcon } from './NodeIcon'
import { requiredSettingIssues } from '../utils/workflowNodeValidation'
import { getSchedulePreview } from '../utils/schedulePreview'
import { WorkflowTextEditor } from './WorkflowTextEditor'
import { WorkflowDataPreview } from './WorkflowDataPreview'
import { outputMayBeUnavailable } from '../utils/workflowRunInputs'
import { matchesDataReference } from '../utils/workflowTextReferences'
import { useDismissableLayer } from '../hooks/useDismissableLayer'

function isMessageField(nodeType, field) {
  return ['body', 'message', 'subject', 'title', 'description', 'prompt', 'instruction'].includes(field) ||
    (field === 'input' && ['format_text', 'ai_extract_data', 'ai_generate_text'].includes(nodeType))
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
  workflowId,
  workspaceId,
  nodes = [],
  edges = [],
  nodeDefinitions = [],
  testRun,
  workflowInputs = {},
  collapsed,
  docked = false,
  saving,
  readOnly = false,
  canUseCredentials = false,
  canListAiConnections = false,
  flushPendingRef,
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
  const [activeDataField, setActiveDataField] = useState(null)
  const [dataPicker, setDataPicker] = useState(null)
  const [showVariableGuide, setShowVariableGuide] = useState(false)
  const inspector = useRef(null)
  const variablesButton = useRef(null)
  const activeEditor = useRef(null)
  const dataTree = useRef(null)
  const insertData = useRef(null)
  const autoSaveTimer = useRef(null)
  const latestSave = useRef(null)
  const pendingConfiguration = useRef(false)
  const formRef = useRef(null)

  useDismissableLayer({
    open: Boolean(dataPicker),
    refs: [dataTree, variablesButton, activeEditor],
    onDismiss: () => setDataPicker(null),
  })

  function pickerPosition() {
    const element = inspector.current
    const pane = element?.getBoundingClientRect()
    const canvas = element?.offsetParent?.getBoundingClientRect()
    const field = activeEditor.current?.getBoundingClientRect()
    if (!pane || !canvas || !field) return undefined
    const height = 106
    const below = Math.min(pane.bottom, canvas.bottom) - field.bottom - 8
    const above = field.top - Math.max(pane.top, canvas.top) - 8
    const openBelow = below >= height || below >= above
    const maxHeight = Math.min(height, openBelow ? below : above)
    return {
      left: field.left - canvas.left,
      top: (openBelow ? field.bottom + 4 : field.top - maxHeight - 4) - canvas.top,
      width: Math.min(240, pane.right - field.left - 8),
      maxHeight,
    }
  }

  useEffect(() => () => clearTimeout(autoSaveTimer.current), [])

  const credentialField = definition?.execution?.credential_field
  const credentialMode = definition?.execution?.credential_injection?.mode
  const aiConnectionField =
    definition?.category === 'ai' &&
    definition.fields?.some((field) => field.key === 'connection')
  useEffect(() => {
    if (workspaceId && aiConnectionField && canListAiConnections && !readOnly) {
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
    if (!workspaceId || !credentialField || !canUseCredentials || readOnly) {
      setCredentials([])
      setCredentialsError('')
      return
    }
    const controller = new AbortController()
    const kind = credentialMode === 'api_key' ? 'api_key' : 'bearer_token'
    setCredentials([])
    setCredentialsError('')
    listById(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/credentials?kind=${kind}`, controller.signal,
    )
      .then((rows) => {
        if (!controller.signal.aborted) {
          setCredentials(rows || [])
          setCredentialsError('')
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setCredentials([])
          setCredentialsError(err.message)
        }
      })
    return () => controller.abort()
  }, [workspaceId, credentialField, credentialMode, aiConnectionField, canUseCredentials, canListAiConnections, readOnly])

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
  const upstreamOutputs = nodes
    .filter(
      (sourceNode) =>
        sourceNode.id !== node?.id && upstreamIds.has(sourceNode.id),
    )
    .flatMap((sourceNode) => {
      const mayBeUnavailable = outputMayBeUnavailable(nodes, edges, sourceNode.id, node.id)
      const sourceDefinition = nodeDefinitions.find(
        (item) =>
          item.node_type === sourceNode.node_type &&
          item.version === sourceNode.node_type_version,
      )
      return (sourceDefinition?.data_outputs || [])
        .map((output) => ({
          value: JSON.stringify([sourceNode.id, output.key]),
          label: `${sourceNode.name || sourceDefinition?.name || sourceNode.node_type} → ${output.label || output.key}`,
          kind: output.kind,
          nullable: output.nullable,
          mayBeUnavailable,
          schema: sourceNode.node_type === 'ai_extract_data' && output.key === 'data'
            ? sourceNode.setting?.schema
            : sourceDefinition?.output_schema?.properties?.[output.key],
          nodeName: sourceNode.name || sourceDefinition?.name || sourceNode.node_type,
          direct: edges.some((edge) =>
            edge.target_node_id === node?.id && edge.source_node_id === sourceNode.id,
          ),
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
    node?.bindings,
    definition,
  ])

  useEffect(() => {
    setActiveTab('parameters')
    setActiveDataField(null)
    setDataPicker(null)
    setShowVariableGuide(false)
    activeEditor.current = null
    insertData.current = null
  }, [node?.id])

  function canBindField(field) {
    return !field.choices?.length &&
      field.key !== credentialField &&
      !node.node_type.endsWith('_trigger') &&
      !(aiConnectionField && ['connection', 'model', 'schema'].includes(field.key))
  }

  function usesTextEditorFor(field) {
    if (aiConnectionField && field.key === 'connection') return false
    return field.kind === 'string' && (canBindField(field) || Boolean(bindingFor(field.key)))
  }

  function changeValue(key, value) {
    setValues((current) => ({ ...current, [key]: value }))
  }

  function bindingFor(fieldKey) {
    return Object.hasOwn(bindingChanges, fieldKey)
      ? bindingChanges[fieldKey]
      : node?.bindings?.[fieldKey]
  }

  function outputBindingFor(binding) {
    return binding?.source === 'node_output'
      ? JSON.stringify([binding.node_id, binding.field])
      : ''
  }

  function changeBinding(fieldKey, binding) {
    setBindingChanges((current) => ({ ...current, [fieldKey]: binding }))
    scheduleAutoSave()
  }

  async function save(event, selectedAiConnection) {
    event?.preventDefault()
    clearTimeout(autoSaveTimer.current)
    autoSaveTimer.current = null
    if (readOnly || saving || !node) return false
    pendingConfiguration.current = true
    setError('')
    try {
      const setting = { ...(node.setting || {}) }
      const bindings = { ...(node.bindings || {}) }
      for (const [fieldKey, binding] of Object.entries(bindingChanges)) {
        if (binding) bindings[fieldKey] = binding
        else delete bindings[fieldKey]
      }
      if (selectedAiConnection !== undefined && canListAiConnections) delete bindings.connection
      for (const field of definition?.fields || []) {
        if (field.key === credentialField && !canUseCredentials) continue
        if (field.key === 'connection' && aiConnectionField && !canListAiConnections) continue
        if (Object.hasOwn(bindings, field.key)) continue
        const value = field.key === 'connection' && selectedAiConnection !== undefined
          ? selectedAiConnection
          : values[field.key]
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
      for (const [fieldKey, binding] of Object.entries(bindings)) {
        if (binding.source === 'template') {
          if (binding.parts.length > 64) {
            setError('A text template can contain up to 64 parts. Remove a variable to continue.')
            return false
          }
          const incomplete = binding.parts.some((part) => {
            if (part.source === 'literal') return false
            if (!part.field?.trim()) return true
            if (part.source !== 'node_output') return false
            const output = upstreamOutputs.find(
              (item) => item.value === outputBindingFor(part),
            )
            return !part.node_id ||
              (['object', 'array'].includes(output?.kind) && !part.pointer)
          })
          if (incomplete) {
            const label = definition?.fields?.find((field) => field.key === fieldKey)?.label
            setError(`${label || fieldKey}: complete each template reference, including paths for nested output values.`)
            return false
          }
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
      pendingConfiguration.current = false
      return true
    } catch (err) {
      setError(err.message || 'Check the JSON values and try again.')
      return false
    }
  }

  latestSave.current = save

  function scheduleAutoSave() {
    pendingConfiguration.current = true
    clearTimeout(autoSaveTimer.current)
    autoSaveTimer.current = setTimeout(() => latestSave.current?.(), 600)
  }

  useEffect(() => {
    if (!flushPendingRef) return
    const flush = () => pendingConfiguration.current ? latestSave.current?.() : true
    flushPendingRef.current = flush
    return () => {
      if (flushPendingRef.current === flush) flushPendingRef.current = null
    }
  }, [flushPendingRef])

  if (!node || collapsed) return null

  const title = definition?.name || node.name || node.node_type
  return (
    <>
      <aside className={docked ? "workflow-node-inspector" : "workflow-float-panel workflow-node-inspector"} ref={inspector}>
        <div className="workflow-inspector-heading">
          <span
            className={`workflow-inspector-icon category-${definition?.category || 'other'}`}
          >
            <NodeIcon
              icon={definition?.presentation?.icon}
              category={definition?.category}
              size={docked ? 14 : 19}
            />
          </span>
          <div>
            <strong title={title}>{title}</strong>
            {!docked && <small>Node settings</small>}
          </div>
          {!docked && (
            <>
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
            </>
          )}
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
        <div className="workflow-inspector-tabs">
          <div className="workflow-inspector-tablist" role="tablist">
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
              onClick={() => {
                setActiveTab('settings')
                setDataPicker(null)
                setShowVariableGuide(false)
                activeEditor.current = null
                insertData.current = null
                setActiveDataField(null)
              }}
            >
              Settings
            </button>
          </div>
          {!readOnly && activeTab === 'parameters' && definition?.fields?.some(usesTextEditorFor) && (
            <button type="button" className="workflow-variable-help-toggle" ref={variablesButton}
              aria-expanded={showVariableGuide}
              onPointerDown={(event) => { if (activeEditor.current) event.preventDefault() }}
              onClick={() => {
                setDataPicker(null)
                setShowVariableGuide((current) => !current)
              }}
            >
              <code>{'${}'}</code> Help
            </button>
          )}
        </div>
        {showVariableGuide && (
          <p className="workflow-variable-guide">
            Click a text field and choose a variable, or type <code>{'${'}</code> to search by name.
          </p>
        )}
        <form
          ref={formRef}
          className="workflow-inspector-form"
          noValidate
          inert={saving || undefined}
          onSubmit={save}
          onChange={(event) => {
            if (event.target.name !== 'ai-connection') scheduleAutoSave()
          }}
          onBlur={(event) => {
            if (
              !event.currentTarget.contains(event.relatedTarget) &&
              !dataTree.current?.contains(event.relatedTarget) &&
              autoSaveTimer.current
            ) {
              latestSave.current?.()
            }
          }}
        >
          {activeTab === 'parameters' && (
            <>
              <div className="workflow-inspector-fields" onScroll={() => { if (dataPicker) setDataPicker(null) }}>
              {definition?.fields?.length ? (
                definition.fields.map((field) => {
                  const binding = bindingFor(field.key)
                  const usesTextEditor = usesTextEditorFor(field)
                  const canBindTyped = canBindField(field) && ['integer', 'boolean', 'object', 'array'].includes(field.kind)
                  const matchingOutputs = canBindTyped
                    ? upstreamOutputs.filter((output) =>
                        output.direct && output.kind === field.kind &&
                        (!output.nullable || field.nullable),
                      )
                    : []
                  const boundOutput = outputBindingFor(binding)
                  const currentOutput = upstreamOutputs.find((output) => output.value === boundOutput)
                  const selectedSource = boundOutput || (binding ? 'existing' : '')
                  return (
                    <div className="workflow-parameter" key={field.key}>
                      <label
                        className={
                          'form-field ' +
                          `workflow-setting-field${requiredIssueKeys.has(field.key) ? ' is-missing' : ''}`
                        }
                      >
                        <span>
                          {field.label}
                          {field.required && <b> *</b>}
                        </span>
                        {usesTextEditor || (canBindTyped && binding) ? null : node.node_type === 'schedule_trigger' &&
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
                        ) : field.key === 'connection' && aiConnectionField && (!canListAiConnections || readOnly) ? (
                          <span className="muted">
                            {node.setting?.connection ? 'Saved AI connection' : 'Default AI connection'}
                            {!readOnly && ' · Your role cannot change AI connections.'}
                          </span>
                        ) : field.key === 'connection' && aiConnectionField ? (
                          <select
                            name="ai-connection"
                            className="form-control form-control-compact"
                            required={field.required}
                            disabled={
                              readOnly ||
                              Boolean(aiConnectionsError) ||
                              (!activeAiConnections.length && !defaultAiAvailable)
                            }
                            value={values[field.key] ?? ''}
                            onChange={(event) => {
                              const connection = event.target.value
                              changeValue(field.key, connection)
                              void save(null, connection)
                            }}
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
                        ) : field.key === credentialField && (!canUseCredentials || readOnly) ? (
                          <span className="muted">
                            {node.setting?.[field.key] ? 'Saved connection' : 'No connection set'}
                            {!readOnly && ' · You need Use credentials permission to change this.'}
                          </span>
                        ) : field.key === credentialField ? (
                          <select
                            className="form-control form-control-compact"
                            required={field.required}
                            disabled={Boolean(credentialsError) || matchingCredentials.length === 0}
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
                            {values[field.key] && !matchingCredentials.some((item) => item.id === values[field.key]) && (
                              <option value={values[field.key]}>Saved connection</option>
                            )}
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
                            required={field.required && !binding}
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
                        {field.key === 'connection' &&
                          aiConnectionField &&
                          canListAiConnections && !readOnly &&
                          aiConnectionsError && (
                            <small>
                              Could not load AI connections: {aiConnectionsError}. Add
                              one in the workspace Credentials tab.
                            </small>
                          )}
                        {field.key === 'connection' &&
                          aiConnectionField &&
                          canListAiConnections && !readOnly &&
                          !aiConnectionsError &&
                          activeAiConnections.length === 0 && (
                            <small>
                              Add a named AI connection in Workspace Credentials for Member draft tests.
                            </small>
                          )}
                        {field.key === 'connection' &&
                          aiConnectionField && canListAiConnections && !readOnly &&
                          activeAiConnections.length > 0 && !values.connection && (
                            <small>
                              Select a connection by name to let Members test this step after publishing.
                            </small>
                          )}
                        {field.key === credentialField && canUseCredentials && !readOnly && credentialsError && (
                          <small>
                            Could not load saved connections: {credentialsError}.
                          </small>
                        )}
                        {field.key === credentialField &&
                          canUseCredentials && !readOnly &&
                          !credentialsError &&
                          credentials.length === 0 && (
                            <small>
                              Add a connection in the workspace Credentials tab first.
                            </small>
                          )}
                      </label>
                      {usesTextEditor && (
                        <WorkflowTextEditor
                          key={node.id}
                          label={field.label}
                          value={values[field.key] ?? ''}
                          binding={binding}
                          outputs={upstreamOutputs}
                          multiline={isMessageField(node.node_type, field.key)}
                          readOnly={readOnly}
                          onActivate={(insert, element, showPicker) => {
                            insertData.current = insert
                            activeEditor.current = element
                            setActiveDataField(field.label)
                            if (showPicker && (upstreamOutputs.length > 0 || Object.keys(workflowInputs).length > 0)) {
                              setDataPicker({ position: pickerPosition() })
                            }
                          }}
                          onSearch={(query) => {
                            if (query?.plain && !upstreamOutputs.some((output) =>
                              matchesDataReference(query, JSON.parse(output.value)[1], output.label, 'node_output'),
                            ) && !Object.keys(workflowInputs).some((name) => matchesDataReference(query, name, '', 'input')))
                              return false
                            if (query) setDataPicker({ query, position: pickerPosition() })
                            else setDataPicker((current) => current?.query ? null : current)
                            return true
                          }}
                          onBrowse={() => {
                            const item = dataTree.current?.querySelector('.workflow-data-tree :is(button, summary)')
                            item?.focus()
                            return Boolean(item)
                          }}
                          onChange={(value, nextBinding) => {
                            changeValue(field.key, value)
                            changeBinding(field.key, nextBinding)
                          }}
                        />
                      )}
                      {canBindTyped && (binding || (!readOnly && matchingOutputs.length > 0)) && (
                        <select
                          className="form-control form-control-compact"
                          aria-label={`${field.label} source`}
                          value={selectedSource}
                          disabled={readOnly}
                          onChange={(event) => {
                            const selection = event.target.value
                            if (selection === selectedSource) return
                            const output = matchingOutputs.find((item) => item.value === selection)
                            if (output) {
                              const [node_id, outputField] = JSON.parse(output.value)
                              changeBinding(field.key, { source: 'node_output', node_id, field: outputField })
                            } else if (!selection) {
                              changeBinding(field.key, null)
                            }
                          }}
                        >
                          <option value="">Enter a fixed value</option>
                          {binding && !matchingOutputs.some((item) => item.value === selectedSource) && (
                            <option value={selectedSource}>
                              {currentOutput?.label || binding.field || 'Existing binding'}
                              {binding.pointer && ` · ${binding.pointer}`}
                            </option>
                          )}
                          {matchingOutputs.map((output) => (
                            <option key={output.value} value={output.value}>
                              {JSON.parse(output.value)[1]} · {output.kind} · {output.nodeName}
                              {output.value === boundOutput && binding?.pointer && ` · ${binding.pointer}`}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  )
                })
              ) : (
                <p className="workflow-inspector-empty">
                  This node has no parameters.
                </p>
              )}
              </div>
            </>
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
                    min="-1000000"
                    max="1000000"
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
                    min="-1000000"
                    max="1000000"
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
      <WorkflowDataPreview
        workflowId={workflowId}
        outputs={upstreamOutputs}
        inputs={workflowInputs}
        testRun={testRun}
        activeField={activeDataField}
        query={dataPicker?.query}
        open={Boolean(dataPicker)}
        position={dataPicker?.position}
        compact
        treeRef={dataTree}
        onPick={!readOnly && activeDataField ? (part) => {
          setDataPicker(null)
          insertData.current?.(part)
        } : undefined}
      />
    </>
  )
}
