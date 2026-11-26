import React from 'react'
import { NodeIcon } from './NodeIcon'
import { edgeIdentity, layoutWorkflowPreview } from '../utils/workflowGraph'

export function WorkflowGraphPreview({
  workflow: proposal,
  nodeTypes = [],
  compact = false,
  changes,
  changeSide,
  otherEdges = [],
}) {
  const nodes = proposal?.nodes || []
  const edges = proposal?.edges || []
  const { positions, width, height } = layoutWorkflowPreview(
    nodes,
    edges,
    compact,
  )
  const otherEdgeKeys = new Set(otherEdges.map(edgeIdentity))

  if (!nodes.length)
    return <p className="muted">This workflow has no nodes to preview.</p>

  return (
    <section
      className={
        compact ? 'workflow-import-graph' : 'ai-workflow-canvas-preview'
      }
      aria-label="Workflow graph preview"
    >
      <div
        className={
          compact
            ? 'workflow-import-graph-inner'
            : 'ai-workflow-canvas-preview-inner'
        }
        style={{ width, height }}
      >
        <svg width={width} height={height} aria-hidden="true">
          {edges.map((edge) => {
            const source = positions.get(edge.source_node_id)
            const target = positions.get(edge.target_node_id)
            if (!source || !target) return null
            const changedEdge =
              changeSide && !otherEdgeKeys.has(edgeIdentity(edge))
            const edgeChangeType = changedEdge
              ? changeSide === 'before'
                ? 'removed'
                : 'added'
              : ''
            const startX = source.x + (compact ? 184 : 190)
            const startY = source.y + (compact ? 36 : 48)
            const endX = target.x
            const endY = target.y + (compact ? 36 : 48)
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
        {nodes.map((node, index) => {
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
              className={`${compact ? 'workflow-import-graph-node' : 'ai-workflow-canvas-node'}${changeType ? ` is-${changeType}` : ''}`}
              key={node.id}
              style={{ left: position.x, top: position.y }}
            >
              {compact ? (
                <span>{index + 1}</span>
              ) : (
                <div className="ai-workflow-canvas-node-marker">
                  <NodeIcon
                    icon={definition?.presentation?.icon}
                    category={definition?.category}
                    size={18}
                  />
                  <span>{index + 1}</span>
                </div>
              )}
              <strong>{node.name || node.node_type}</strong>
              <small>{node.node_type}</small>
            </article>
          )
        })}
      </div>
    </section>
  )
}
