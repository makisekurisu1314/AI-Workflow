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

function Switch({ checked, onChange, label, disabled = false }) {
  return (
    <label className={`permission-switch ${disabled ? 'disabled' : ''}`}>
      <span>{label}</span>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="permission-switch-track" aria-hidden="true" />
    </label>
  )
}

export default function WorkspaceRoleManager({
  roles = [],
  permissions = [],
  canManage = false,
  loading = false,
  onSave,
}) {
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingRole, setEditingRole] = useState(null)
  const [roleName, setRoleName] = useState('')
  const [selectedPermissions, setSelectedPermissions] = useState([])
  const [saving, setSaving] = useState(false)
  const [dialogError, setDialogError] = useState('')

  const visibleRoles = roles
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

  return (
    <div className="workspace-role-manager">
      <div className="workspace-role-list">
        <div className="role-list-heading">
          <h2>Roles &amp; Permissions</h2>
          {canManage && (
            <button
              className="button button-outline"
              type="button"
              onClick={() => openEditor()}
            >
              <Icon name="plus" /> Add Role
            </button>
          )}
        </div>
        {loading && <p className="muted">Loading roles…</p>}
        {!loading &&
          visibleRoles.map((role) => (
            <article
              className={`role-card ${canManage && !role.builtin ? 'role-card-editable' : ''}`}
              key={role.id}
              role={canManage && !role.builtin ? 'button' : undefined}
              tabIndex={canManage && !role.builtin ? 0 : undefined}
              aria-label={
                canManage && !role.builtin
                  ? `Edit ${role.name} role`
                  : undefined
              }
              onClick={() => canManage && !role.builtin && openEditor(role)}
              onKeyDown={(event) => {
                if (!canManage || role.builtin) return
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  openEditor(role)
                }
              }}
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
                canManage && <span className="role-badge">Edit</span>
              )}
            </article>
          ))}
        {!loading && canManage && (
          <div className="role-permission-note">
            Custom roles use the permissions supported by this workspace API.
          </div>
        )}
      </div>

      {editorOpen && (
        <div
          className="modal-backdrop workspace-role-backdrop"
          onMouseDown={(event) =>
            event.target === event.currentTarget &&
            !saving &&
            setEditorOpen(false)
          }
        >
          <section
            className="modal workspace-role-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="workspace-role-dialog-title"
          >
            <div className="modal-head">
              <div>
                <h2 id="workspace-role-dialog-title">
                  {editingRole?.id ? 'Edit role' : 'Create role'}
                </h2>
                <p>Choose which workspace actions this role can access.</p>
              </div>
              <button
                className="icon-button close-button"
                type="button"
                onClick={() => setEditorOpen(false)}
                aria-label="Close"
                disabled={saving}
              >
                <Icon name="close" size={16} />
              </button>
            </div>
            <form className="workspace-role-form" onSubmit={submitRole}>
              <label className="role-name-field">
                Role name
                <input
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
                        <Switch
                          label="All"
                          checked={sectionEnabled}
                          onChange={(checked) => setSection(section, checked)}
                        />
                      </header>
                      <div className="role-permission-options">
                        {section.permissions.map(([permission, label]) => (
                          <Switch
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
          </section>
        </div>
      )}
    </div>
  )
}
