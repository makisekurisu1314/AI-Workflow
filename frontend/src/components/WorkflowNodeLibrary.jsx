import React, { useMemo, useState } from 'react'
import { Icon } from './Icon'
import { DialogShell } from './DialogShell'

const categoryLabels = {
  ai: 'AI',
  communication: 'Communication',
  control: 'Logic',
  tasks: 'Tasks',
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
  'communication',
  'utilities',
]

function addNodePresets(definitions) {
  const presets = [
    {
      node_type: 'ai_generate_text',
      name: 'AI: Summarize text',
      description: 'Create a concise summary of the input.',
      instruction: 'Summarize the provided text in a concise list of key points.',
    },
    {
      node_type: 'ai_generate_text',
      name: 'AI: Translate text',
      description: 'Translate the input while preserving its meaning.',
      instruction: 'Translate the provided text into the requested language. Preserve its meaning and tone.',
    },
    {
      node_type: 'ai_generate_text',
      name: 'AI: Extract action items',
      description: 'Find clear tasks and next steps in the input.',
      instruction: 'Extract concrete action items from the provided text. Return a concise numbered list.',
    },
    {
      node_type: 'condition',
      name: 'Check approval',
      description: 'Continue through Yes when approval equals approved.',
      setting: { variable: 'approval', operator: 'equals', value: 'approved' },
    },
    {
      node_type: 'condition',
      name: 'Check rejection',
      description: 'Continue through Yes when approval is not approved.',
      setting: { variable: 'approval', operator: 'not_equals', value: 'approved' },
    },
  ]

  return presets.flatMap((preset) => {
    const base = definitions.find((item) => item.node_type === preset.node_type)
    if (!base) return []
    const { instruction, setting } = preset
    return [{
      ...base,
      name: preset.name,
      description: preset.description,
      default_setting: {
        ...(base.default_setting || {}),
        ...(setting || {}),
        ...(instruction ? { instruction } : {}),
      },
    }]
  })
}

function nodeSearchText(definition) {
  return [
    definition.name,
    definition.description,
    definition.category,
    definition.node_type,
    ...(definition.fields || []).flatMap((field) => [field.label, field.key, field.description]),
    ...(definition.inputs || []).map((port) => port.label),
    ...(definition.outputs || []).map((port) => port.label),
  ].join(' ').toLowerCase()
}

function NodeDetails({ definition }) {
  const inputs = definition.inputs || []
  const outputs = definition.outputs || []
  const fields = definition.fields || []

  return (
    <div className="workflow-library-details">
      <p>{definition.description || 'No description provided.'}</p>
      <div className="workflow-library-detail-row">
        <span>Inputs</span>
        <strong>{inputs.length ? inputs.map((port) => port.label).join(', ') : 'None'}</strong>
      </div>
      <div className="workflow-library-detail-row">
        <span>Outputs</span>
        <strong>{outputs.length ? outputs.map((port) => port.label).join(', ') : 'None'}</strong>
      </div>
      {fields.length > 0 && (
        <div className="workflow-library-fields">
          <span>Settings</span>
          {fields.map((field) => (
            <div key={field.key}>
              <span>{field.label || field.key}</span>
              <small>{field.required ? 'Required' : 'Optional'} · {field.kind}</small>
            </div>
          ))}
        </div>
      )}
      <small className="workflow-library-version">{definition.node_type} · v{definition.version}</small>
    </div>
  )
}

export function WorkflowNodeLibrary({
  definitions,
  collapsed,
  onToggle,
  onAdd,
  onDragStart,
  readOnly = false,
}) {
  const [query, setQuery] = useState('')
  const [activeCategory, setActiveCategory] = useState('all')
  const [expandedNode, setExpandedNode] = useState('')
  const [guideOpen, setGuideOpen] = useState(false)
  const [manualAddOpen, setManualAddOpen] = useState(false)
  const [manualNodeKey, setManualNodeKey] = useState('')
  const allDefinitions = useMemo(
    () => [...definitions, ...addNodePresets(definitions)],
    [definitions],
  )
  const categories = useMemo(
    () => [...new Set(allDefinitions.map((item) => item.category || 'other'))]
      .sort((left, right) => {
        const leftOrder = categoryOrder.indexOf(left)
        const rightOrder = categoryOrder.indexOf(right)
        return (leftOrder < 0 ? categoryOrder.length : leftOrder) -
          (rightOrder < 0 ? categoryOrder.length : rightOrder)
      }),
    [allDefinitions],
  )
  const filtered = useMemo(
    () => allDefinitions.filter((definition) =>
      (activeCategory === 'all' || (definition.category || 'other') === activeCategory) &&
      nodeSearchText(definition).includes(query.trim().toLowerCase()),
    ),
    [activeCategory, allDefinitions, query],
  )
  const groups = useMemo(
    () => Object.entries(
      filtered.reduce((result, definition) => {
        const category = definition.category || 'other'
        result[category] ||= []
        result[category].push(definition)
        return result
      }, {}),
    ).sort(([left], [right]) => {
      const leftOrder = categoryOrder.indexOf(left)
      const rightOrder = categoryOrder.indexOf(right)
      return (leftOrder < 0 ? categoryOrder.length : leftOrder) -
        (rightOrder < 0 ? categoryOrder.length : rightOrder)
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
              <small>{readOnly ? 'View-only access' : `${allDefinitions.length} nodes · click or drag to add`}</small>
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
          </button>
        )}
      </div>
      {!collapsed && (
        <div className="workflow-library-content">
          {!readOnly && (
            <button
              className="button button-outline workflow-library-manual-add"
              type="button"
              onClick={() => {
                setManualNodeKey((current) => current || allDefinitions[0] && `${allDefinitions[0].node_type}:${allDefinitions[0].version}:${allDefinitions[0].name}`)
                setManualAddOpen(true)
              }}
            >
              <Icon name="plus" size={14} /> Manually add node
            </button>
          )}
          <label className="workflow-node-search">
            <Icon name="search" size={15} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search name, setting or port"
              aria-label="Search nodes, settings, and ports"
            />
            {query && (
              <button type="button" aria-label="Clear search" onClick={() => setQuery('')}>
                <Icon name="close" size={12} />
              </button>
            )}
          </label>
          <div className="workflow-library-filters" aria-label="Filter nodes by category">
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
                <span>{allDefinitions.filter((item) => (item.category || 'other') === category).length}</span>
              </button>
            ))}
          </div>
          <div className="workflow-library-results-count" aria-live="polite">
            Showing {filtered.length} of {allDefinitions.length} nodes
          </div>
          {groups.map(([category, items]) => (
            <section className={`workflow-node-group category-${category}`} key={category}>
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
                        draggable={!readOnly}
                        disabled={readOnly}
                        title={definition.description}
                        onClick={() => onAdd(definition)}
                        onDragStart={(event) => onDragStart(event, definition)}
                      >
                        <span className={`workflow-node-glyph category-${category}`}>
                          <Icon
                            name={category === 'triggers' ? 'clock' : category === 'control' ? 'settings' : 'spark'}
                            size={15}
                          />
                        </span>
                        <span className="workflow-library-node-name">{definition.name}</span>
                        <Icon name="plus" size={14} className="workflow-node-add" />
                      </button>
                      <button
                        className={`workflow-library-details-toggle ${isExpanded ? 'is-open' : ''}`}
                        type="button"
                        aria-label={`${isExpanded ? 'Hide' : 'Show'} details for ${definition.name}`}
                        aria-expanded={isExpanded}
                        onClick={() => setExpandedNode(isExpanded ? '' : identity)}
                      >
                        <Icon name="chevron" size={12} />
                      </button>
                    </div>
                    {!definition.executable && (
                      <span className="workflow-library-status">Not executable</span>
                    )}
                    {isExpanded && <NodeDetails definition={definition} />}
                  </article>
                )
              })}
            </section>
          ))}
          {!filtered.length && (
            <p className="workflow-library-empty">No nodes match. Try another search or category.</p>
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
              <p>Search or filter the library, then click a node or drag it onto the canvas. Select a node to edit its settings in the inspector. Expand a library item to see its inputs, outputs, and required settings.</p>
            </section>
            <section>
              <h3>Connect nodes</h3>
              <p>Click an output on the first node, then click an input on the next node. Connect each path from a trigger through the steps you want to run. Select a connection to inspect or remove it.</p>
            </section>
            <section>
              <h3>Choose a trigger</h3>
              <ul>
                <li><strong>Run manually:</strong> starts when you choose Run or Test.</li>
                <li><strong>Run on a schedule:</strong> set the cron time and timezone.</li>
                <li><strong>When a request arrives:</strong> starts when an external service calls its webhook URL.</li>
              </ul>
              <p>Automatic schedules and webhooks require a published and enabled workflow. Test runs do not activate automatic triggers.</p>
            </section>
            <section>
              <h3>Workflows with multiple triggers</h3>
              <p>Each trigger starts its own path. When a workflow contains triggers, every starting path must begin with a trigger.</p>
            </section>
          </div>
        </DialogShell>
      )}
      {manualAddOpen && (
        <DialogShell
          title="Manually add node"
          onClose={() => setManualAddOpen(false)}
          dialogClassName="workflow-node-guide-dialog"
        >
          <form
            className="workflow-node-manual-form"
            onSubmit={(event) => {
              event.preventDefault()
              const definition = allDefinitions.find(
                (item) => `${item.node_type}:${item.version}:${item.name}` === manualNodeKey,
              )
              if (!definition) return
              onAdd(definition)
              setManualAddOpen(false)
            }}
          >
            <label>
              Node type
              <select
                required
                value={manualNodeKey}
                onChange={(event) => setManualNodeKey(event.target.value)}
              >
                {allDefinitions.map((definition) => {
                  const key = `${definition.node_type}:${definition.version}:${definition.name}`
                  return (
                    <option value={key} key={key}>
                      {definition.name} · {definition.node_type} v{definition.version}
                    </option>
                  )
                })}
              </select>
            </label>
            <div className="modal-actions">
              <button
                className="button button-outline"
                type="button"
                onClick={() => setManualAddOpen(false)}
              >
                Cancel
              </button>
              <button className="button button-primary" type="submit" disabled={!allDefinitions.length}>
                Add node
              </button>
            </div>
          </form>
        </DialogShell>
      )}
    </aside>
  )
}
