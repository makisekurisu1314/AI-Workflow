import { FormFeedback } from '../components/FormFeedback'
import React, { useState } from 'react'
import { useAuth } from '../auth/AuthContext'
import { api } from '../api'
import { Icon } from '../components/Icon'
import { GoogleLoginButton } from '../components/GoogleLoginButton'

export default function AuthScreen() {
  const { signIn, signInWithGoogle, signUp, resendVerification } = useAuth()
  const [mode, setMode] = useState('login')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  async function signInWithGoogleToken(googleToken) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await signInWithGoogle(googleToken)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (mode === 'forgot') {
        const result = await api('/api/auth/forgot-password', {
          method: 'POST',
          body: JSON.stringify({ email }),
        })
        setNotice(
          result?.message ||
            'If the account is eligible, a password reset email will be sent.',
        )
      } else if (mode === 'login') await signIn(email, password)
      else {
        await signUp(name, email, password)
        setNotice(
          'Your account was created. Check your email for a verification link before signing in.',
        )
        setMode('login')
      }
    } catch (err) {
      if (
        mode === 'register' &&
        err.message.toLowerCase().includes('already registered')
      ) {
        setMode('login')
        setError('')
        setNotice(
          'This email already has an account. Sign in or request a verification email below.',
        )
      } else {
        setError(err.message)
      }
    } finally {
      setBusy(false)
    }
  }

  async function resend() {
    setError('')
    setNotice('')
    if (!email.trim()) {
      setError('Enter your email address first.')
      return
    }

    setBusy(true)
    try {
      const result = await resendVerification(email.trim())
      setNotice(
        result?.message ||
          'If the account is eligible, a verification email will be sent.',
      )
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-story">
        <a className="brand brand-light" href="#home">
          <span className="brand-mark">
            <Icon name="spark" size={20} />
          </span>{' '}
          FlowPilot
        </a>
        <div className="story-copy">
          <span className="eyebrow light-eyebrow">
            WORKFLOWS THAT WORK FOR YOU
          </span>
          <h1>
            Make busywork
            <br />
            <em>flow away.</em>
          </h1>
          <p>
            Bring your tools together and turn repeatable work into clear,
            reliable workflows.
          </p>
        </div>
        <div className="story-foot">
          <span className="story-dot" /> Your workspace is ready when you are
        </div>
        <div className="story-orb orb-one" />
        <div className="story-orb orb-two" />
      </section>
      <section className="auth-panel">
        <div className="auth-form-wrap">
          <div className="mobile-brand brand">
            <span className="brand-mark">
              <Icon name="spark" size={20} />
            </span>{' '}
            flowstate
          </div>
          <span className="eyebrow">YOUR AUTOMATION SPACE</span>
          <h2>
            {mode === 'login'
              ? 'Welcome back'
              : mode === 'forgot'
                ? 'Reset your password'
                : 'Create your account'}
          </h2>
          <p className="muted auth-intro">
            {mode === 'login'
              ? 'Sign in to pick up where you left off.'
              : mode === 'forgot'
                ? 'We will email a reset link if your account is eligible.'
                : 'Start building workflows with your team.'}
          </p>
          <form className="auth-form" onSubmit={submit}>
            {mode === 'register' && (
              <label className="form-field">
                Your name
                <input
                  className="form-control"
                  autoComplete="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  placeholder="Alex Morgan"
                />
              </label>
            )}
            <label className="form-field">
              Email address
              <input
                className="form-control"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                placeholder="you@company.com"
              />
            </label>
            {mode !== 'forgot' && (
              <label className="form-field">
                Password
                <input
                  className="form-control"
                  type="password"
                  autoComplete={
                    mode === 'login' ? 'current-password' : 'new-password'
                  }
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  minLength={8}
                  required
                  placeholder="At least 8 characters"
                />
              </label>
            )}
            <FormFeedback error={error} />
            <FormFeedback notice={notice} />
            <button
              className="button button-primary auth-submit"
              disabled={busy}
            >
              {busy
                ? 'Please wait…'
                : mode === 'login'
                  ? 'Sign in'
                  : mode === 'forgot'
                    ? 'Send reset link'
                    : 'Create account'}
              <Icon name="chevron" size={16} />
            </button>
          </form>
          {mode === 'login' && (
            <>
              <div className="auth-divider">
                <span>or</span>
              </div>
              <GoogleLoginButton
                onCredential={signInWithGoogleToken}
                disabled={busy}
              />
            </>
          )}
          {mode === 'login' && (
            <button
              className="auth-resend"
              type="button"
              onClick={() => {
                setMode('forgot')
                setError('')
                setNotice('')
              }}
            >
              Forgot password?
            </button>
          )}
          {mode !== 'forgot' && (
            <button
              className="auth-resend"
              type="button"
              onClick={resend}
              disabled={busy}
            >
              Resend verification email
            </button>
          )}
          <p className="auth-switch">
            {mode === 'register'
              ? 'Already have an account?'
              : mode === 'forgot'
                ? 'Remembered your password?'
                : 'New to Flowstate?'}{' '}
            <button
              onClick={() => {
                setMode(
                  mode === 'forgot'
                    ? 'login'
                    : mode === 'register'
                      ? 'login'
                      : 'register',
                )
                setError('')
                setNotice('')
              }}
            >
              {mode !== 'register' ? 'Sign in' : 'Create an account'}
            </button>
          </p>
          <p className="auth-terms">
            By continuing, you agree to use this workspace responsibly.
          </p>
        </div>
      </section>
    </main>
  )
}
