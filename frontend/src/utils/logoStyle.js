function storageKey(kind, id) {
  return `ai-workflow-${kind}-style:${id}`
}

export function readLogoStyle(kind, id) {
  if (!id) return {}
  try {
    const value = JSON.parse(localStorage.getItem(storageKey(kind, id)) || '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

export function writeLogoStyle(kind, id, style) {
  localStorage.setItem(storageKey(kind, id), JSON.stringify(style))
}
