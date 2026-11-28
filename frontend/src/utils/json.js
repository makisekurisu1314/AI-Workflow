export function parseJsonObject(value = '') {
  const parsed = JSON.parse(value.trim() || '{}')
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Input must be a JSON object.')
  }
  return parsed
}
