import { readLogoStyle } from '../utils/logoStyle'
import { FormFeedback } from './FormFeedback'
import { ConfirmationDialog } from './ConfirmationDialog'
import React, { useState } from 'react'
import { Icon } from './Icon'
import { DialogShell } from './DialogShell'
import { LogoColorPicker, logoColorPresets } from './LogoColorPicker'

export function WorkspaceRenameDialog({ workspace, busy, onClose, onSave }) {
  const [name, setName] = useState(workspace.name)
  const [description, setDescription] = useState(workspace.description || '')
  const preferences = readLogoStyle('workspace', workspace.id)
  const [borderColor, setBorderColor] = useState(
    preferences.borderColor || preferences.color || logoColorPresets[0].border,
  )
  const [backgroundColor, setBackgroundColor] = useState(
    preferences.backgroundColor || logoColorPresets[0].background,
  )
  const [error, setError] = useState('')

  async function submit(event) {
    event.preventDefault()
    setError('')
    try {
      await onSave(workspace, {
        name: name.trim(),
        description: description.trim(),
        borderColor,
        backgroundColor,
      })
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <DialogShell title="Edit workspace" onClose={onClose}>
      <form className="modal-form workspace-action-form" onSubmit={submit}>
        <label className="form-field">
          Workspace name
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
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
        <LogoColorPicker
          borderColor={borderColor}
          backgroundColor={backgroundColor}
          onBorderColorChange={setBorderColor}
          onBackgroundColorChange={setBackgroundColor}
          icon={preferences.icon || 'layers'}
        />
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
            disabled={busy}
          >
            {busy ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </form>
    </DialogShell>
  )
}

export function WorkspaceDeleteDialog({ workspace, busy, onClose, onConfirm }) {
  return (
    <ConfirmationDialog
      title="Delete workspace?"
      busy={busy}
      onClose={onClose}
      confirmLabel="Delete workspace"
      busyLabel="Deleting..."
      onConfirm={() => onConfirm(workspace)}
    >
      <p>
        Delete <strong>{workspace.name}</strong>? This action cannot be undone.
      </p>
    </ConfirmationDialog>
  )
}

export function WorkspaceLeaveDialog({ workspace, busy, onClose, onConfirm }) {
  return (
    <ConfirmationDialog
      title="Leave workspace?"
      busy={busy}
      onClose={onClose}
      confirmLabel="Leave workspace"
      busyLabel="Leaving..."
      confirmClassName="button button-danger"
      onConfirm={() => onConfirm(workspace)}
    >
      <p>
        Leave <strong>{workspace.name}</strong>? You’ll lose access to its
        workflows and resources until you’re invited again.
      </p>
    </ConfirmationDialog>
  )
}

export function MemberRemoveDialog({ member, busy, onClose, onConfirm }) {
  return (
    <ConfirmationDialog
      title="Remove workspace member?"
      busy={busy}
      onClose={onClose}
      confirmLabel="Remove member"
      busyLabel="Removing..."
      onConfirm={async () => {
        await onConfirm(member)
        onClose()
      }}
    >
      <p>
        Remove <strong>{member.name || member.email}</strong> from this
        workspace? They will lose access to its workflows and resources.
      </p>
    </ConfirmationDialog>
  )
}

export function MemberRoleDialog({ member, roles, busy, onClose, onSave }) {
  const [roleId, setRoleId] = useState(member.role_id)
  const [error, setError] = useState('')

  async function submit(event) {
    event.preventDefault()
    setError('')
    try {
      await onSave(member, roleId)
      onClose()
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <DialogShell title="Edit member role" onClose={onClose}>
      <form
        className="modal-form workspace-action-form member-role-form"
        onSubmit={submit}
      >
        <p>
          Choose a role for <strong>{member.name || member.email}</strong>.
        </p>
        <div className="member-role-field">
          <label htmlFor="member-role-select">Workspace role</label>
          <div className="member-role-select-wrap select-with-icon">
            <select
              className="form-control"
              id="member-role-select"
              value={roleId}
              onChange={(event) => setRoleId(event.target.value)}
            >
              {roles.map((role) => (
                <option value={role.id} key={role.id}>
                  {role.name}
                </option>
              ))}
            </select>
            <Icon name="chevron" size={14} />
          </div>
          <small>
            Changing the role updates this member’s workspace permissions.
          </small>
        </div>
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
            disabled={busy || !roleId}
          >
            {busy ? 'Saving…' : 'Save role'}
          </button>
        </div>
      </form>
    </DialogShell>
  )
}

export function WorkflowNodeDeleteDialog({
  node,
  busy,
  error,
  onClose,
  onConfirm,
}) {
  return (
    <ConfirmationDialog
      title="Delete workflow node?"
      busy={busy}
      error={error}
      onClose={onClose}
      confirmLabel="Delete node"
      busyLabel="Deleting..."
      onConfirm={async () => {
        if (await onConfirm(node)) onClose()
      }}
    >
      <p>
        Delete <strong>{node.name}</strong> from this workflow? This action
        cannot be undone.
      </p>
    </ConfirmationDialog>
  )
}

export function WorkflowEdgeDeleteDialog({
  edge,
  sourceNode,
  targetNode,
  busy,
  error,
  onClose,
  onConfirm,
}) {
  return (
    <ConfirmationDialog
      title="Delete workflow connection?"
      busy={busy}
      error={error}
      onClose={onClose}
      confirmLabel="Remove connection"
      busyLabel="Removing..."
      onConfirm={async () => {
        if (await onConfirm(edge)) onClose()
      }}
    >
      <p>
        Remove the connection from{' '}
        <strong>
          {sourceNode?.name || sourceNode?.node_type || 'source node'}
        </strong>{' '}
        to{' '}
        <strong>
          {targetNode?.name || targetNode?.node_type || 'target node'}
        </strong>
        ? You can save the workflow after making this change.
      </p>
    </ConfirmationDialog>
  )
}
