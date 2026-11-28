import React from 'react'
import { createRoot } from 'react-dom/client'
import { AuthProvider } from './auth/AuthContext'
import { AppErrorBoundary } from './components/AppErrorBoundary'
import App from './App'
import './styles/base.css'
import './styles/auth.css'
import './styles/app.css'
import './styles/workspaces.css'
import './styles/workspace-card.css'
import './styles/workflow-builder.css'
import './styles/controls.css'

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <AuthProvider>
        <App />
      </AuthProvider>
    </AppErrorBoundary>
  </React.StrictMode>,
)
