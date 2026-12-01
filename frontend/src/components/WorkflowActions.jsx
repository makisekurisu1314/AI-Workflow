import { useDismissableLayer } from '../hooks/useDismissableLayer'
import { readLogoStyle } from '../utils/logoStyle'
import { FormFeedback } from './FormFeedback'
import { WorkflowActivityList } from './WorkflowActivityList'
import { ConfirmationDialog } from './ConfirmationDialog'
import { downloadBlob } from '../utils/download'
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../api'
import { Icon } from './Icon'
import { DialogShell } from './DialogShell'
import WorkflowExecutionsDialog from './WorkflowExecutionsDialog'
import { WorkflowLogoDialog } from './WorkflowLogoDialog'

export function WorkflowActions({
  workflow,
  onRename,
  onLogoChange,
  onDelete,
  onToggle,
  onTriggerStatusChange,
  onFolder,
  onCreateFolder,
  folders = [],
  activity = [],
  onOpenWorkflowVersion,
  onAnalytics,
  onDuplicate,
  canExecuteWorkflow = false,
}) {
  const folderId = workflow?.folder_id || ''
  const currentFolderName = folders.find((folder) => folder.id === folderId)?.name
  const [menuOpen, setMenuOpen] = useState(false)
  const [dialog, setDialog] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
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
    setSelectedFolder(folderId)
  }, [workflow?.id, folderId])

  useDismissableLayer({
    open: menuOpen,
    refs: [menuRef, popoverRef],
    onDismiss: () => setMenuOpen(false),
  })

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
      downloadBlob(blob, `workflow-${workflow.id}.json`)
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
      setError(err.details?.[0]?.message || err.message || 'The workflow could not be copied.')
      setDialog('duplicate-error')
    } finally {
      setBusy(false)
    }
  }

  async function openMenu() {
    const next = !menuOpen
    setMenuOpen(next)
    if (!next) return
    setError('')
    setTriggerNotice('')
    if (!workflow.published_version || !onToggle) return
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
    if (busy || !onFolder || selectedFolder === folderId) return
    setBusy(true)
    setError('')
    try {
      let targetFolderId = selectedFolder
      if (targetFolderId === '__new__') {
        targetFolderId = await onCreateFolder(newFolderName.trim())
        setSelectedFolder(targetFolderId)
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
            <button
              className="menu-item"
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false)
                setError('')
                setExecutionDialog('controls')
              }}
            >
              <Icon name="settings" size={15} /> Workflow controls
            </button>
            {onLogoChange && onRename && (
              <button
                className="menu-item"
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false)
                  setDialog('logo')
                }}
              >
                <Icon name="settings" size={15} /> Workflow settings
              </button>
            )}
            {onAnalytics && (
              <button
                className="menu-item"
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
                className="menu-item"
                type="button"
                role="menuitem"
                onClick={duplicateWorkflow}
                disabled={busy}
              >
                <Icon name="plus" size={15} /> Duplicate workflow
              </button>
            )}
            <button
              className="menu-item"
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
                className="menu-item"
                type="button"
                role="menuitem"
                onClick={() => {
                  setSelectedFolder(folderId)
                  setError('')
                  setDialog('folder')
                  setMenuOpen(false)
                }}
              >
                <Icon name="grid" size={15} /> {folderId ? 'Change folder' : 'Add to folder'}
              </button>
            )}
            {onDelete && (
              <button
                className="is-danger menu-item menu-item-danger"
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

      {dialog === 'duplicate-error' && (
        <DialogShell
          backdropClassName="workflow-dialog-backdrop"
          dialogClassName="workspace-action-dialog workflow-action-dialog"
          title="Could not duplicate workflow"
          onClose={() => setDialog('')}
        >
          <div className="workspace-action-form">
            <FormFeedback error={error} />
          </div>
        </DialogShell>
      )}
      {dialog === 'folder' && (
        <DialogShell
          backdropClassName="workflow-dialog-backdrop"
          dialogClassName="workspace-action-dialog workflow-action-dialog"
          title={folderId ? 'Change workflow folder' : 'Add workflow to folder'}
          onClose={() => !busy && setDialog('')}
        >
          <form
            className="modal-form workspace-action-form"
            onSubmit={saveFolder}
          >
            {currentFolderName && <p>Current folder <strong>{currentFolderName}</strong></p>}
            <label className="form-field">
              Destination
              <select
                className="workflow-folder-select form-control form-control-compact"
                disabled={busy}
                value={selectedFolder}
                onChange={(event) => setSelectedFolder(event.target.value)}
              >
                <option value="">{folderId ? 'Remove from folder' : 'Choose a folder'}</option>
                {folders.map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    {folder.name}
                  </option>
                ))}
                {onCreateFolder && <option value="__new__">+ Create new folder</option>}
              </select>
            </label>
            {folderId && !selectedFolder && <p>The workflow will still be available in All workflows.</p>}
            {selectedFolder === '__new__' && (
              <label className="form-field">
                New folder name
                <input
                  className="form-control"
                  autoFocus
                  required
                  maxLength={100}
                  disabled={busy}
                  value={newFolderName}
                  onChange={(event) => setNewFolderName(event.target.value)}
                />
              </label>
            )}
            <FormFeedback error={error} />
            <div className="modal-actions">
              <button
                className="button button-subtle button-compact"
                type="button"
                onClick={() => setDialog('')}
                disabled={busy}
              >
                Cancel
              </button>
              <button
                className="button button-primary button-compact"
                disabled={busy || selectedFolder === folderId}
              >
                {busy ? 'Saving…' : !folderId ? 'Add to folder' : selectedFolder ? 'Move to folder' : 'Remove from folder'}
              </button>
            </div>
          </form>
        </DialogShell>
      )}

      {dialog === 'delete' && (
        <ConfirmationDialog
          title="Delete workflow?"
          busy={busy}
          error={error}
          backdropClassName="workflow-dialog-backdrop"
          dialogClassName="workspace-action-dialog workflow-action-dialog"
          confirmLabel="Delete workflow"
          busyLabel="Deleting..."
          onClose={() => setDialog('')}
          onConfirm={confirmDelete}
        >
          <p>
            Delete <strong>{workflow.name}</strong>? This action cannot be
            undone.
          </p>
        </ConfirmationDialog>
      )}

      {dialog === 'history' && (
        <DialogShell
          backdropClassName="workflow-dialog-backdrop"
          dialogClassName="workspace-action-dialog workflow-action-dialog"
          title="Activity log"
          onClose={() => setDialog('')}
        >
          <WorkflowActivityList
            workflowId={workflow.id}
            activity={activity}
            versions={versions}
            loading={historyLoading}
            error={error}
            onOpenVersion={(version) => {
              setDialog('')
              onOpenWorkflowVersion?.(version)
            }}
          />
        </DialogShell>
      )}
      {dialog === 'logo' && onLogoChange && onRename && (
        <WorkflowLogoDialog
          workflow={workflow}
          initialStyle={readLogoStyle('workflow', workflow.id)}
          onClose={() => setDialog('')}
          onSave={async ({ name, description, style }) => {
            if (
              name !== workflow.name ||
              description !== (workflow.description || '')
            ) {
              await onRename(name, description)
            }
            onLogoChange(workflow, style)
            setDialog('')
          }}
        />
      )}
      {executionDialog && (
        <WorkflowExecutionsDialog
          workflow={workflow}
          canExecute={canExecuteWorkflow}
          initialMode={executionDialog}
          triggerEnabled={triggerEnabled}
          triggerStatusLoading={triggerStatusLoading}
          onToggleWorkflow={toggleWorkflow}
          activity={activity}
          onOpenWorkflowVersion={onOpenWorkflowVersion}
          onClose={() => setExecutionDialog('')}
        />
      )}
    </div>
  )
}
