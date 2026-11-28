import { SignOutDialog } from '../components/SignOutDialog'
import { FormFeedback } from '../components/FormFeedback'
import React, { useEffect, useState } from 'react'
import { PageHeader } from '../components/PageHeader'
import { GoogleLoginButton } from '../components/GoogleLoginButton'
import { api } from '../api'
import '../styles/profile.css'

function formatSessionDateTime(value) {
  if (!value) return '-'
  const date = new Date(value * 1000)
  if (Number.isNaN(date.getTime())) return '-'
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}

export default function ProfilePage({
  user,
  onUpdateProfile,
  onChangePassword,
  onSignOut,
  onSignOutAll,
}) {
  const [confirmSignOut, setConfirmSignOut] = useState(false)
  const [name, setName] = useState(user?.name || '')
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [sessions, setSessions] = useState([])
  const [sessionError, setSessionError] = useState('')
  const [email, setEmail] = useState('')
  const [emailPassword, setEmailPassword] = useState('')
  const [emailGoogleToken, setEmailGoogleToken] = useState('')
  const [linkPassword, setLinkPassword] = useState('')
  const [linkGoogleToken, setLinkGoogleToken] = useState('')
  const [passwordGoogleToken, setPasswordGoogleToken] = useState('')
  const [googleIntent, setGoogleIntent] = useState('email')
  const [activeTab, setActiveTab] = useState('account')

  async function loadSessions() {
    setSessionError('')
    try {
      const result = await api('/api/users/me/sessions?limit=100')
      setSessions(result?.sessions || [])
    } catch (cause) {
      setSessionError(cause.message)
    }
  }

  useEffect(() => {
    void loadSessions()
  }, [])

  async function saveProfile(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await onUpdateProfile(name.trim())
      setMessage('Profile updated.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function savePassword(event) {
    event.preventDefault()
    setError('')
    setMessage('')
    if (newPassword !== confirmPassword) {
      setError('The new passwords do not match.')
      return
    }
    setBusy(true)
    try {
      if (passwordGoogleToken) {
        await api('/api/users/me/password', {
          method: 'PUT',
          body: JSON.stringify({
            google_token: passwordGoogleToken,
            new_password: newPassword,
          }),
        })
      } else {
        await onChangePassword(currentPassword, newPassword)
      }
      setMessage('Password changed. Please sign in again.')
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setPasswordGoogleToken('')
      await onSignOut()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function requestEmailChange(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const body = { email: email.trim() }
      if (emailGoogleToken) body.google_token = emailGoogleToken
      else body.current_password = emailPassword
      const result = await api('/api/users/me/email', {
        method: 'PUT',
        body: JSON.stringify(body),
      })
      setMessage(
        result?.message ||
          'Check the new email address for a confirmation link.',
      )
      setEmailPassword('')
      setEmailGoogleToken('')
    } catch (cause) {
      setError(cause.message)
    } finally {
      setBusy(false)
    }
  }

  async function linkGoogle() {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await api('/api/users/me/google', {
        method: 'POST',
        body: JSON.stringify({
          current_password: linkPassword,
          google_token: linkGoogleToken,
        }),
      })
      await onSignOut()
    } catch (cause) {
      setError(cause.message)
    } finally {
      setBusy(false)
    }
  }

  async function revokeSession(session) {
    setSessionError('')
    try {
      await api(
        `/api/users/me/sessions/${encodeURIComponent(session.session_id)}`,
        { method: 'DELETE' },
      )
      if (session.is_current) await onSignOut()
      else await loadSessions()
    } catch (cause) {
      setSessionError(cause.message)
    }
  }

  return (
    <section className="reference-section profile-page">
      <PageHeader
        className="app-page-header"
        eyebrow="YOUR ACCOUNT"
        title="Profile"
        description="Manage your personal account information and security."
      />

      {(error || message) && (
        <p
          className={
            error ? 'profile-feedback profile-error' : 'profile-feedback'
          }
          role={error ? 'alert' : 'status'}
        >
          {error || message}
        </p>
      )}

      <div
        className="profile-tabs"
        role="tablist"
        aria-label="Profile sections"
      >
        {[
          ['account', 'Account'],
          ['security', 'Security'],
          ['sessions', 'Sessions'],
        ].map(([tab, label]) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={activeTab === tab}
            className={activeTab === tab ? 'selected' : ''}
            onClick={() => setActiveTab(tab)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="profile-card-grid">
        {activeTab === 'account' && (
          <>
            <article className="reference-card profile-card">
              <h2>Personal information</h2>
              <form className="profile-form" onSubmit={saveProfile}>
                <label className="form-field">
                  Name
                  <input
                    className="form-control"
                    required
                    maxLength={100}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                  />
                </label>
                <label className="form-field">
                  Email
                  <input
                    className="form-control"
                    value={user?.email || ''}
                    readOnly
                    aria-readonly="true"
                  />
                  <small>Email address cannot be edited here.</small>
                </label>
                <button
                  className="button button-primary"
                  type="submit"
                  disabled={busy || !name.trim()}
                >
                  Save profile
                </button>
              </form>
            </article>

            <article className="reference-card profile-card">
              <h2>Change email</h2>
              <form className="profile-form" onSubmit={requestEmailChange}>
                <label className="form-field">
                  New email
                  <input
                    className="form-control"
                    type="email"
                    required
                    maxLength={254}
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                  />
                </label>
                <label className="form-field">
                  Current password
                  <input
                    className="form-control"
                    type="password"
                    autoComplete="current-password"
                    value={emailPassword}
                    onChange={(event) => setEmailPassword(event.target.value)}
                  />
                </label>
                {emailGoogleToken && (
                  <small>Google verification received.</small>
                )}
                <button
                  className="text-button"
                  type="button"
                  onClick={() => setGoogleIntent('email')}
                >
                  Use Google verification instead
                </button>
                <button
                  className="button button-outline"
                  type="submit"
                  disabled={
                    busy ||
                    !email.trim() ||
                    (!emailPassword && !emailGoogleToken)
                  }
                >
                  Send confirmation link
                </button>
              </form>
            </article>
          </>
        )}

        {activeTab === 'security' && (
          <>
            <article className="reference-card profile-card">
              <h2>Change password</h2>
              <form className="profile-form" onSubmit={savePassword}>
                <label className="form-field">
                  Current password
                  <input
                    className="form-control"
                    type="password"
                    autoComplete="current-password"
                    required={!passwordGoogleToken}
                    value={currentPassword}
                    onChange={(event) => setCurrentPassword(event.target.value)}
                  />
                </label>
                <button
                  className="text-button"
                  type="button"
                  onClick={() => setGoogleIntent('password')}
                >
                  Use linked Google account instead
                </button>
                {passwordGoogleToken && (
                  <small>Google verification received.</small>
                )}
                <label className="form-field">
                  New password
                  <input
                    className="form-control"
                    type="password"
                    autoComplete="new-password"
                    minLength={8}
                    required
                    value={newPassword}
                    onChange={(event) => setNewPassword(event.target.value)}
                  />
                  <small>Use at least 8 characters.</small>
                </label>
                <label className="form-field">
                  Confirm new password
                  <input
                    className="form-control"
                    type="password"
                    autoComplete="new-password"
                    minLength={8}
                    required
                    value={confirmPassword}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                  />
                </label>
                <button
                  className="button button-primary"
                  type="submit"
                  disabled={busy}
                >
                  Update password
                </button>
              </form>
            </article>

            <article className="reference-card profile-card">
              <h2>Link Google account</h2>
              <p className="muted">
                Link a Google account with the same email. Linking signs you out
                so you can sign in again.
              </p>
              <label className="profile-form form-field">
                Current password
                <input
                  className="form-control"
                  type="password"
                  autoComplete="current-password"
                  value={linkPassword}
                  onChange={(event) => setLinkPassword(event.target.value)}
                />
              </label>
              <button
                className="text-button"
                type="button"
                onClick={() => setGoogleIntent('link')}
              >
                Use Google verification
              </button>
              <button
                className="button button-outline"
                type="button"
                disabled={busy || !linkPassword || !linkGoogleToken}
                onClick={linkGoogle}
              >
                Link Google account
              </button>
            </article>

            <article className="reference-card profile-card">
              <h2>Google verification</h2>
              <p className="muted">
                Choose what this Google sign-in should authorize.
              </p>
              <div className="profile-google-intent">
                <button
                  className={`button ${googleIntent === 'email' ? 'button-primary' : 'button-outline'}`}
                  type="button"
                  onClick={() => setGoogleIntent('email')}
                >
                  Verify email change
                </button>
                <button
                  className={`button ${googleIntent === 'password' ? 'button-primary' : 'button-outline'}`}
                  type="button"
                  onClick={() => setGoogleIntent('password')}
                >
                  Set password
                </button>
                <button
                  className={`button ${googleIntent === 'link' ? 'button-primary' : 'button-outline'}`}
                  type="button"
                  onClick={() => setGoogleIntent('link')}
                >
                  Link account
                </button>
              </div>
              <GoogleLoginButton
                onCredential={(token) =>
                  googleIntent === 'email'
                    ? setEmailGoogleToken(token)
                    : googleIntent === 'password'
                      ? setPasswordGoogleToken(token)
                      : setLinkGoogleToken(token)
                }
                disabled={busy}
              />
              {(emailGoogleToken || linkGoogleToken || passwordGoogleToken) && (
                <small>
                  Verification received. Tokens stay in memory only.
                </small>
              )}
            </article>
          </>
        )}

        {activeTab === 'sessions' && (
          <article className="reference-card profile-card profile-sessions-card">
            <div className="profile-sessions-heading">
              <h2>Active sessions</h2>
              <button
                className="text-button"
                type="button"
                onClick={loadSessions}
              >
                Refresh
              </button>
            </div>
            <FormFeedback error={sessionError} />
            {!sessions.length && !sessionError && (
              <p className="muted">No session records found.</p>
            )}
            {sessions.map((session) => (
              <div className="profile-session-row" key={session.session_id}>
                <div className="profile-session-content">
                  <strong className="profile-session-device">
                    {session.is_current
                      ? session.user_agent || 'This device'
                      : session.user_agent || 'Unknown browser'}
                  </strong>
                  {session.is_current && (
                    <span className="profile-session-current">
                      Current session
                    </span>
                  )}
                  <div className="profile-session-details">
                    <div>
                      <span>Last active</span>
                      <time>{formatSessionDateTime(session.last_used_at)}</time>
                    </div>
                    <div>
                      <span>Expires</span>
                      <time>{formatSessionDateTime(session.expires_at)}</time>
                    </div>
                  </div>
                </div>
                {!session.is_current && (
                  <button
                    className="text-button"
                    type="button"
                    onClick={() => revokeSession(session)}
                  >
                    Revoke
                  </button>
                )}
              </div>
            ))}
            <button
              className="button button-danger"
              type="button"
              onClick={() => setConfirmSignOut(true)}
            >
              Sign out all devices
            </button>
          </article>
        )}
      </div>
      {confirmSignOut && (
        <SignOutDialog
          allDevices
          onClose={() => setConfirmSignOut(false)}
          onConfirm={onSignOutAll}
        />
      )}
    </section>
  )
}
