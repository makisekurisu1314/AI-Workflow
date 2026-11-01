import React, { useEffect, useState } from 'react'
import { api } from '../api'
import { Icon } from '../components/Icon'
import { PageHeader } from '../components/PageHeader'

const preferenceGroups = [
  {
    label: 'Workspace updates',
    description: 'Invitations, membership, roles, and ownership changes.',
    kinds: [
      'workspace_invited',
      'workspace_invitation_revoked',
      'workspace_invitation_declined',
      'workspace_member_joined',
      'workspace_member_left',
      'workspace_member_removed',
      'workspace_role_changed',
      'workspace_ownership_transferred',
    ],
  },
  {
    label: 'Workflow runs',
    description: 'Workflow execution completed, failed, or cancelled.',
    kinds: ['execution_completed', 'execution_failed', 'execution_cancelled'],
  },
  {
    label: 'Tasks',
    description: 'Task assignments, due dates, reviews, and status changes.',
    kinds: [
      'task_due_soon',
      'task_overdue',
      'task_assigned',
      'task_unassigned',
      'task_review_assigned',
      'task_review_unassigned',
      'task_submitted',
      'task_approved',
      'task_changes_requested',
      'task_cancelled',
      'task_updated',
    ],
  },
]

const defaultPreferences = { in_app: true, email: false, disabled_kinds: [] }

const defaultAppearance = {
  accentColor: '#6956d8',
  darkMode: false,
}

export default function SettingsPage({
  onOpenProfile,
  appearance = defaultAppearance,
  onAppearanceChange = () => {},
}) {
  const [preferences, setPreferences] = useState(defaultPreferences)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let active = true
    api('/api/notifications/preferences')
      .then((value) => {
        if (active) setPreferences({ ...defaultPreferences, ...value })
      })
      .catch((err) => {
        if (active) setError(err.message)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  function toggleKind(kind) {
    setPreferences((current) => ({
      ...current,
      disabled_kinds: current.disabled_kinds.includes(kind)
        ? current.disabled_kinds.filter((item) => item !== kind)
        : [...current.disabled_kinds, kind],
    }))
  }

  async function savePreferences(event) {
    event.preventDefault()
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const saved = await api('/api/notifications/preferences', {
        method: 'PUT',
        body: JSON.stringify(preferences),
      })
      setPreferences({ ...defaultPreferences, ...saved })
      setNotice('Notification preferences saved.')
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="reference-section settings-page">
      <PageHeader
        className="app-page-header"
        eyebrow="PREFERENCES"
        title="Settings"
        description="Control your notifications and workspace experience."
      />
      <form className="settings-options" onSubmit={savePreferences}>
        <article className="reference-card settings-option-card settings-appearance-card">
          <div className="settings-option-heading">
            <span className="help-topic-icon">
              <Icon name="settings" size={19} />
            </span>
            <div>
              <h2>Appearance</h2>
              <p>Personalize how the app looks on this device.</p>
            </div>
          </div>
          <label className="settings-switch-row">
            <span>
              <strong>Dark mode</strong>
              <small>Use a darker color theme across the app.</small>
            </span>
            <input
              type="checkbox"
              checked={appearance.darkMode}
              onChange={(event) =>
                onAppearanceChange((current) => ({
                  ...current,
                  darkMode: event.target.checked,
                }))
              }
            />
          </label>
          <label className="settings-color-row">
            <span>
              <strong>Accent color</strong>
              <small>Choose the color for primary actions.</small>
            </span>
            <input
              aria-label="Accent color"
              type="color"
              value={appearance.accentColor}
              onChange={(event) =>
                onAppearanceChange((current) => ({
                  ...current,
                  accentColor: event.target.value,
                }))
              }
            />
          </label>
          <button
            type="button"
            className="button button-outline settings-reset-appearance"
            onClick={() => onAppearanceChange(defaultAppearance)}
          >
            Reset appearance
          </button>
        </article>

        <article className="reference-card settings-option-card">
          <div className="settings-option-heading">
            <span className="help-topic-icon">
              <Icon name="bell" size={19} />
            </span>
            <div>
              <h2>Notifications</h2>
              <p>Choose where you receive updates.</p>
            </div>
          </div>
          {loading ? (
            <p className="muted">Loading preferences...</p>
          ) : (
            <div className="settings-switch-list">
              <label className="settings-switch-row">
                <span>
                  <strong>In-app notifications</strong>
                  <small>Show updates in the Notifications tab.</small>
                </span>
                <input
                  type="checkbox"
                  checked={preferences.in_app}
                  onChange={(event) =>
                    setPreferences((current) => ({
                      ...current,
                      in_app: event.target.checked,
                    }))
                  }
                />
              </label>
              <label className="settings-switch-row">
                <span>
                  <strong>Email notifications</strong>
                  <small>Send eligible updates to your account email.</small>
                </span>
                <input
                  type="checkbox"
                  checked={preferences.email}
                  onChange={(event) =>
                    setPreferences((current) => ({
                      ...current,
                      email: event.target.checked,
                    }))
                  }
                />
              </label>
            </div>
          )}
        </article>

        <article className="reference-card settings-option-card">
          <div className="settings-option-heading">
            <span className="help-topic-icon">
              <Icon name="grid" size={19} />
            </span>
            <div>
              <h2>Notification categories</h2>
              <p>Turn off categories you do not need.</p>
            </div>
          </div>
          {loading ? (
            <p className="muted">Loading preferences...</p>
          ) : (
            <div className="settings-switch-list">
              {preferenceGroups.map((group) => {
                const enabled = group.kinds.some(
                  (kind) => !preferences.disabled_kinds.includes(kind),
                )
                return (
                  <label className="settings-switch-row" key={group.label}>
                    <span>
                      <strong>{group.label}</strong>
                      <small>{group.description}</small>
                    </span>
                    <input
                      type="checkbox"
                      checked={enabled}
                      onChange={() =>
                        setPreferences((current) => ({
                          ...current,
                          disabled_kinds: enabled
                            ? [
                                ...new Set([
                                  ...current.disabled_kinds,
                                  ...group.kinds,
                                ]),
                              ]
                            : current.disabled_kinds.filter(
                                (kind) => !group.kinds.includes(kind),
                              ),
                        }))
                      }
                    />
                  </label>
                )
              })}
            </div>
          )}
        </article>

        <article className="reference-card settings-option-card settings-security-card">
          <div className="settings-option-heading">
            <span className="help-topic-icon">
              <Icon name="settings" size={19} />
            </span>
            <div>
              <h2>Security</h2>
              <p>Update your password and personal security details.</p>
            </div>
          </div>
          <button
            type="button"
            className="button button-outline"
            onClick={onOpenProfile}
          >
            Open profile settings
          </button>
        </article>

        {error && (
          <p className="settings-feedback is-error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="settings-feedback" role="status">
            {notice}
          </p>
        )}
        <div className="settings-save-row">
          <button
            className="button button-primary"
            type="submit"
            disabled={loading || saving}
          >
            {saving ? 'Saving...' : 'Save preferences'}
          </button>
        </div>
      </form>
    </section>
  )
}
