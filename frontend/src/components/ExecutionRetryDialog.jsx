import React from 'react'
import { ConfirmationDialog } from './ConfirmationDialog'

export function ExecutionRetryDialog(props) {
  return (
    <ConfirmationDialog
      {...props}
      title="Retry execution?"
      confirmLabel="Retry execution"
      busyLabel="Retrying..."
      confirmClassName="button button-primary"
    >
      <p>
        The retry reuses completed steps and continues with the remaining steps.
        If a previous email or Discord delivery is uncertain, check the destination first.
      </p>
    </ConfirmationDialog>
  )
}
