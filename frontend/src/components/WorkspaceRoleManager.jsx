import { ToggleSwitch } from './ToggleSwitch'
import { DialogShell } from './DialogShell'
import { ConfirmationDialog } from './ConfirmationDialog'
import { FormFeedback } from './FormFeedback'
import React, { useState } from 'react'
import { Icon } from './Icon'
import '../styles/workspace-roles.css'

const roleSections = [
  {
    title: 'Workspace',
    description: 'Control workspace details and join code settings.',
    permissions: [
      ['workspace.update', 'Update workspace details'],
      ['workspace.manage_join_code', 'Manage workspace join code'],
    ],
  },
  {
    title: 'Workflows',
    description: 'Control access to workflow pages and actions.',
    permissions: [
      ['workflows.read', 'Read workflows'],
      ['workflows.create', 'Create workflows'],
      ['workflows.update', 'Update workflows'],
      ['workflows.delete', 'Delete workflows'],
      ['workflows.publish', 'Publish workflows'],
      ['workflows.execute', 'Execute workflows'],
    ],
  },
  {
    title: 'Tasks',
    description:
      'Task roles also need Read workflows to access the linked workflow.',
    permissions: [
      ['tasks.manage', 'Manage and assign tasks'],
      ['tasks.work', 'Work on assigned tasks'],
      ['tasks.review', 'Review assigned tasks'],
    ],
  },
  {
    title: 'Credentials',
    description: 'Control credential management and workflow usage.',
    permissions: [
      ['credentials.manage', 'Manage workspace credentials'],
      ['credentials.use', 'Use credentials in workflows'],
    ],
  },
  {
    title: 'Members',
    description: 'Control access to workspace members and roles.',
    permissions: [
      ['members.read', 'Read members'],
      ['members.invite', 'Invite members'],
      ['members.assign_role', 'Assign roles'],
      ['members.remove', 'Remove members'],
    ],
  },
  {
    title: 'Node types',
    description: 'Manage the node types available to workflows.',
    permissions: [['node_types.manage', 'Manage node types']],
  },
  {
    title: 'Roles',
    description: 'Create and manage workspace roles and permissions.',
    permissions: [['roles.manage', 'Manage roles']],
  },
]

const editablePermissions = new Set(
  roleSections.flatMap((section) =>
    section.permissions.map(([permission]) => permission),
  ),
)
const taskPermissions = ['tasks.manage', 'tasks.work', 'tasks.review']

function withTaskReadPermission(permissions) {
  const selected = new Set(permissions)
  if (taskPermissions.some((permission) => selected.has(permission))) {
    selected.add('workflows.read')
  }
  return [...selected]
}

export default function WorkspaceRoleManager({
  roles = [],
  permissions = [],
  canManage = false,
  loading = false,
  onSave,
  onDelete,
  onAssignRole,
}) {
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingRole, setEditingRole] = useState(null)
  const [roleName, setRoleName] = useState('')
  const [selectedPermissions, setSelectedPermissions] = useState([])
  const [saving, setSaving] = useState(false)
  const [dialogError, setDialogError] = useState('')
  const [roleToDelete, setRoleToDelete] = useState(null)
  const [deleteUsage, setDeleteUsage] = useState(null)
  const [replacementRolesByMember, setReplacementRolesByMember] = useState({})
  const [reassigning, setReassigning] = useState(false)
  const [reassignmentErrors, setReassignmentErrors] = useState({})

  const visibleRoles = roles
  const replacementRoles = roles.filter((role) => deleteUsage?.replacement_role_ids?.includes(role.id))
  const chosenReassignments = (deleteUsage?.members || []).filter((member) =>
    member.can_reassign && replacementRoles.some((role) => role.id === replacementRolesByMember[member.user_id]))
  const availableSections = roleSections
    .map((section) => ({
      ...section,
      permissions: permissions.length
        ? section.permissions.filter(([permission]) =>
            permissions.includes(permission),
          )
        : section.permissions,
    }))
    .filter((section) => section.permissions.length)

  function openEditor(role = null) {
    setEditorOpen(true)
    setEditingRole(role)
    setRoleName(role?.name || '')
    setSelectedPermissions(withTaskReadPermission(role?.permissions || []))
    setDialogError('')
  }

  function togglePermission(permission, checked) {
    setSelectedPermissions((current) => {
      const next = new Set(current)
      if (checked) {
        next.add(permission)
        if (taskPermissions.includes(permission)) next.add('workflows.read')
      } else {
        next.delete(permission)
        if (permission === 'workflows.read')
          taskPermissions.forEach((taskPermission) =>
            next.delete(taskPermission),
          )
      }
      return [...next]
    })
  }

  function setSection(section, checked) {
    const codes = section.permissions.map(([permission]) => permission)
    setSelectedPermissions((current) => {
      const next = new Set(current)
      codes.forEach((permission) => {
        if (checked) next.add(permission)
        else next.delete(permission)
      })
      if (section.title === 'Tasks' && checked) next.add('workflows.read')
      if (section.title === 'Workflows' && !checked)
        taskPermissions.forEach((taskPermission) => next.delete(taskPermission))
      return [...next]
    })
  }

  async function submitRole(event) {
    event.preventDefault()
    setSaving(true)
    setDialogError('')
    try {
      const preservedPermissions = (editingRole?.permissions || []).filter(
        (permission) => !editablePermissions.has(permission),
      )
      await onSave({
        role: editingRole,
        name: roleName.trim(),
        permissions: withTaskReadPermission([
          ...new Set([...preservedPermissions, ...selectedPermissions]),
        ]),
      })
      setEditorOpen(false)
    } catch (error) {
      setDialogError(error.message)
    } finally {
      setSaving(false)
    }
  }

  async function confirmDelete() {
    try {
      await onDelete(roleToDelete)
      setRoleToDelete(null)
      setEditorOpen(false)
    } catch (error) {
      if (error.code !== 'ROLE_IN_USE' || !error.details) throw error
      setReplacementRolesByMember({})
      setReassignmentErrors({})
      setDeleteUsage(error.details)
    }
  }

  async function applyReassignments() {
    if (reassigning || !chosenReassignments.length) return
    setReassigning(true)
    const errors = {}
    const updatedMembers = new Set()
    try {
      for (const { user_id: memberId } of chosenReassignments) {
        try {
          await onAssignRole(memberId, replacementRolesByMember[memberId], roleToDelete.id)
          updatedMembers.add(memberId)
        } catch (error) {
          errors[memberId] = error.message || 'Could not change this member’s role.'
        }
      }
      setReassignmentErrors(errors)
      const memberCount = deleteUsage.member_count - updatedMembers.size
      setDeleteUsage(memberCount > 0 ? {
        ...deleteUsage,
        member_count: memberCount,
        members: deleteUsage.members.filter((member) => !updatedMembers.has(member.user_id)),
      } : null)
    } finally {
      setReassigning(false)
    }
  }

  return (
    <div className="workspace-role-manager">
      <div className="workspace-role-list">
        <div className="role-list-heading">
          <h2>Roles &amp; Permissions</h2>
          {canManage && (
            <button
              className="button button-outline button-small"
              type="button"
              onClick={() => openEditor()}
            >
              <Icon name="plus" /> Add Role
            </button>
          )}
        </div>
        {loading && <p className="muted">Loading roles…</p>}
        {!loading &&
          visibleRoles.map((role) => {
            const editable = canManage && !role.builtin
            return (
              <article
                className={`role-card${editable ? ' role-card-editable' : ''}`}
                key={role.id}
                role={editable ? 'button' : undefined}
                tabIndex={editable ? 0 : undefined}
                aria-label={editable ? `Edit ${role.name} role` : undefined}
                onClick={editable ? () => openEditor(role) : undefined}
                onKeyDown={editable ? (event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    openEditor(role)
                  }
                } : undefined}
              >
                <span
                  className={`role-avatar ${role.id === 'owner' ? 'role-avatar-owner' : ''}`}
                >
                  <Icon
                    name={role.id === 'owner' ? 'layers' : 'user'}
                    size={15}
                  />
                </span>
                <div className="role-card-copy">
                  <strong>{role.name}</strong>
                  <small>
                    {role.id === 'owner'
                      ? 'Full access to all workspace permissions'
                      : role.id === 'admin'
                        ? 'Existing built-in role with full backend permissions'
                        : role.id === 'member'
                          ? 'Can work on assigned tasks and review submissions; cannot assign tasks by default'
                          : role.id === 'viewer'
                            ? 'Read-only access; no task permissions by default'
                            : role.builtin
                              ? 'Default workspace role'
                              : `${role.permissions.length} permissions`}
                  </small>
                </div>
                {role.id === 'owner' ? (
                  <span className="role-badge owner-badge">All</span>
                ) : role.id === 'admin' ? (
                  <span className="role-badge owner-badge">Full</span>
                ) : role.builtin ? (
                  <span className="role-badge">Default</span>
                ) : (
                  editable && <span className="role-badge">Edit</span>
                )}
              </article>
            )
          })}
        {!loading && canManage && (
          <div className="role-permission-note">
            Custom roles use the permissions supported by this workspace API.
          </div>
        )}
      </div>

      {roleToDelete && deleteUsage && (
        <DialogShell
          title={replacementRoles.length ? `Reassign members before deleting “${roleToDelete.name}”` : `Can’t delete “${roleToDelete.name}”`}
          closeDisabled={reassigning}
          onClose={() => setRoleToDelete(null)}
        >
          <div className="modal-form workspace-action-form">
            <div className="role-delete-usage">
              {deleteUsage.member_count > 0 && (
                <section className="role-delete-group">
                  <h3>Reassign {deleteUsage.member_count} {deleteUsage.member_count === 1 ? 'member' : 'members'}</h3>
                  <p>{replacementRoles.length
                    ? 'Choose a replacement role for each member you can reassign.'
                    : 'A workspace owner or someone with role assignment access must handle these members.'}</p>
                  {!!deleteUsage.members.length && <ul className="role-delete-list">{deleteUsage.members.map((member) => (
                    <li key={member.user_id || member.email}>
                      <strong>{member.name || member.email}</strong>
                      {member.name && member.email && <small>{member.email}</small>}
                      {member.can_reassign && replacementRoles.length > 0 ? (
                        <select
                          className="form-control form-control-compact"
                          aria-label={`New role for ${member.name || member.email}`}
                          value={replacementRolesByMember[member.user_id] || ''}
                          disabled={reassigning}
                          onChange={(event) => {
                            const roleId = event.target.value
                            setReplacementRolesByMember((current) => ({ ...current, [member.user_id]: roleId }))
                          }}
                        >
                          <option value="">Choose a role</option>
                          {replacementRoles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
                        </select>
                      ) : replacementRoles.length > 0 && <small>Ask a workspace owner to reassign this member.</small>}
                      <FormFeedback error={reassignmentErrors[member.user_id]} />
                    </li>
                  ))}</ul>}
                  {deleteUsage.member_count > deleteUsage.members.length && <p>Ask a workspace owner to check the remaining members.</p>}
                </section>
              )}
              {deleteUsage.pending_invitation_count > 0 && (
                <section className="role-delete-group">
                  <h3>Resolve {deleteUsage.pending_invitation_count} pending {deleteUsage.pending_invitation_count === 1 ? 'invitation' : 'invitations'}</h3>
                  <p>Revoke these invitations, or reassign the members after they accept.</p>
                  {!!deleteUsage.pending_invitation_emails.length && <ul className="role-delete-list">{deleteUsage.pending_invitation_emails.map((email) => (
                    <li key={email}>{email}</li>
                  ))}</ul>}
                  {deleteUsage.pending_invitation_count > deleteUsage.pending_invitation_emails.length && <p>Ask a workspace owner to check the remaining invitations.</p>}
                </section>
              )}
            </div>
            <div className="modal-actions">
              <button className="button button-outline button-compact" type="button" disabled={reassigning} onClick={() => setRoleToDelete(null)}>
                Close
              </button>
              {replacementRoles.length > 0 && deleteUsage.members.some((member) => member.can_reassign) && (
                <button className="button button-primary button-compact" type="button"
                  disabled={reassigning || !chosenReassignments.length} onClick={applyReassignments}>
                  {reassigning ? 'Saving…' : 'Save role changes'}
                </button>
              )}
            </div>
          </div>
        </DialogShell>
      )}

      {roleToDelete && !deleteUsage && (
        <ConfirmationDialog
          title={`Delete ${roleToDelete.name}?`}
          confirmLabel="Delete role"
          busyLabel="Deleting…"
          onClose={() => setRoleToDelete(null)}
          onConfirm={confirmDelete}
        >
          <p>Remove this custom role from the workspace?</p>
        </ConfirmationDialog>
      )}

      {editorOpen && !roleToDelete && (
        <DialogShell
          title={editingRole?.id ? 'Edit role' : 'Create role'}
          backdropClassName="workspace-role-backdrop"
          description="Choose which workspace actions this role can access."
          dialogClassName="workspace-role-dialog"
          closeDisabled={saving}
          onClose={() => !saving && setEditorOpen(false)}
        >
          <form className="workspace-role-form" onSubmit={submitRole}>
            <label className="role-name-field form-field">
              Role name
              <input
                className="form-control"
                autoFocus
                maxLength={100}
                required
                value={roleName}
                onChange={(event) => setRoleName(event.target.value)}
                placeholder="e.g. Workflow editor"
              />
            </label>
            <div className="role-permission-groups">
              {availableSections.map((section) => {
                const sectionEnabled = section.permissions.every(
                  ([permission]) => selectedPermissions.includes(permission),
                )
                return (
                  <section
                    className="role-permission-section"
                    key={section.title}
                  >
                    <header>
                      <div>
                        <h3>{section.title}</h3>
                        <p>{section.description}</p>
                      </div>
                      <ToggleSwitch
                        variant="permission"
                        label="All"
                        checked={sectionEnabled}
                        onChange={(checked) => setSection(section, checked)}
                      />
                    </header>
                    <div className="role-permission-options">
                      {section.permissions.map(([permission, label]) => (
                        <ToggleSwitch
                          variant="permission"
                          key={permission}
                          label={label}
                          checked={selectedPermissions.includes(permission)}
                          onChange={(checked) =>
                            togglePermission(permission, checked)
                          }
                        />
                      ))}
                    </div>
                  </section>
                )
              })}
            </div>
            {dialogError && (
              <p className="form-error" role="alert">
                {dialogError}
              </p>
            )}
            <div className="workspace-role-actions">
              {canManage && editingRole && !editingRole.builtin && onDelete && (
                <button className="button button-subtle button-compact role-delete-action" type="button"
                  disabled={saving} onClick={() => {
                    setDeleteUsage(null)
                    setRoleToDelete(editingRole)
                  }}>Delete role</button>
              )}
              <button
                className="button button-outline"
                type="button"
                onClick={() => setEditorOpen(false)}
                disabled={saving}
              >
                Cancel
              </button>
              <button
                className="button button-primary"
                type="submit"
                disabled={saving || !roleName.trim()}
              >
                {saving ? 'Saving…' : 'Save Role'}
              </button>
            </div>
          </form>
        </DialogShell>
      )}
    </div>
  )
}
