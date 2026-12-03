import React from 'react'

export function WorkflowRecommendations({
  items = [],
  nodes = [],
  title = 'Recommendations',
  emptyMessage,
}) {
  return (
    <section className="workflow-analytics-recommendations">
      <h3>{title}</h3>
      {items.length ? (
        items.map((item, index) => (
          <article key={`${item.type}:${item.node_id || 'workflow'}:${index}`}>
            <strong>{item.type.replaceAll('_', ' ')}</strong>
            {item.node_id && (
              <small>
                {nodes.find((node) => node.node_id === item.node_id)
                  ?.node_name || item.node_id}
              </small>
            )}
            <p>{item.message}</p>
            <p>{item.suggestion}</p>
          </article>
        ))
      ) : (
        <p className="muted workflow-analytics-empty-hint">{emptyMessage}</p>
      )}
    </section>
  )
}
