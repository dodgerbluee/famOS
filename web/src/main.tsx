import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'
import { TimezoneProvider } from './lib/timezone'
import { clearReloadParameter, recoverFromStaleAssets, reloadLatestApp } from './lib/appVersion'
import { ErrorBoundary } from './components/ErrorBoundary'

clearReloadParameter()
if (import.meta.env.PROD) recoverFromStaleAssets(import.meta.url)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary fallback={
      <main className="grid min-h-dvh place-items-center p-6">
        <div className="text-center" role="alert">
          <h1 className="text-xl font-semibold text-ink">Horizon couldn’t load this page</h1>
          <button type="button" onClick={reloadLatestApp} className="mt-4 min-h-11 rounded-control border border-border bg-panel px-4 text-brand-soft">Reload Horizon</button>
        </div>
      </main>
    }>
      <TimezoneProvider>
        <App />
      </TimezoneProvider>
    </ErrorBoundary>
  </StrictMode>,
)
