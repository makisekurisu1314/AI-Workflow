import { clamp, nodeCanvasPosition } from './workflowCanvasGeometry.js'

const reloadKey = 'workflow-viewport-reload'

export function workflowViewportKey(userId, workspaceId, workflowId, version) {
  if (!userId || !workflowId) return ''
  return `workflow-viewport:${JSON.stringify([userId, workspaceId, workflowId, version ?? 'draft'])}`
}

export function readWorkflowViewport(key) {
  try {
    const [navigation] = window.performance.getEntriesByType('navigation')
    if (!key || navigation?.type !== 'reload' || navigation.name !== window.location.href) return null
    const record = JSON.parse(sessionStorage.getItem(reloadKey))
    const value = record?.key === key && record.url === navigation.name ? record.view : null
    if (value && Number.isFinite(value.zoom) && value.zoom >= 0.5 && value.zoom <= 2 &&
      Number.isFinite(value.pan?.x) && Number.isFinite(value.pan?.y)) return value
  } catch {
    // A fresh fit also works without browser storage.
  }
  return null
}

export function clearWorkflowViewport() {
  try {
    sessionStorage.removeItem(reloadKey)
  } catch {
    // Storage can be disabled by the browser.
  }
}

export function writeWorkflowViewport(key, viewport) {
  if (!key || !viewport) return
  try {
    sessionStorage.setItem(reloadKey, JSON.stringify({ key, url: window.location.href, view: viewport }))
  } catch {
    // Keep the viewport for this session when storage is unavailable.
  }
}

export function fitWorkflowViewport(stage, nodes, narrow = false) {
  const bounds = stage?.getBoundingClientRect()
  if (!bounds?.width || !bounds?.height) return null

  const leftPanel = stage.querySelector('.workflow-node-library')?.getBoundingClientRect()
  const rightPanel = stage.querySelector('.workflow-right-dock')?.getBoundingClientRect()
  const left = leftPanel?.width ? clamp(leftPanel.right - bounds.left + 12, 0, bounds.width) : 0
  const right = rightPanel?.width ? clamp(rightPanel.left - bounds.left - 12, 0, bounds.width) : bounds.width
  const width = right > left ? right - left : bounds.width
  const centerX = right > left ? (left + right) / 2 : bounds.width / 2
  const centerY = bounds.height / 2
  if (!nodes.length) return { zoom: 1, pan: { x: centerX, y: centerY } }

  const cards = new Map(Array.from(stage.querySelectorAll('.workflow-canvas-node'), (card) => [card.dataset.nodeId, card]))
  const positions = nodes.map((node) => {
    const card = cards.get(node.id)
    return {
      ...nodeCanvasPosition(node),
      width: card?.offsetWidth || (narrow ? 160 : 190),
      height: card?.offsetHeight || 132,
    }
  })
  const minX = Math.min(...positions.map(({ x }) => x))
  const minY = Math.min(...positions.map(({ y }) => y))
  const maxX = Math.max(...positions.map(({ x, width }) => x + width))
  const maxY = Math.max(...positions.map(({ y, height }) => y + height))
  const graphWidth = Math.max(1, maxX - minX)
  const graphHeight = Math.max(1, maxY - minY)
  const zoom = clamp(Math.min((width - 48) / graphWidth, (bounds.height - 64) / graphHeight), 0.5, 1)
  return {
    zoom,
    pan: {
      x: centerX - (minX + graphWidth / 2) * zoom,
      y: centerY - (minY + graphHeight / 2) * zoom,
    },
  }
}
