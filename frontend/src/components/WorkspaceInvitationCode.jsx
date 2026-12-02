import React, { useEffect, useState } from 'react'
import { api } from '../api'
import '../styles/workspace-settings.css'

export function WorkspaceInvitationCode({ workspaceId }) {
  const [joinCode, setJoinCode] = useState(null)
  const [loading, setLoading] = useState(true)
  const [busyAction, setBusyAction] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    api(`/api/workspaces/${encodeURIComponent(workspaceId)}/join-code`)
      .then((data) => {
        if (active) setJoinCode(data)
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
  }, [workspaceId])

  async function manageCode(action) {
    setBusyAction(action)
    setError('')
    setMessage('')
    try {
      const updated = await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/join-code`,
        {
          method: 'PUT',
          body: JSON.stringify({ action }),
        },
      )
      setJoinCode(updated)
      setMessage(
        action === 'reset'
          ? 'A new invitation code is ready.'
          : action === 'disable'
            ? 'Invitation code disabled.'
            : 'Invitation code enabled with a new code.',
      )
    } catch (err) {
      setError(err.message)
    } finally {
      setBusyAction('')
    }
  }

  async function copyCode() {
    if (!joinCode?.workspace_code) return
    setError('')
    setMessage('')
    try {
      await navigator.clipboard.writeText(joinCode.workspace_code)
      setMessage('Invitation code copied.')
    } catch {
      setError('Could not copy the code. Select it and copy manually.')
    }
  }

  return (
    <article className="reference-card workspace-settings-card">
      <div className="invitation-code-heading">
        <div>
          <h3 className="workspace-settings-heading">Invitation code</h3>
          <p>Share this code so verified users can join the workspace.</p>
        </div>
        {joinCode && !loading && (
          <span className={`invitation-code-status ${joinCode.enabled ? 'is-enabled' : 'is-disabled'}`}>
            <i /> {joinCode.enabled ? 'Enabled' : 'Disabled'}
          </span>
        )}
      </div>

      {loading ? (
        <p className="invitation-code-muted">Loading invitation code…</p>
      ) : joinCode ? (
        <>
          <label
            className="invitation-code-label"
            htmlFor="workspace-invitation-code"
          >
            Current code
          </label>
          <div className="invitation-code-value-row">
            <input
              id="workspace-invitation-code"
              className="invitation-code-value"
              value={joinCode.workspace_code}
              readOnly
              spellCheck={false}
            />
            <button
              className="button button-outline button-compact"
              type="button"
              onClick={copyCode}
            >
              Copy code
            </button>
          </div>
          {!joinCode.enabled && <p className="invitation-code-muted">Joining with this code is paused.</p>}
          <div className="invitation-code-actions">
            <button
              className="button button-outline button-compact"
              type="button"
              onClick={() => manageCode('reset')}
              disabled={Boolean(busyAction)}
            >
              {busyAction === 'reset' ? 'Generating…' : 'Generate new code'}
            </button>
            {joinCode.enabled ? (
              <button
                className="button button-subtle button-compact"
                type="button"
                onClick={() => manageCode('disable')}
                disabled={Boolean(busyAction)}
              >
                {busyAction === 'disable' ? 'Disabling…' : 'Disable code'}
              </button>
            ) : (
              <button
                className="button button-primary button-compact"
                type="button"
                onClick={() => manageCode('enable')}
                disabled={Boolean(busyAction)}
              >
                {busyAction === 'enable' ? 'Enabling…' : 'Enable with new code'}
              </button>
            )}
          </div>
        </>
      ) : null}

      {error && (
        <p className="invitation-code-feedback is-error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="invitation-code-feedback" role="status">
          {message}
        </p>
      )}
    </article>
  )
}
