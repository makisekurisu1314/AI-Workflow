import { useEffect, useRef } from 'react'

export function useDismissableLayer({ open, onDismiss, refs = [], selector }) {
  const current = useRef({ onDismiss, refs })
  current.current = { onDismiss, refs }
  useEffect(() => {
    if (!open) return undefined
    function pointerDown(event) {
      const inside = selector
        ? event.target.closest?.(selector)
        : current.current.refs.some((ref) =>
            ref.current?.contains(event.target),
          )
      if (!inside) current.current.onDismiss()
    }
    function keyDown(event) {
      if (event.key === 'Escape') current.current.onDismiss()
    }
    document.addEventListener('pointerdown', pointerDown)
    document.addEventListener('keydown', keyDown)
    return () => {
      document.removeEventListener('pointerdown', pointerDown)
      document.removeEventListener('keydown', keyDown)
    }
  }, [open, selector])
}
