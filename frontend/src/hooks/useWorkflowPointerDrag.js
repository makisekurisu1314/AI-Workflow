import { useEffect, useRef, useState } from 'react'

export function useWorkflowPointerDrag() {
  const [preview, setPreview] = useState(null)
  const cancelRef = useRef(null)
  const activeKind = useRef(null)

  useEffect(() => () => cancelRef.current?.(false), [])

  function startDrag(event, item, onDrop, previewDetails) {
    if (event.button !== 0 || !event.isPrimary || event.shiftKey || event.ctrlKey || event.metaKey) return
    cancelRef.current?.(false)
    const source = event.currentTarget
    const dark = Boolean(source.closest('.site-dark-mode'))
    const cursorClass = item.kind === 'connection' ? 'workflow-dragging-connection' : 'workflow-dragging-node'
    const { pointerId, clientX: startX, clientY: startY } = event
    const listeners = new AbortController()
    let dragging = false
    let frame = null
    let latestPointer

    function finish(notify) {
      listeners.abort()
      if (frame !== null) window.cancelAnimationFrame(frame)
      cancelRef.current = null
      activeKind.current = null
      if (source.hasPointerCapture(pointerId)) source.releasePointerCapture(pointerId)
      document.documentElement.classList.remove(cursorClass)
      if (dragging && notify) setPreview(null)
    }
    function move(pointer) {
      if (pointer.pointerId !== pointerId) return
      if (!dragging && Math.hypot(pointer.clientX - startX, pointer.clientY - startY) < 5) return
      if (!dragging) {
        if (!source.isConnected) {
          finish(true)
          return
        }
        dragging = true
        activeKind.current = item.kind
        source.setPointerCapture(pointerId)
        document.documentElement.classList.add(cursorClass)
      }
      pointer.preventDefault()
      latestPointer = pointer
      if (frame === null) {
        frame = window.requestAnimationFrame(() => {
          frame = null
          const current = latestPointer
          setPreview({ ...item, x: current.clientX, y: current.clientY, dark, ...previewDetails?.(current) })
        })
      }
    }
    function up(pointer) {
      if (pointer.pointerId !== pointerId) return
      finish(true)
      if (!dragging) return
      // Pointer capture can dispatch a click to the original card after a drag.
      const suppressClick = (click) => {
        click.preventDefault()
        click.stopImmediatePropagation()
      }
      window.addEventListener('click', suppressClick, { capture: true, once: true })
      setTimeout(() => window.removeEventListener('click', suppressClick, true), 0)
      onDrop(pointer)
    }

    cancelRef.current = finish
    const { signal } = listeners
    window.addEventListener('pointermove', move, { signal, passive: false })
    window.addEventListener('pointerup', up, { signal })
    window.addEventListener('pointercancel', (pointer) => {
      if (pointer.pointerId === pointerId) finish(true)
    }, { signal })
    window.addEventListener('blur', () => finish(true), { signal })
    window.addEventListener('keydown', (key) => {
      if (key.key === 'Escape') finish(true)
    }, { signal })
  }

  return { preview, startDrag, activeKind, cancelDrag: () => cancelRef.current?.(true) }
}
