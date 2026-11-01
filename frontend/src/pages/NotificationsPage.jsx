import React, { useEffect, useState } from 'react'
import { api } from '../api'
import { Icon } from '../components/Icon'
import { DialogShell } from '../components/DialogShell'
import { Pagination } from '../components/Pagination'
import { PageHeader } from '../components/PageHeader'
import { formatDate, formatTime, humanizeKind } from '../utils/format'

export function NotificationsPage({
  notifications,
  workflows = [],
  workspaces = [],
  showHeader = false,
  reload,
  onReadAll,
}) {
  const [filter, setFilter] = useState('all')
  const [page, setPage] = useState(1)
  const [selectedNotification, setSelectedNotification] = useState(null)
  const [selectedWorkflowName, setSelectedWorkflowName] = useState('')
  const [workflowNameLoading, setWorkflowNameLoading] = useState(false)
  const items = notifications.filter(
    (item) =>
      filter === 'all' ||
      (filter === 'unread'
        ? !item.read_at
        : item.kind.toLowerCase().includes(filter)),
  )
  const pageSize = 5
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize))
  const visibleItems = items.slice((page - 1) * pageSize, page * pageSize)
  useEffect(() => {
    setPage(1)
  }, [filter])
  useEffect(() => {
    setPage((current) => Math.min(current, pageCount))
  }, [pageCount])
  async function markRead(id) {
    await api(`/api/notifications/${encodeURIComponent(id)}/read`, {
      method: 'PUT',
    })
    await reload()
  }
  async function openDetails(item) {
    setSelectedNotification(item)
    setSelectedWorkflowName('')
    setWorkflowNameLoading(true)
    try {
      let workflowId = item.resource_type === 'workflow' ? item.resource_id : ''
      if (item.resource_type === 'execution') {
        const execution = await api(
          `/api/executions/${encodeURIComponent(item.resource_id)}`,
        )
        workflowId = execution?.workflow_id || ''
      } else if (item.resource_type === 'task') {
        const task = await api(
          `/api/tasks/${encodeURIComponent(item.resource_id)}`,
        )
        workflowId = task?.workflow_id || ''
      }
      let workflow = workflows.find((entry) => entry.id === workflowId)
      if (!workflow && workflowId) {
        workflow = await api(`/api/workflows/${encodeURIComponent(workflowId)}`)
      }
      setSelectedWorkflowName(workflow?.name || '')
    } catch {
      setSelectedWorkflowName('')
    } finally {
      setWorkflowNameLoading(false)
    }
    if (!item.read_at) {
      try {
        await markRead(item.id)
        setSelectedNotification({ ...item, read_at: new Date().toISOString() })
      } catch {
        // Keep the detail view available even if marking it read fails.
      }
    }
  }
  return (
    <section className="reference-section">
      {showHeader && (
        <PageHeader
          className="app-page-header"
          eyebrow="YOUR INBOX"
          title="Notifications"
          description="Updates for you across all your workspaces."
        />
      )}
      <div className="notifications-toolbar">
        <div className="filter-tabs">
          {['all', 'unread', 'task', 'execution'].map((item) => (
            <button
              key={item}
              className={filter === item ? 'selected' : ''}
              onClick={() => setFilter(item)}
            >
              {item[0].toUpperCase() + item.slice(1)}
            </button>
          ))}
        </div>
        <button className="text-button" onClick={onReadAll}>
          Mark all as read
        </button>
      </div>
      <div className="notification-list">
        {visibleItems.map((item) => (
          <article
            className={`notification-row ${item.read_at ? '' : 'unread'}`}
            key={item.id}
            role="button"
            tabIndex={0}
            onClick={() => openDetails(item)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                openDetails(item)
              }
            }}
          >
            <span className="notification-mark">
              <Icon
                name={
                  item.kind.includes('Execution')
                    ? 'clock'
                    : item.kind.includes('Task')
                      ? 'grid'
                      : 'spark'
                }
              />
            </span>
            <div>
              <strong>{humanizeKind(item.kind)}</strong>
              <p>
                {item.resource_type.replaceAll('_', ' ')} · {item.resource_id}
              </p>
              {showHeader && (
                <small className="notification-workspace-name">
                  {workspaces.find(
                    (workspace) => workspace.id === item.workspace_id,
                  )?.name || 'Workspace'}
                </small>
              )}
              <small className="notification-timestamp">
                {formatDate(item.created_at)} · {formatTime(item.created_at)}
              </small>
            </div>
            {!item.read_at && <span className="unread-dot" />}
          </article>
        ))}
        {!items.length && (
          <div className="reference-empty">
            You're all caught up. New notifications will appear here.
          </div>
        )}
      </div>
      {items.length > pageSize && (
        <Pagination
          page={page}
          pageCount={pageCount}
          onPageChange={setPage}
          ariaLabel="Notification pages"
          className="notification-pagination"
          caption={`Showing ${(page - 1) * pageSize + 1} to ${Math.min(page * pageSize, items.length)} of ${items.length} notifications`}
        />
      )}
      {selectedNotification && (
        <DialogShell
          title={humanizeKind(selectedNotification.kind)}
          onClose={() => setSelectedNotification(null)}
        >
          <div className="notification-detail">
            <dl>
              <div>
                <dt>Type</dt>
                <dd>{humanizeKind(selectedNotification.kind)}</dd>
              </div>
              <div>
                <dt>Resource</dt>
                <dd>
                  {selectedNotification.resource_type.replaceAll('_', ' ')}
                </dd>
              </div>
              <div>
                <dt>Workflow</dt>
                <dd>
                  {workflowNameLoading
                    ? 'Loading…'
                    : selectedWorkflowName || '-'}
                </dd>
              </div>
              <div>
                <dt>Resource ID</dt>
                <dd>
                  <code>{selectedNotification.resource_id}</code>
                </dd>
              </div>
              <div>
                <dt>Workspace</dt>
                <dd>
                  {workspaces.find(
                    (workspace) =>
                      workspace.id === selectedNotification.workspace_id,
                  )?.name || 'Unavailable'}
                </dd>
              </div>
              <div>
                <dt>Workspace ID</dt>
                <dd>
                  <code>{selectedNotification.workspace_id}</code>
                </dd>
              </div>
              <div>
                <dt>Date and time</dt>
                <dd>
                  {formatDate(selectedNotification.created_at)} ·{' '}
                  {formatTime(selectedNotification.created_at)}
                </dd>
              </div>
              <div>
                <dt>Status</dt>
                <dd>{selectedNotification.read_at ? 'Read' : 'Unread'}</dd>
              </div>
            </dl>
          </div>
        </DialogShell>
      )}
    </section>
  )
}
