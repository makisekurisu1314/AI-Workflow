import React, { useEffect, useState } from 'react'
import { Icon } from './Icon'
import '../styles/join-workspace.css'

export function JoinWorkspaceModal({ onClose, onJoin }) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    function closeOnEscape(event) {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [busy, onClose])

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await onJoin(code.trim().toUpperCase())
      onClose()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <section
        className="modal join-workspace-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="join-workspace-title"
      >
        <div className="modal-head">
          <div>
            <h2 id="join-workspace-title">Join a workspace</h2>
            <p>Enter the invitation code shared by a workspace member.</p>
          </div>
          <button
            className="icon-button close-button"
            type="button"
            onClick={onClose}
            aria-label="Close"
            disabled={busy}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
        <form className="modal-form join-workspace-form" onSubmit={submit}>
          <label htmlFor="workspace-join-code">Invitation code</label>
          <input
            id="workspace-join-code"
            autoFocus
            autoComplete="off"
            autoCapitalize="characters"
            maxLength={8}
            minLength={8}
            pattern="[A-HJ-NP-Z2-9]{8}"
            required
            value={code}
            onChange={(event) => setCode(event.target.value.toUpperCase())}
            placeholder="e.g. 4K7M9Q2A"
            spellCheck={false}
          />
          <small>Codes contain 8 letters and numbers.</small>
          {error && (
            <div className="form-alert" role="alert">
              {error}
            </div>
          )}
          <div className="modal-actions">
            <button
              type="button"
              className="button button-subtle"
              onClick={onClose}
              disabled={busy}
            >
              Cancel
            </button>
            <button
              className="button button-primary"
              disabled={busy || code.trim().length !== 8}
            >
              {busy ? 'Joining…' : 'Join workspace'}
            </button>
          </div>
        </form>
      </section>
    </div>
  )
}
