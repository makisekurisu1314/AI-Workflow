import { FormFeedback } from './FormFeedback'
import React, { useState } from 'react'
import { DialogShell } from './DialogShell'
import '../styles/join-workspace.css'

export function JoinWorkspaceModal({ onClose, onJoin }) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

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
    <DialogShell title="Join a workspace"
      description="Enter the invitation code shared by a workspace member."
      backdropClassName="" dialogClassName="join-workspace-modal"
      closeDisabled={busy} onClose={() => !busy && onClose()}>
        <form className="modal-form join-workspace-form" onSubmit={submit}>
          <label className="form-field" htmlFor="workspace-join-code">Invitation code</label>
          <input className="form-control"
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
          <FormFeedback error={error} />
          <div className="modal-actions">
            <button
              type="button"
              className="button button-subtle button-compact"
              onClick={onClose}
              disabled={busy}
            >
              Cancel
            </button>
            <button
              className="button button-primary button-compact"
              disabled={busy || code.trim().length !== 8}
            >
              {busy ? 'Joining…' : 'Join workspace'}
            </button>
          </div>
        </form>
    </DialogShell>
  )
}
