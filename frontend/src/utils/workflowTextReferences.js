function asOutput(output) {
  const [node_id, field] = JSON.parse(output.value)
  return { source: 'node_output', node_id, field }
}

export function isStructuredOutput(output) {
  return ['object', 'array'].includes(output?.kind)
}

function referenceOutputOptions(outputs) {
  return outputs.filter((output) =>
    isStructuredOutput(output) || !output.nullable,
  ).sort((first, second) => Number(Boolean(second.direct)) - Number(Boolean(first.direct)))
}

export function resolveTextReference(expression, outputs) {
  const text = expression.trim()
  const separator = text.indexOf('#/')
  const name = separator < 0 ? text : text.slice(0, separator)
  const explicitOutput = name.startsWith('output.')
  const reference = explicitOutput ? name.slice(7) : name
  const pointer = separator < 0 ? '' : text.slice(separator + 1)
  if (!reference) return null
  if (pointer && (/~(?![01])/u.test(pointer) || pointer.length > 512 ||
      pointer.split('/').length > 33)) return null
  const withPointer = (part) => pointer ? { ...part, pointer } : part
  if (!explicitOutput && reference.startsWith('input.')) {
    const field = reference.slice(6)
    return field ? withPointer({ source: 'input', field }) : null
  }
  const matches = []
  for (const output of referenceOutputOptions(outputs)) {
    const part = asOutput(output)
    const compatible = Boolean(pointer) === isStructuredOutput(output)
    if (reference === `${part.node_id}.${part.field}`)
      return compatible ? withPointer(part) : null
    if (reference === `${output.nodeName}.${part.field}` || reference === part.field)
      matches.push({ part, direct: output.direct, compatible })
  }
  if (matches.length === 1) return matches[0].compatible ? withPointer(matches[0].part) : null
  const direct = matches.filter((match) => match.direct)
  if (matches.length && direct.length === 1 && direct[0].part.field === reference)
    return direct[0].compatible ? withPointer(direct[0].part) : null
  return !explicitOutput && !matches.length && /^[\p{L}\p{N}_-]+$/u.test(reference)
    ? withPointer({ source: 'input', field: reference })
    : null
}

export function textReferenceExpression(part) {
  const source = part.source === 'input' ? 'input' : part.node_id
  const pointer = part.pointer ? '#' + part.pointer : ''
  return '${' + source + '.' + part.field + pointer + '}'
}

export function matchesDataReference(query, field, label, source) {
  const typed = query?.text.trim().toLowerCase() || ''
  if (query?.plain) return field.toLowerCase().startsWith(typed)
  if (typed.startsWith('output.'))
    return source === 'node_output' && field.toLowerCase().includes(typed.slice(7))
  if (typed.startsWith('input.'))
    return source === 'input' && field.toLowerCase().includes(typed.slice(6))
  return (`${field} ${label || ''}`).toLowerCase().includes(typed)
}

function pointerSegment(key) {
  return String(key).replaceAll('~', '~0').replaceAll('/', '~1')
}

export function nodeOutputValue(output, part) {
  let value = Object.hasOwn(output ?? {}, part.field) ? output[part.field] : undefined
  for (const segment of part.pointer?.split('/').slice(1) ?? []) {
    const key = segment.replaceAll('~1', '/').replaceAll('~0', '~')
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key))
      return undefined
    value = value[key]
  }
  return value
}

function sampleKind(value) {
  if (Array.isArray(value)) return 'array'
  if (value === null || value === undefined) return null
  if (Number.isInteger(value)) return 'integer'
  return typeof value
}

export function nestedOutputOptions(option, output) {
  const sample = nodeOutputValue(output, option.part)
  const schema = option.schema
  const properties = option.kind === 'object' ? schema?.properties : null
  const keys = properties
    ? Object.keys(properties)
    : Object.keys(sample !== null && typeof sample === 'object' ? sample : {})
  if (option.kind === 'array' && schema?.items && !keys.length) keys.push('0')
  return keys.flatMap((key) => {
    const childSchema = properties?.[key] ?? (option.kind === 'array' ? schema?.items : undefined)
    const declaredType = Array.isArray(childSchema?.type)
      ? childSchema.type.find((type) => type !== 'null')
      : childSchema?.type
    const kind = declaredType ?? sampleKind(sample?.[key])
    if (!['string', 'boolean', 'number', 'integer', 'object', 'array'].includes(kind)) return []
    const pointer = (option.part.pointer || '') + '/' + pointerSegment(key)
    if (pointer.length > 512 || pointer.split('/').length > 33) return []
    return [{
      ...option,
      part: { ...option.part, pointer },
      fieldName: key,
      kind,
      schema: childSchema,
    }]
  })
}

export async function fetchRecentNodeOutputs(api, workflowId, nodeIds) {
  const workflow = `/api/workflows/${encodeURIComponent(workflowId)}`
  const lists = await Promise.allSettled([
    api(`${workflow}/test-runs?limit=4`),
    api(`${workflow}/executions?limit=4`),
  ])
  const candidates = lists.flatMap((result) => result.status === 'fulfilled' ? result.value ?? [] : [])
    .filter((execution) => !execution.preview && ['completed', 'failed', 'cancelled'].includes(execution.status))
    .sort((first, second) => second.created_at.localeCompare(first.created_at))
    .slice(0, 4)
  const executions = await Promise.allSettled(candidates.map((execution) =>
    api(`/api/executions/${encodeURIComponent(execution.id)}`),
  ))
  const wanted = new Set(nodeIds)
  const samples = new Map()
  for (const result of executions) {
    if (result.status !== 'fulfilled') continue
    for (const node of result.value?.nodes ?? []) {
      if (wanted.has(node.node_id) && node.status === 'completed' && !samples.has(node.node_id)) {
        samples.set(node.node_id, node.output ?? {})
      }
    }
  }
  return samples
}
