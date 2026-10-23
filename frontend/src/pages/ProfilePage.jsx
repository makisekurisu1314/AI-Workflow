import React, { useRef, useState } from 'react'
import { Icon } from '../components/Icon'
import { PageHeader } from '../components/PageHeader'
import '../styles/profile.css'

export default function ProfilePage({
  user,
  avatar,
  onAvatarChange,
  onUpdateProfile,
  onChangePassword,
  onSignOut,
}) {
  const fileInputRef = useRef(null)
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

  function chooseAvatar(event) {
    const file = event.target.files?.[0]
    if (!file) return
    if (!file.type.startsWith('image/')) {
      setError('Choose an image file.')
      return
    }
    if (file.size > 2 * 1024 * 1024) {
      setError('Choose an image smaller than 2 MB.')
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      const source = new Image()
      source.onload = () => {
        const canvas = document.createElement('canvas')
        const scale = Math.min(1, 512 / Math.max(source.width, source.height))
        canvas.width = Math.max(1, Math.round(source.width * scale))
        canvas.height = Math.max(1, Math.round(source.height * scale))
        canvas
          .getContext('2d')
          .drawImage(source, 0, 0, canvas.width, canvas.height)
        onAvatarChange(canvas.toDataURL('image/webp', 0.78))
        setMessage('Avatar updated.')
        setError('')
      }
      source.onerror = () => setError('Could not read this image.')
      source.src = reader.result
    }
    reader.readAsDataURL(file)
    event.target.value = ''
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
          <div className="profile-avatar-editor">
            <span className="profile-avatar-preview">
              {avatar ? (
                <img src={avatar} alt="Profile avatar" />
              ) : (
                user?.name?.slice(0, 1)?.toUpperCase() || 'A'
              )}
            </span>
            <div>
              <strong>Profile photo</strong>
              <small>Choose an image up to 2 MB.</small>
              <button
                className="button button-outline"
                type="button"
                onClick={() => fileInputRef.current?.click()}
              >
                <Icon name="user" size={15} /> Change photo
              </button>
              <input
                ref={fileInputRef}
                className="profile-file-input"
                type="file"
                accept="image/*"
                onChange={chooseAvatar}
              />
            </div>
          </div>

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
