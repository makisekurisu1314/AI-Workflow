import React from 'react'

export function FormFeedback({ error, notice, className = '' }) {
  return (
    <>
      {error && (
        <div className={`form-alert ${className}`.trim()} role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className={`form-notice ${className}`.trim()} role="status">
          {notice}
        </div>
      )}
    </>
  )
}
