import React from 'react'

export function ToggleSwitch({
  label,
  description,
  children,
  checked,
  onChange,
  disabled = false,
  className = '',
  variant = 'settings',
  ...inputProps
}) {
  const permission = variant === 'permission'
  return (
    <label
      className={`${permission ? 'permission-switch' : 'settings-switch-row'} ${disabled ? 'disabled' : ''} ${className}`.trim()}
    >
      <span>
        {permission ? (
          label
        ) : (
          <>
            <strong>{label}</strong>
            {description && <small>{description}</small>}
            {children}
          </>
        )}
      </span>
      <input
        {...inputProps}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      {permission && (
        <span className="permission-switch-track" aria-hidden="true" />
      )}
    </label>
  )
}
