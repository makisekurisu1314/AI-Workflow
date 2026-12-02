import { api } from '../api'

export async function listById(path, signal, cursorKey = 'id') {
  const items = []
  const limit = 100
  const separator = path.includes('?') ? '&' : '?'
  let cursor

  while (true) {
    const query = new URLSearchParams({ limit: String(limit) })
    if (cursor) query.set('after', cursor)
    const page = await api(`${path}${separator}${query}`, { signal })
    items.push(...page)
    if (page.length < limit) return items
    const next = page.at(-1)[cursorKey]
    if (!next || next === cursor) throw new Error('Could not load the next page.')
    cursor = next
  }
}
