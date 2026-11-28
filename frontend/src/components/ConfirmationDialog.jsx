import React, { useRef, useState } from 'react'
import { DialogShell } from './DialogShell'
import { FormFeedback } from './FormFeedback'

export function ConfirmationDialog({
  title,
  children,
  onClose,
  onConfirm,
  busy = false,
  error,
  confirmLabel = 'Confirm',
  busyLabel = 'Working...',
  cancelLabel = 'Cancel',
  confirmClassName = 'button button-danger',
  contentClassName = 'modal-form workspace-action-form',
  actionsClassName = 'modal-actions',
  backdropClassName,
  dialogClassName,
}) {
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState('')
  const confirming = useRef(false)
  const disabled = busy || pending
  async function confirm() {
    if (busy || confirming.current) return
    confirming.current = true
    setPending(true)
    setFailure('')
    try {
      await onConfirm()
    } catch (cause) {
      setFailure(cause.message || 'Could not complete this action.')
    } finally {
      confirming.current = false
      setPending(false)
    }
  }
  function close() {
    if (!disabled) onClose()
  }

  return (
    <DialogShell
      title={title}
      onClose={close}
      closeDisabled={disabled}
      backdropClassName={backdropClassName}
      dialogClassName={dialogClassName}
    >
      <div className={contentClassName}>
        {children}
        <FormFeedback error={error || failure} />
        <div className={actionsClassName}>
          <button
            type="button"
            className="button button-subtle button-compact"
            disabled={disabled}
            onClick={close}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`${confirmClassName} button-compact`}
            disabled={disabled}
            onClick={confirm}
          >
            {disabled ? busyLabel : confirmLabel}
          </button>
        </div>
      </div>
    </DialogShell>
  )
}
