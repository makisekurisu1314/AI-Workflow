import { FormFeedback } from './FormFeedback'
import React, { useState } from 'react'
import { DialogShell } from './DialogShell'
import { Icon } from './Icon'
import { LogoColorPicker, logoColorPresets } from './LogoColorPicker'

export function WorkflowLogoDialog({
  workflow,
  initialStyle,
  onClose,
  onSave,
}) {
  const [icon, setIcon] = useState(initialStyle?.icon || 'spark')
  const [name, setName] = useState(workflow?.name || '')
  const [description, setDescription] = useState(workflow?.description || '')
  const [borderColor, setBorderColor] = useState(
    initialStyle?.borderColor || logoColorPresets[0].border,
  )
  const [backgroundColor, setBackgroundColor] = useState(
    initialStyle?.backgroundColor || logoColorPresets[0].background,
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function save() {
    setBusy(true)
    setError('')
    try {
      await onSave({
        name: name.trim(),
        description: description.trim(),
        style: { icon, borderColor, backgroundColor },
      })
    } catch (cause) {
      setError(cause.message || 'Could not save workflow settings.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <DialogShell
      backdropClassName="workflow-dialog-backdrop"
      dialogClassName="workspace-action-dialog workflow-action-dialog"
      title="Workflow settings"
      onClose={() => !busy && onClose()}
    >
      <div className="modal-form workspace-action-form">
        <label className="form-field">
          Workflow name
          <input
            className="form-control"
            autoFocus
            required
            maxLength={100}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="form-field">
          Description
          <textarea
            className="form-control"
            rows={3}
            maxLength={500}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
        <LogoColorPicker
          icon={icon}
          borderColor={borderColor}
          backgroundColor={backgroundColor}
          onIconChange={setIcon}
          onBorderColorChange={setBorderColor}
          onBackgroundColorChange={setBackgroundColor}
        />
        <FormFeedback error={error} />
        <div className="modal-actions">
          <button
            className="button button-subtle button-compact"
            type="button"
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            className="button button-primary button-compact"
            type="button"
            onClick={save}
            disabled={busy || !name.trim()}
          >
            {busy ? 'Saving…' : 'Save settings'}{' '}
            <Icon name="chevron" size={16} />
          </button>
        </div>
      </div>
    </DialogShell>
  )
}
