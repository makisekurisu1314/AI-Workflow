import React, { useEffect, useState } from 'react'
import { api } from '../api'
import { Icon } from '../components/Icon'

export default function VerifyEmailScreen() {
  const [result, setResult] = useState({
    state: 'loading',
    message: 'Verifying your email…',
  })

  useEffect(() => {
    const token = new URLSearchParams(window.location.hash.slice(1)).get(
      'token',
    )
    window.history.replaceState(null, '', window.location.pathname)

    if (!token) {
      setResult({
        state: 'error',
        message:
          'This verification link is missing its token. Request a new email and try again.',
      })
      return
    }

    api('/api/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ token }),
    })
      .then((data) =>
        setResult({
          state: 'success',
          message: data?.message || 'Your email has been verified.',
        }),
      )
      .catch((error) => setResult({ state: 'error', message: error.message }))
  }, [])

  return (
    <main className="verification-page">
      <section className="verification-card">
        <a className="brand" href="/">
          <span className="brand-mark">
            <Icon name="spark" size={20} />
          </span>{' '}
          flowstate
        </a>
        <h1>
          {result.state === 'loading'
            ? 'Confirming your email'
            : result.state === 'success'
              ? 'Email verified'
              : 'Verification link unavailable'}
        </h1>
        <p
          className={
            result.state === 'error'
              ? 'form-alert'
              : result.state === 'success'
                ? 'form-notice'
                : 'muted'
          }
          role="status"
        >
          {result.message}
        </p>
        {result.state !== 'loading' && (
          <a className="button button-primary" href="/">
            Continue to sign in
          </a>
        )}
      </section>
    </main>
  )
}
