import { useState } from 'react'
import { switchWorkflowInputMode } from '../utils/workflowRunInputs'

export function WorkflowRunInputFields({ fields, input, onChange, allowJson = true, disabled = false }) {
  const [modeError, setModeError] = useState('')
  const jsonMode = input.mode === 'json'
  if (!fields.length && !jsonMode) return null

  function toggleMode() {
    setModeError('')
    try {
      onChange(switchWorkflowInputMode(fields, input))
    } catch (error) {
      setModeError(error.message)
    }
  }

  return (
    <div className="workflow-run-input-fields">
      {allowJson && (
        <button className="workflow-test-recovery-link workflow-run-input-mode" type="button" disabled={disabled} onClick={toggleMode}>
          {jsonMode ? 'Use form' : 'Edit as JSON'}
        </button>
      )}
      {modeError && <small className="workflow-run-input-wide" role="alert">{modeError}</small>}
      {jsonMode ? (
        <label className="form-field workflow-run-input-wide">
          <span>Input JSON</span>
          <textarea className="form-control" rows={7} spellCheck={false} value={input.text} disabled={disabled}
            onChange={(event) => onChange({ mode: 'json', text: event.target.value })}
          />
        </label>
      ) : fields.map((field) => {
        const { name, label, kind, required, choices } = field
        const needsValue = required && field.default === undefined
        const value = Object.hasOwn(input.values || {}, name) ? input.values[name] : ''
        const props = {
          className: 'form-control form-control-compact',
          value,
          disabled,
          'aria-required': needsValue || undefined,
          onChange: (event) => {
            const values = { ...input.values, [name]: event.target.value }
            if (event.target.value === '') delete values[name]
            onChange({ mode: 'fields', values })
          },
        }
        return (
          <label className={`form-field ${['object', 'array'].includes(kind) ? 'workflow-run-input-wide' : ''}`} key={name}>
            <span>{label || name}{needsValue && <b aria-hidden="true"> *</b>}</span>
            {choices?.length ? (
              <select {...props}>
                <option value="">Choose a value</option>
                {choices.map((choice) => <option key={choice} value={choice}>{choice}</option>)}
              </select>
            ) : kind === 'boolean' ? (
              <select {...props}>
                <option value="">Choose a value</option>
                <option value="true">True</option>
                <option value="false">False</option>
              </select>
            ) : ['object', 'array'].includes(kind) ? (
              <textarea {...props} rows={2} spellCheck={false} />
            ) : (
              <input {...props} type={['integer', 'number'].includes(kind) ? 'number' : kind === 'date' ? 'date' : 'text'}
                step={kind === 'number' ? 'any' : undefined}
              />
            )}
            {field.default !== undefined && <small>Default: {JSON.stringify(field.default)}</small>}
          </label>
        )
      })}
    </div>
  )
}
