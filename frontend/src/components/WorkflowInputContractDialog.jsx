import { useEffect, useRef, useState } from 'react'
import { DialogShell } from './DialogShell'
import { Icon } from './Icon'

const kinds = ['string', 'integer', 'number', 'boolean', 'object', 'array']
const kindLabels = { date: 'Date', string: 'Text', integer: 'Whole number', number: 'Number', boolean: 'True / false', object: 'Object', array: 'List' }

export function WorkflowInputContractDialog({ inputs, suggested, continueToTest, onSave, onClose, taskForm = false }) {
  const [rows, setRows] = useState(() => Object.entries({ ...suggested, ...inputs }).map(([name, field], id) => ({
    ...field, id, name,
    choicesText: field.choices?.join('\n') || '',
    defaultText: field.default === undefined ? '' : JSON.stringify(field.default),
  })))
  const nextId = useRef(rows.length)
  const scrollArea = useRef(null)
  const [expandedId, setExpandedId] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (expandedId != null) {
      scrollArea.current?.querySelector(`[data-input-row="${expandedId}"]`)
        ?.scrollIntoView({ block: 'nearest' })
    }
  }, [expandedId])

  function update(id, changed) {
    setRows((current) => current.map((row) => row.id === id ? { ...row, ...changed } : row))
  }

  async function save(event) {
    event.preventDefault()
    const fields = new Map()
    let validatingRow = null
    setError('')
    try {
      if (taskForm && !rows.length) throw new Error('Add at least one field.')
      for (const row of rows) {
        validatingRow = row.id
        const name = row.name.trim()
        if (!name || !row.label.trim()) throw new Error('Enter a field name and a label for every input.')
        if (fields.has(name)) throw new Error(`Duplicate input name: ${name}`)
        const field = { label: row.label.trim(), kind: row.kind, required: row.required }
        if (row.kind === 'string' && row.choicesText.trim())
          field.choices = row.choicesText.split('\n').map((choice) => choice.trim()).filter(Boolean)
        if (row.defaultText.trim()) {
          try { field.default = JSON.parse(row.defaultText) }
          catch { throw new Error(`Default for ${name} must be valid JSON.`) }
        }
        fields.set(name, field)
      }
      validatingRow = null
      setBusy(true)
      await onSave(Object.fromEntries(fields))
    } catch (cause) {
      if (validatingRow != null) setExpandedId(validatingRow)
      setError(cause.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <DialogShell title={taskForm ? "Task form fields" : "Workflow inputs"} dialogClassName="workflow-input-dialog" closeDisabled={busy} onClose={onClose}>
      <form className="workflow-input-form" noValidate onSubmit={save}>
        <div className="workflow-input-scroll" ref={scrollArea}>
          {Object.keys(suggested || {}).length > 0 && (
            <p className="workflow-input-contract-hint">Review the suggested inputs, then save.</p>
          )}
          {!rows.length && <p className="workflow-input-contract-hint">{taskForm ? "Add the information the assignee needs to provide." : "Add a field if this workflow needs information when it runs."}</p>}
          {rows.map((row) => {
            const expanded = expandedId === row.id
            return (
              <div key={row.id} className="workflow-input-contract-row" data-input-row={row.id}>
                <button className="workflow-input-contract-summary" type="button"
                  aria-expanded={expanded} disabled={busy}
                  onClick={() => setExpandedId(expanded ? null : row.id)}
                >
                  <Icon name="chevron" size={12} />
                  <strong>{row.label || row.name || 'New input'}</strong>
                  {row.name && <code>{row.name}</code>}
                  <small>{kindLabels[row.kind]} · {row.required && !row.defaultText ? 'Required' : 'Optional'}</small>
                </button>
                {expanded && (
                  <fieldset className="workflow-input-contract-fields" disabled={busy}>
                    <label className="form-field">
                      <span>Field name</span>
                      <input className="form-control form-control-compact" required maxLength={100} value={row.name}
                        onChange={(event) => update(row.id, { name: event.target.value })} />
                    </label>
                    <label className="form-field">
                      <span>Label</span>
                      <input className="form-control form-control-compact" required maxLength={100} value={row.label}
                        onChange={(event) => update(row.id, { label: event.target.value })} />
                    </label>
                    <label className="form-field">
                      <span>Type</span>
                      <select className="form-control form-control-compact" value={row.kind}
                        onChange={(event) => update(row.id, { kind: event.target.value })}>
                        {(taskForm ? ['string', 'integer', 'number', 'date', 'boolean'] : kinds).map((kind) => <option key={kind} value={kind}>{kindLabels[kind]}</option>)}
                      </select>
                    </label>
                    <label className="workflow-input-contract-required">
                      <input type="checkbox" checked={row.required}
                        onChange={(event) => update(row.id, { required: event.target.checked })} />
                      {' '}Required
                    </label>
                    <details className="workflow-input-contract-options" open={row.suggestedChoices?.length ? true : undefined}>
                      <summary>Default and choices</summary>
                      <label className="form-field">
                        <span>Default value (JSON)</span>
                        <input className="form-control form-control-compact" value={row.defaultText}
                          onChange={(event) => update(row.id, { defaultText: event.target.value })} />
                      </label>
                      {row.kind === 'string' && (
                        <label className="form-field">
                          <span>Choices, one per line</span>
                          <textarea className="form-control form-control-compact" rows={2} value={row.choicesText}
                            onChange={(event) => update(row.id, { choicesText: event.target.value })} />
                          {!!row.suggestedChoices?.length && (
                            <small>
                              Used in conditions: {row.suggestedChoices.join(', ')}. Leave choices blank to accept other values.
                            </small>
                          )}
                        </label>
                      )}
                      {row.kind === 'string' && !!row.suggestedChoices?.length && !row.choicesText && (
                        <button className="workflow-test-recovery-link" type="button"
                          onClick={() => update(row.id, { choicesText: row.suggestedChoices.join('\n') })}
                        >Use suggested choices</button>
                      )}
                    </details>
                    <button className="workflow-test-recovery-link" type="button"
                      onClick={() => setRows((current) => current.filter((item) => item.id !== row.id))}
                    >Remove input</button>
                  </fieldset>
                )}
              </div>
            )
          })}
        </div>
        <div className="workflow-input-footer">
          {error && <p role="alert">{error}</p>}
          <div className="modal-actions">
            <button className="button button-outline button-compact" type="button" disabled={busy || rows.length >= 64}
              onClick={() => {
                const id = nextId.current++
                setRows((current) => [...current, {
                  id, name: '', label: '', kind: 'string', required: true, defaultText: '', choicesText: '',
                }])
                setExpandedId(id)
              }}
            >Add input</button>
            <button className="button button-primary button-compact" type="submit" disabled={busy}>
              {continueToTest ? 'Save and continue' : 'Save inputs'}
            </button>
          </div>
        </div>
      </form>
    </DialogShell>
  )
}
