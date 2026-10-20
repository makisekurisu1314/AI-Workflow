import React, { useEffect, useRef, useState } from 'react'
import { Icon } from './Icon'
import { formatDate } from '../utils/format'

export function WorkspaceCard({
  workspace,
  stats,
  index = 0,
  onOpen,
  onEdit,
  onDelete,
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef(null)
  const preferences =
    JSON.parse(
      localStorage.getItem(
        `ai-workflow-workspace-style:${workspace.id}`,
      ) || 'null',
    ) || {}
  const borderColor = preferences.borderColor || preferences.color

  useEffect(() => {
    if (!menuOpen) return undefined

    function closeMenu(event) {
      if (!menuRef.current?.contains(event.target)) setMenuOpen(false)
    }

    document.addEventListener('mousedown', closeMenu)
    return () => document.removeEventListener('mousedown', closeMenu)
  }, [menuOpen])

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
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false)
                onEdit(workspace)
              }}
            >
              <Icon name="edit" size={15} /> Edit
            </button>
            <button
              className="workspace-overview-delete"
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false)
                onDelete(workspace)
              }}
            >
              <Icon name="trash" size={15} /> Delete workspace
            </button>
          </div>
        )}
      </div>
      <span className="workspace-overview-content">
        <strong>{workspace.name}</strong>
        <small>Owner: {stats?.owner?.name || '—'}</small>
        <small>Members: {stats ? stats.members.length : '…'}</small>
        <small>Workflows: {stats ? stats.workflows.length : '…'}</small>
        <small>Updated: {formatDate(workspace.updated_at)}</small>
      </span>
      <span className="workspace-overview-status">
        <i /> Active
      </span>
    </article>
  )
}
