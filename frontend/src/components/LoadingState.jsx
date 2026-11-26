import React from 'react'

export function LoadingState({ label = 'Loading…', className = '' }) {
  return (
    <div
      className={`app-loading-state ${className}`.trim()}
      role="status"
      aria-live="polite"
    >
      <span className="app-loading-spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  )
}
