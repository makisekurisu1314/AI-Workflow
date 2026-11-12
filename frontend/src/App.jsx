import React, { useLayoutEffect } from 'react'
import { useAuth } from './auth/AuthContext'
import { Icon } from './components/Icon'
import AppShell from './pages/AppShell'
import AuthScreen from './pages/AuthScreen'
import VerifyEmailScreen from './pages/VerifyEmailScreen'
import AccountTokenScreen from './pages/AccountTokenScreen'

export default function App() {
  const { session, checking } = useAuth()

  useLayoutEffect(() => {
    try {
      const appearance = JSON.parse(
        localStorage.getItem('ai-workflow-site-appearance') || '{}',
      )
      document.documentElement.classList.toggle(
        'site-dark-mode',
        Boolean(appearance.darkMode),
      )
      if (appearance.accentColor) {
        document.documentElement.style.setProperty(
          '--site-accent',
          appearance.accentColor,
        )
      }
    } catch {
      document.documentElement.classList.remove('site-dark-mode')
    }
  }, [])

  if (window.location.pathname === '/verify-email') return <VerifyEmailScreen />
  if (window.location.pathname === '/reset-password')
    return <AccountTokenScreen kind="reset-password" />
  if (window.location.pathname === '/confirm-email-change')
    return <AccountTokenScreen kind="confirm-email-change" />
  if (checking)
    return (
      <main className="boot-screen">
        <span className="brand-mark">
          <Icon name="spark" />
        </span>
        <span className="spinner" />
      </main>
    )
  return session ? <AppShell session={session} /> : <AuthScreen />
}
