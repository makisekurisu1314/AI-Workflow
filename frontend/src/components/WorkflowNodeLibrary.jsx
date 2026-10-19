import React, { useMemo, useState } from 'react'
import { Icon } from './Icon'

const categoryLabels = {
  ai: 'AI',
  communication: 'Communication',
  control: 'Logic',
  tasks: 'Tasks',
  triggers: 'Triggers',
}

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

export function WorkflowNodeLibrary({
  definitions,
  collapsed,
  onToggle,
  onAdd,
  onDragStart,
  readOnly = false,
}) {
  const [query, setQuery] = useState('')
  const filtered = useMemo(
    () =>
      [...definitions, ...addNodePresets(definitions)].filter((definition) =>
        `${definition.name} ${definition.description} ${definition.category}`
          .toLowerCase()
          .includes(query.toLowerCase()),
      ),
    [definitions, query],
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
        const order = [
          'triggers',
          'ai',
          'control',
          'tasks',
          'communication',
        ]
        return order.indexOf(left) - order.indexOf(right)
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
              <small>{readOnly ? 'View-only access' : 'Drag a node onto the canvas'}</small>
            </div>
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
          <label className="workflow-node-search">
            <Icon name="search" size={15} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search nodes"
              aria-label="Search nodes"
            />
          </label>
          {groups.map(([category, items]) => (
            <section className="workflow-node-group" key={category}>
              <h3>{categoryLabels[category] || category}</h3>
              {items.map((definition) => (
                <button
                  className="workflow-library-node"
                  type="button"
                  key={`${definition.node_type}:${definition.version}:${definition.name}`}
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
                  <span>{definition.name}</span>
                  <Icon name="plus" size={14} className="workflow-node-add" />
                </button>
              ))}
            </section>
          ))}
          {!filtered.length && (
            <p className="workflow-library-empty">No matching nodes.</p>
          )}
        </div>
      )}
    </aside>
  )
}
