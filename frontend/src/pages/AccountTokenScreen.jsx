import React, { useState } from 'react'
import { api } from '../api'

export default function AccountTokenScreen({ kind }) {
  const token =
    new URLSearchParams(window.location.hash.slice(1)).get('token') || ''
  const isReset = kind === 'reset-password'
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  async function submit(event) {
    event.preventDefault()
    setError('')
    setNotice('')
    if (!token) {
      setError(
        'This link is missing its token. Request a new email and open its latest link.',
      )
      return
    }
    if (isReset && password !== confirmation) {
      setError('The passwords do not match.')
      return
    }
    setBusy(true)
    try {
      if (isReset) {
        await api('/api/auth/reset-password', {
          method: 'POST',
          body: JSON.stringify({ token, password }),
        })
        setNotice('Password reset. Sign in with your new password.')
      } else {
        await api('/api/auth/confirm-email-change', {
          method: 'POST',
          body: JSON.stringify({ token }),
        })
        setNotice(
          'Email address confirmed. Sign in again with your updated email.',
        )
      }
      window.history.replaceState({}, '', window.location.pathname)
    } catch (cause) {
      setError(cause.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-panel">
        <div className="auth-form-wrap">
          <span className="eyebrow">ACCOUNT SECURITY</span>
          <h2>{isReset ? 'Choose a new password' : 'Confirm email change'}</h2>
          <p className="muted auth-intro">
            {isReset
              ? 'Set a new password for your account.'
              : 'Confirm the new email address requested from your profile.'}
          </p>
          <form className="auth-form" onSubmit={submit}>
            {isReset && (
              <>
                <label>
                  New password
                  <input
                    type="password"
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                </label>
                <label>
                  Confirm new password
                  <input
                    type="password"
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={confirmation}
                    onChange={(event) => setConfirmation(event.target.value)}
                  />
                </label>
              </>
            )}
            {error && (
              <div className="form-alert" role="alert">
                {error}
              </div>
            )}
            {notice && (
              <div className="form-notice" role="status">
                {notice}
              </div>
            )}
            <button
              className="button button-primary auth-submit"
              disabled={busy || !token}
            >
              {busy
                ? 'Please wait…'
                : isReset
                  ? 'Reset password'
                  : 'Confirm email'}
            </button>
            <a className="auth-resend" href="/">
              Return to sign in
            </a>
          </form>
        </div>
      </section>
    </main>
  )
}
