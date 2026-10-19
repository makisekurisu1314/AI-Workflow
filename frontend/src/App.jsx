import React from 'react'
import { useAuth } from './auth/AuthContext'
import { Icon } from './components/Icon'
import AppShell from './pages/AppShell'
import AuthScreen from './pages/AuthScreen'
import VerifyEmailScreen from './pages/VerifyEmailScreen'

export default function App() {
  const { session, checking } = useAuth()
  if (window.location.pathname === '/verify-email') return <VerifyEmailScreen />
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
