import { reachable } from './workflowRunInputs.js'

function isPublicTestRead(execution, node) {
  const isRead = execution.method === 'GET' && execution.method_field == null &&
    execution.credential_field == null && execution.credential_injection == null &&
    execution.body == null && Object.keys(execution.headers || {}).length === 0
  if (!isRead) return false
  const field = execution.url_field
  if (field != null && Object.hasOwn(node.bindings || {}, field)) return false
  const address = field == null ? execution.url : node.setting?.[field]
  if (typeof address !== 'string') return false
  try {
    const url = new URL(address)
    return url.protocol === 'https:' && Boolean(url.hostname) && !url.port &&
      !url.hostname.startsWith('[') && !/^\d+(?:\.\d+){3}$/.test(url.hostname) &&
      !url.username && !url.password && !url.href.includes('#')
  } catch {
    return false
  }
}

export function initialDraftTestDelivery(workspaceTargets, rememberedTargets, accountEmail) {
  return {
    mode: 'test',
    email: workspaceTargets?.email || rememberedTargets?.email || accountEmail || '',
    discordChannel: workspaceTargets?.discord_channel || rememberedTargets?.discordChannel || '',
    confirmed: false,
  }
}

export function draftDeliveryPlan(canvas, entryId) {
  const reachableIds = entryId ? reachable([entryId], canvas.edges || []) : null
  const deliveries = []
  const unsupported = []
  const aiNodes = []
  for (const node of canvas.nodes || []) {
    if (reachableIds && !reachableIds.has(node.id)) continue
    const definition = canvas.node_definitions?.find((item) =>
      item.node_type === node.node_type && item.version === node.node_type_version)
    const execution = definition?.execution?.kind
    if (execution === 'ai_text' || execution === 'ai_structured') aiNodes.push(node)
    let field
    let kind
    if (execution === 'email') {
      field = 'to'
      kind = 'email'
    } else if (execution === 'http' && definition.builtin && definition.version === 1 && node.node_type === 'microsoft_365_send_email') {
      field = 'to_email'
      kind = 'email'
    } else if (execution === 'http' && definition.builtin && definition.version === 1 && node.node_type === 'discord_send_message') {
      field = 'channel_id'
      kind = 'discord'
    } else if (execution === 'http' && !isPublicTestRead(definition.execution, node)) {
      unsupported.push(node)
    }
    if (field) {
      const configured = node.setting?.[field]
      const target = !node.bindings?.[field] && typeof configured === 'string' ? configured.trim() : null
      deliveries.push({
        id: node.id, name: node.name || definition.name, kind, target,
        usesCredential: execution === 'http',
      })
    }
  }
  return { deliveries, unsupported, aiNodes }
}

export function draftTestAiConnectionIssue(nodes, published) {
  for (const node of nodes) {
    const name = node.name || node.node_type
    const connection = node.setting?.connection
    if (!connection || node.bindings?.connection) {
      return `${name}: select a named AI connection and publish the workflow.`
    }
    if (!published) continue
    const previous = published.nodes?.find((item) =>
      item.id === node.id &&
      item.node_type === node.node_type &&
      item.node_type_version === node.node_type_version)
    if (!previous || previous.setting?.connection !== connection || previous.bindings?.connection) {
      return `${name}: this connection is missing from published version ${published.version}. Save and publish the draft.`
    }
    if (node.bindings?.model || previous.bindings?.model || (node.setting?.model || '') !== (previous.setting?.model || '')) {
      return `${name}: the model differs from published version ${published.version}. Save and publish the draft.`
    }
  }
  return ''
}
