import { useEffect, useRef, useState } from 'react'

export function useDelayedLoading(
  active,
  { delayMs = 150, minimumVisibleMs = 300 } = {},
) {
  const [visible, setVisible] = useState(false)
  const visibleSince = useRef(0)
  const delayTimer = useRef(null)
  const hideTimer = useRef(null)

  useEffect(() => {
    window.clearTimeout(delayTimer.current)
    window.clearTimeout(hideTimer.current)

    if (active) {
      if (visible) return undefined
      delayTimer.current = window.setTimeout(() => {
        visibleSince.current = Date.now()
        setVisible(true)
      }, delayMs)
      return () => window.clearTimeout(delayTimer.current)
    }

    if (!visible) return undefined
    const elapsed = Date.now() - visibleSince.current
    const remaining = Math.max(0, minimumVisibleMs - elapsed)
    hideTimer.current = window.setTimeout(() => {
      visibleSince.current = 0
      setVisible(false)
    }, remaining)
    return () => window.clearTimeout(hideTimer.current)
  }, [active, delayMs, minimumVisibleMs, visible])

  return visible
}
