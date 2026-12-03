import { useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import { fetchRecentNodeOutputs, isStructuredOutput, matchesDataReference, nestedOutputOptions, nodeOutputValue } from '../utils/workflowTextReferences'

function PreviewField({ item, sample, onPick, compact, source }) {
  const value = nodeOutputValue(sample, item.part)
  const label = item.fieldName ?? item.part.field
  const identity = (
    <>
      <code>{label}</code>{' '}
      <small title={source}>{compact && source ? source : item.kind}</small>
    </>
  )
  if (isStructuredOutput(item)) {
    const children = nestedOutputOptions(item, sample)
    return (
      <details className="workflow-data-field">
        <summary onPointerDown={(event) => { if (onPick) event.preventDefault() }}>{identity}</summary>
        {children.map((child) => (
          <PreviewField key={child.part.pointer} item={child} sample={sample} onPick={onPick} compact={compact} />
        ))}
        {!children.length && <small>No nested fields declared or sampled.</small>}
      </details>
    )
  }
  const json = value === undefined ? '' : JSON.stringify(value)
  return (
    <div className="workflow-data-field">
      {onPick && !item.mayBeUnavailable && (!item.nullable || item.part.pointer) ? (
        <button className="workflow-data-pick" type="button" onPointerDown={(event) => event.preventDefault()}
          onClick={() => onPick(item.part)}
        >
          {identity}
        </button>
      ) : identity}
      {compact && item.mayBeUnavailable && <small className="workflow-data-warning">May be missing</small>}
      {!compact && json && <output>{json.length > 120 ? json.slice(0, 117) + '…' : json}</output>}
    </div>
  )
}

export function WorkflowDataPreview({ workflowId, outputs, inputs = {}, testRun, activeField, onPick, query, treeRef, open = true, position, compact = false }) {
  const [history, setHistory] = useState(null)
  const groups = useMemo(() => {
    const grouped = new Map()
    for (const output of [...outputs].sort((first, second) => Number(second.direct) - Number(first.direct))) {
      const [sourceId, field] = JSON.parse(output.value)
      const group = grouped.get(sourceId) ?? {
        name: output.nodeName, fields: [], direct: output.direct, mayBeUnavailable: output.mayBeUnavailable,
      }
      group.fields.push({ ...output, part: { source: 'node_output', node_id: sourceId, field } })
      grouped.set(sourceId, group)
    }
    return grouped
  }, [outputs])
  const scope = JSON.stringify([...groups.keys()])
  const runId = testRun?.id
  const recent = history?.scope === scope && history.workflowId === workflowId && history.runId === runId
    ? history.samples
    : null
  const currentSamples = useMemo(() => new Map((testRun?.nodes || [])
    .filter((item) => item.status === 'completed')
    .map((item) => [item.node_id, item.output ?? {}])), [testRun])
  const visibleInputs = open ? Object.entries(inputs).filter(([field, contract]) =>
    matchesDataReference(query, field, contract.label, 'input'),
  ) : []
  const visibleGroups = open ? [...groups].flatMap(([sourceId, group]) => {
    const fields = group.fields.filter((item) =>
      matchesDataReference(query, item.part.field, item.label || group.name, 'node_output'),
    )
    return fields.length ? [[sourceId, { ...group, fields }]] : []
  }) : []

  useEffect(() => {
    if (!open || !workflowId || scope === '[]' || recent) return
    let active = true
    fetchRecentNodeOutputs(api, workflowId, JSON.parse(scope))
      .then((samples) => { if (active) setHistory({ scope, workflowId, runId, samples }) })
      .catch(() => { if (active) setHistory({ scope, workflowId, runId, samples: new Map() }) })
    return () => { active = false }
  }, [open, workflowId, scope, runId, recent])

  if (!open) return null

  return (
    <div ref={treeRef} className={`workflow-data-preview${compact ? ' is-compact' : ''}`} role="region" aria-label="Variables"
      style={position ?? { top: 78 }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
        {!compact && <small className="workflow-data-preview-heading">
          {onPick ? `Insert into ${activeField}` : 'Select a text field to insert a variable'}
        </small>}
        {!visibleGroups.length && !visibleInputs.length && <small>No matching data fields.</small>}
        <div className="workflow-data-tree">
        {visibleGroups.map(([sourceId, group]) => {
          const sample = currentSamples.get(sourceId) ?? recent?.get(sourceId)
          return (
            <section key={sourceId}>
              {!compact && <>
                <strong>{group.name}</strong>
                <small>{group.direct ? 'Previous step' : 'Earlier step'} · {sample ? 'Sample from a run' : !recent && workflowId ? 'Checking for samples…' : 'No sample yet'}</small>
              </>}
              {!compact && group.mayBeUnavailable && (
                <small className="workflow-data-warning">This step can be skipped on another path. Its output may be unavailable.</small>
              )}
              {group.fields.map((item) => <PreviewField key={item.part.field} item={item} sample={sample}
                onPick={onPick} compact={compact} source={group.name}
              />)}
            </section>
          )
        })}
        {visibleInputs.length > 0 && (
          <section>
            {!compact && <strong>Run inputs</strong>}
            {visibleInputs.map(([field, contract]) => (
              <PreviewField key={field} item={{
                ...contract,
                mayBeUnavailable: !contract.required && contract.default === undefined,
                part: { source: 'input', field },
              }} onPick={onPick} compact={compact} source="Run input" />
            ))}
          </section>
        )}
        </div>
    </div>
  )
}
