import { FormFeedback } from './FormFeedback'
import { DialogShell } from './DialogShell'
import React, { useState } from 'react'
import { Icon } from './Icon'
import { LogoColorPicker, logoColorPresets } from './LogoColorPicker'

export function CreateModal({ kind, onClose, onCreate }) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [borderColor, setBorderColor] = useState(logoColorPresets[0].border)
  const [backgroundColor, setBackgroundColor] = useState(
    logoColorPresets[0].background,
  )
  const [logoIcon, setLogoIcon] = useState('spark')
  const isWorkspace = kind === 'workspace'
  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await onCreate(name.trim(), description.trim(), {
        borderColor,
        backgroundColor,
        icon: logoIcon,
      })
      onClose()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <DialogShell
      backdropClassName=""
      dialogClassName=""
      closeDisabled={busy}
      title={isWorkspace ? 'Create a workspace' : 'Create a workflow'}
      onClose={() => !busy && onClose()}
    >
      <form className="modal-form" onSubmit={submit}>
        <p className="muted">
          {isWorkspace
            ? 'A shared home for your team and automations.'
            : 'Give this workflow a clear name. You can add steps next.'}
        </p>
        <label className="form-field">
          {isWorkspace ? 'Workspace name' : 'Workflow name'}
          <input
            className="form-control"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={100}
            placeholder={
              isWorkspace ? 'e.g. Product team' : 'e.g. Weekly report'
            }
          />
        </label>
        <label className="form-field">
          Description <span className="optional">Optional</span>
          <textarea
            className="form-control"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={3}
            maxLength={500}
            placeholder="What is this for?"
          />
        </label>
        <LogoColorPicker
          borderColor={borderColor}
          backgroundColor={backgroundColor}
          onBorderColorChange={setBorderColor}
          onBackgroundColorChange={setBackgroundColor}
          icon={isWorkspace ? 'layers' : logoIcon}
          onIconChange={isWorkspace ? undefined : setLogoIcon}
        />
        <FormFeedback error={error} />
        <div className="modal-actions">
          <button
            type="button"
            className="button button-subtle button-compact"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            className="button button-primary button-compact"
            disabled={busy}
          >
            {busy
              ? 'Creating…'
              : isWorkspace
                ? 'Create workspace'
                : 'Create workflow'}
            <Icon name="chevron" size={16} />
          </button>
        </div>
      </form>
    </DialogShell>
  )
}
