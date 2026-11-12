import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../api'
import { Icon } from './Icon'
import { DialogShell } from './DialogShell'
import WorkflowExecutionsDialog from './WorkflowExecutionsDialog'

export function WorkflowActions({
  workflow,
  onRename,
  onDelete,
  onToggle,
  onTriggerStatusChange,
  onFolder,
  onCreateFolder,
  folders = [],
  folderId = '',
  activity = [],
  onOpenWorkflowVersion,
  onAnalytics,
  onDuplicate,
  canExecuteWorkflow = false,
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [dialog, setDialog] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [name, setName] = useState(workflow?.name || '')
  const [description, setDescription] = useState(workflow?.description || '')
  const [versions, setVersions] = useState([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [triggerEnabled, setTriggerEnabled] = useState(null)
  const [triggerStatusLoading, setTriggerStatusLoading] = useState(false)
  const [triggerNotice, setTriggerNotice] = useState('')
  const [selectedFolder, setSelectedFolder] = useState(folderId)
  const [newFolderName, setNewFolderName] = useState('')
  const menuRef = useRef(null)
  const triggerRef = useRef(null)
  const popoverRef = useRef(null)
  const [menuPosition, setMenuPosition] = useState(null)
  const [executionDialog, setExecutionDialog] = useState('')

  useEffect(() => {
    setName(workflow?.name || '')
    setDescription(workflow?.description || '')
    setSelectedFolder(folderId)
  }, [workflow?.id, workflow?.name, workflow?.description, folderId])

  useEffect(() => {
    function closeOnOutsideClick(event) {
      if (
        !menuRef.current?.contains(event.target) &&
        !popoverRef.current?.contains(event.target)
      )
        setMenuOpen(false)
    }
    document.addEventListener('mousedown', closeOnOutsideClick)
    return () => document.removeEventListener('mousedown', closeOnOutsideClick)
  }, [])

  useLayoutEffect(() => {
    if (!menuOpen) {
      setMenuPosition(null)
      return undefined
    }

    function positionMenu() {
      const trigger = triggerRef.current
      const popover = popoverRef.current
      if (!trigger || !popover) return
      const triggerRect = trigger.getBoundingClientRect()
      const menuRect = popover.getBoundingClientRect()
      const left = Math.max(
        12,
        Math.min(
          window.innerWidth - menuRect.width - 12,
          triggerRect.right - menuRect.width,
        ),
      )
      const below = triggerRect.bottom + 8
      const top =
        below + menuRect.height <= window.innerHeight - 12
          ? below
          : Math.max(12, triggerRect.top - menuRect.height - 8)
      setMenuPosition({ left, top })
    }

    positionMenu()
    window.addEventListener('resize', positionMenu)
    window.addEventListener('scroll', positionMenu, true)
    return () => {
      window.removeEventListener('resize', positionMenu)
      window.removeEventListener('scroll', positionMenu, true)
    }
  }, [menuOpen])

  async function openHistory() {
    setMenuOpen(false)
    setDialog('history')
    setHistoryLoading(true)
    setError('')
    try {
      const items = await api(
        `/api/workflows/${encodeURIComponent(workflow.id)}/versions?limit=100`,
      )
      setVersions(items || [])
    } catch (err) {
      setError(err.message)
    } finally {
      setHistoryLoading(false)
    }
  }

  async function exportWorkflow() {
    setMenuOpen(false)
    setBusy(true)
    setError('')
    try {
      const blob = await api(
        `/api/workflows/${encodeURIComponent(workflow.id)}/export`,
        { responseType: 'blob' },
      )
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `workflow-${workflow.id}.json`
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
    } catch (err) {
      setError(err.message)
      setMenuOpen(true)
    } finally {
      setBusy(false)
    }
  }

  async function duplicateWorkflow() {
    if (!onDuplicate || busy) return
    setMenuOpen(false)
    setBusy(true)
    setError('')
    try {
      await onDuplicate(workflow)
    } catch (err) {
      setError(err.message)
      setMenuOpen(true)
    } finally {
      setBusy(false)
    }
  }

  async function openMenu() {
    const next = !menuOpen
    setMenuOpen(next)
    if (!next || !workflow.published_version || !onToggle) return
    setError('')
    setTriggerNotice('')
    setTriggerStatusLoading(true)
    try {
      const activation = await api(
        `/api/workflows/${encodeURIComponent(workflow.id)}/triggers`,
      )
      setTriggerEnabled(Boolean(activation.enabled))
      onTriggerStatusChange?.(Boolean(activation.enabled))
    } catch (err) {
      if (err.status === 404) {
        setTriggerEnabled(false)
        onTriggerStatusChange?.(false)
      } else setError(err.message)
    } finally {
      setTriggerStatusLoading(false)
    }
  }

  async function saveDetails(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await onRename(name.trim(), description.trim())
      setDialog('')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function toggleWorkflow() {
    setBusy(true)
    setError('')
    setTriggerNotice('')
    try {
      const activation = await onToggle(workflow, !triggerEnabled)
      setTriggerEnabled(Boolean(activation.enabled))
      onTriggerStatusChange?.(Boolean(activation.enabled))
      setTriggerNotice(
        activation.enabled ? 'Workflow enabled.' : 'Workflow disabled.',
      )
      return activation
    } catch (err) {
      setError(err.message)
      throw err
    } finally {
      setBusy(false)
    }
  }

  async function saveFolder(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      let targetFolderId = selectedFolder
      if (targetFolderId === '__new__') {
        targetFolderId = await onCreateFolder(newFolderName.trim())
      }
      await onFolder(workflow, targetFolderId || '')
      setNewFolderName('')
      setDialog('')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function confirmDelete() {
    setBusy(true)
    setError('')
    try {
      await onDelete(workflow)
      setDialog('')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  if (!workflow) return null

  return (
    <div
      className={`workflow-actions-menu${menuOpen ? ' is-open' : ''}`}
      ref={menuRef}
    >
      <button
        ref={triggerRef}
        className="button button-outline workflow-actions-trigger"
        type="button"
        aria-label="Workflow options"
        aria-expanded={menuOpen}
        title="Workflow options"
        onClick={(event) => {
          event.stopPropagation()
          openMenu()
        }}
      >
        <Icon name="dots" size={18} />
      </button>
      {menuOpen &&
        createPortal(
          <div
            className="workflow-actions-popover"
            role="menu"
            ref={popoverRef}
            style={{
              left: menuPosition?.left ?? 0,
              top: menuPosition?.top ?? 0,
              visibility: menuPosition ? 'visible' : 'hidden',
            }}
          >
            <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setError(''); setExecutionDialog('controls') }}>
              <Icon name="settings" size={15} /> Workflow controls
            </button>
            {onAnalytics && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false)
                  onAnalytics(workflow)
                }}
              >
                <Icon name="layers" size={15} /> Analytics
              </button>
            )}
            {onDuplicate && (
              <button
                type="button"
                role="menuitem"
                onClick={duplicateWorkflow}
              >
                <Icon name="plus" size={15} /> Duplicate workflow
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              onClick={exportWorkflow}
              disabled={busy}
            >
              <Icon name="download" size={15} /> Export workflow
            </button>
            {error && (
              <div className="workflow-menu-feedback is-error" role="alert">
                {error}
              </div>
            )}
            {triggerNotice && (
              <div className="workflow-menu-feedback" role="status">
                {triggerNotice}
              </div>
            )}
            {onFolder && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setSelectedFolder(folderId)
                  setError('')
                  setDialog('folder')
                  setMenuOpen(false)
                }}
              >
                <Icon name="grid" size={15} /> Add to folder
              </button>
            )}
            {onDelete && (
              <button
                className="is-danger"
                type="button"
                role="menuitem"
                onClick={() => {
                  setError('')
                  setDialog('delete')
                  setMenuOpen(false)
                }}
              >
                <Icon name="trash" size={15} /> Delete workflow
              </button>
            )}
          </div>,
          document.body,
        )}

      {dialog === 'details' && (
        <DialogShell
          backdropClassName="workflow-dialog-backdrop"
          dialogClassName="workspace-action-dialog workflow-action-dialog"
          title="Edit workflow details"
          onClose={() => !busy && setDialog('')}
        >
          <form
            className="modal-form workspace-action-form"
            onSubmit={saveDetails}
          >
            <label>
              Workflow name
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
                maxLength={500}
                rows={4}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </label>
            {error && (
              <div className="form-alert" role="alert">
                {error}
              </div>
            )}
            <div className="modal-actions">
              <button
                className="button button-subtle"
                type="button"
                onClick={() => setDialog('')}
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
      )}

      {dialog === 'folder' && (
        <DialogShell
          backdropClassName="workflow-dialog-backdrop"
          dialogClassName="workspace-action-dialog workflow-action-dialog"
          title="Add workflow to folder"
          onClose={() => !busy && setDialog('')}
        >
          <form
            className="modal-form workspace-action-form"
            onSubmit={saveFolder}
          >
            <label>
              Choose folder
              <span className="workflow-folder-select-wrap">
                <select
                  className="workflow-folder-select"
                  value={selectedFolder}
                  onChange={(event) => setSelectedFolder(event.target.value)}
                >
                  <option value="">No folder</option>
                  {folders.map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      {folder.name}
                    </option>
                  ))}
                  <option value="__new__">+ Create new folder</option>
                </select>
                <Icon name="chevron" size={14} />
              </span>
            </label>
            {selectedFolder === '__new__' && (
              <label>
                New folder name
                <input
                  autoFocus
                  required
                  maxLength={80}
                  value={newFolderName}
                  onChange={(event) => setNewFolderName(event.target.value)}
                />
              </label>
            )}
            {error && (
              <div className="form-alert" role="alert">
                {error}
              </div>
            )}
            <div className="modal-actions">
              <button
                className="button button-subtle"
                type="button"
                onClick={() => setDialog('')}
                disabled={busy}
              >
                Cancel
              </button>
              <button className="button button-primary" disabled={busy}>
                {busy ? 'Saving…' : 'Add to folder'}
              </button>
            </div>
          </form>
        </DialogShell>
      )}

      {dialog === 'delete' && (
        <DialogShell
          backdropClassName="workflow-dialog-backdrop"
          dialogClassName="workspace-action-dialog workflow-action-dialog"
          title="Delete workflow?"
          onClose={() => !busy && setDialog('')}
        >
          <div className="modal-form workspace-action-form">
            <p>
              Delete <strong>{workflow.name}</strong>? This action cannot be
              undone.
            </p>
            {error && (
              <div className="form-alert" role="alert">
                {error}
              </div>
            )}
            <div className="modal-actions">
              <button
                className="button button-subtle"
                type="button"
                onClick={() => setDialog('')}
                disabled={busy}
              >
                Cancel
              </button>
              <button
                className="button button-danger"
                type="button"
                onClick={confirmDelete}
                disabled={busy}
              >
                {busy ? 'Deleting…' : 'Delete workflow'}
              </button>
            </div>
          </div>
        </DialogShell>
      )}

      {dialog === 'history' && (
        <DialogShell
          backdropClassName="workflow-dialog-backdrop"
          dialogClassName="workspace-action-dialog workflow-action-dialog"
          title="Activity log"
          onClose={() => setDialog('')}
        >
          <div className="workflow-history-content">
            {historyLoading && <p className="muted">Loading activity…</p>}
            {error && (
              <div className="form-alert" role="alert">
                {error}
              </div>
            )}
            {!historyLoading &&
              !error &&
              !versions.length &&
              !activity.length && (
                <p className="muted">
                  No activity recorded for this workflow yet.
                </p>
              )}
            {!!activity.length && (
              <div className="workflow-history-list">
                {activity.map((item) => (
                  <article className="workflow-history-item" key={item.id}>
                    <div>
                      <strong>{item.title}</strong>
                      <small>
                        {item.detail} ·{' '}
                        {new Date(item.created_at).toLocaleString()}
                      </small>
                    </div>
                  </article>
                ))}
              </div>
            )}
            {!!versions.length && (
              <div className="workflow-history-list">
                {versions.map((item) => (
                  <article
                    className="workflow-history-item workflow-history-item-clickable"
                    key={item.version}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      setDialog('')
                      onOpenWorkflowVersion?.({
                        workflow_id: workflow.id,
                        workflow_version: item.version,
                      })
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        setDialog('')
                        onOpenWorkflowVersion?.({
                          workflow_id: workflow.id,
                          workflow_version: item.version,
                        })
                      }
                    }}
                  >
                    <div>
                      <strong>
                        Version {item.version} · {item.name} published
                      </strong>
                      <small>
                        Draft revision {item.source_revision} ·{' '}
                        {new Date(item.published_at).toLocaleString()}
                      </small>
                      {item.version_note && <p>{item.version_note}</p>}
                    </div>
                    <span className="status-badge status-live">Published</span>
                  </article>
                ))}
              </div>
            )}
          </div>
        </DialogShell>
      )}
      {executionDialog && (
        <WorkflowExecutionsDialog
          workflow={workflow}
          canExecute={canExecuteWorkflow}
          initialMode={executionDialog}
          triggerEnabled={triggerEnabled}
          triggerStatusLoading={triggerStatusLoading}
          onToggleWorkflow={toggleWorkflow}
          onRename={onRename}
          activity={activity}
          onOpenWorkflowVersion={onOpenWorkflowVersion}
          onClose={() => setExecutionDialog('')}
        />
      )}
    </div>
  )
}
