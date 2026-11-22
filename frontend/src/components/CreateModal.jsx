import React, { useEffect, useState } from 'react'
import { Icon } from './Icon'
import { LogoColorPicker, logoColorPresets } from './LogoColorPicker'

function Modal({ title, children, onClose }) {
  useEffect(() => {
    function onKey(event) {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-title"
      >
        <div className="modal-head">
          <h2 id="modal-title">{title}</h2>
          <button
            className="icon-button close-button"
            onClick={onClose}
            aria-label="Close"
          >
            <Icon name="close" size={16} />
          </button>
        </div>
        {children}
      </section>
    </div>
  )
}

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
    <Modal
      title={isWorkspace ? 'Create a workspace' : 'Create a workflow'}
      onClose={onClose}
    >
      <form className="modal-form" onSubmit={submit}>
        <p className="muted">
          {isWorkspace
            ? 'A shared home for your team and automations.'
            : 'Give this workflow a clear name. You can add steps next.'}
        </p>
        <label>
          {isWorkspace ? 'Workspace name' : 'Workflow name'}
          <input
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
        <label>
          Description <span className="optional">Optional</span>
          <textarea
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
          >
            Cancel
          </button>
          <button className="button button-primary" disabled={busy}>
            {busy
              ? 'Creating…'
              : isWorkspace
                ? 'Create workspace'
                : 'Create workflow'}
            <Icon name="chevron" size={16} />
          </button>
        </div>
      </form>
    </Modal>
  )
}
