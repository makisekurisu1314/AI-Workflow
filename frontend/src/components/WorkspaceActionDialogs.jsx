import React, { useState } from 'react'
import { Icon } from './Icon'
import { DialogShell } from './DialogShell'
import { LogoColorPicker, logoColorPresets } from './LogoColorPicker'

export function WorkspaceRenameDialog({ workspace, busy, onClose, onSave }) {
  const [name, setName] = useState(workspace.name)
  const [description, setDescription] = useState(workspace.description || '')
  const preferences =
    JSON.parse(
      localStorage.getItem(`ai-workflow-workspace-style:${workspace.id}`) ||
        'null',
    ) || {}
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
        <label>
          Description
          <textarea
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
            {busy ? 'Saving…' : 'Save changes'}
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
      <form
        className="modal-form workspace-action-form member-role-form"
        onSubmit={submit}
      >
        <p>
          Choose a role for <strong>{member.name || member.email}</strong>.
        </p>
        <div className="member-role-field">
          <label htmlFor="member-role-select">Workspace role</label>
          <div className="member-role-select-wrap">
            <select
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
          <button className="button button-primary" disabled={busy || !roleId}>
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

export function WorkflowEdgeDeleteDialog({
  edge,
  sourceNode,
  targetNode,
  busy,
  error,
  onClose,
  onConfirm,
}) {
  async function confirm() {
    const deleted = await onConfirm(edge)
    if (deleted) onClose()
  }

  return (
    <DialogShell title="Delete workflow connection?" onClose={onClose}>
      <div className="modal-form workspace-action-form">
        <p>
          Remove the connection from{' '}
          <strong>{sourceNode?.name || sourceNode?.node_type || 'source node'}</strong>
          {' '}to{' '}
          <strong>{targetNode?.name || targetNode?.node_type || 'target node'}</strong>?
          You can save the workflow after making this change.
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
            {busy ? 'Removing…' : 'Remove connection'}
          </button>
        </div>
      </div>
    </DialogShell>
  )
}
