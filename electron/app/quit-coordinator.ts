/**
 * Holds the first quit request until the mail worker has shut down, then quits for real.
 *
 * Electron emits `before-quit` for every `app.quit()`, so the coordinator is a one-way state machine:
 * `running` → `closing` (services released, quit held back) → `closed` (every later quit passes through).
 * An update install is never held back: electron-updater has already started the installer.
 */
export type QuitStage = 'running' | 'closing' | 'closed'

export interface QuitCoordinatorOptions {
  /** Synchronous teardown; runs exactly once, on the first quit request. */
  release(): void
  /** Starts the worker shutdown, or returns undefined when there is no worker to wait for. */
  closeWorker(): Promise<unknown> | undefined
  /** Asks the application to quit again once the wait is over. */
  quit(): void
  /** Upper bound for the wait, for a worker thread that never exits. */
  timeoutMs: number
}

export function createQuitCoordinator(options: QuitCoordinatorOptions) {
  let stage: QuitStage = 'running'
  let installingUpdate = false
  return {
    get stage() { return stage },
    /** Call when the updater announces `before-quit-for-update`. */
    updateInstalling() { installingUpdate = true },
    beforeQuit(event: { preventDefault(): void }) {
      if (stage === 'closed') return
      if (stage === 'closing') {
        // The first request is still waiting for the worker; it quits when that finishes.
        if (!installingUpdate) event.preventDefault()
        return
      }
      stage = 'closing'
      options.release()
      let closing: Promise<unknown> | undefined
      try { closing = options.closeWorker() } catch { /* A worker that cannot be closed must not stop the quit. */ }
      if (!closing || installingUpdate) {
        void closing?.catch(() => undefined)
        stage = 'closed'
        return
      }
      event.preventDefault()
      let timer: ReturnType<typeof setTimeout> | undefined
      void Promise.race([
        closing.catch(() => undefined),
        new Promise<void>((resolve) => { timer = setTimeout(resolve, options.timeoutMs) })
      ]).then(() => {
        clearTimeout(timer)
        stage = 'closed'
        options.quit()
      })
    }
  }
}
