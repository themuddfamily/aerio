import { Worker } from 'node:worker_threads'
import type { MailWorkerEvent } from '@shared/types/mail-types'
import type {
  MailWorkerCommand,
  MailWorkerResult,
  WorkerEventMessage,
  WorkerResponse,
  WorkerCredentialRequest,
  WorkerOpenPgpRequest,
  AccountCredential
} from './mail-protocol'

type WorkerMessage = WorkerResponse | WorkerEventMessage | WorkerCredentialRequest | WorkerOpenPgpRequest
export type OpenPgpProtector = (request: Omit<WorkerOpenPgpRequest, 'kind' | 'id'>) => Promise<string>

/** Default safety-net timeout for a request the worker never answers. */
export const DEFAULT_MAIL_WORKER_REQUEST_TIMEOUT_MS = 10 * 60_000

/**
 * Commands that never get the default timeout.
 *
 * Send-type commands: a timeout would be reported as a failure although the
 * message may already have left, inviting a duplicate send. Bulk and
 * network-bound commands: their legitimate duration has no useful upper bound.
 * They still reject promptly when the worker crashes or is closed.
 */
const NO_DEFAULT_TIMEOUT = new Set<string>([
  // Sends, or commands that can send mail as a side effect.
  'drafts:send', 'drafts:schedule', 'invitations:send', 'receipts:respond',
  'task-delegations:assign', 'task-delegations:update', 'task-delegations:respond', 'task-delegations:retry',
  'merge:create', 'merge:resume', 'merge:resolve', 'quick-actions:run', 'rules:run', 'pop3', 'owners:resolve-held',
  // Long-running or unbounded work.
  'initialize', 'import:start', 'import:resume', 'import:resolve', 'local:transfer',
  'archive:run', 'archive:resume', 'sync:start', 'sync:rebuild', 'owners:sync',
  'attachment:extract', 'drafts:stage-message-attachments', 'mail:export', 'mail:copy',
  'duplicates:scan', 'duplicates:trash', 'offline:extend', 'offline:reclaim', 'offline:server-search',
  'accounts:disconnect'
])

export interface MailWorkerRequestOptions {
  /** Overrides the timeout for this call. `0`, `null` or `Infinity` disables it. */
  timeoutMs?: number | null
}

export type MailWorkerLifecycleEvent =
  | { type: 'crashed'; message: string; exitCode?: number; consecutiveCrashes: number; rejectedRequests: number; restartInMs: number | null }
  | { type: 'restarting'; attempt: number }
  | { type: 'restarted'; attempt: number }
  | { type: 'restart-failed'; attempt: number; message: string }
  | { type: 'gave-up'; consecutiveCrashes: number; message: string }

export interface MailWorkerClientOptions {
  /** Crash and restart notifications. Defaults to a console warning. */
  onLifecycle?: (event: MailWorkerLifecycleEvent) => void
  /** Timeout for commands outside the no-timeout list. `0` disables it. */
  requestTimeoutMs?: number
  /** How long a graceful shutdown may take before the worker is terminated. */
  shutdownTimeoutMs?: number
  restartBaseDelayMs?: number
  restartMaxDelayMs?: number
  /** Consecutive crashes after which the client stops restarting the worker. */
  maxConsecutiveCrashes?: number
  /** A worker that stays up this long resets the consecutive-crash count. */
  stableAfterMs?: number
}

interface PendingRequest {
  command: MailWorkerCommand
  resolve: (value: MailWorkerResult) => void
  reject: (error: Error) => void
  timer?: ReturnType<typeof setTimeout>
  /** Internal replay requests are sent while user requests are still held back. */
  internal?: boolean
}

type State = 'ready' | 'restoring' | 'waiting' | 'failed' | 'closed'

function unref(timer: ReturnType<typeof setTimeout>) {
  ;(timer as { unref?: () => void }).unref?.()
  return timer
}

export class MailWorkerClient {
  private worker: Worker | null = null
  private state: State = 'ready'
  private pending = new Map<string, PendingRequest>()
  /** Requests made while the worker is restarting; sent once it is restored. */
  private queued: string[] = []
  private initializeCommand: MailWorkerCommand | null = null
  private networkCommand: MailWorkerCommand | null = null
  private pollingCommand: MailWorkerCommand | null = null
  private consecutiveCrashes = 0
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private stableTimer: ReturnType<typeof setTimeout> | null = null
  private failure: Error | null = null
  private closing: Promise<void> | null = null

  private readonly requestTimeoutMs: number
  private readonly shutdownTimeoutMs: number
  private readonly restartBaseDelayMs: number
  private readonly restartMaxDelayMs: number
  private readonly maxConsecutiveCrashes: number
  private readonly stableAfterMs: number

  constructor(
    private readonly workerPath: string,
    private readonly credentialProvider: (accountId: string) => Promise<AccountCredential>,
    private readonly eventHandler: (event: MailWorkerEvent) => void,
    private readonly openPgpProtector?: OpenPgpProtector,
    private readonly options: MailWorkerClientOptions = {}
  ) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_MAIL_WORKER_REQUEST_TIMEOUT_MS
    this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? 10_000
    this.restartBaseDelayMs = options.restartBaseDelayMs ?? 1_000
    this.restartMaxDelayMs = options.restartMaxDelayMs ?? 30_000
    this.maxConsecutiveCrashes = options.maxConsecutiveCrashes ?? 5
    this.stableAfterMs = options.stableAfterMs ?? 60_000
    this.spawn()
  }

  private spawn() {
    const worker = new Worker(this.workerPath)
    this.worker = worker
    // Every listener ignores a worker that has since been replaced.
    worker.on('message', (message: WorkerMessage) => {
      if (this.worker === worker) void this.onMessage(worker, message)
    })
    worker.on('error', (error) => {
      this.onWorkerDown(worker, error instanceof Error ? error.message : String(error), error)
    })
    worker.on('exit', (code) => {
      this.onWorkerDown(worker, code === 0 ? 'The mail worker stopped unexpectedly' : `The mail worker stopped unexpectedly (${code})`, undefined, code)
    })
    return worker
  }

  private lifecycle(event: MailWorkerLifecycleEvent) {
    try {
      if (this.options.onLifecycle) this.options.onLifecycle(event)
      else console.warn('[mail-worker]', event.type, event)
    } catch {
      // A failing diagnostic sink must not break worker recovery.
    }
  }

  private rejectAll(error: Error) {
    const count = this.pending.size
    for (const request of this.pending.values()) {
      if (request.timer) clearTimeout(request.timer)
      request.reject(error)
    }
    this.pending.clear()
    this.queued = []
    return count
  }

  /** Handles both `error` and `exit`; Node emits `exit` after `error`, so the second call is a no-op. */
  private onWorkerDown(worker: Worker, message: string, cause?: unknown, exitCode?: number) {
    if (this.worker !== worker) return
    this.worker = null
    if (this.stableTimer) clearTimeout(this.stableTimer)
    this.stableTimer = null
    const error = new Error(message, cause === undefined ? undefined : { cause })
    if (this.state === 'closed') {
      // An exit during close() is expected; an error during it only settles what is still pending.
      this.rejectAll(cause === undefined ? new Error('The mail worker was closed') : error)
      return
    }
    // Requests still waiting for a restart were never sent; they stay queued for the next attempt.
    const keep = this.queued.map((id) => [id, this.pending.get(id)] as const).filter((entry): entry is readonly [string, PendingRequest] => Boolean(entry[1]))
    for (const [id] of keep) this.pending.delete(id)
    const rejectedRequests = this.rejectAll(error)
    for (const [id, request] of keep) {
      this.pending.set(id, request)
      this.queued.push(id)
    }
    this.consecutiveCrashes += 1
    if (this.consecutiveCrashes >= this.maxConsecutiveCrashes) {
      this.state = 'failed'
      this.failure = new Error(`The mail engine stopped ${this.consecutiveCrashes} times in a row and was not restarted. Restart Aerio to use mail again. Last error: ${message}`)
      this.lifecycle({ type: 'crashed', message, exitCode, consecutiveCrashes: this.consecutiveCrashes, rejectedRequests, restartInMs: null })
      this.rejectAll(this.failure)
      this.lifecycle({ type: 'gave-up', consecutiveCrashes: this.consecutiveCrashes, message: this.failure.message })
      return
    }
    const restartInMs = Math.min(this.restartMaxDelayMs, this.restartBaseDelayMs * 2 ** (this.consecutiveCrashes - 1))
    this.state = 'waiting'
    this.lifecycle({ type: 'crashed', message, exitCode, consecutiveCrashes: this.consecutiveCrashes, rejectedRequests, restartInMs })
    this.restartTimer = unref(setTimeout(() => {
      this.restartTimer = null
      void this.restart()
    }, restartInMs))
  }

  private async restart() {
    if (this.state !== 'waiting') return
    const attempt = this.consecutiveCrashes
    this.lifecycle({ type: 'restarting', attempt })
    this.state = 'restoring'
    let worker: Worker
    try {
      worker = this.spawn()
    } catch (error) {
      // Treated like a crash so the backoff and the give-up limit still apply.
      this.state = 'waiting'
      const placeholder = {} as Worker
      this.worker = placeholder
      this.onWorkerDown(placeholder, error instanceof Error ? error.message : String(error), error)
      return
    }
    try {
      // Restore what main configured on the previous worker before anything else runs.
      if (this.initializeCommand) await this.send(this.initializeCommand, { internal: true, timeoutMs: this.requestTimeoutMs })
      if (this.networkCommand) await this.send(this.networkCommand, { internal: true, timeoutMs: this.requestTimeoutMs })
      if (this.pollingCommand) await this.send(this.pollingCommand, { internal: true, timeoutMs: this.requestTimeoutMs })
    } catch (error) {
      // A crash during the replay was already handled by onWorkerDown.
      if (this.worker !== worker || this.state !== 'restoring') return
      const message = error instanceof Error ? error.message : String(error)
      this.lifecycle({ type: 'restart-failed', attempt, message })
      void Promise.resolve(worker.terminate()).catch(() => undefined)
      this.onWorkerDown(worker, `The mail worker could not be restarted: ${message}`, error)
      return
    }
    if (this.worker !== worker || this.state !== 'restoring') return
    this.state = 'ready'
    this.markStableLater()
    this.lifecycle({ type: 'restarted', attempt })
    const queued = this.queued
    this.queued = []
    for (const id of queued) {
      const request = this.pending.get(id)
      if (request) this.post(worker, id, request.command)
    }
  }

  private markStableLater() {
    if (this.stableTimer) clearTimeout(this.stableTimer)
    this.stableTimer = unref(setTimeout(() => {
      this.stableTimer = null
      this.consecutiveCrashes = 0
    }, this.stableAfterMs))
  }

  private post(worker: Worker, id: string, command: MailWorkerCommand) {
    try {
      worker.postMessage({ kind: 'request', id, command })
    } catch (error) {
      const request = this.pending.get(id)
      if (!request) return
      this.pending.delete(id)
      if (request.timer) clearTimeout(request.timer)
      request.reject(error instanceof Error ? error : new Error(String(error)))
    }
  }

  private reply(worker: Worker, message: unknown) {
    try { worker.postMessage(message) } catch { /* The worker that asked is gone. */ }
  }

  private async onMessage(worker: Worker, message: WorkerMessage) {
    if (message.kind === 'event') {
      this.eventHandler(message.event)
      return
    }
    if (message.kind === 'credential-request') {
      try {
        const credential = await this.credentialProvider(message.accountId)
        this.reply(worker, { kind: 'credential-response', id: message.id, credential })
      } catch (error) {
        this.reply(worker, { kind: 'credential-response', id: message.id, error: error instanceof Error ? error.message : String(error) })
      }
      return
    }
    if (message.kind === 'openpgp-request') {
      try {
        if (!this.openPgpProtector) throw new Error('OpenPGP is not available. The message was not sent; your draft is kept.')
        const { kind: _kind, id: _id, ...request } = message
        this.reply(worker, { kind: 'openpgp-response', id: message.id, message: await this.openPgpProtector(request) })
      } catch (error) {
        this.reply(worker, { kind: 'openpgp-response', id: message.id, error: error instanceof Error ? error.message : String(error) })
      }
      return
    }
    const request = this.pending.get(message.id)
    if (!request) return
    this.pending.delete(message.id)
    if (request.timer) clearTimeout(request.timer)
    if (message.error) {
      request.reject(new Error(message.error.message))
      return
    }
    // Remember the configuration a replacement worker needs.
    if (!request.internal) {
      if (request.command.type === 'initialize') this.initializeCommand = request.command
      else if (request.command.type === 'network') this.networkCommand = request.command
      // Replayed with `immediate` so a restarted worker resumes checking mail right away.
      else if (request.command.type === 'polling') this.pollingCommand = { type: 'polling', payload: { ...request.command.payload, immediate: true } }
    }
    request.resolve(message.result)
  }

  private timeoutFor(command: MailWorkerCommand, options?: MailWorkerRequestOptions) {
    const timeoutMs = options && 'timeoutMs' in options && options.timeoutMs !== undefined
      ? options.timeoutMs
      : NO_DEFAULT_TIMEOUT.has(command.type) ? null : this.requestTimeoutMs
    return timeoutMs && Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : null
  }

  private send<T extends MailWorkerResult = void>(command: MailWorkerCommand, options?: MailWorkerRequestOptions & { internal?: boolean }) {
    if (this.state === 'closed') return Promise.reject<T>(new Error('The mail worker was closed'))
    if (this.state === 'failed') return Promise.reject<T>(this.failure ?? new Error('The mail engine is not running'))
    const id = crypto.randomUUID()
    return new Promise<T>((resolve, reject) => {
      const request: PendingRequest = { command, resolve: (value) => resolve(value as T), reject, internal: options?.internal }
      const timeoutMs = this.timeoutFor(command, options)
      if (timeoutMs) {
        // The clock starts now, so time spent waiting for a restart counts too.
        request.timer = unref(setTimeout(() => {
          if (!this.pending.delete(id)) return
          this.queued = this.queued.filter((queuedId) => queuedId !== id)
          reject(new Error(`The mail engine did not answer "${command.type}" within ${Math.round(timeoutMs / 1000)} seconds`))
        }, timeoutMs))
      }
      this.pending.set(id, request)
      if (this.worker && (this.state === 'ready' || options?.internal)) this.post(this.worker, id, command)
      else this.queued.push(id)
    })
  }

  /**
   * Sends a command to the worker. While the worker restarts after a crash the
   * request waits for it; once the client has given up or is closed it rejects
   * immediately. It never stays pending on a dead worker.
   */
  request<T extends MailWorkerResult = void>(command: MailWorkerCommand, options?: MailWorkerRequestOptions) {
    return this.send<T>(command, options)
  }

  private stop() {
    const worker = this.worker
    this.state = 'closed'
    if (this.restartTimer) clearTimeout(this.restartTimer)
    if (this.stableTimer) clearTimeout(this.stableTimer)
    this.restartTimer = null
    this.stableTimer = null
    return worker
  }

  /**
   * Shuts the worker down gracefully and resolves once its thread has exited.
   * Never triggers a restart and never rejects, so it is safe to await at quit.
   */
  close(): Promise<void> {
    this.closing ??= (async () => {
      const graceful = this.state === 'ready' && this.worker
        ? this.send({ type: 'shutdown' }, { timeoutMs: this.shutdownTimeoutMs }).catch(() => undefined)
        : null
      // Marked closed before waiting, so an exit during shutdown is not treated as a crash.
      const worker = this.stop()
      if (graceful) await graceful
      this.rejectAll(new Error('The mail worker was closed'))
      this.worker = null
      // terminate() settles only after the thread has exited.
      if (worker) await Promise.resolve(worker.terminate()).catch(() => undefined)
    })()
    return this.closing
  }

  /** Stops the worker immediately, without a graceful shutdown. Never triggers a restart. */
  async terminate() {
    const worker = this.stop()
    this.rejectAll(new Error('The mail worker was closed'))
    this.worker = null
    if (worker) await worker.terminate()
  }
}
