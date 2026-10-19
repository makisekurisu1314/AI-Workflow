import React, { useState } from 'react'
import { Icon } from './Icon'
import { DialogShell } from './DialogShell'

export function WorkspaceRenameDialog({ workspace, busy, onClose, onSave }) {
  const [name, setName] = useState(workspace.name)
  const [error, setError] = useState('')

  async function submit(event) {
    event.preventDefault()
    setError('')
    try {
      await onSave(workspace, name.trim())
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <DialogShell title="Edit workspace name" onClose={onClose}>
      <form className="modal-form workspace-action-form" onSubmit={submit}>
        <label>
          Workspace name
          <input
            autoFocus
            required
            maxLength={100}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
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
          <button className="button button-primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save name'}
          </button>
        </div>
      </form>
    </DialogShell>
  )
}

export function WorkspaceDeleteDialog({ workspace, busy, onClose, onConfirm }) {
  const [error, setError] = useState('')

  async function confirm() {
    setError('')
    try {
      await onConfirm(workspace)
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <DialogShell title="Delete workspace?" onClose={onClose}>
      <div className="modal-form workspace-action-form">
        <p>
          Delete <strong>{workspace.name}</strong>? This action cannot be
          undone.
        </p>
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
            type="button"
            className="button button-danger"
            onClick={confirm}
            disabled={busy}
          >
            {busy ? 'Deleting…' : 'Delete workspace'}
          </button>
        </div>
      </div>
    </DialogShell>
  )
}

export function MemberRemoveDialog({ member, busy, onClose, onConfirm }) {
  const [error, setError] = useState('')

  async function confirm() {
    setError('')
    try {
      await onConfirm(member)
      onClose()
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <DialogShell title="Remove workspace member?" onClose={onClose}>
      <div className="modal-form workspace-action-form">
        <p>
          Remove <strong>{member.name || member.email}</strong> from this
          workspace? They will lose access to its workflows and resources.
        </p>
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
            type="button"
            className="button button-danger"
            onClick={confirm}
            disabled={busy}
          >
            {busy ? 'Removing…' : 'Remove member'}
          </button>
        </div>
      </div>
    </DialogShell>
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
      <form className="modal-form workspace-action-form member-role-form" onSubmit={submit}>
        <p>Choose a role for <strong>{member.name || member.email}</strong>.</p>
        <div className="member-role-field">
          <label htmlFor="member-role-select">Workspace role</label>
          <div className="member-role-select-wrap">
            <select
              id="member-role-select"
              value={roleId}
              onChange={(event) => setRoleId(event.target.value)}
            >
              {roles.map((role) => (
                <option value={role.id} key={role.id}>{role.name}</option>
              ))}
            </select>
            <Icon name="chevron" size={14} />
          </div>
          <small>Changing the role updates this member’s workspace permissions.</small>
        </div>
        {error && (
          <div className="form-alert" role="alert">
            {error}
          </div>
        )}
        <div className="modal-actions">
          <button type="button" className="button button-subtle" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="button button-primary" disabled={busy || !roleId}>
            {busy ? 'Saving…' : 'Save role'}
          </button>
        </div>
      </form>
    </DialogShell>
  )
}

export function WorkflowNodeDeleteDialog({ node, busy, error, onClose, onConfirm }) {
  async function confirm() {
    const deleted = await onConfirm(node)
    if (deleted) onClose()
  }

  return (
    <DialogShell title="Delete workflow node?" onClose={onClose}>
      <div className="modal-form workspace-action-form">
        <p>
          Delete <strong>{node.name}</strong> from this workflow? This action
          cannot be undone.
        </p>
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
            type="button"
            className="button button-danger"
            onClick={confirm}
            disabled={busy}
          >
            {busy ? 'Deleting…' : 'Delete node'}
          </button>
        </div>
      </div>
    </DialogShell>
  )
}

