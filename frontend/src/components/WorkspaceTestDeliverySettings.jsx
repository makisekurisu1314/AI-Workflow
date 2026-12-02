import React, { useEffect, useState } from 'react'
import { api } from '../api'
import { FormFeedback } from './FormFeedback'

function formValues(targets) {
  return { email: targets.email || '', discord_channel: targets.discord_channel || '' }
}

export function WorkspaceTestDeliverySettings({ workspaceId }) {
  const [targets, setTargets] = useState(null)
  const [saved, setSaved] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const path = `/api/workspaces/${encodeURIComponent(workspaceId)}/test-delivery`

  useEffect(() => {
    const controller = new AbortController()
    api(path, { signal: controller.signal })
      .then((value) => {
        if (controller.signal.aborted) return
        const fields = formValues(value)
        setTargets(fields)
        setSaved(fields)
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message)
      })
    return () => controller.abort()
  }, [path])

  function change(field, value) {
    setTargets((current) => ({ ...current, [field]: value }))
    setNotice('')
    setError('')
  }

  async function save(event) {
    event.preventDefault()
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const updated = await api(path, {
        method: 'PUT',
        body: JSON.stringify({
          email: targets.email.trim() || null,
          discord_channel: targets.discord_channel.trim() || null,
        }),
      })
      const fields = formValues(updated)
      setTargets(fields)
      setSaved(fields)
      setNotice('Test destinations saved.')
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  const changed = targets && (
    targets.email.trim() !== saved?.email || targets.discord_channel.trim() !== saved?.discord_channel
  )

  return (
    <form className="reference-card create-form settings-form workspace-settings-card" onSubmit={save}>
      <div className="workspace-test-delivery-heading">
        <h3 className="workspace-settings-heading">Test delivery</h3>
        <p className="muted">Approved destinations for tests using saved connections.</p>
      </div>
      {targets ? (
        <>
          <label className="form-field">
            Test email address
            <input className="form-control" type="email" maxLength={254} disabled={saving}
              value={targets.email} placeholder="qa@example.com"
              onChange={(event) => change('email', event.target.value)} />
          </label>
          <label className="form-field">
            Test Discord channel ID
            <input className="form-control" inputMode="numeric" pattern="[0-9]{1,20}" maxLength={20} disabled={saving}
              value={targets.discord_channel} onChange={(event) => change('discord_channel', event.target.value)} />
          </label>
        </>
      ) : !error && <span className="muted" role="status">Loading test destinations…</span>}
      <FormFeedback error={error} notice={notice} />
      {targets && (
        <div className="workspace-settings-actions">
          <button className="button button-primary button-compact" disabled={saving || !changed}>
            {saving ? 'Saving…' : 'Save test destinations'}
          </button>
        </div>
      )}
    </form>
  )
}
