import React from 'react'

export class AppErrorBoundary extends React.Component {
  state = { error: null }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    console.error('Application render failed:', error, info.componentStack)
  }

  render() {
    if (!this.state.error) return this.props.children

    return (
      <main className="app-crash-screen" role="alert">
        <section>
          <h1>The page could not be displayed</h1>
          <p>
            {this.state.error.message ||
              'An unexpected application error occurred.'}
          </p>
          <button
            className="button button-primary"
            type="button"
            onClick={() => window.location.reload()}
          >
            Reload page
          </button>
        </section>
      </main>
    )
  }
}
