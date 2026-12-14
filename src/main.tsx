import { lazy, StrictMode, Suspense } from 'react'
import ReactDOM from 'react-dom/client'
import { installGlobalErrorHandlers } from './app/global-errors'
import { publishNotice } from './app/notices'
import { ContextMenuProvider } from './ui/ContextMenu'
import ErrorBoundary from './ui/ErrorBoundary'
import './styles/index.css'

// The main process opens detached readers with ?view=message (electron/main.ts loadRenderer). Each window
// downloads only the root it shows.
const isMessageWindow = new URLSearchParams(window.location.search).get('view') === 'message'
const Root = lazy(() => isMessageWindow ? import('./features/mail/MessageWindow') : import('./app/App'))

// Matches the application's own startup screen, so there is no jump when the root finishes loading.
const startupFallback = isMessageWindow ? null : (
  <div className="loading-screen">
    <div className="loading-mark">A</div>
    <h1>Aerio</h1>
    <p>Bringing your day into focus…</p>
    <span className="loading-line"><i /></span>
  </div>
)

// Hot reloads re-run this module; drop the previous handlers so one error is never reported twice.
const globalErrors = window as typeof window & { __aerioRemoveGlobalErrorHandlers?: () => void }
globalErrors.__aerioRemoveGlobalErrorHandlers?.()
globalErrors.__aerioRemoveGlobalErrorHandlers = installGlobalErrorHandlers({ notify: publishNotice })

ReactDOM.createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary variant="screen" onError={(error) => console.error('[Aerio] The window failed to render:', error)}>
      <ContextMenuProvider>
        <Suspense fallback={startupFallback}><Root /></Suspense>
      </ContextMenuProvider>
    </ErrorBoundary>
  </StrictMode>
)
