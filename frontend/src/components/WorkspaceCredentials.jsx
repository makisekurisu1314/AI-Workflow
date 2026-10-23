import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import { DialogShell } from './DialogShell'

const credentialServices = {
  discord: {
    label: 'Discord bot',
    kind: 'api_key',
    secretLabel: 'Bot token',
    prefix: 'Discord:',
  },
  github: {
    label: 'GitHub access token',
    kind: 'bearer_token',
    secretLabel: 'Access token',
    prefix: 'GitHub:',
  },
  ntfy: {
    label: 'ntfy access token',
    kind: 'bearer_token',
    secretLabel: 'Access token',
    prefix: 'ntfy:',
  },
  ai: {
    label: 'AI provider API key',
    kind: 'bearer_token',
    secretLabel: 'Provider API key',
    prefix: 'AI:',
  },
}

export default function WorkspaceCredentials({ workspaceId, canManage }) {
  const [credentials, setCredentials] = useState([])
  const [aiConnections, setAiConnections] = useState([])
  const [aiProviders, setAiProviders] = useState([])
  const [aiDefaults, setAiDefaults] = useState(null)
  const [platformDefault, setPlatformDefault] = useState(null)
  const [service, setService] = useState('discord')
  const [name, setName] = useState('')
  const [secret, setSecret] = useState('')
  const [aiName, setAiName] = useState('')
  const [aiProviderId, setAiProviderId] = useState('')
  const [aiModel, setAiModel] = useState('')
  const [aiCredentialId, setAiCredentialId] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [savingAi, setSavingAi] = useState(false)
  const [deletingId, setDeletingId] = useState('')
  const [credentialToDelete, setCredentialToDelete] = useState(null)
  const [aiConnectionToDisable, setAiConnectionToDisable] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [rows, aiRows, providerData, defaults] = await Promise.all([
        api(
          `/api/workspaces/${encodeURIComponent(workspaceId)}/credentials?limit=100`,
        ),
        api(
          `/api/workspaces/${encodeURIComponent(workspaceId)}/ai/connections`,
        ).catch(() => []),
        api('/api/ai/providers').catch(() => ({ providers: [] })),
        api(
          `/api/workspaces/${encodeURIComponent(workspaceId)}/ai/defaults`,
        ).catch(() => null),
      ])
      setCredentials(rows || [])
      setAiConnections(aiRows || [])
      setAiProviders(providerData?.providers || [])
      setAiDefaults(defaults)
      setPlatformDefault(providerData?.platform_default || null)
      setError('')
    } catch (err) {
      setCredentials([])
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [workspaceId])

  useEffect(() => {
    load()
  }, [load])

  const selectedProvider = aiProviders.find(
    (provider) => provider.id === aiProviderId,
  )
  const bearerCredentials = credentials.filter(
    (item) => item.kind === 'bearer_token' && item.name?.startsWith('AI:'),
  )
  const services = useMemo(() => Object.entries(credentialServices), [])

  useEffect(() => {
    if (!selectedProvider?.models?.length) {
      setAiModel('')
      return
    }
    setAiModel((current) =>
      selectedProvider.models.includes(current)
        ? current
        : selectedProvider.models[0],
    )
  }, [selectedProvider])

  async function createCredential(event) {
    event.preventDefault()
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const config = credentialServices[service]
      const cleanName = name.trim()
      const savedName = `${config.prefix} ${cleanName}`.slice(0, 100)
      await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/credentials`,
        {
          method: 'POST',
          body: JSON.stringify({ name: savedName, kind: config.kind, secret }),
        },
      )
      setSecret('')
      setName('')
      setNotice(
        `${config.label} saved securely. Choose it in the matching workflow node.`,
      )
      await load()
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  async function createAiConnection(event) {
    event.preventDefault()
    setSavingAi(true)
    setError('')
    setNotice('')
    try {
      const saved = await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/ai/connections`,
        {
          method: 'POST',
          body: JSON.stringify({
            name: aiName.trim(),
            provider: aiProviderId,
            model: aiModel,
            credential_id: selectedProvider?.requires_auth
              ? aiCredentialId || null
              : null,
            enabled: true,
          }),
        },
      )
      setAiName('')
      setAiCredentialId('')
      setNotice(
        `AI connection "${saved.name}" saved. You can set it as the workspace default below.`,
      )
      await load()
    } catch (err) {
      setError(err.message)
    } finally {
      setSavingAi(false)
    }
  }

  async function setDefaultAiConnection(connectionId) {
    setSavingAi(true)
    setError('')
    setNotice('')
    try {
      const current = await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/ai/defaults`,
      )
      const updated = await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/ai/defaults`,
        {
          method: 'PUT',
          body: JSON.stringify({
            connection_id: connectionId || null,
            platform_enabled: connectionId ? current.platform_enabled : true,
            revision: current.revision,
          }),
        },
      )
      setAiDefaults(updated)
      const selected = aiConnections.find((item) => item.id === connectionId)
      setNotice(
        connectionId
          ? `"${selected?.name || 'AI connection'}" is now the workspace default.`
          : 'The platform AI provider is now the workspace default.',
      )
    } catch (err) {
      setError(err.message)
    } finally {
      setSavingAi(false)
    }
  }

  async function copyId(id) {
    try {
      await navigator.clipboard.writeText(id)
      setNotice('Connection ID copied.')
    } catch {
      setError(
        'Could not access the clipboard. Select and copy the ID from the list.',
      )
    }
  }

  async function deleteCredential(item) {
    if (!item) return
    setDeletingId(item.id)
    setError('')
    setNotice('')
    try {
      await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/credentials/${encodeURIComponent(item.id)}`,
        {
          method: 'DELETE',
          body: JSON.stringify({
            confirmation: 'DELETE',
            revision: item.revision,
          }),
        },
      )
      setNotice(`"${item.name}" deleted.`)
      await load()
    } catch (err) {
      setError(err.message)
    } finally {
      setDeletingId('')
      setCredentialToDelete(null)
    }
  }

  async function disableAiConnection(item) {
    if (!item) return
    setSavingAi(true)
    setError('')
    setNotice('')
    try {
      await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/ai/connections/${encodeURIComponent(item.id)}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            name: item.name,
            provider: item.provider,
            model: item.model,
            credential_id: item.credential_id || null,
            enabled: false,
            revision: item.revision,
          }),
        },
      )
      setNotice(`"${item.name}" disabled.`)
      await load()
    } catch (err) {
      setError(err.message)
    } finally {
      setSavingAi(false)
      setAiConnectionToDisable(null)
    }
  }

  return (
    <section className="reference-section workspace-credentials-page">
      <div className="workspace-credentials-layout">
        {canManage && (
          <form
            className="reference-card create-form settings-form service-connection-form"
            onSubmit={createCredential}
          >
            <h3>Add service connection</h3>
            <p className="muted credentials-intro">
              Discord, GitHub, ntfy, and AI provider tokens use the same secure
              input field. The connection type controls how the token is stored.
            </p>
            <label>
              Connection type
              <select
                value={service}
                onChange={(event) => setService(event.target.value)}
              >
                {services.map(([value, config]) => (
                  <option value={value} key={value}>
                    {config.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Connection name
              <input
                required
                maxLength={90}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="For example, Team bot"
              />
            </label>
            <label>
              {credentialServices[service].secretLabel}
              <input
                required
                type="password"
                autoComplete="new-password"
                value={secret}
                onChange={(event) => setSecret(event.target.value)}
              />
            </label>
            <button
              className="button button-primary"
              disabled={saving || !secret.trim()}
            >
              {saving ? 'Saving...' : 'Save connection'}
            </button>
          </form>
        )}

        <div className="reference-card credentials-list-card">
          <h3>Service connections</h3>
          {loading ? (
            <p className="muted">Loading connections...</p>
          ) : credentials.length ? (
            <div className="credential-list">
              {credentials.map((item) => (
                <div className="credential-row" key={item.id}>
                  <div>
                    <strong>{item.name}</strong>
                    <small>
                      {item.kind} · ID: <code>{item.id}</code>
                    </small>
                  </div>
                  <div className="credential-row-actions">
                    <button
                      className="button button-subtle"
                      type="button"
                      onClick={() => copyId(item.id)}
                    >
                      Copy ID
                    </button>
                    {canManage && (
                      <button
                        className="button button-subtle credential-delete-button"
                        type="button"
                        disabled={Boolean(deletingId)}
                        onClick={() => setCredentialToDelete(item)}
                      >
                        {deletingId === item.id ? 'Deleting...' : 'Delete'}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="muted">No saved connections yet.</p>
          )}
        </div>
      </div>

      <div className="workspace-credentials-layout credentials-ai-layout">
        {canManage && aiProviders.length > 0 && (
          <form
            className="reference-card create-form settings-form"
            onSubmit={createAiConnection}
          >
            <h3>Add AI connection</h3>
            <p className="muted credentials-intro">
              AI nodes need a provider and model. For authenticated providers,
              first save an AI provider API key above.
            </p>
            <label>
              Provider
              <select
                required
                value={aiProviderId}
                onChange={(event) => setAiProviderId(event.target.value)}
              >
                <option value="">Choose a provider</option>
                {aiProviders.map((provider) => (
                  <option value={provider.id} key={provider.id}>
                    {provider.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Connection name
              <input
                required
                maxLength={100}
                value={aiName}
                onChange={(event) => setAiName(event.target.value)}
                placeholder="For example, Team AI"
              />
            </label>
            <label>
              Model
              <select
                required
                value={aiModel}
                onChange={(event) => setAiModel(event.target.value)}
                disabled={!selectedProvider?.models?.length}
              >
                <option value="">Choose a model</option>
                {selectedProvider?.models?.map((model) => (
                  <option value={model} key={model}>
                    {model}
                  </option>
                ))}
              </select>
            </label>
            {selectedProvider?.requires_auth && (
              <label>
                Saved AI provider key
                <select
                  required
                  value={aiCredentialId}
                  onChange={(event) => setAiCredentialId(event.target.value)}
                >
                  <option value="">Choose a saved key</option>
                  {bearerCredentials.map((item) => (
                    <option value={item.id} key={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
                {!bearerCredentials.length && (
                  <small>Add an AI provider API key above first.</small>
                )}
              </label>
            )}
            <button
              className="button button-primary"
              disabled={
                savingAi ||
                !aiProviderId ||
                !aiModel ||
                (Boolean(selectedProvider?.requires_auth) && !aiCredentialId)
              }
            >
              {savingAi ? 'Saving...' : 'Save AI connection'}
            </button>
          </form>
        )}
        <div className="reference-card credentials-list-card">
          <h3>AI connections</h3>
          {loading ? (
            <p className="muted">Loading connections...</p>
          ) : aiConnections.length || platformDefault?.enabled ? (
            <div className="credential-list">
              {platformDefault?.enabled &&
                (() => {
                  const isDefault = Boolean(
                    aiDefaults?.platform_enabled && !aiDefaults?.connection_id,
                  )
                  return (
                    <div
                      className="credential-row ai-platform-default-row"
                      key="platform-default"
                    >
                      <div>
                        <strong>Platform default</strong>
                        <small>
                          {platformDefault.provider} · {platformDefault.model}
                        </small>
                      </div>
                      <div className="credential-row-actions">
                        {isDefault ? (
                          <span className="credential-default-badge">
                            Default
                          </span>
                        ) : (
                          canManage && (
                            <button
                              className="button button-subtle"
                              type="button"
                              disabled={savingAi || !aiDefaults}
                              onClick={() => setDefaultAiConnection(null)}
                            >
                              Use as default
                            </button>
                          )
                        )}
                      </div>
                    </div>
                  )
                })()}
              {aiConnections.map((item) => (
                <div className="credential-row" key={item.id}>
                  <div>
                    <strong>{item.name}</strong>
                    <small>
                      {item.provider} · {item.model} ·{' '}
                      {item.enabled ? 'Enabled' : 'Disabled'} · ID:{' '}
                      <code>{item.id}</code>
                    </small>
                  </div>
                  <div className="credential-row-actions">
                    {aiDefaults?.connection_id === item.id && (
                      <span className="credential-default-badge">Default</span>
                    )}
                    <button
                      className="button button-subtle"
                      type="button"
                      onClick={() => copyId(item.id)}
                    >
                      Copy ID
                    </button>
                    {canManage &&
                      item.enabled &&
                      aiDefaults?.connection_id !== item.id && (
                        <button
                          className="button button-subtle"
                          type="button"
                          disabled={savingAi || !aiDefaults}
                          onClick={() => setDefaultAiConnection(item.id)}
                        >
                          Use as default
                        </button>
                      )}
                    {canManage &&
                      item.enabled &&
                      aiDefaults?.connection_id !== item.id && (
                        <button
                          className="button button-subtle credential-delete-button"
                          type="button"
                          disabled={savingAi}
                          onClick={() => setAiConnectionToDisable(item)}
                        >
                          Disable
                        </button>
                      )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="muted">No AI connections yet.</p>
          )}
        </div>
      </div>

      {error && (
        <p className="credentials-message is-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="credentials-message" role="status">
          {notice}
        </p>
      )}
      {!canManage && (
        <p className="muted credentials-help">
          You can view saved connections. The credentials.manage permission is
          required to add, delete, or disable them.
        </p>
      )}
      <p className="muted credentials-help">
        Tokens are encrypted when saved and never shown again. Discord uses an
        API key connection; GitHub, ntfy, and AI provider keys use bearer token
        credentials. AI workflow nodes select a saved AI connection, while other
        service nodes select their saved token.
      </p>
      {credentialToDelete && (
        <DialogShell
          title="Delete connection?"
          dialogClassName="workspace-action-dialog credentials-delete-dialog"
          onClose={() => !deletingId && setCredentialToDelete(null)}
        >
          <div className="dialog-content">
            <p>
              Are you sure you want to delete{' '}
              <strong>{credentialToDelete.name}</strong>? Workflows using it may
              stop working.
            </p>
            <div className="dialog-actions">
              <button
                type="button"
                className="button button-subtle"
                onClick={() => setCredentialToDelete(null)}
                disabled={Boolean(deletingId)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button button-danger"
                onClick={() => deleteCredential(credentialToDelete)}
                disabled={Boolean(deletingId)}
              >
                {deletingId ? 'Deleting...' : 'Delete connection'}
              </button>
            </div>
          </div>
        </DialogShell>
      )}
      {aiConnectionToDisable && (
        <DialogShell
          title="Disable AI connection?"
          dialogClassName="workspace-action-dialog credentials-delete-dialog"
          onClose={() => !savingAi && setAiConnectionToDisable(null)}
        >
          <div className="dialog-content">
            <p>
              Are you sure you want to disable{' '}
              <strong>{aiConnectionToDisable.name}</strong>? AI workflow nodes
              using this connection will no longer be able to use it.
            </p>
            <div className="dialog-actions">
              <button
                type="button"
                className="button button-subtle"
                onClick={() => setAiConnectionToDisable(null)}
                disabled={savingAi}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button button-danger"
                onClick={() => disableAiConnection(aiConnectionToDisable)}
                disabled={savingAi}
              >
                {savingAi ? 'Disabling...' : 'Disable connection'}
              </button>
            </div>
          </div>
        </DialogShell>
      )}
    </section>
  )
}
