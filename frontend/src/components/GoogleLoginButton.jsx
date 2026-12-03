import React, { useEffect, useRef, useState } from 'react'

const GOOGLE_IDENTITY_SCRIPT = 'https://accounts.google.com/gsi/client?hl=en'

export function GoogleLoginButton({ onCredential, disabled = false }) {
  const buttonRef = useRef(null)
  const callbackRef = useRef(onCredential)
  const [scriptReady, setScriptReady] = useState(() =>
    Boolean(window.google?.accounts?.id),
  )
  const [scriptFailed, setScriptFailed] = useState(false)
  const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim()

  useEffect(() => {
    callbackRef.current = onCredential
  }, [onCredential])

  useEffect(() => {
    if (!clientId || window.google?.accounts?.id) {
      setScriptReady(Boolean(window.google?.accounts?.id))
      return undefined
    }

    let script = document.querySelector(
      `script[src="${GOOGLE_IDENTITY_SCRIPT}"]`,
    )
    let createdScript = false
    const handleLoad = () => setScriptReady(true)
    const handleError = () => setScriptFailed(true)

    if (!script) {
      script = document.createElement('script')
      script.src = GOOGLE_IDENTITY_SCRIPT
      script.async = true
      script.defer = true
      script.dataset.googleIdentity = 'true'
      createdScript = true
    }

    script.addEventListener('load', handleLoad)
    script.addEventListener('error', handleError)
    if (createdScript) document.head.appendChild(script)
    else if (window.google?.accounts?.id) handleLoad()

    return () => {
      script.removeEventListener('load', handleLoad)
      script.removeEventListener('error', handleError)
    }
  }, [clientId])

  useEffect(() => {
    if (!clientId || !scriptReady || !buttonRef.current) return

    const googleIdentity = window.google?.accounts?.id
    if (!googleIdentity) return

    buttonRef.current.replaceChildren()
    googleIdentity.initialize({
      client_id: clientId,
      auto_select: false,
      callback: ({ credential }) => {
        if (credential) callbackRef.current?.(credential)
      },
    })
    googleIdentity.renderButton(buttonRef.current, {
      theme: 'outline',
      size: 'large',
      text: 'continue_with',
      locale: 'en',
      shape: 'rect',
      width: Math.min(380, buttonRef.current.clientWidth || 380),
    })
  }, [clientId, scriptReady])

  if (!clientId) {
    return (
      <div className="google-login-unavailable">
        <button className="google-login-fallback" type="button" disabled>
          <span aria-hidden="true">G</span>
          Continue with Google
        </button>
        <small>Set VITE_GOOGLE_CLIENT_ID to enable Google sign-in.</small>
      </div>
    )
  }

  return (
    <div
      className={`google-login-control ${disabled ? 'is-busy' : ''}`}
      aria-disabled={disabled}
    >
      {!scriptReady && !scriptFailed && (
        <button className="google-login-fallback" type="button" disabled>
          <span aria-hidden="true">G</span>
          Loading Google sign-in…
        </button>
      )}
      {scriptFailed ? (
        <p className="google-login-message" role="status">
          Google sign-in could not load. Check your connection and try again.
        </p>
      ) : (
        <div
          ref={buttonRef}
          className="google-login-button"
          aria-label="Continue with Google"
        />
      )}
    </div>
  )
}
