import { readLogoStyle } from '../utils/logoStyle'
import { useDismissableLayer } from '../hooks/useDismissableLayer'
import { FormFeedback } from '../components/FormFeedback'
import React, { useRef, useState } from 'react'
import { Icon } from '../components/Icon'
import { Pagination } from '../components/Pagination'
import { WorkflowActions } from '../components/WorkflowActions'
import { DialogShell } from '../components/DialogShell'
import WorkflowAnalyticsPanel from '../components/WorkflowAnalyticsPanel'
import { WorkflowGraphPreview } from '../components/WorkflowGraphPreview'
import { api } from '../api'
import { humanizeKind } from '../utils/format'

const importBodyLimit = 8 * 1024 * 1024

export default function WorkspaceWorkflowsPage({
  workflows,
  folders,
  folderFilter,
  onFolderFilterChange,
  search,
  onSearchChange,
  canCreateWorkflow,
  onCreateWorkflow,
  onOpenAiBuilder,
  matchedWorkflows,
  visibleWorkflows,
  workflowGridRef,
  triggerStatuses,
  onTriggerStatusChange,
  onOpenWorkflow,
  onOpenWorkflowVersion,
  onRename,
  onLogoChange,
  onDelete,
  onToggle,
  onMoveToFolder,
  onCreateFolder,
  onDuplicateWorkflow,
  canExecuteWorkflow = false,
  notifications,
  page,
  pageCount,
  pageSize,
  onPageChange,
  onAddFolder,
  onRenameFolder,
  onDeleteFolder,
  workspaceId,
  onImported,
}) {
  const [analyticsWorkflow, setAnalyticsWorkflow] = useState(null)
  const [importPreview, setImportPreview] = useState(null)
  const [importSourceOpen, setImportSourceOpen] = useState(false)
  const [importJsonText, setImportJsonText] = useState('')
  const [importBusy, setImportBusy] = useState(false)
  const [importError, setImportError] = useState('')
  const importFileRef = useRef(null)
  const folderMenuRef = useRef(null)
  const [folderMenuId, setFolderMenuId] = useState(null)
  const selectedFolder = folders.find((folder) => folder.id === folderFilter)
  const folderMenuOpen = Boolean(selectedFolder && folderMenuId === selectedFolder.id)
  useDismissableLayer({
    open: folderMenuOpen,
    refs: [folderMenuRef],
    onDismiss: () => setFolderMenuId(null),
  })

  async function previewImportPackage(packageData) {
    setImportBusy(true)
    setImportError('')
    try {
      const body = JSON.stringify(packageData)
      if (new Blob([body]).size > importBodyLimit) {
        setImportError('This workflow package exceeds the 8 MiB import limit.')
        return
      }
      const preview = await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/workflows/import/preview`,
        {
          method: 'POST',
          body,
        },
      )
      setImportPreview({ packageData, preview })
      setImportSourceOpen(false)
      setImportJsonText('')
    } catch (error) {
      setImportError(error.status === 413
        ? 'The server rejected this workflow package because it is too large.'
        : error.message || 'Could not preview this workflow.')
    } finally {
      setImportBusy(false)
    }
  }

  async function readImportFile(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setImportError('')
    try {
      const packageData = JSON.parse(await file.text())
      await previewImportPackage(packageData)
    } catch (error) {
      setImportError(
        error instanceof SyntaxError
          ? 'This file is not valid workflow JSON. Export the workflow again, then choose the new .json file.'
          : error.message || 'Could not read this workflow file.',
      )
    }
  }

  async function previewImportText() {
    let packageData
    try {
      packageData = JSON.parse(importJsonText)
    } catch {
      setImportError('The pasted content is not valid JSON.')
      return
    }
    await previewImportPackage(packageData)
  }

  async function importWorkflow() {
    if (!importPreview?.preview?.can_import || importBusy) return
    setImportBusy(true)
    setImportError('')
    try {
      await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/workflows/import`,
        {
          method: 'POST',
          body: JSON.stringify(importPreview.packageData),
        },
      )
      setImportPreview(null)
      await onImported?.()
    } catch (error) {
      setImportError(error.status === 413
        ? 'The server rejected this workflow package because it is too large.'
        : error.message)
    } finally {
      setImportBusy(false)
    }
  }

  return (
    <section className="reference-section workflow-list-section">
      <div className="workflow-folders-row">
        <button
          type="button"
          className={`workflow-folder-card ${folderFilter === 'all' ? 'selected' : ''}`}
          onClick={() => onFolderFilterChange('all')}
        >
          <Icon name="grid" size={20} />
          <span>
            <strong>All workflows</strong>
            <small>{workflows.length} workflows</small>
          </span>
        </button>
        {folders.map((folder) => (
          <button
            type="button"
            className={`workflow-folder-card ${folderFilter === folder.id ? 'selected' : ''}`}
            key={folder.id}
            onClick={() => onFolderFilterChange(folder.id)}
          >
            <Icon name="grid" size={20} />
            <span>
              <strong>{folder.name}</strong>
              <small>
                {
                  workflows.filter((item) => item.folder_id === folder.id)
                    .length
                }{' '}
                workflows
              </small>
            </span>
          </button>
        ))}
        {onAddFolder && <button
          type="button"
          className="workflow-folder-card add-folder-card"
          onClick={onAddFolder}
        >
          <Icon name="plus" size={20} />
          <span>
            <strong>Add New Folder</strong>
            <small>Organize workflows</small>
          </span>
        </button>}
      </div>
      <div className="section-heading workflow-list-heading">
        <div className="workflow-folder-heading">
          <h2>{selectedFolder?.name || 'Workflows'}</h2>
          {selectedFolder && (onRenameFolder || onDeleteFolder) && (
            <div className="workflow-folder-menu" ref={folderMenuRef}>
              <button type="button" className="icon-button workflow-folder-menu-trigger"
                aria-label="Folder options" title="Folder options" aria-expanded={folderMenuOpen}
                onClick={() => setFolderMenuId(folderMenuOpen ? null : selectedFolder.id)}>
                <Icon name="dots" size={16} />
              </button>
              {folderMenuOpen && (
                <div className="workflow-actions-popover workflow-folder-popover">
                  {onRenameFolder && (
                    <button type="button" className="menu-item" onClick={() => {
                      setFolderMenuId(null)
                      onRenameFolder(selectedFolder)
                    }}><Icon name="edit" size={15} /> Rename folder</button>
                  )}
                  {onDeleteFolder && (
                    <button type="button" className="menu-item menu-item-danger" onClick={() => {
                      setFolderMenuId(null)
                      onDeleteFolder(selectedFolder)
                    }}><Icon name="trash" size={15} /> Delete folder</button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
        <label className="small-search">
          <Icon name="search" />
          <input
            className="search-control"
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder="Search workflow…"
          />
        </label>
        {canCreateWorkflow && (
          <div className="workflow-header-actions">
            <input
              ref={importFileRef}
              className="workflow-import-file"
              type="file"
              accept="application/json,.json"
              onChange={readImportFile}
            />
            <button
              className="button button-outline"
              type="button"
              disabled={importBusy}
              onClick={() => {
                setImportError('')
                setImportSourceOpen(true)
              }}
            >
              <Icon name="upload" /> Import
            </button>
            <button className="button button-outline" onClick={onOpenAiBuilder}>
              <Icon name="spark" /> AI Builder
            </button>
            <button
              className="button button-outline"
              onClick={onCreateWorkflow}
            >
              <Icon name="plus" /> Add New Workflow
            </button>
          </div>
        )}
      </div>
      {matchedWorkflows.length ? (
        <>
          <div className="workflow-card-grid" ref={workflowGridRef}>
            {visibleWorkflows.map((item, index) => {
              const logoColors = readLogoStyle('workflow', item.id)
              const triggerStatus = triggerStatuses?.[item.id]
              const triggerStatusClass =
                triggerStatus === true || triggerStatus === 'manual_only'
                  ? 'status-live'
                  : triggerStatus === false || !item.published_version
                    ? 'status-draft'
                    : ['unavailable', 'no_access'].includes(triggerStatus)
                      ? 'status-unavailable'
                      : 'status-pending'
              const triggerStatusLabel = !item.published_version
                ? 'Draft'
                : triggerStatus === true
                  ? 'Enabled'
                  : triggerStatus === 'manual_only'
                    ? 'Manual only'
                    : triggerStatus === false
                      ? 'Disabled'
                      : triggerStatus === 'no_access'
                        ? 'No access'
                        : triggerStatus === 'unavailable'
                          ? 'Unavailable'
                          : 'Checking…'
              return (
                <article className="reference-workflow-card" key={item.id}>
                  <button
                    className="workflow-card-open"
                    type="button"
                    onClick={() => onOpenWorkflow(item)}
                  >
                    <span
                      className={`workflow-glyph glyph-${index % 4}`}
                      style={{
                        borderColor: logoColors.borderColor,
                        backgroundColor: logoColors.backgroundColor,
                        color: logoColors.borderColor,
                      }}
                    >
                      <Icon name={logoColors.icon || 'spark'} />
                    </span>
                    <strong title={item.name}>{item.name}</strong>
                    <small
                      title={
                        item.description ||
                        `${item.published_version ? 'Published' : 'Draft'} · revision ${item.revision}`
                      }
                    >
                      {item.description ||
                        `${item.published_version ? 'Published' : 'Draft'} · revision ${item.revision}`}
                    </small>
                    <span className={`status-badge ${triggerStatusClass}`}
                      title={triggerStatus === 'manual_only' ? 'Published and available to run manually' : undefined}>
                      <i />
                      {triggerStatusLabel}
                    </span>
                  </button>
                  <WorkflowActions
                    workflow={item}
                    onLogoChange={onLogoChange}
                    onAnalytics={() => setAnalyticsWorkflow(item)}
                    onOpenWorkflowVersion={onOpenWorkflowVersion}
                    onRename={(name, description) =>
                      onRename(item, name, description)
                    }
                    onDelete={onDelete}
                    onDuplicate={
                      canCreateWorkflow ? onDuplicateWorkflow : undefined
                    }
                    canExecuteWorkflow={canExecuteWorkflow}
                    onToggle={onToggle}
                    onTriggerStatusChange={(enabled) =>
                      onTriggerStatusChange(item.id, enabled)
                    }
                    onFolder={onMoveToFolder}
                    onCreateFolder={onCreateFolder}
                    folders={folders}
                    activity={notifications
                      .filter((entry) => entry.resource_id === item.id)
                      .map((entry) => ({
                        id: entry.id,
                        title: humanizeKind(entry.kind),
                        detail: entry.resource_type,
                        created_at: entry.created_at,
                      }))}
                  />
                </article>
              )
            })}
          </div>
          <div className="workflow-pagination-wrap">
            <Pagination
              page={page}
              pageCount={pageCount}
              onPageChange={onPageChange}
              ariaLabel="Workflow pages"
              caption={`Showing ${(page - 1) * pageSize + 1} to ${Math.min(page * pageSize, matchedWorkflows.length)} of ${matchedWorkflows.length} workflows`}
            />
          </div>
        </>
      ) : (
        <div className="reference-empty">
          <h3>No workflows yet</h3>
          <p>Create your first workflow to get started.</p>
          {canCreateWorkflow && (
            <div className="my-workspaces-empty-actions">
              <button
                className="button button-outline"
                onClick={onOpenAiBuilder}
              >
                <Icon name="spark" /> AI Builder
              </button>
              <button
                className="button button-primary"
                onClick={onCreateWorkflow}
              >
                <Icon name="plus" /> New Workflow
              </button>
            </div>
          )}
        </div>
      )}
      {analyticsWorkflow && (
        <DialogShell
          title={`${analyticsWorkflow.name} analytics`}
          onClose={() => setAnalyticsWorkflow(null)}
          dialogClassName="workspace-action-dialog workflow-analytics-dialog"
        >
          <WorkflowAnalyticsPanel workflow={analyticsWorkflow} />
        </DialogShell>
      )}
      {importPreview && (
        <DialogShell
          title="Import workflow"
          onClose={() => !importBusy && setImportPreview(null)}
          dialogClassName="workspace-action-dialog workflow-import-dialog"
        >
          <div className="workflow-import-dialog-content">
            <div className="workflow-import-preview">
              <section className="workflow-import-summary">
                <div>
                  <small>Workflow package</small>
                  <strong>{importPreview.preview.workflow?.name}</strong>
                  <p>
                    {importPreview.preview.workflow?.description ||
                      'No description provided.'}
                  </p>
                </div>
                <span
                  className={`workflow-import-readiness ${importPreview.preview.can_import ? 'is-ready' : 'needs-review'}`}
                >
                  {importPreview.preview.can_import
                    ? 'Ready to import'
                    : 'Review required'}
                </span>
              </section>
              <div className="workflow-import-stats">
                <div>
                  <strong>{importPreview.preview.nodes}</strong>
                  <small>Nodes</small>
                </div>
                <div>
                  <strong>{importPreview.preview.edges}</strong>
                  <small>Connections</small>
                </div>
                <div>
                  <strong>
                    {importPreview.preview.node_definitions?.to_install
                      ?.length || 0}
                  </strong>
                  <small>Node types to install</small>
                </div>
                <div>
                  <strong>
                    {importPreview.preview.reconfigure_required?.length || 0}
                  </strong>
                  <small>Settings to reconnect</small>
                </div>
              </div>
              <section className="workflow-import-section">
                <h3>Workflow preview</h3>
                <WorkflowGraphPreview
                  compact
                  workflow={importPreview.packageData.workflow}
                />
              </section>
              <div className="workflow-import-review-grid">
                <section className="workflow-import-section">
                  <h3>Node types</h3>
                  {!!importPreview.preview.node_definitions?.to_install
                    ?.length && (
                    <>
                      <p>
                        These definitions will be installed with the workflow:
                      </p>
                      <ul>
                        {importPreview.preview.node_definitions.to_install.map(
                          (nodeType) => (
                            <li key={nodeType}>{nodeType}</li>
                          ),
                        )}
                      </ul>
                    </>
                  )}
                  {!!importPreview.preview.node_definitions?.reused?.length && (
                    <>
                      <p>Existing definitions will be reused:</p>
                      <ul>
                        {importPreview.preview.node_definitions.reused.map(
                          (nodeType) => (
                            <li key={nodeType}>{nodeType}</li>
                          ),
                        )}
                      </ul>
                    </>
                  )}
                  {!importPreview.preview.node_definitions?.to_install
                    ?.length &&
                    !importPreview.preview.node_definitions?.reused?.length && (
                      <p className="muted">No node types are required.</p>
                    )}
                  {importPreview.preview.node_definitions?.to_install?.length >
                    0 &&
                    !importPreview.preview.node_definitions
                      ?.installation_allowed && (
                      <p className="workflow-import-warning">
                        Your role does not allow installing missing node types.
                      </p>
                    )}
                </section>
                <section className="workflow-import-section">
                  <h3>Settings to reconnect</h3>
                  {importPreview.preview.reconfigure_required?.length ? (
                    <ul>
                      {importPreview.preview.reconfigure_required.map(
                        (item, index) => {
                          const node =
                            importPreview.packageData.workflow.nodes.find(
                              (candidate) => candidate.id === item.node_id,
                            )
                          return (
                            <li key={`${item.node_id}:${item.field}:${index}`}>
                              <strong>
                                {node?.name || node?.node_type || 'Node'}
                              </strong>
                              <span>{item.field}</span>
                            </li>
                          )
                        },
                      )}
                    </ul>
                  ) : (
                    <p className="muted">No settings need reconnecting.</p>
                  )}
                </section>
              </div>
              {!!importPreview.preview.issues?.length && (
                <section className="workflow-import-section is-warning">
                  <h3>Import issues</h3>
                  <ul>
                    {importPreview.preview.issues.map((issue, index) => {
                      const node =
                        importPreview.packageData.workflow.nodes.find(
                          (candidate) => candidate.id === issue.node_id,
                        )
                      return (
                        <li key={`${issue.node_id}:${issue.field}:${index}`}>
                          <strong>{issue.message || issue.code}</strong>
                          <span>
                            {node?.name || node?.node_type || issue.node_id} ·{' '}
                            {issue.field}
                          </span>
                        </li>
                      )
                    })}
                  </ul>
                </section>
              )}
              {!!importPreview.preview.required_settings?.length && (
                <section className="workflow-import-section is-warning">
                  <h3>Required settings</h3>
                  <ul>
                    {importPreview.preview.required_settings.map(
                      (issue, index) => {
                        const node =
                          importPreview.packageData.workflow.nodes.find(
                            (candidate) => candidate.id === issue.node_id,
                          )
                        return (
                          <li key={`${issue.node_id}:${issue.field}:${index}`}>
                            <strong>{issue.message || issue.code}</strong>
                            <span>
                              {node?.name || node?.node_type || issue.node_id} ·{' '}
                              {issue.field}
                            </span>
                          </li>
                        )
                      },
                    )}
                  </ul>
                </section>
              )}
            </div>
            <div className="workflow-import-actions">
              <FormFeedback error={importError} />
              <div className="modal-actions">
                <button
                  className="button button-outline button-compact"
                  type="button"
                  disabled={importBusy}
                  onClick={() => setImportPreview(null)}
                >
                  Cancel
                </button>
                <button
                  className="button button-primary button-compact"
                  type="button"
                  disabled={importBusy || !importPreview.preview.can_import}
                  onClick={importWorkflow}
                >
                  {importBusy ? 'Importing…' : 'Import workflow'}
                </button>
              </div>
            </div>
          </div>
        </DialogShell>
      )}
      {importSourceOpen && (
        <DialogShell
          title="Import workflow"
          onClose={() => !importBusy && setImportSourceOpen(false)}
          dialogClassName="workspace-action-dialog workflow-import-source-dialog"
        >
          <div className="workflow-import-source-content workspace-action-form">
            <div className="workflow-import-source-toolbar">
              <label htmlFor="workflow-import-json">Paste workflow JSON</label>
              <button
                className="button button-outline"
                type="button"
                disabled={importBusy}
                onClick={() => importFileRef.current?.click()}
              >
                <Icon name="upload" /> Choose file
              </button>
            </div>
            <textarea
              id="workflow-import-json"
              spellCheck={false}
              value={importJsonText}
              onChange={(event) => {
                setImportJsonText(event.target.value)
                if (importError) setImportError('')
              }}
              placeholder="Paste the exported workflow JSON here"
              disabled={importBusy}
            />
            {importError && (
              <div className="form-alert" role="alert">
                {importError}
              </div>
            )}
            <div className="modal-actions">
              <button
                className="button button-outline"
                type="button"
                disabled={importBusy}
                onClick={() => setImportSourceOpen(false)}
              >
                Cancel
              </button>
              <button
                className="button button-primary"
                type="button"
                disabled={importBusy || !importJsonText.trim()}
                onClick={previewImportText}
              >
                {importBusy ? 'Checking…' : 'Preview JSON'}
              </button>
            </div>
          </div>
        </DialogShell>
      )}
      {importError && !importPreview && !importSourceOpen && (
        <div className="form-alert workflow-import-error" role="alert">
          {importError}
        </div>
      )}
    </section>
  )
}
