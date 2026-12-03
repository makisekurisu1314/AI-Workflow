import React from 'react'

export function DraftTestDeliveryFields({ plan, value, onChange, approvedTargets, disabled }) {
  const { deliveries, unsupported } = plan
  const dataDependent = deliveries.some(({ target }) => !target)
  const email = deliveries.some(({ kind }) => kind === 'email')
  const discord = deliveries.some(({ kind }) => kind === 'discord')
  const missingApprovedTarget = approvedTargets && (
    (email && !approvedTargets.email) || (discord && !approvedTargets.discord_channel)
  )

  function change(field, next) {
    onChange({ ...value, [field]: next, confirmed: field === 'confirmed' && next })
  }

  function destinationList(targetFor, isMissing = () => false) {
    return (
      <ul className="workflow-test-delivery-targets">
        {deliveries.map((delivery) => (
          <li key={delivery.id}>
            <span>{delivery.kind === 'email' ? 'Email' : 'Discord'} <small>· {delivery.name}</small></span>
            <small className={isMissing(delivery) ? 'workflow-test-delivery-missing' : undefined}>
              {targetFor(delivery)}
            </small>
          </li>
        ))}
      </ul>
    )
  }

  return (
    <>
      {unsupported.length > 0 && (
        <div className="workflow-test-mode-warning" role="alert">
          <strong>Live test blocked</strong>
          <span>Live test cannot verify the destination for these HTTP steps. Use Basic test to check the workflow without calling them.</span>
          <ul className="workflow-test-warning-nodes" aria-label="Affected nodes">
            {unsupported.map((node) => <li key={node.id}>{node.name || node.node_type}</li>)}
          </ul>
        </div>
      )}
      {deliveries.length > 0 && (
        <fieldset className="workflow-test-delivery-fields" disabled={disabled}>
          <legend>{approvedTargets ? 'Workspace test destinations' : 'Message delivery'}</legend>
          {!approvedTargets && <label className="form-field">
            <span>Delivery mode</span>
            <select className="form-control form-control-compact"
              value={value.mode} onChange={(event) => change('mode', event.target.value)}>
              <option value="test">Test destinations</option>
              <option value="workflow" disabled={dataDependent}>Original workflow destinations</option>
            </select>
          </label>}
          {approvedTargets ? destinationList(
            ({ kind }) => kind === 'email'
              ? approvedTargets.email || 'No test email set'
              : approvedTargets.discord_channel ? `Channel ${approvedTargets.discord_channel}` : 'No test channel set',
            ({ kind }) => !(kind === 'email' ? approvedTargets.email : approvedTargets.discord_channel),
          ) : value.mode === 'test' ? (
            <div className="workflow-test-delivery-inputs">
              {email && (
                <label className="form-field">
                  <span>Email</span>
                  <input className="form-control form-control-compact" type="email" maxLength={254}
                    value={value.email} required onChange={(event) => change('email', event.target.value)} />
                </label>
              )}
              {discord && (
                <label className="form-field">
                  <span>Discord channel ID</span>
                  <input className="form-control form-control-compact" inputMode="numeric" pattern="[0-9]{1,20}"
                    value={value.discordChannel} required onChange={(event) => change('discordChannel', event.target.value)} />
                </label>
              )}
            </div>
          ) : destinationList(({ target, kind }) =>
            target ? (kind === 'discord' ? `Channel ${target}` : target) : 'Calculated at runtime'
          )}
          {missingApprovedTarget && (
            <small className="muted" role="status">An admin can set these in Workspace Settings.</small>
          )}
          {!approvedTargets && dataDependent && (
            <small className="muted">This workflow calculates a recipient during execution. Use test destinations for this run.</small>
          )}
          <label className="workflow-test-delivery-confirmation">
            <input type="checkbox" checked={value.confirmed}
              onChange={(event) => change('confirmed', event.target.checked)} />
            <span>Send real messages to these targets</span>
          </label>
        </fieldset>
      )}
    </>
  )
}
