import { ProfileAvatar } from '../components/ProfileAvatar'
import { SignOutDialog } from '../components/SignOutDialog'
import { FormFeedback } from '../components/FormFeedback'
import React, { useEffect, useState } from 'react'
import { PageHeader } from '../components/PageHeader'
import { GoogleLoginButton } from '../components/GoogleLoginButton'
import { api } from '../api'
import '../styles/profile.css'

const legacyAvatarKey = 'ai-workflow-profile-avatar'
const avatarImageType = /^data:image\/(?:png|jpeg|webp);base64,/

async function makeAvatar(file) {
  if (file.size > 5_000_000 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    throw new Error('Choose a PNG, JPEG, or WebP image under 5 MB.')
  }
  const image = await createImageBitmap(file)
  try {
    const size = Math.min(256, image.width, image.height)
    const crop = Math.min(image.width, image.height)
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    canvas.getContext('2d').drawImage(
      image,
      (image.width - crop) / 2, (image.height - crop) / 2, crop, crop,
      0, 0, size, size,
    )
    return canvas.toDataURL('image/webp', 0.85)
  } finally {
    image.close()
  }
}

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
  onNotice,
}) {
  const [confirmSignOut, setConfirmSignOut] = useState(false)
  const [name, setName] = useState(user?.name || '')
  const [avatarDraft, setAvatarDraft] = useState(undefined)
  const [legacyAvatar, setLegacyAvatar] = useState(() => {
    try {
      const value = localStorage.getItem(legacyAvatarKey) || ''
      return avatarImageType.test(value) ? value : ''
    } catch {
      return ''
    }
  })
  const avatar = avatarDraft?.value ?? user?.avatar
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

  async function selectAvatar(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) await prepareAvatar(() => file)
  }

  async function prepareAvatar(getImage, legacy = false) {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      setAvatarDraft({ value: await makeAvatar(await getImage()), legacy })
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function saveProfile(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await onUpdateProfile(name.trim(), avatarDraft?.value)
      if (avatarDraft?.legacy) {
        setLegacyAvatar('')
        try {
          if (localStorage.getItem(legacyAvatarKey) === legacyAvatar) localStorage.removeItem(legacyAvatarKey)
        } catch {
          // The avatar is already saved to the account.
        }
      }
      setAvatarDraft(undefined)
      onNotice?.('Profile updated.')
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
            id={`profile-tab-${tab}`}
            aria-controls="profile-panel"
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

      <div
        id="profile-panel"
        role="tabpanel"
        aria-labelledby={`profile-tab-${activeTab}`}
        className={`profile-card-grid profile-card-grid--${activeTab}`}
      >
        {activeTab === 'account' && (
          <>
            <article className="reference-card profile-card">
              <h2>Personal information</h2>
              <form className="profile-form" onSubmit={saveProfile}>
                <div className="profile-avatar-editor">
                  <ProfileAvatar className="profile-avatar-preview" name={user?.name} avatar={avatar} />
                  <div>
                    <strong>Profile photo</strong>
                    <div className="profile-photo-actions">
                      <label className="button button-subtle button-compact profile-photo-upload">
                        <input type="file" accept="image/png,image/jpeg,image/webp" onChange={selectAvatar} disabled={busy} />
                        {avatar ? 'Change photo' : 'Upload photo'}
                      </label>
                      {avatar && (
                        <button type="button" className="button button-subtle button-compact" disabled={busy} onClick={() => setAvatarDraft({ value: '' })}>
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                </div>
                {!user?.avatar && legacyAvatar && avatarDraft === undefined && (
                  <div className="profile-avatar-editor profile-avatar-editor--legacy">
                    <span className="profile-avatar-preview"><img src={legacyAvatar} alt="Photo stored in this browser" /></span>
                    <div>
                      <small>Is this your photo? Review it before saving it to your account.</small>
                      <button type="button" className="button button-subtle button-compact" disabled={busy} onClick={() => prepareAvatar(() => {
                        const [header, encoded] = legacyAvatar.split(',')
                        const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0))
                        return new Blob([bytes], { type: header.slice(5, -7) })
                      }, true)}>
                        Use this photo
                      </button>
                    </div>
                  </div>
                )}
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
