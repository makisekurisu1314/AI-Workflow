import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react'
import {
  api,
  refreshAccessToken,
  setAccessToken,
  setAuthFailureHandler,
} from '../api'

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null)
  const [checking, setChecking] = useState(true)

  useEffect(() => {
    setAuthFailureHandler(() => {
      setAccessToken(null)
      setSession(null)
      setChecking(false)
    })
    return () => setAuthFailureHandler(null)
  }, [])

  useEffect(() => {
    let active = true
    refreshAccessToken()
      .then(async (data) => {
        const user = await api('/api/users/me')
        if (!active) return
        setSession({ ...data, user })
      })
      .catch(() => {
        if (active) setSession(null)
      })
      .finally(() => {
        if (active) setChecking(false)
      })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    if (!session) return undefined

    const refreshTimer = window.setInterval(
      () => {
        refreshAccessToken().catch(() => {})
      },
      12 * 60 * 1000,
    )

    return () => window.clearInterval(refreshTimer)
  }, [session?.user?.id])

  const value = useMemo(
    () => ({
      session,
      checking,
      async signIn(email, password) {
        const data = await api('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        })
        setAccessToken(data.access_token)
        setSession(data)
      },
      async signInWithGoogle(googleToken) {
        const data = await api('/api/auth/google', {
          method: 'POST',
          body: JSON.stringify({ google_token: googleToken }),
        })
        setAccessToken(data.access_token)
        setSession(data)
      },
      async signUp(name, email, password) {
        return api('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({ name, email, password }),
        })
      },
      async updateProfile(name, avatar) {
        const data = await api('/api/users/me', {
          method: 'PUT',
          body: JSON.stringify({ name, avatar }),
        })
        setSession((current) =>
          current?.user?.id === data.id ? { ...current, user: data } : current,
        )
        return data
      },
      async changePassword(currentPassword, newPassword) {
        return api('/api/users/me/password', {
          method: 'PUT',
          body: JSON.stringify({
            current_password: currentPassword,
            new_password: newPassword,
          }),
        })
      },
      async resendVerification(email) {
        return api('/api/auth/resend-verification', {
          method: 'POST',
          body: JSON.stringify({ email }),
        })
      },
      async signOut() {
        try {
          await api('/api/auth/logout', { method: 'POST' })
        } catch {
          /* Session can expire before logout. */
        }
        setAccessToken(null)
        setSession(null)
      },
      async signOutAll() {
        try {
          await api('/api/auth/logout-all', { method: 'POST' })
        } finally {
          setAccessToken(null)
          setSession(null)
        }
      },
    }),
    [session, checking],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  return useContext(AuthContext)
}
