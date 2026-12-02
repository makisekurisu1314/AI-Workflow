import { FilterCheckbox } from '../components/FilterCheckbox'
import { FormFeedback } from '../components/FormFeedback'
import React, { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { Icon } from '../components/Icon'
import { DialogShell } from '../components/DialogShell'
import { Pagination } from '../components/Pagination'
import { PageHeader } from '../components/PageHeader'
import { formatDate, formatTime, humanizeKind } from '../utils/format'
import { activityDetail } from '../utils/activityDetails'
import { useServerPage } from '../hooks/useServerPage'

const pageSize = 5
const emptyWorkflows = []
const notificationTypes = [
  'execution_cancelled', 'execution_completed', 'execution_failed',
  'task_approved', 'task_assigned', 'task_cancelled', 'task_changes_requested',
  'task_due_soon', 'task_overdue', 'task_review_assigned', 'task_review_unassigned',
  'task_submitted', 'task_unassigned', 'task_updated', 'workspace_invitation_declined',
  'workspace_invitation_revoked', 'workspace_invited', 'workspace_member_joined',
  'workspace_member_left', 'workspace_member_removed', 'workspace_ownership_transferred',
  'workspace_role_changed',
]

function fetchResource(cache, path, select) {
  if (!cache.has(path)) {
    cache.set(path, api(path).then(select).catch((error) => {
      cache.delete(path)
      throw error
    }))
  }
  return cache.get(path)
}

async function notificationNames(item, workflows, cache, includeTaskWorkflow = false) {
  const id = encodeURIComponent(item.resource_id)
  let taskName = ''
  let workflowId = item.resource_type === 'workflow' ? item.resource_id : ''
  if (item.resource_type === 'task') {
    const task = await fetchResource(cache, `/api/tasks/${id}`, (result) => ({
      title: result?.title, workflow_id: result?.workflow_id,
    }))
    taskName = task?.title || ''
    if (includeTaskWorkflow) workflowId = task?.workflow_id
  } else if (item.resource_type === 'execution') {
    workflowId = await fetchResource(cache, `/api/executions/${id}`, (execution) => execution?.workflow_id)
  }
  const workflowName = workflowId && (workflows.find((entry) => entry.id === workflowId)?.name
    || await fetchResource(cache, `/api/workflows/${encodeURIComponent(workflowId)}`, (workflow) => workflow?.name).catch(() => ''))
  return { taskName, workflowName: workflowName || '' }
}

export function NotificationsPage({
  workspaceId,
  workflows = emptyWorkflows,
  workspaces = [],
  showHeader = false,
  reload,
  revision = 0,
  liveRevision = 0,
  onReadAll,
}) {
  const [typeFilter, setTypeFilter] = useState('all')
  const [readFilter, setReadFilter] = useState('all')
  const [timeFilter, setTimeFilter] = useState('all')
  const [page, setPage] = useState(1)
  const [selectedNotification, setSelectedNotification] = useState(null)
  const [selectedWorkflowName, setSelectedWorkflowName] = useState('')
  const [selectedTaskName, setSelectedTaskName] = useState('')
  const detailRequest = useRef(null)
  const resourceRequests = useRef(new Map())
  const [listNames, setListNames] = useState({})
  const [workflowNameLoading, setWorkflowNameLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [emptyPageSelected, setEmptyPageSelected] = useState(false)
  const query = new URLSearchParams()
  if (workspaceId) query.set('workspace_id', workspaceId)
  if (typeFilter !== 'all') query.set('kind', typeFilter)
  if (readFilter !== 'all') query.set('read', String(readFilter === 'read'))
  if (timeFilter !== 'all') query.set('period', timeFilter)
  const path = query.size ? `/api/notifications?${query}` : '/api/notifications'
  const cacheRevision = `${revision}:${page === 1 ? liveRevision : 0}`
  const { items: visibleItems, total, loading, error: listError } = useServerPage(path, page, pageSize, cacheRevision)
  const pageCount = Math.max(1, Math.ceil(total / pageSize))
  useEffect(() => {
    let active = true
    for (const item of visibleItems) {
      if (!['task', 'execution'].includes(item.resource_type)) continue
      notificationNames(item, workflows, resourceRequests.current)
        .then(({ taskName, workflowName }) => {
          if (!active) return
          const name = taskName || workflowName
          if (name) setListNames((current) => current[item.id] === name ? current : { ...current, [item.id]: name })
        })
        .catch(() => {})
    }
    return () => { active = false }
  }, [visibleItems, workflows])
  useEffect(() => {
    setSelectedIds(new Set())
    setEmptyPageSelected(false)
  }, [typeFilter, readFilter, timeFilter])
  useEffect(() => {
    if (!loading && !listError) setPage((current) => Math.min(current, pageCount))
  }, [loading, listError, pageCount])
  async function markRead(id) {
    await api(`/api/notifications/${encodeURIComponent(id)}/read`, {
      method: 'PUT',
    })
    await reload()
  }
  async function openDetails(item) {
    const request = {}
    detailRequest.current = request
    setSelectedNotification(item)
    setDetailError('')
    setSelectedWorkflowName('')
    setSelectedTaskName('')
    setWorkflowNameLoading(true)
    try {
      const detail = await api(
        `/api/notifications/${encodeURIComponent(item.id)}`,
      )
      if (detailRequest.current !== request) return
      setSelectedNotification(detail)
      const { taskName, workflowName } = await notificationNames(item, workflows, resourceRequests.current, true)
      if (detailRequest.current === request) {
        setSelectedTaskName(taskName)
        setSelectedWorkflowName(workflowName)
      }
    } catch (error) {
      if (detailRequest.current === request && ![403, 404].includes(error.status)) {
        setDetailError(error.message || 'Could not load notification details.')
      }
    } finally {
      if (detailRequest.current === request) setWorkflowNameLoading(false)
    }
    if (!item.read_at) {
      try {
        await markRead(item.id)
        if (detailRequest.current === request) {
          setSelectedNotification((current) => current && ({ ...current, read_at: new Date().toISOString() }))
        }
      } catch {
        // Keep the detail view available even if marking it read fails.
      }
    }
  }

  function closeDetails() {
    detailRequest.current = null
    setSelectedNotification(null)
  }

  async function deleteSelected() {
    if (!selectedNotification || deleting) return
    setDeleting(true)
    setDetailError('')
    try {
      await api(
        `/api/notifications/${encodeURIComponent(selectedNotification.id)}`,
        { method: 'DELETE' },
      )
      closeDetails()
      await reload()
    } catch (error) {
      setDetailError(error.message)
    } finally {
      setDeleting(false)
    }
  }

  const allVisibleSelected =
    visibleItems.length > 0
      ? visibleItems.every((item) => selectedIds.has(item.id))
      : emptyPageSelected
  function toggleNotification(id) {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  function toggleVisible(event) {
    const checked = event.target.checked
    setEmptyPageSelected(checked)
    setSelectedIds((current) => {
      const next = new Set(current)
      if (checked) visibleItems.forEach((item) => next.add(item.id))
      else visibleItems.forEach((item) => next.delete(item.id))
      return next
    })
  }
  async function deleteSelectedMany() {
    if (!selectedIds.size || deleting) return
    setDeleting(true)
    setDetailError('')
    try {
      await Promise.all(
        [...selectedIds].map((id) =>
          api(`/api/notifications/${encodeURIComponent(id)}`, {
            method: 'DELETE',
          }),
        ),
      )
      setSelectedIds(new Set())
      setEmptyPageSelected(false)
      await reload()
    } catch (cause) {
      setDetailError(
        cause.message || 'Could not delete selected notifications.',
      )
    } finally {
      setDeleting(false)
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
        <div className="notification-filters">
          <label className="form-field">
            Type
            <select
              className="form-control form-control-compact"
              value={typeFilter}
              onChange={(event) => {
                setTypeFilter(event.target.value)
                setPage(1)
              }}
            >
              <option value="all">All types</option>
              {notificationTypes.map((type) => (
                <option key={type} value={type}>
                  {humanizeKind(type)}
                </option>
              ))}
            </select>
          </label>
          <label className="form-field">
            Status
            <select
              className="form-control form-control-compact"
              value={readFilter}
              onChange={(event) => {
                setReadFilter(event.target.value)
                setPage(1)
              }}
            >
              <option value="all">All</option>
              <option value="unread">Unread</option>
              <option value="read">Read</option>
            </select>
          </label>
          <label className="form-field">
            Time
            <select
              className="form-control form-control-compact"
              value={timeFilter}
              onChange={(event) => {
                setTimeFilter(event.target.value)
                setPage(1)
              }}
            >
              <option value="all">Any time</option>
              <option value="day">Last 24 hours</option>
              <option value="week">Last 7 days</option>
              <option value="month">Last 30 days</option>
            </select>
          </label>
        </div>
        <div className="notification-bulk-actions">
          <label>
            <FilterCheckbox
              checked={allVisibleSelected}
              onChange={toggleVisible}
              aria-label="Select all notifications on this page"
            />
            Select all on page
          </label>
          {selectedIds.size > 0 && (
            <button
              className="button button-danger button-compact"
              type="button"
              disabled={deleting}
              onClick={deleteSelectedMany}
            >
              {deleting ? 'Deleting…' : `Delete selected (${selectedIds.size})`}
            </button>
          )}
          <button className="text-button" onClick={onReadAll}>
            Mark all as read
          </button>
        </div>
      </div>
      <div className={`notification-list${pageCount > 1 ? ' is-paginated' : ''}`} style={{ '--notification-page-size': pageSize }}>
        {visibleItems.map((item) => {
          const detail = listNames[item.id] || activityDetail(item, { workflows, workspace: workspaces.find((workspace) => workspace.id === item.workspace_id) })
          return (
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
            <FilterCheckbox
              className="notification-select"
              checked={selectedIds.has(item.id)}
              onChange={() => toggleNotification(item.id)}
              onClick={(event) => event.stopPropagation()}
              aria-label={`Select ${humanizeKind(item.kind)}`}
            />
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
            <div className="notification-row-copy">
              <strong>{humanizeKind(item.kind)}</strong>
              <p title={detail}>{detail}</p>
              {showHeader && (
                <small className="notification-workspace-name">
                  {workspaces.find(
                    (workspace) => workspace.id === item.workspace_id,
                  )?.name || 'Workspace'}
                </small>
              )}

              <small className="notification-timestamp">
                · {formatDate(item.created_at)} · {formatTime(item.created_at)}
              </small>
            </div>
            {!item.read_at && <span className="unread-dot" />}
          </article>
          )
        })}
        {listError && <FormFeedback error={listError} />}
        {loading && !visibleItems.length && <div className="reference-empty" role="status">Loading notifications…</div>}
        {!loading && !listError && !visibleItems.length && (
          <div className="reference-empty">
            You're all caught up. New notifications will appear here.
          </div>
        )}
      </div>
      {pageCount > 1 && (
        <Pagination
          page={page}
          pageCount={pageCount}
          onPageChange={setPage}
          ariaLabel="Notification pages"
          className="notification-pagination"
          caption={`Showing ${(page - 1) * pageSize + 1} to ${Math.min(page * pageSize, total)} of ${total} notifications`}
        />
      )}
      {selectedNotification && (
        <DialogShell
          title={humanizeKind(selectedNotification.kind)}
          onClose={closeDetails}
        >
          <div className="notification-detail">
            <FormFeedback error={detailError} />
            <dl>
              <div>
                <dt>{selectedTaskName ? 'Task' : 'Resource'}</dt>
                <dd>
                  {selectedTaskName || humanizeKind(selectedNotification.resource_type)}
                </dd>
              </div>
              {(selectedWorkflowName || (workflowNameLoading && ['task', 'execution', 'workflow'].includes(selectedNotification.resource_type))) && (
                <div>
                  <dt>Workflow</dt>
                  <dd>{selectedWorkflowName || 'Loading…'}</dd>
                </div>
              )}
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
            <details>
              <summary>Reference IDs</summary>
              <dl>
                <div><dt>Resource ID</dt><dd><code>{selectedNotification.resource_id}</code></dd></div>
                <div><dt>Workspace ID</dt><dd><code>{selectedNotification.workspace_id}</code></dd></div>
              </dl>
            </details>
            <div className="modal-actions">
              <button
                className="button button-danger button-compact"
                type="button"
                disabled={deleting}
                onClick={deleteSelected}
              >
                {deleting ? 'Deleting…' : 'Delete notification'}
              </button>
            </div>
          </div>
        </DialogShell>
      )}
    </section>
  )
}
