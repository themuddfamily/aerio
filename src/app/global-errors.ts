// Window-level handlers for errors that never reach a React error boundary: failures in event handlers,
// timers, and promise rejections nobody awaited.

export const BACKGROUND_ERROR_NOTICE = 'Something went wrong in the background. Aerio is still running.'

export interface GlobalErrorHandlerOptions {
  /** Shows a non-blocking message. Returns false when no surface could show it. */
  notify?: (message: string) => boolean
  /** Identical errors inside this window are dropped, and at most one notice is shown per window. */
  windowMs?: number
  now?: () => number
  target?: Pick<Window, 'addEventListener' | 'removeEventListener'>
  log?: (...data: unknown[]) => void
}

const MAX_TRACKED = 50

function describe(reason: unknown) {
  if (reason instanceof Error) return `${reason.name}: ${reason.message}`
  if (typeof reason === 'string') return reason
  try { return JSON.stringify(reason) ?? String(reason) } catch { return String(reason) }
}

function ignorable(reason: unknown, description: string) {
  // Cancelled requests and the browser's benign layout warning are not failures the user can act on.
  if (typeof reason === 'object' && reason !== null && (reason as { name?: unknown }).name === 'AbortError') return true
  return description.includes('ResizeObserver loop')
}

/** Installs the handlers and returns a function that removes them. */
export function installGlobalErrorHandlers(options: GlobalErrorHandlerOptions = {}) {
  const { notify, windowMs = 10_000, now = Date.now, target = window, log = console.error } = options
  const seen = new Map<string, number>()
  let lastNotice = Number.NEGATIVE_INFINITY
  let handling = false

  const handle = (reason: unknown) => {
    // A failure raised while reporting a failure is dropped, so the handlers can never feed themselves.
    if (handling) return
    handling = true
    try {
      const description = describe(reason)
      if (ignorable(reason, description)) return
      const time = now()
      const previous = seen.get(description)
      if (previous !== undefined && time - previous < windowMs) return
      seen.delete(description)
      seen.set(description, time)
      if (seen.size > MAX_TRACKED) seen.delete(seen.keys().next().value as string)
      // Different errors arriving in a burst still produce a single notice.
      if (time - lastNotice < windowMs) return
      lastNotice = time
      if (!notify?.(BACKGROUND_ERROR_NOTICE)) log('[Aerio] Unhandled renderer error:', reason)
    } catch {
      // Never let error reporting throw.
    } finally {
      handling = false
    }
  }

  const onError = (event: ErrorEvent) => handle(event.error ?? event.message)
  const onRejection = (event: PromiseRejectionEvent) => handle(event.reason)
  target.addEventListener('error', onError)
  target.addEventListener('unhandledrejection', onRejection)
  return () => {
    target.removeEventListener('error', onError)
    target.removeEventListener('unhandledrejection', onRejection)
  }
}
