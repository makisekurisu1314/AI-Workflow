import { useDismissableLayer } from '../hooks/useDismissableLayer'
import { readLogoStyle } from '../utils/logoStyle'
import React, { useRef, useState } from 'react'
import { Icon } from './Icon'
import { formatDate } from '../utils/format'

export function WorkspaceCard({
  workspace,
  stats,
  index = 0,
  onOpen,
  onEdit,
  onDelete,
  onLeave,
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef(null)
  const preferences = readLogoStyle('workspace', workspace.id)
  const borderColor = preferences.borderColor || preferences.color
  const canDeleteWorkspace = Boolean(
    stats?.membership?.can_delete_workspace ?? stats?.membership?.is_owner,
  )

  useDismissableLayer({
    open: menuOpen,
    refs: [menuRef],
    onDismiss: () => setMenuOpen(false),
  })

  return (
    <article
      className={`workspace-overview-card tone-${index % 5}`}
      onClick={() => onOpen(workspace)}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onOpen(workspace)
        }
      }}
      role="button"
      tabIndex={0}
      aria-label={`Open workspace ${workspace.name}`}
    >
      <span
        className="workspace-card-icon"
        style={
          borderColor || preferences.backgroundColor
            ? {
                borderColor: borderColor || undefined,
                color: borderColor || undefined,
                backgroundColor: preferences.backgroundColor || undefined,
              }
            : undefined
        }
      >
        <Icon name={preferences.icon || 'layers'} size={24} />
      </span>
      <div
        className="workspace-overview-actions"
        ref={menuRef}
        onClick={(event) => event.stopPropagation()}
      >
        <button
          className="workspace-overview-menu"
          type="button"
          aria-label={`Actions for ${workspace.name}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <Icon name="dots" size={18} />
        </button>
        {menuOpen && (
          <div className="workspace-overview-menu-list" role="menu">
            <button
              className="menu-item"
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false)
                onEdit(workspace)
              }}
            >
              <Icon name="edit" size={15} /> Edit
            </button>
            {stats?.membership && (
              <button
                className="workspace-overview-delete menu-item menu-item-danger"
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false)
                  if (canDeleteWorkspace) onDelete(workspace)
                  else onLeave(workspace)
                }}
              >
                <Icon name={canDeleteWorkspace ? 'trash' : 'exit'} size={15} />
                {canDeleteWorkspace ? 'Delete workspace' : 'Leave workspace'}
              </button>
            )}
          </div>
        )}
      </div>
      <span className="workspace-overview-content">
        <strong>{workspace.name}</strong>
        <small>Owner: {stats ? stats.owner?.name || 'Unavailable' : '…'}</small>
        <small>Members: {stats ? stats.members?.length ?? 'Unavailable' : '…'}</small>
        <small>Workflows: {stats ? stats.workflows?.length ?? 'Unavailable' : '…'}</small>
        <small>Updated: {formatDate(workspace.updated_at)}</small>
      </span>
      <span className="workspace-overview-status">
        <i /> Active
      </span>
    </article>
  )
}
