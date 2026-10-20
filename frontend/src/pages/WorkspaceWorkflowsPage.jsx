import React from 'react'
import { Icon } from '../components/Icon'
import { Pagination } from '../components/Pagination'
import { WorkflowActions } from '../components/WorkflowActions'
import { humanizeKind } from '../utils/format'

export default function WorkspaceWorkflowsPage({
  workflows,
  folders,
  assignments,
  folderFilter,
  onFolderFilterChange,
  search,
  onSearchChange,
  canCreateWorkflow,
  onCreateWorkflow,
  matchedWorkflows,
  visibleWorkflows,
  workflowGridRef,
  triggerStatuses,
  onTriggerStatusChange,
  onOpenWorkflow,
  onOpenWorkflowVersion,
  onRename,
  onDelete,
  onToggle,
  onMoveToFolder,
  onCreateFolder,
  notifications,
  page,
  pageCount,
  pageSize,
  onPageChange,
  onAddFolder,
}) {
  const selectedFolderName = folders.find((folder) => folder.id === folderFilter)?.name

  return (
    <section className="reference-section workflow-list-section">
      <div className="workflow-folders-row">
        <button type="button" className={`workflow-folder-card ${folderFilter === 'all' ? 'selected' : ''}`} onClick={() => onFolderFilterChange('all')}>
          <Icon name="grid" size={20} />
          <span><strong>All workflows</strong><small>{workflows.length} workflows</small></span>
        </button>
        {folders.map((folder) => (
          <button type="button" className={`workflow-folder-card ${folderFilter === folder.id ? 'selected' : ''}`} key={folder.id} onClick={() => onFolderFilterChange(folder.id)}>
            <Icon name="grid" size={20} />
            <span><strong>{folder.name}</strong><small>{workflows.filter((item) => assignments[item.id] === folder.id).length} workflows</small></span>
          </button>
        ))}
        <button type="button" className="workflow-folder-card add-folder-card" onClick={onAddFolder}>
          <Icon name="plus" size={20} />
          <span><strong>Add New Folder</strong><small>Organize workflows</small></span>
        </button>
      </div>
      <div className="section-heading workflow-list-heading">
        <h2>{folderFilter === 'all' ? 'Workflows' : selectedFolderName || 'Folder'}</h2>
        <label className="small-search">
          <Icon name="search" />
          <input value={search} onChange={(event) => onSearchChange(event.target.value)} placeholder="Search workflow…" />
        </label>
        {canCreateWorkflow && <button className="button button-outline" onClick={onCreateWorkflow}><Icon name="plus" /> Add New Workflow</button>}
      </div>
      {matchedWorkflows.length ? (
        <>
          <div className="workflow-card-grid" ref={workflowGridRef}>
            {visibleWorkflows.map((item, index) => {
              let logoColors = {}
              try {
                logoColors = JSON.parse(localStorage.getItem(`ai-workflow-workflow-style:${item.id}`) || '{}')
              } catch {
                logoColors = {}
              }
              return (
              <article className="reference-workflow-card" key={item.id}>
                <button className="workflow-card-open" type="button" onClick={() => onOpenWorkflow(item)}>
                  <span className={`workflow-glyph glyph-${index % 4}`} style={{ borderColor: logoColors.borderColor, backgroundColor: logoColors.backgroundColor, color: logoColors.borderColor }}><Icon name="spark" /></span>
                  <strong>{item.name}</strong>
                  <small>{item.description || `${item.published_version ? 'Published' : 'Draft'} · revision ${item.revision}`}</small>
                  <span className={`status-badge ${triggerStatuses[item.id] === true ? 'status-live' : 'status-draft'}`}>
                    <i />
                    {!item.published_version ? 'Draft' : triggerStatuses[item.id] === true ? 'Enabled' : triggerStatuses[item.id] === false ? 'Disabled' : 'Checking…'}
                  </span>
                </button>
                <WorkflowActions
                  workflow={item}
                  onOpenWorkflowVersion={onOpenWorkflowVersion}
                  onRename={(name, description) => onRename(item, name, description)}
                  onDelete={onDelete}
                  onToggle={onToggle}
                  onTriggerStatusChange={(enabled) => onTriggerStatusChange(item.id, enabled)}
                  onFolder={onMoveToFolder}
                  onCreateFolder={onCreateFolder}
                  folders={folders}
                  folderId={assignments[item.id] || ''}
                  activity={notifications.filter((entry) => entry.resource_id === item.id).map((entry) => ({ id: entry.id, title: humanizeKind(entry.kind), detail: entry.resource_type, created_at: entry.created_at }))}
                />
              </article>
              )
            })}
          </div>
          <div className="workflow-pagination-wrap">
            <Pagination page={page} pageCount={pageCount} onPageChange={onPageChange} ariaLabel="Workflow pages" caption={`Showing ${(page - 1) * pageSize + 1} to ${Math.min(page * pageSize, matchedWorkflows.length)} of ${matchedWorkflows.length} workflows`} />
          </div>
        </>
      ) : (
        <div className="reference-empty">
          <h3>No workflows yet</h3>
          <p>Create your first workflow to get started.</p>
          {canCreateWorkflow && <button className="button button-primary" onClick={onCreateWorkflow}><Icon name="plus" /> New Workflow</button>}
        </div>
      )}
    </section>
  )
}
