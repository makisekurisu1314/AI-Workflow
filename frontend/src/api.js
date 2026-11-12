let accessToken = null
let refreshRequest = null
let authFailureHandler = null

export function setAccessToken(token) {
  accessToken = token
}

export function setAuthFailureHandler(handler) {
  authFailureHandler = handler
}

function createApiError(payload, status) {
  const error = new Error(
    payload?.error?.message || `Request failed (${status})`,
  )
  error.status = status
  error.code = payload?.error?.code
  error.details = payload?.error?.details
  return error
}

export function refreshAccessToken() {
  if (!refreshRequest) {
    const refresh = async () => {
      let response
      try {
        response = await fetch('/api/auth/refresh', {
          method: 'POST',
          credentials: 'include',
        })
      } catch {
        throw new Error(
          'Could not reach the API. Make sure the Rust server is running on port 8080.',
        )
      }

      const payload = await response.json().catch(() => null)
      if (!response.ok || payload?.success === false) {
        if ([401, 403].includes(response.status)) {
          setAccessToken(null)
          authFailureHandler?.()
        }
        throw createApiError(payload, response.status)
      }

      const data = payload?.data
      if (!data?.access_token) {
        setAccessToken(null)
        authFailureHandler?.()
        throw new Error('The refresh response did not include an access token.')
      }

      setAccessToken(data.access_token)
      return data
    }

    // Refresh tokens rotate on every successful request. Serialize refreshes
    // across tabs so only one tab can consume a cookie value at a time.
    const coordinatedRefresh =
      typeof navigator !== 'undefined' && navigator.locks?.request
        ? navigator.locks.request('ai-workflow-auth-refresh', refresh)
        : refresh()

    refreshRequest = coordinatedRefresh.finally(() => {
      refreshRequest = null
    })
  }

  return refreshRequest
}

async function sendRequest(path, options, token) {
  const { responseType, ...fetchOptions } = options
  const headers = new Headers(options.headers || {})
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  if (token) headers.set('Authorization', `Bearer ${token}`)
  else headers.delete('Authorization')

  let response
  try {
    response = await fetch(path, {
      ...fetchOptions,
      headers,
      credentials: 'include',
    })
  } catch {
    throw new Error(
      'Could not reach the API. Make sure the Rust server is running on port 8080.',
    )
  }

  const payload =
    response.ok && responseType === 'blob'
      ? { data: await response.blob() }
      : await response.json().catch(() => null)
  if (!response.ok || payload?.success === false) {
    return { response, payload }
  }
  return { response, payload }
}

export async function api(path, options = {}) {
  const initialToken = accessToken
  let result = await sendRequest(path, options, initialToken)

  const isAuthEndpoint = path.startsWith('/api/auth/')
  let retriedAfterRefresh = false
  if (result.response.status === 401 && initialToken && !isAuthEndpoint) {
    if (accessToken === initialToken) {
      await refreshAccessToken()
    }
    result = await sendRequest(path, options, accessToken)
    retriedAfterRefresh = true
  }

  if (retriedAfterRefresh && result.response.status === 401) {
    setAccessToken(null)
    authFailureHandler?.()
  }

  if (!result.response.ok || result.payload?.success === false) {
    throw createApiError(result.payload, result.response.status)
  }
  return result.payload?.data
}

export async function apiStream(path, { signal } = {}) {
  const send = async (token) => {
    const headers = new Headers({ Accept: 'text/event-stream' })
    if (token) headers.set('Authorization', `Bearer ${token}`)
    return fetch(path, { headers, credentials: 'include', signal })
  }
  let response
  try {
    response = await send(accessToken)
    if (response.status === 401 && accessToken) {
      await refreshAccessToken()
      response = await send(accessToken)
      if (response.status === 401) {
        setAccessToken(null)
        authFailureHandler?.()
      }
    }
  } catch (error) {
    if (error.name === 'AbortError') throw error
    throw new Error('Could not connect to the notification stream.')
  }
  if (!response.ok || !response.body) {
    const payload = await response.json().catch(() => null)
    throw createApiError(payload, response.status)
  }
  return response
}
