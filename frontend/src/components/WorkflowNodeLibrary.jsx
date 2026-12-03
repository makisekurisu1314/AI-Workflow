import React, { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import { Icon } from './Icon'
import { NodeIcon } from './NodeIcon'
import { DialogShell } from './DialogShell'
import { ConfirmationDialog } from './ConfirmationDialog'

const categoryLabels = {
  ai: 'AI',
  communication: 'Communication',
  control: 'Flow control',
  tasks: 'Tasks',
  crm: 'CRM',
  inventory: 'Inventory',
  project_management: 'Project management',
  triggers: 'Triggers',
  data: 'Data',
  productivity: 'Productivity',
  utilities: 'Utilities',
}

const categoryOrder = [
  'triggers',
  'ai',
  'control',
  'data',
  'productivity',
  'tasks',
  'crm',
  'inventory',
  'project_management',
  'communication',
  'utilities',
]

function addNodePresets(definitions) {
  const presets = [
    {
      node_type: 'ai_generate_text',
      name: 'AI: Summarize Text',
      description: 'Create a concise summary of the input.',
      instruction:
        'Summarize the provided text in a concise list of key points.',
    },
    {
      node_type: 'ai_generate_text',
      name: 'AI: Translate Text',
      description: 'Translate the input while preserving its meaning.',
      instruction:
        'Translate the provided text into the requested language. Preserve its meaning and tone.',
    },
    {
      node_type: 'ai_generate_text',
      name: 'AI: Extract Action Items',
      description: 'Find clear tasks and next steps in the input.',
      instruction:
        'Extract concrete action items from the provided text. Return a concise numbered list.',
    },
    {
      node_type: 'condition',
      name: 'If / Else: Check Approval',
      description: 'Continue through Yes when approval equals approved.',
      setting: { variable: 'approval', operator: 'equals', value: 'approved' },
    },
    {
      node_type: 'condition',
      name: 'If / Else: Check Rejection',
      description: 'Continue through Yes when approval is not approved.',
      setting: {
        variable: 'approval',
        operator: 'not_equals',
        value: 'approved',
      },
    },
  ]

  return presets.flatMap((preset) => {
    const base = definitions.find((item) => item.node_type === preset.node_type)
    if (!base) return []
    const { instruction, setting } = preset
    return [
      {
        ...base,
        name: preset.name,
        description: preset.description,
        default_setting: {
          ...(base.default_setting || {}),
          ...(setting || {}),
          ...(instruction ? { instruction } : {}),
        },
      },
    ]
  })
}

function nodeSearchText(definition) {
  return [
    definition.name,
    definition.description,
    definition.category,
    definition.node_type,
    ...(definition.fields || []).flatMap((field) => [
      field.label,
      field.key,
      field.description,
    ]),
    ...(definition.inputs || []).map((port) => port.label),
    ...(definition.outputs || []).map((port) => port.label),
  ]
    .join(' ')
    .toLowerCase()
}

function NodeDetails({
  definition,
  workspaceId,
  canManageNodeTypes,
  onDefinitionRemoved,
}) {
  const [removeOpen, setRemoveOpen] = useState(false)
  const [removeError, setRemoveError] = useState('')
  const inputs = definition.inputs || []
  const outputs = definition.outputs || []
  const fields = definition.fields || []

  return (
    <div className="workflow-library-details">
      <p>{definition.description || 'No description provided.'}</p>
      <div className="workflow-library-detail-row">
        <span>Inputs</span>
        <strong>
          {inputs.length ? inputs.map((port) => port.label).join(', ') : 'None'}
        </strong>
      </div>
      <div className="workflow-library-detail-row">
        <span>Outputs</span>
        <strong>
          {outputs.length
            ? outputs.map((port) => port.label).join(', ')
            : 'None'}
        </strong>
      </div>
      {fields.length > 0 && (
        <div className="workflow-library-fields">
          <span>Settings</span>
          {fields.map((field) => (
            <div key={field.key}>
              <span>{field.label || field.key}</span>
              <small>{field.required ? 'Required' : 'Optional'}</small>
            </div>
          ))}
        </div>
      )}
      {canManageNodeTypes &&
        !definition.builtin &&
        definition.node_type.startsWith('custom_') &&
        definition.status !== 'disabled' && (
          <div className="workflow-library-custom-node-actions">
            <button
              className="button button-danger button-compact"
              type="button"
              onClick={() => {
                setRemoveError('')
                setRemoveOpen(true)
              }}
            >
              Remove from library
            </button>
            {removeOpen && (
              <ConfirmationDialog
                title="Remove custom node?"
                error={removeError}
                confirmLabel="Remove from library"
                busyLabel="Removing…"
                onClose={() => setRemoveOpen(false)}
                onConfirm={async () => {
                  try {
                    await api(
                      `/api/workspaces/${encodeURIComponent(workspaceId)}/node-types/${encodeURIComponent(definition.node_type)}/versions/${encodeURIComponent(definition.version)}/disable`,
                      {
                        method: 'POST',
                        body: JSON.stringify({ revision: definition.revision }),
                      },
                    )
                    onDefinitionRemoved?.(definition.node_type, definition.version)
                    setRemoveOpen(false)
                  } catch (error) {
                    setRemoveError(error.message || 'Could not remove this node.')
                    throw error
                  }
                }}
                dialogClassName="workflow-remove-custom-node-dialog"
              >
                <p>
                  This will disable “{definition.name}” and hide it from the
                  available node library.
                </p>
              </ConfirmationDialog>
            )}
          </div>
        )}
    </div>
  )
}

export function WorkflowNodeLibrary({
  definitions,
  workspaceId,
  canManageNodeTypes = false,
  onDefinitionCreated,
  onDefinitionRemoved,
  collapsed,
  onToggle,
  onAdd,
  onNodePointerDown,
  readOnly = false,
}) {
  const filtersRef = useRef(null)
  const [query, setQuery] = useState('')
  const [activeCategory, setActiveCategory] = useState('all')
  const [expandedNode, setExpandedNode] = useState('')
  const [guideOpen, setGuideOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [createName, setCreateName] = useState('')
  const [createDescription, setCreateDescription] = useState('')
  const [createCategory, setCreateCategory] = useState('utilities')
  const [createFields, setCreateFields] = useState([])
  const nextParameterId = useRef(0)
  const [createError, setCreateError] = useState('')
  const [creating, setCreating] = useState(false)
  useEffect(() => {
    const filters = filtersRef.current
    if (!filters) return undefined

    const handleWheel = (event) => {
      if (!event.deltaY) return
      filters.scrollLeft += event.deltaY
      event.preventDefault()
      event.stopPropagation()
    }

    filters.addEventListener('wheel', handleWheel, { passive: false })
    return () => filters.removeEventListener('wheel', handleWheel)
  }, [])

  const allDefinitions = useMemo(
    () => {
      const activeDefinitions = definitions.filter(
        (definition) => definition.status !== 'disabled',
      )
      return [...activeDefinitions, ...addNodePresets(activeDefinitions)]
    },
    [definitions],
  )
  const categories = useMemo(
    () =>
      [...new Set(allDefinitions.map((item) => item.category || 'other'))].sort(
        (left, right) => {
          const leftOrder = categoryOrder.indexOf(left)
          const rightOrder = categoryOrder.indexOf(right)
          return (
            (leftOrder < 0 ? categoryOrder.length : leftOrder) -
            (rightOrder < 0 ? categoryOrder.length : rightOrder)
          )
        },
      ),
    [allDefinitions],
  )
  const filtered = useMemo(
    () =>
      allDefinitions.filter(
        (definition) =>
          (activeCategory === 'all' ||
            (definition.category || 'other') === activeCategory) &&
          nodeSearchText(definition).includes(query.trim().toLowerCase()),
      ),
    [activeCategory, allDefinitions, query],
  )
  const groups = useMemo(
    () =>
      Object.entries(
        filtered.reduce((result, definition) => {
          const category = definition.category || 'other'
          result[category] ||= []
          result[category].push(definition)
          return result
        }, {}),
      ).sort(([left], [right]) => {
        const leftOrder = categoryOrder.indexOf(left)
        const rightOrder = categoryOrder.indexOf(right)
        return (
          (leftOrder < 0 ? categoryOrder.length : leftOrder) -
          (rightOrder < 0 ? categoryOrder.length : rightOrder)
        )
      }),
    [filtered],
  )

  return (
    <aside
      className={`workflow-float-panel workflow-node-library ${collapsed ? 'is-collapsed' : ''}`}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => event.stopPropagation()}
    >
      <div className="workflow-panel-heading">
        {!collapsed && (
          <>
            <div>
              <strong>Node library</strong>
              <small>
                {readOnly
                  ? 'View-only access'
                  : `${allDefinitions.length} nodes · click or drag to add`}
              </small>
            </div>
            <button
              className="workflow-node-guide-button"
              type="button"
              aria-label="How to use workflow nodes"
              title="Node usage guide"
              onClick={() => setGuideOpen(true)}
            >
              <Icon name="help" size={16} />
            </button>
            <button
              className="workflow-panel-toggle"
              type="button"
              aria-label="Collapse node library"
              title="Collapse panel"
              onClick={onToggle}
            >
              <Icon name="chevron" size={15} />
            </button>
          </>
        )}
        {collapsed && (
          <button
            className="workflow-panel-toggle collapsed-toggle"
            type="button"
            aria-label="Expand node library"
            title="Expand node library"
            onClick={onToggle}
          >
            <Icon name="layers" size={17} />
            <span>Node library</span>
          </button>
        )}
      </div>
      {!collapsed && (
        <div className="workflow-library-content">
          <label className="workflow-node-search">
            <Icon name="search" size={15} />
            <input
              className="search-control"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search nodes by name or app"
              aria-label="Search workflow nodes"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setQuery('')}
              >
                <Icon name="close" size={12} />
              </button>
            )}
          </label>
          <div
            className="workflow-library-filters"
            aria-label="Filter nodes by category"
            ref={filtersRef}
          >
            <button
              className={activeCategory === 'all' ? 'is-active' : ''}
              type="button"
              onClick={() => setActiveCategory('all')}
            >
              All <span>{allDefinitions.length}</span>
            </button>
            {categories.map((category) => (
              <button
                className={`workflow-library-filter category-${category} ${activeCategory === category ? 'is-active' : ''}`}
                type="button"
                key={category}
                onClick={() => setActiveCategory(category)}
              >
                {categoryLabels[category] || category}
                <span>
                  {
                    allDefinitions.filter(
                      (item) => (item.category || 'other') === category,
                    ).length
                  }
                </span>
              </button>
            ))}
          </div>
          <div className="workflow-library-results-count" aria-live="polite">
            Showing {filtered.length} of {allDefinitions.length} nodes
          </div>
          {canManageNodeTypes && (
            <button
              className="workflow-create-node-button"
              type="button"
              onClick={() => {
                setCreateError('')
                setCreateOpen(true)
              }}
            >
              <Icon name="plus" size={14} /> Create custom node
            </button>
          )}
          {groups.map(([category, items]) => (
            <section
              className={`workflow-node-group category-${category}`}
              key={category}
            >
              <h3>{categoryLabels[category] || category}</h3>
              {items.map((definition) => {
                const identity = `${definition.node_type}:${definition.version}:${definition.name}`
                const isExpanded = expandedNode === identity
                return (
                  <article className="workflow-library-entry" key={identity}>
                    <div className="workflow-library-node-row">
                      <button
                        className="workflow-library-node"
                        type="button"
                        disabled={readOnly}
                        title={definition.description}
                        onClick={() => onAdd(definition)}
                        onPointerDown={(event) => onNodePointerDown?.(event, definition)}
                      >
                        <span
                          className={`workflow-node-glyph category-${category}`}
                        >
                          <NodeIcon
                            icon={definition.presentation?.icon}
                            category={category}
                            size={16}
                          />
                        </span>
                        <span className="workflow-library-node-name">
                          {definition.name}
                        </span>
                        <Icon
                          name="plus"
                          size={14}
                          className="workflow-node-add"
                        />
                      </button>
                      <button
                        className={`workflow-library-details-toggle ${isExpanded ? 'is-open' : ''}`}
                        type="button"
                        aria-label={`${isExpanded ? 'Hide' : 'Show'} details for ${definition.name}`}
                        aria-expanded={isExpanded}
                        onClick={() =>
                          setExpandedNode(isExpanded ? '' : identity)
                        }
                      >
                        <Icon name="chevron" size={12} />
                      </button>
                    </div>
                    {!definition.executable && (
                      <span className="workflow-library-status">
                        Not executable
                      </span>
                    )}
                    {isExpanded && (
                      <NodeDetails
                        definition={definition}
                        workspaceId={workspaceId}
                        canManageNodeTypes={canManageNodeTypes}
                        onDefinitionRemoved={onDefinitionRemoved}
                      />
                    )}
                  </article>
                )
              })}
            </section>
          ))}
          {!filtered.length && (
            <p className="workflow-library-empty">
              No nodes match. Try another search or category.
            </p>
          )}
        </div>
      )}
      {guideOpen && (
        <DialogShell
          title="Workflow node guide"
          onClose={() => setGuideOpen(false)}
          dialogClassName="workflow-node-guide-dialog"
        >
          <div className="workflow-node-guide">
            <section>
              <h3>Add and configure nodes</h3>
              <p>
                Search for a node by app or action, then click it or drag it
                onto the canvas. Select a node to configure it. Expand an item
                to see its inputs, outputs, and required settings.
              </p>
            </section>
            <section>
              <h3>Connect nodes</h3>
              <p>
                Click an output on one node, then click an input on the next
                node. Connect each path from a trigger through the actions you
                want to run. Select a line to inspect or remove it.
              </p>
            </section>
            <section>
              <h3>Choose a trigger</h3>
              <ul>
                <li>
                  <strong>Run manually:</strong> starts when you choose Run or
                  Test.
                </li>
                <li>
                  <strong>Run on a schedule:</strong> set the cron time and
                  timezone.
                </li>
                <li>
                  <strong>When a request arrives:</strong> starts when an
                  external service calls its webhook URL.
                </li>
              </ul>
              <p>
                Automatic schedules and webhooks require a published and enabled
                workflow. Test runs do not activate automatic triggers.
              </p>
            </section>
            <section>
              <h3>Workflows with multiple triggers</h3>
              <p>
                Each trigger starts its own path. When a workflow has multiple
                triggers, each path must begin with a trigger.
              </p>
            </section>
          </div>
        </DialogShell>
      )}
      {createOpen && (
        <DialogShell
          title="Create custom node"
          description="Add a custom node definition to this workspace's library."
          closeDisabled={creating}
          onClose={() => {
            if (!creating) setCreateOpen(false)
          }}
          dialogClassName="workflow-custom-node-dialog"
        >
          <form
            className="modal-form workflow-custom-node-form"
            onSubmit={async (event) => {
              event.preventDefault()
              if (!workspaceId || creating) return
              const name = createName.trim()
              const identifier = `custom_${name
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '_')
                .replace(/^_+|_+$/g, '')}`
              if (identifier.length <= 7 || identifier.length > 64) {
                setCreateError(
                  'Use a name that produces a valid node identifier.',
                )
                return
              }
              const fieldKeys = createFields.map((field) => field.key.trim())
              if (
                createFields.some(
                  (field) =>
                    !/^[a-z][a-z0-9_]{0,63}$/.test(field.key.trim()) ||
                    !field.label.trim(),
                ) ||
                new Set(fieldKeys).size !== fieldKeys.length
              ) {
                setCreateError(
                  'Parameter keys must be unique and start with a lowercase letter.',
                )
                return
              }
              setCreating(true)
              setCreateError('')
              try {
                const created = await api(
                  `/api/workspaces/${encodeURIComponent(workspaceId)}/node-types`,
                  {
                    method: 'POST',
                    body: JSON.stringify({
                      node_type: identifier,
                      version: 1,
                      definition: {
                        name,
                        description: createDescription.trim(),
                        category: createCategory,
                        placement: 'anywhere',
                        fields: createFields.map((field) => ({
                          key: field.key.trim(),
                          label: field.label.trim(),
                          description: field.description.trim(),
                          kind: field.kind,
                          required: field.required,
                          nullable: false,
                          default: null,
                          min_length: null,
                          max_length: null,
                          minimum: null,
                          maximum: null,
                          choices: [],
                          choice_labels: {},
                        })),
                        data_outputs: [],
                        inputs: [],
                        outputs: [],
                        execution: null,
                      },
                    }),
                  },
                )
                onDefinitionCreated?.(created)
                setCreateOpen(false)
                setCreateName('')
                setCreateDescription('')
                setCreateFields([])
              } catch (error) {
                setCreateError(
                  error.message || 'Could not create the custom node.',
                )
              } finally {
                setCreating(false)
              }
            }}
          >
            <label className="form-field">
              Node name
              <input
                className="form-control"
                autoFocus
                maxLength={100}
                required
                value={createName}
                onChange={(event) => setCreateName(event.target.value)}
                placeholder="e.g. Check customer status"
              />
            </label>
            <label className="form-field">
              Description
              <textarea
                className="form-control"
                maxLength={1000}
                value={createDescription}
                onChange={(event) => setCreateDescription(event.target.value)}
                placeholder="Describe what this node is for"
                rows={3}
              />
            </label>
            <label className="form-field">
              Category
              <select
                className="form-control"
                value={createCategory}
                onChange={(event) => setCreateCategory(event.target.value)}
              >
                {[
                  ['ai', 'AI'],
                  ['communication', 'Communication'],
                  ['control', 'Flow control'],
                  ['crm', 'CRM'],
                  ['data', 'Data'],
                  ['inventory', 'Inventory'],
                  ['productivity', 'Productivity'],
                  ['project_management', 'Project management'],
                  ['tasks', 'Tasks'],
                  ['triggers', 'Triggers'],
                  ['utilities', 'Utilities'],
                ].map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <section className="workflow-custom-node-parameters">
              <div className="workflow-custom-node-parameters-heading">
                <div>
                  <strong>Parameters</strong>
                  <small>
                    Configure values for each node instance in the Inspector.
                  </small>
                </div>
                <button
                  className="button button-subtle button-compact"
                  type="button"
                  disabled={createFields.length >= 64}
                  onClick={() =>
                    setCreateFields((fields) => {
                      const usedKeys = new Set(fields.map((field) => field.key))
                      let number = fields.length + 1
                      while (usedKeys.has(`parameter_${number}`)) number += 1
                      return [
                        ...fields,
                        {
                          id: nextParameterId.current++,
                          key: `parameter_${number}`,
                          label: `Parameter ${number}`,
                          kind: 'string',
                          description: '',
                          required: false,
                        },
                      ]
                    })
                  }
                >
                  <Icon name="plus" size={13} /> Add parameter
                </button>
              </div>
              {createFields.length > 0 ? (
                <div className="workflow-custom-node-parameter-list">
                  {createFields.map((field, index) => (
                    <div
                      className="workflow-custom-node-parameter"
                      key={field.id}
                    >
                      <label className="form-field">
                        Label
                        <input
                          className="form-control form-control-compact"
                          maxLength={100}
                          required
                          value={field.label}
                          onChange={(event) =>
                            setCreateFields((fields) =>
                              fields.map((item, itemIndex) =>
                                itemIndex === index
                                  ? { ...item, label: event.target.value }
                                  : item,
                              ),
                            )
                          }
                        />
                      </label>
                      <label className="form-field">
                        Key
                        <input
                          className="form-control form-control-compact"
                          maxLength={64}
                          pattern="[a-z][a-z0-9_]*"
                          required
                          value={field.key}
                          onChange={(event) =>
                            setCreateFields((fields) =>
                              fields.map((item, itemIndex) =>
                                itemIndex === index
                                  ? { ...item, key: event.target.value }
                                  : item,
                              ),
                            )
                          }
                        />
                      </label>
                      <label className="form-field">
                        Type
                        <select
                          className="form-control form-control-compact"
                          value={field.kind}
                          onChange={(event) =>
                            setCreateFields((fields) =>
                              fields.map((item, itemIndex) =>
                                itemIndex === index
                                  ? { ...item, kind: event.target.value }
                                  : item,
                              ),
                            )
                          }
                        >
                          {[
                            'string',
                            'integer',
                            'boolean',
                            'object',
                            'array',
                          ].map((kind) => (
                            <option key={kind} value={kind}>
                              {kind[0].toUpperCase() + kind.slice(1)}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="workflow-custom-node-required">
                        <input
                          type="checkbox"
                          checked={field.required}
                          onChange={(event) =>
                            setCreateFields((fields) =>
                              fields.map((item, itemIndex) =>
                                itemIndex === index
                                  ? { ...item, required: event.target.checked }
                                  : item,
                              ),
                            )
                          }
                        />
                        Required
                      </label>
                      <button
                        className="workflow-custom-node-remove-parameter"
                        type="button"
                        aria-label={`Remove ${field.label || 'parameter'}`}
                        onClick={() =>
                          setCreateFields((fields) =>
                            fields.filter(
                              (_, itemIndex) => itemIndex !== index,
                            ),
                          )
                        }
                      >
                        <Icon name="trash" size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="muted workflow-custom-node-no-parameters">
                  No parameters yet. Add one to configure this node on the
                  canvas.
                </p>
              )}
            </section>
            <p className="muted workflow-custom-node-notice">
              This creates a draft. It will appear as non-executable until an
              execution definition is added and the node is published.
            </p>
            {createError && (
              <p className="form-alert" role="alert">
                {createError}
              </p>
            )}
            <div className="modal-actions workflow-custom-node-actions">
              <button
                className="button button-subtle"
                type="button"
                disabled={creating}
                onClick={() => setCreateOpen(false)}
              >
                Cancel
              </button>
              <button
                className="button button-primary"
                type="submit"
                disabled={creating || !createName.trim()}
              >
                {creating ? 'Creating…' : 'Create node'}
              </button>
            </div>
          </form>
        </DialogShell>
      )}
    </aside>
  )
}
