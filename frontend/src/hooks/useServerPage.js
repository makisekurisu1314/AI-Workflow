import { useEffect, useState } from 'react'
import { api } from '../api'

const emptyItems = []

export function useServerPage(path, page, pageSize, revision) {
  const [response, setResponse] = useState(null)
  const [requestError, setRequestError] = useState(null)
  const key = `${path}${path.includes('?') ? '&' : '?'}page=${page}&limit=${pageSize}`

  useEffect(() => {
    const controller = new AbortController()
    setRequestError(null)
    api(key, { signal: controller.signal })
      .then(({ items, total }) => {
        if (!controller.signal.aborted) setResponse({ path, key, revision, items, total })
      })
      .catch((error) => {
        if (!controller.signal.aborted) setRequestError({ key, revision, message: error.message })
      })
    return () => controller.abort()
  }, [key, path, revision])

  const hasPage = response?.key === key
  const error = requestError?.key === key && requestError.revision === revision ? requestError.message : ''
  return {
    items: hasPage ? response.items : emptyItems,
    total: response?.path === path ? response.total : 0,
    loading: !error && (!hasPage || response.revision !== revision),
    error,
  }
}
