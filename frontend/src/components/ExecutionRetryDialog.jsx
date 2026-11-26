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
        Retry from the beginning? Completed steps will run again and external
        effects may repeat.
      </p>
    </ConfirmationDialog>
  )
}
