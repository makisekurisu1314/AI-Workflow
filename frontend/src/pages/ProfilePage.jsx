import React, { useState } from 'react'
import { PageHeader } from '../components/PageHeader'
import '../styles/profile.css'

export default function ProfilePage({
  user,
  onUpdateProfile,
  onChangePassword,
  onSignOut,
}) {
  const [name, setName] = useState(user?.name || '')
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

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
      await onChangePassword(currentPassword, newPassword)
      setMessage('Password changed. Please sign in again.')
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
      await onSignOut()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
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

      <div className="profile-card-grid">
        <article className="reference-card profile-card">
          <h2>Personal information</h2>
          <form className="profile-form" onSubmit={saveProfile}>
            <label>
              Name
              <input
                required
                maxLength={100}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label>
              Email
              <input value={user?.email || ''} readOnly aria-readonly="true" />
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
          <h2>Change password</h2>
          <form className="profile-form" onSubmit={savePassword}>
            <label>
              Current password
              <input
                type="password"
                autoComplete="current-password"
                required
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
              />
            </label>
            <label>
              New password
              <input
                type="password"
                autoComplete="new-password"
                minLength={8}
                required
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
              />
              <small>Use at least 8 characters.</small>
            </label>
            <label>
              Confirm new password
              <input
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
      </div>
    </section>
  )
}
