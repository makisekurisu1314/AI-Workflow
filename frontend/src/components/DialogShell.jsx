import React, { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Icon'

export function DialogShell({
  title,
  children,
  onClose,
  backdropClassName = 'workspace-action-backdrop',
  dialogClassName = 'workspace-action-dialog',
}) {
  const darkMode =
    typeof document !== 'undefined' &&
    Boolean(document.querySelector('.site-dark-mode'))

  useEffect(() => {
    function handleKeyDown(event) {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  return createPortal(
    <div
      className={`modal-backdrop ${backdropClassName} ${darkMode ? 'site-dark-mode' : ''}`}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section
        className={`modal ${dialogClassName}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="shared-dialog-title"
      >
        <div className="modal-head">
          <h2 id="shared-dialog-title">{title}</h2>
          <button
            className="icon-button close-button"
            type="button"
            onClick={onClose}
            aria-label="Close"
          >
            <Icon name="close" size={16} />
          </button>
        </div>
        {children}
      </section>
    </div>,
    document.body,
  )
}
