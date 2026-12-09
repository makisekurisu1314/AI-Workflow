import { ConfirmationDialog } from './ConfirmationDialog'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { listById } from '../services/listById'
import { api } from '../api'
import { LoadingState } from './LoadingState'
import { NodeIcon } from './NodeIcon'
import { useDelayedLoading } from '../hooks/useDelayedLoading'

const accountConnectionProviders = [
  { id: 'google', icon: 'google_sheets' },
  { id: 'microsoft', icon: 'microsoft_365' },
]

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
  hubspot: {
    label: 'HubSpot private app token',
    kind: 'bearer_token',
    secretLabel: 'Private app access token',
    prefix: 'HubSpot:',
  },
  trello: {
    label: 'Trello',
    kind: 'trello',
    secretLabel: 'User Token',
    prefix: 'Trello:',
  },
  zoho: {
    label: 'Zoho OAuth access token',
    kind: 'api_key',
    secretLabel: 'OAuth access token',
    prefix: 'Zoho:',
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

export default function WorkspaceCredentials({ workspaceId, canManage, liveRevision }) {
  const [credentials, setCredentials] = useState([])
  const [oauthProviders, setOauthProviders] = useState(null)
  const [aiConnections, setAiConnections] = useState(null)
  const [aiConnectionsLoading, setAiConnectionsLoading] = useState(true)
  const [aiConnectionsError, setAiConnectionsError] = useState('')
  const aiConnectionsRequest = useRef(null)
  const [aiProviders, setAiProviders] = useState([])
  const [aiDefaults, setAiDefaults] = useState(null)
  const [platformDefault, setPlatformDefault] = useState(null)
  const [service, setService] = useState('discord')
  const [name, setName] = useState('')
  const [secret, setSecret] = useState('')
  const [trelloApiKey, setTrelloApiKey] = useState('')
  const [aiName, setAiName] = useState('')
  const [aiProviderId, setAiProviderId] = useState('')
  const [aiModel, setAiModel] = useState('')
  const [aiCredentialId, setAiCredentialId] = useState('')
  const [loading, setLoading] = useState(true)
  const showLoading = useDelayedLoading(loading)
  const [saving, setSaving] = useState(false)
  const [savingAi, setSavingAi] = useState(false)
  const [connectingProvider, setConnectingProvider] = useState('')
  const [deletingId, setDeletingId] = useState('')
  const [credentialToDelete, setCredentialToDelete] = useState(null)
  const [aiConnectionToDisable, setAiConnectionToDisable] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const loadAiConnections = useCallback(async () => {
    aiConnectionsRequest.current?.abort()
    const controller = new AbortController()
    aiConnectionsRequest.current = controller
    setAiConnectionsLoading(true)
    try {
      const rows = await api(`/api/workspaces/${encodeURIComponent(workspaceId)}/ai/connections`, {
        signal: controller.signal,
      })
      if (!Array.isArray(rows)) throw new Error('The server returned an invalid connection list.')
      if (controller.signal.aborted) return
      setAiConnections(rows)
      setAiConnectionsError('')
    } catch (err) {
      if (controller.signal.aborted) return
      setAiConnectionsError(err.status === 403
        ? 'Your workspace role does not have access to AI connections.'
        : err.message || 'The server did not provide a connection list.')
    } finally {
      if (!controller.signal.aborted) setAiConnectionsLoading(false)
    }
  }, [workspaceId])

  const load = useCallback(async () => {
    setLoading(true)
    const aiRequest = loadAiConnections()
    try {
      const [rows, providerData, defaults, oauthData] =
        await Promise.all([
          listById(`/api/workspaces/${encodeURIComponent(workspaceId)}/credentials`),
          api('/api/ai/providers').catch(() => ({ providers: [] })),
          api(
            `/api/workspaces/${encodeURIComponent(workspaceId)}/ai/defaults`,
          ).catch(() => null),
          api('/api/oauth/providers').catch(() => null),
        ])
      setCredentials(rows || [])
      setAiProviders(providerData?.providers || [])
      setAiDefaults(defaults)
      setPlatformDefault(providerData?.platform_default || null)
      setOauthProviders(Array.isArray(oauthData) ? oauthData : null)
      setError('')
    } catch (err) {
      setCredentials([])
      setError(err.message)
    } finally {
      setLoading(false)
      await aiRequest
    }
  }, [workspaceId, loadAiConnections])

  useEffect(() => {
    void load()
    return () => aiConnectionsRequest.current?.abort()
  }, [load])

  useEffect(() => {
    if (!liveRevision) return undefined
    const controller = new AbortController()
    listById(`/api/workspaces/${encodeURIComponent(workspaceId)}/credentials`, controller.signal)
      .then((items) => { if (!controller.signal.aborted) setCredentials(items) })
      .catch(() => {})
    return () => controller.abort()
  }, [workspaceId, liveRevision])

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
          body: JSON.stringify({
            name: savedName,
            kind: config.kind,
            secret: service === 'trello'
              ? JSON.stringify({ api_key: trelloApiKey.trim(), user_token: secret.trim() })
              : secret,
          }),
        },
      )
      setSecret('')
      setTrelloApiKey('')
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

  async function connectOAuth(provider, existing = null) {
    const label = providerLabel(provider)
    const connectionName = existing?.name || `${label}: Account`

    const popup = window.open(
      'about:blank',
      '_blank',
      'popup,width=640,height=760',
    )
    if (!popup) {
      setError('Allow popups to connect this account.')
      return
    }
    // Keep the popup reference so we can navigate and close it, but prevent
    // the OAuth provider page from controlling this window via window.opener.
    popup.opener = null

    setConnectingProvider(provider)
    setError('')
    setNotice('')
    try {
      const start = await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/oauth/${encodeURIComponent(provider)}/authorizations`,
        {
          method: 'POST',
          body: JSON.stringify({
            name: connectionName.startsWith(`${providerLabel(provider)}:`)
              ? connectionName
              : `${providerLabel(provider)}: ${connectionName}`,
            credential_id: existing?.id || null,
            revision: existing?.revision || null,
          }),
        },
      )
      const authorizationUrl = new URL(start.authorization_url)
      if (authorizationUrl.protocol !== 'https:') {
        throw new Error('The authorization provider returned an insecure URL.')
      }
      popup.location.href = authorizationUrl.href

      const authorizationPath = `/api/workspaces/${encodeURIComponent(workspaceId)}/oauth/authorizations/${encodeURIComponent(start.id)}`
      const deadline = Date.now() + 10 * 60 * 1000
      let completed = false
      while (Date.now() < deadline) {
        await new Promise((resolve) => window.setTimeout(resolve, 1500))
        const status = await api(authorizationPath)
        if (status.status === 'ready') {
          const saved = await api(`${authorizationPath}/complete`, {
            method: 'POST',
          })
          completed = true
          setNotice(
            `${providerLabel(provider)} connected as ${saved.oauth?.account_name || saved.name}.`,
          )
          await load()
          break
        }
        if (['denied', 'failed', 'expired'].includes(status.status)) {
          throw new Error(
            `The ${providerLabel(provider)} authorization was ${status.status}.`,
          )
        }
      }
      if (!completed)
        throw new Error('The authorization expired. Please try again.')
    } catch (err) {
      setError(err.message)
    } finally {
      popup.close()
      setConnectingProvider('')
    }
  }

  function providerLabel(provider) {
    return (
      { github: 'GitHub', google: 'Google Sheets', microsoft: 'Microsoft 365' }[
        provider
      ] || provider
    )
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
      const selected = aiConnections?.find((item) => item.id === connectionId)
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

  async function disconnectOAuth(item) {
    setDeletingId(item.id)
    setError('')
    setNotice('')
    try {
      await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/credentials/${encodeURIComponent(item.id)}/oauth/disconnect`,
        {
          method: 'POST',
          body: JSON.stringify({ revision: item.revision }),
        },
      )
      setNotice(`${item.name} disconnected.`)
      await load()
    } catch (err) {
      setError(err.message)
    } finally {
      setDeletingId('')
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
            <div className="credential-form-heading">
              <h3>Add service connection</h3>
              <p className="muted credentials-intro">Use an API token to connect a service.</p>
            </div>
            <label className="form-field">
              Connection type
              <select className="form-control"
                value={service}
                disabled={saving || Boolean(connectingProvider)}
                onChange={(event) => {
                  setService(event.target.value)
                  setSecret('')
                  setTrelloApiKey('')
                }}
              >
                {services.map(([value, config]) => (
                  <option value={value} key={value}>{config.label}</option>
                ))}
              </select>
            </label>
            <label className="form-field">
              Connection name
              <input className="form-control"
                required
                maxLength={90}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="For example, Operations account"
              />
            </label>
            {service === 'trello' && (
              <label className="form-field">
                API Key
                <input className="form-control"
                  required
                  type="password"
                  autoComplete="new-password"
                  value={trelloApiKey}
                  onChange={(event) => setTrelloApiKey(event.target.value)}
                />
              </label>
            )}
            <label className="form-field">
              {credentialServices[service].secretLabel}
              <input className="form-control"
                required
                type="password"
                autoComplete="new-password"
                value={secret}
                onChange={(event) => setSecret(event.target.value)}
              />
            </label>
            <button className="button button-primary" disabled={saving || !secret.trim() || (service === 'trello' && !trelloApiKey.trim())}>
              {saving ? 'Saving...' : 'Save connection'}
            </button>
          </form>
        )}

        <div className="reference-card credentials-list-card">
          <div className="service-connections-heading">
            <h3>Service connections</h3>
            {canManage && (
              <div className="service-connections-actions">
                {accountConnectionProviders.map(({ id: provider, icon }) => {
                  const enabled = oauthProviders?.some(({ id, enabled }) => id === provider && enabled)
                  return (
                    <button key={provider} type="button" className="button button-subtle button-compact service-connect-button"
                      disabled={!enabled || Boolean(connectingProvider)}
                      onClick={() => connectOAuth(provider)}>
                      <NodeIcon icon={icon} size={16} />
                      <span>{connectingProvider === provider ? 'Connecting…' : `Connect ${providerLabel(provider)}`}</span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
          {showLoading ? (
            <LoadingState label="Loading connections…" />
          ) : credentials.length ? (
            <div className="credential-list">
              {credentials.map((item) => (
                <div className="credential-row" key={item.id}>
                  <div>
                    <strong>{item.name}</strong>
                    <small>
                      {item.oauth
                        ? `${providerLabel(item.oauth.provider)} · ${item.oauth.account_name} · ${item.oauth.state}`
                        : item.kind}{' '}
                      · ID: <code>{item.id}</code>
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
                    {canManage &&
                      (item.oauth ? (
                        item.oauth.state === 'connected' ? (
                          <button
                            className="button button-subtle credential-delete-button"
                            type="button"
                            disabled={Boolean(deletingId)}
                            onClick={() => disconnectOAuth(item)}
                          >
                            {deletingId === item.id
                              ? 'Disconnecting...'
                              : 'Disconnect'}
                          </button>
                        ) : (
                          <button
                            className="button button-subtle"
                            type="button"
                            disabled={Boolean(connectingProvider)}
                            onClick={() =>
                              connectOAuth(item.oauth.provider, item)
                            }
                          >
                            {connectingProvider === item.oauth.provider
                              ? 'Connecting...'
                              : 'Reconnect'}
                          </button>
                        )
                      ) : (
                        <button
                          className="button button-subtle credential-delete-button"
                          type="button"
                          disabled={Boolean(deletingId)}
                          onClick={() => setCredentialToDelete(item)}
                        >
                          {deletingId === item.id ? 'Deleting...' : 'Delete'}
                        </button>
                      ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="muted workflow-analytics-empty-hint">
              No saved connections yet.
            </p>
          )}
        </div>
      </div>

      <div className="workspace-credentials-layout credentials-ai-layout">
        {canManage && aiProviders.length > 0 && (
          <form
            className="reference-card create-form settings-form"
            onSubmit={createAiConnection}
          >
            <div className="credential-form-heading">
              <h3>Add AI connection</h3>
              <p className="muted credentials-intro">
                AI nodes need a provider and model. For authenticated providers,
                first save an AI provider API key above.
              </p>
            </div>
            <label className="form-field">
              Provider
              <select className="form-control"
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
            <label className="form-field">
              Connection name
              <input className="form-control"
                required
                maxLength={100}
                value={aiName}
                onChange={(event) => setAiName(event.target.value)}
                placeholder="For example, Team AI"
              />
            </label>
            <label className="form-field">
              Model
              <select className="form-control"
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
              <label className="form-field">
                Saved AI provider key
                <select className="form-control"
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
          {aiConnectionsError && (
            <div className="ai-connections-load-feedback">
              <p className="credentials-message is-error" role="alert">
                Could not load AI connections. {aiConnectionsError}
                {!!aiConnections?.length && ' Showing the last loaded list.'}
              </p>
              <button type="button" className="button button-outline button-compact"
                disabled={aiConnectionsLoading} onClick={loadAiConnections}>
                {aiConnectionsLoading ? 'Retrying…' : 'Retry'}
              </button>
            </div>
          )}
          {!aiConnectionsError && aiConnections === null && aiConnectionsLoading && (
            <LoadingState label="Loading AI connections…" />
          )}
          {(!!aiConnections?.length || platformDefault?.enabled) ? (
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
              {aiConnections?.map((item) => (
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
          ) : !loading && !aiConnectionsLoading && !aiConnectionsError && aiConnections?.length === 0 && (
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
        Credentials are encrypted when saved. Select your saved connection in
        the node settings.
      </p>
      {credentialToDelete && (
        <ConfirmationDialog title="Delete connection?" busy={Boolean(deletingId)} error={error}
          contentClassName="dialog-content" actionsClassName="dialog-actions"
          dialogClassName="workspace-action-dialog credentials-delete-dialog"
          confirmLabel="Delete connection" busyLabel="Deleting..."
          onClose={() => setCredentialToDelete(null)} onConfirm={() => deleteCredential(credentialToDelete)}>
          <p>Are you sure you want to delete <strong>{credentialToDelete.name}</strong>? Workflows using it may stop working.</p>
        </ConfirmationDialog>
      )}
      {aiConnectionToDisable && (
        <ConfirmationDialog title="Disable AI connection?" busy={savingAi} error={error}
          contentClassName="dialog-content" actionsClassName="dialog-actions"
          dialogClassName="workspace-action-dialog credentials-delete-dialog"
          confirmLabel="Disable connection" busyLabel="Disabling..."
          onClose={() => setAiConnectionToDisable(null)} onConfirm={() => disableAiConnection(aiConnectionToDisable)}>
          <p>Are you sure you want to disable <strong>{aiConnectionToDisable.name}</strong>? AI workflow nodes using this connection will no longer be able to use it.</p>
        </ConfirmationDialog>
      )}
    </section>
  )
}
