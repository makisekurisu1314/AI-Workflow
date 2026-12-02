import React, { useState } from 'react'
import { FormFeedback } from './FormFeedback'

export function WorkflowWebhookSettings({ workflowId, node, status, canExecute, onSave }) {
  const config = status?.webhook
  const [provider, setProvider] = useState(config?.provider || 'json')
  const [enabled, setEnabled] = useState(Boolean(status?.enabled))
  const [pointer, setPointer] = useState(config?.delivery_id_pointer || '')
  const [events, setEvents] = useState((config?.events || []).join(', '))
  const [mapping, setMapping] = useState(JSON.stringify(config?.input_mapping || {}, null, 2))
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const path = status?.webhook_path || `/api/hooks/${encodeURIComponent(workflowId)}/${encodeURIComponent(node.id)}`

  async function save(rotateSecret) {
    if (busy || (enabled && !canExecute)) return
    let inputMapping
    try {
      inputMapping = JSON.parse(mapping)
      if (!inputMapping || typeof inputMapping !== 'object' || Array.isArray(inputMapping)) throw new Error()
    } catch {
      setError('Payload mapping must be a JSON object.')
      return
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const nextSecret = await onSave(node.id, {
        enabled,
        rotate_secret: rotateSecret,
        webhook: {
          provider,
          delivery_id_pointer: provider === 'json' ? pointer.trim() || null : null,
          events: provider === 'json' ? [] : events.split(',').map((event) => event.trim()).filter(Boolean),
          input_mapping: inputMapping,
        },
      })
      if (nextSecret) setSecret(nextSecret)
      setNotice('Webhook settings saved.')
    } catch (cause) {
      setError(cause.message || 'Could not save webhook settings.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <details className="workflow-webhook-settings">
      <summary>{node.name} · {status?.effective_enabled ? 'Enabled' : status?.enabled ? 'Waiting for automatic triggers' : 'Off'}</summary>
      <form onSubmit={(event) => { event.preventDefault(); void save(false) }}>
        <label className="form-field">Webhook URL
          <input className="form-control form-control-compact" readOnly value={new URL(path, window.location.origin).href} onFocus={(event) => event.target.select()} />
        </label>
        <label className="form-field">Provider
          <select className="form-control" value={provider} onChange={(event) => setProvider(event.target.value)} disabled={busy}>
            <option value="json">JSON</option><option value="github">GitHub</option><option value="gitlab">GitLab</option>
          </select>
        </label>
        {provider === 'json' ? (
          <label className="form-field">Delivery ID JSON pointer (optional)
            <input className="form-control form-control-compact" placeholder="/delivery_id" value={pointer} onChange={(event) => setPointer(event.target.value)} disabled={busy} />
            <small>Send the secret in X-Webhook-Secret and a unique Idempotency-Key, or use the configured delivery ID.</small>
          </label>
        ) : (
          <label className="form-field">Allowed events (optional)
            <input className="form-control form-control-compact" placeholder="Comma-separated event names" value={events} onChange={(event) => setEvents(event.target.value)} disabled={busy} />
          </label>
        )}
        <details>
          <summary>Payload mapping</summary>
          <label className="form-field">Workflow input mapping (JSON)
            <textarea className="form-control" rows={4} spellCheck={false} value={mapping} onChange={(event) => setMapping(event.target.value)} disabled={busy} />
            <small>{'Example: {"invoice_no":{"pointer":"/invoice/id","format":"text","required":true}}'}</small>
          </label>
        </details>
        <label><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} disabled={busy || (!canExecute && !enabled)} /> Enable this webhook</label>
        {!canExecute && <small>Enabling this webhook requires permission to execute workflows.</small>}
        {secret && <label className="form-field">Webhook secret (shown once)
          <input className="form-control form-control-compact" readOnly value={secret} onFocus={(event) => event.target.select()} />
        </label>}
        <FormFeedback error={error} notice={notice} />
        <div className="modal-actions">
          {status && <button className="button button-outline button-compact" type="button" onClick={() => void save(true)} disabled={busy || (enabled && !canExecute)}>Rotate secret</button>}
          <button className="button button-primary button-compact" type="submit" disabled={busy || (enabled && !canExecute)}>{busy ? 'Saving…' : 'Save webhook'}</button>
        </div>
      </form>
    </details>
  )
}
