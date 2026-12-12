import React from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter/wght.css'
import '@fontsource-variable/noto-sans-sc/wght.css'
import { App } from './App'
import './styles/global.css'

window.addEventListener('error', (event) => {
  window.lightrec?.logEvent('ui', 'renderer_error', {
    message: event.message,
    source: event.filename,
    line: event.lineno,
  }, 'error')
})

window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason instanceof Error ? event.reason.message : String(event.reason)
  window.lightrec?.logEvent('ui', 'renderer_unhandled_rejection', { reason }, 'error')
})

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
