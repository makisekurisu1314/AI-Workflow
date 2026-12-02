import React, { useEffect, useState } from 'react'
import { api } from '../api'
import { formatDateTime } from '../utils/format'
import { FormFeedback } from './FormFeedback'
import { Icon } from './Icon'

const statuses = {
  processing: 'Processing',
  accepted: 'Accepted',
  ignored: 'Ignored',
  rejected: 'Rejected',
  failed: 'Failed',
}

const reasons = {
  execution_queued: 'A new execution was queued.',
  duplicate_delivery: 'This delivery matched an existing execution. No new run was started.',
  ping: 'This was a GitHub connection check.',
  event_filtered: 'The event did not match the allowed events for this webhook.',
  trigger_unavailable: 'The webhook or workflow trigger was disabled or unavailable.',
  authentication_failed: 'The webhook secret or signature could not be verified.',
  invalid_json: 'The request body was not valid JSON.',
  invalid_event_header: 'The provider event header was missing or invalid.',
  invalid_delivery_id: 'The request did not include a valid delivery ID.',
  invalid_input_mapping: 'The request body could not be mapped to workflow inputs.',
  input_contract_mismatch: 'The mapped values did not match the workflow input fields.',
  dispatch_conflict: 'A conflicting delivery or a trigger change prevented the run from starting.',
  dispatch_interrupted: 'Processing was interrupted before a workflow run was queued. Resend the same webhook event from its source.',
  dispatch_failed: 'The workflow could not be started with the current configuration.',
  execution_capacity: 'The workspace reached its active execution limit.',
  resource_unavailable: 'A resource needed to start the workflow was unavailable.',
  storage_or_executor_unavailable: 'The service could not queue the workflow execution.',
}

function executionLabel(delivery) {
  if (delivery.reason === 'duplicate_delivery') return 'Existing execution'
  if (delivery.reason === 'execution_queued') return 'New execution queued'
  if (delivery.execution_id) return 'Execution linked'
  return delivery.status === 'processing' ? 'Waiting for result' : 'No execution started'
}

export function WorkflowWebhookDeliveries({ workflowId, currentVersion, webhooks, loadVersion, onOpenExecution, revision }) {
  const [status, setStatus] = useState('')
  const [before, setBefore] = useState(null)
  const [refresh, setRefresh] = useState(0)
  const [page, setPage] = useState(null)
  const [latestRevision, setLatestRevision] = useState(revision)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState(null)
  const [detail, setDetail] = useState(null)
  const root = `/api/workflows/${encodeURIComponent(workflowId)}`
  const listRevision = before ? undefined : revision
  const detailRevision = selected?.status === 'processing' ? revision : undefined

  useEffect(() => {
    const controller = new AbortController()
    const query = new URLSearchParams({ limit: '20' })
    if (status) query.set('status', status)
    if (before) query.set('before', before)
    setLoading(true)
    setError('')
    api(`${root}/webhook-deliveries?${query}`, { signal: controller.signal })
      .then(({ items, next_cursor }) => {
        if (controller.signal.aborted) return
        setPage((current) => ({ items: before ? [...(current?.items || []), ...items] : items, next: next_cursor }))
        if (!before) setLatestRevision(listRevision)
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(cause.message || 'Could not load webhook deliveries.')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [root, status, before, refresh, listRevision])

  useEffect(() => {
    if (!selected) return
    const controller = new AbortController()
    const { id, node_id } = selected
    const path = `${root}/triggers/${encodeURIComponent(node_id)}/deliveries/${encodeURIComponent(id)}`
    api(path, { signal: controller.signal })
      .then(async (record) => {
        if (controller.signal.aborted) return
        setDetail({ id, record })
        const snapshot = await loadVersion(record.version).catch(() => null)
        if (controller.signal.aborted) return
        const name = snapshot?.nodes?.find((node) => node.id === record.node_id)?.name
        if (name) setDetail({ id, record, name })
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setDetail({ id, error: cause.message || 'Could not load delivery details.' })
      })
    return () => controller.abort()
  }, [root, selected, loadVersion, detailRevision])

  function resetList() {
    setBefore(null)
    setSelected(null)
    setDetail(null)
    setPage(null)
    setLoading(true)
  }

  return (
    <>
      <div className="workflow-activity-toolbar webhook-delivery-toolbar">
        <label className="form-field">
          Status
          <select className="form-control form-control-compact" value={status} onChange={(event) => {
            resetList()
            setStatus(event.target.value)
          }}>
            <option value="">All statuses</option>
            {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        {before && revision !== latestRevision && (
          <button className="workflow-test-recovery-link" type="button" onClick={resetList}>Show latest deliveries</button>
        )}
      </div>
      <div className="workflow-activity-content" role="region" aria-label="Webhook deliveries" tabIndex={0}>
        <FormFeedback error={error} />
        {loading && !page && <p className="workflow-activity-message muted">Loading webhook deliveries…</p>}
        {!loading && !error && !page?.items.length && (
          <p className="workflow-activity-message muted">{status ? 'No deliveries match this status.' : 'No webhook deliveries recorded yet.'}</p>
        )}
        <ul className="workflow-activity-list">
          {page?.items.map((delivery) => {
            const expanded = selected?.id === delivery.id
            const current = expanded && detail?.id === delivery.id ? detail : null
            const record = current?.record || delivery
            const name = current?.name || (delivery.version === currentVersion && webhooks.find((node) => node.id === delivery.node_id)?.name)
            const provider = { github: 'GitHub', gitlab: 'GitLab', json: 'JSON' }[delivery.provider] || 'Webhook'
            return (
              <li key={delivery.id}>
                <button type="button" className="workflow-activity-row webhook-delivery-row" aria-expanded={expanded}
                  onClick={() => { setDetail(null); setSelected(expanded ? null : delivery) }}>
                  <span className="workflow-activity-copy">
                    <span className="workflow-version-title">
                      <strong>{name || `${provider} webhook`}</strong>
                      <span className="webhook-delivery-status" data-status={record.status}>{statuses[record.status]}</span>
                    </span>
                    <small>{executionLabel(record)}{record.reason && !record.execution_id && reasons[record.reason] && ` · ${reasons[record.reason]}`}</small>
                  </span>
                  <time dateTime={record.received_at}>{formatDateTime(record.received_at)}</time>
                  <Icon name="chevron" size={14} />
                </button>
                {expanded && (
                  <div className="webhook-delivery-details">
                    {!current && <p role="status">Loading delivery details…</p>}
                    <FormFeedback error={current?.error} />
                    {current?.record && (
                      <>
                        <p>{reasons[record.reason] || executionLabel(record)}</p>
                        <dl>
                          <dt>Provider</dt><dd>{provider}</dd>
                          <dt>Published version</dt><dd>{record.version}</dd>
                          <dt>Received</dt><dd>{formatDateTime(record.received_at)}</dd>
                          {record.finished_at && <><dt>Processed</dt><dd>{formatDateTime(record.finished_at)}</dd></>}
                        </dl>
                        {record.execution_id && <button className="button button-outline button-compact" type="button"
                          onClick={() => onOpenExecution({ id: record.execution_id, version: record.version })}>View execution</button>}
                        <details>
                          <summary>Technical details</summary>
                          <dl>
                            <dt>Delivery ID</dt><dd><code>{record.id}</code></dd>
                            <dt>Webhook node ID</dt><dd><code>{record.node_id}</code></dd>
                            {record.execution_id && <><dt>Execution ID</dt><dd><code>{record.execution_id}</code></dd></>}
                            {record.reason && <><dt>Reason code</dt><dd><code>{record.reason}</code></dd></>}
                            <dt>Webhook revision</dt><dd>{record.node_revision}</dd>
                            <dt>Retained until</dt><dd>{formatDateTime(record.expires_at)}</dd>
                          </dl>
                        </details>
                      </>
                    )}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
        {page?.next && <button className="button button-outline button-compact webhook-delivery-older" type="button"
          disabled={loading} onClick={() => {
            if (before === page.next) setRefresh((current) => current + 1)
            else setBefore(page.next)
          }}>{loading ? 'Loading…' : 'Load older deliveries'}</button>}
      </div>
    </>
  )
}
