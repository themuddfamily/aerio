import { Component, type ErrorInfo, type ReactNode } from 'react'

export interface ErrorBoundaryProps {
  children: ReactNode
  /** What this boundary protects, for example "Calendar". Omit it for the whole window. */
  label?: string
  /** screen fills the window, panel fills its container, overlay floats above the app like a dialog. */
  variant?: 'screen' | 'panel' | 'overlay'
  onError?: (error: unknown, info: ErrorInfo) => void
  /** Shows a Close button that resets the boundary and lets the owner stop rendering the failed content. */
  onDismiss?: () => void
  /** Replaces the default full reload; mainly for tests. */
  onReload?: () => void
}

interface ErrorBoundaryState {
  failed: boolean
  error?: unknown
  componentStack?: string
}

function errorSummary(error: unknown) {
  if (error instanceof Error) return `${error.name}: ${error.message}`
  if (typeof error === 'string') return error
  try { return JSON.stringify(error) ?? String(error) } catch { return String(error) }
}

/**
 * Contains a render failure to the part of the interface that threw, so the rest of the window keeps working.
 * Give it a `key` to reset it automatically when the protected content changes.
 */
export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { failed: false }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { failed: true, error }
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    this.setState({ componentStack: info.componentStack ?? undefined })
    try {
      this.props.onError?.(error, info)
    } catch {
      // Reporting must never turn one failure into another.
    }
  }

  private reset = () => this.setState({ failed: false, error: undefined, componentStack: undefined })

  private reload = () => {
    if (this.props.onReload) this.props.onReload()
    else window.location.reload()
  }

  private dismiss = () => {
    this.props.onDismiss?.()
    this.reset()
  }

  render() {
    if (!this.state.failed) return this.props.children
    const { label, variant = 'panel', onDismiss } = this.props
    const error = this.state.error
    const stack = error instanceof Error && error.stack ? error.stack : undefined
    const card = (
      <div className="error-fallback-card">
        <div className="error-fallback-mark" aria-hidden="true">!</div>
        <h2>{label ? `${label} ran into a problem` : 'Aerio ran into a problem'}</h2>
        <p>
          {label
            ? 'The rest of Aerio is still running. You can try again, or reload if the problem continues.'
            : 'Your mail and data are safe. You can try again, or reload Aerio if the problem continues.'}
        </p>
        <div className="error-fallback-actions">
          <button type="button" className="button primary" onClick={this.reset}>Try again</button>
          <button type="button" className="button" onClick={this.reload}>Reload Aerio</button>
          {onDismiss && <button type="button" className="button ghost" onClick={this.dismiss}>Close</button>}
        </div>
        <details className="error-fallback-details">
          <summary>Error details</summary>
          <pre>{[errorSummary(error), stack, this.state.componentStack?.trim()].filter(Boolean).join('\n\n')}</pre>
        </details>
      </div>
    )
    return <div className={`error-fallback ${variant}`} role="alert">{card}</div>
  }
}
