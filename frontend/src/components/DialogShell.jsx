import React, { useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Icon'

const dialogStack = []
let previousBodyOverflow = ''

export function DialogShell({
  title,
  children,
  onClose,
  closeDisabled = false,
  description,
  backdropClassName = 'workspace-action-backdrop',
  dialogClassName = 'workspace-action-dialog',
}) {
  const titleId = useId()
  const dialogRef = useRef(null)
  const token = useRef({})
  const closeRef = useRef(onClose)
  closeRef.current = () => {
    if (!closeDisabled) onClose()
  }
  const darkMode =
    typeof document !== 'undefined' &&
    Boolean(document.querySelector('.site-dark-mode'))

  useEffect(() => {
    const currentToken = token.current
    const previousFocus = document.activeElement
    if (!dialogStack.length) {
      previousBodyOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
    }
    dialogStack.push(currentToken)
    const focusable = () =>
      Array.from(
        dialogRef.current?.querySelectorAll(
          'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])',
        ) || [],
      ).filter((element) => element.getClientRects().length > 0)
    if (!dialogRef.current?.contains(document.activeElement)) {
      const initial =
        dialogRef.current?.querySelector('[autofocus]') ||
        focusable()[0] ||
        dialogRef.current
      initial?.focus()
    }
    function handleKeyDown(event) {
      if (dialogStack.at(-1) !== currentToken) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeRef.current()
      }
      if (event.key === 'Tab') {
        const elements = focusable()
        const first = elements[0]
        const last = elements.at(-1)
        if (!first) {
          event.preventDefault()
          dialogRef.current?.focus()
          return
        }
        if (
          event.shiftKey &&
          (document.activeElement === first ||
            !elements.includes(document.activeElement))
        ) {
          event.preventDefault()
          last.focus()
        } else if (
          !event.shiftKey &&
          (document.activeElement === last ||
            !elements.includes(document.activeElement))
        ) {
          event.preventDefault()
          first.focus()
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      const index = dialogStack.indexOf(currentToken)
      if (index !== -1) dialogStack.splice(index, 1)
      if (!dialogStack.length)
        document.body.style.overflow = previousBodyOverflow
      if (previousFocus?.isConnected) previousFocus.focus()
    }
  }, [])

  return createPortal(
    <div
      className={`modal-backdrop ${backdropClassName} ${darkMode ? 'site-dark-mode' : ''}`}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeRef.current()
      }}
    >
      <section
        ref={dialogRef}
        tabIndex={-1}
        className={`modal ${dialogClassName}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="modal-head">
          <div>
            <h2 id={titleId}>{title}</h2>
            {description && <p>{description}</p>}
          </div>
          <button
            className="icon-button close-button"
            type="button"
            onClick={() => closeRef.current()}
            disabled={closeDisabled}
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
