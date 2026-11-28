import React from 'react'
import { ConfirmationDialog } from './ConfirmationDialog'

export function SignOutDialog({ allDevices = false, ...props }) {
  return (
    <ConfirmationDialog
      {...props}
      title={allDevices ? 'Sign out all devices?' : 'Sign out?'}
      confirmLabel={allDevices ? 'Sign out all devices' : 'Sign out'}
      busyLabel="Signing out..."
    >
      <p>
        {allDevices
          ? 'Sign out of all devices, including this one?'
          : 'Are you sure you want to sign out?'}
      </p>
    </ConfirmationDialog>
  )
}
