import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const workerMock = vi.hoisted(() => {
  class FakeWorker {
    static instances: FakeWorker[] = []
    readonly path: string
    readonly handlers = new Map<string, Array<(value: unknown) => void>>()
    postMessage = vi.fn()
    terminate = vi.fn().mockResolvedValue(0)

    constructor(path: string) {
      this.path = path
      FakeWorker.instances.push(this)
    }

    on(event: string, handler: (value: unknown) => void) {
      this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler])
      return this
    }

    emit(event: string, value: unknown) {
      for (const handler of this.handlers.get(event) ?? []) handler(value)
    }
  }
  return { FakeWorker }
})

vi.mock('node:worker_threads', () => ({ Worker: workerMock.FakeWorker }))

import { DEFAULT_MAIL_WORKER_REQUEST_TIMEOUT_MS, MailWorkerClient } from './worker-client'

function latestWorker() {
  const worker = workerMock.FakeWorker.instances.at(-1)
  if (!worker) throw new Error('No fake worker was created')
  return worker
}

describe('MailWorkerClient', () => {
  beforeEach(() => {
    workerMock.FakeWorker.instances.length = 0
    // Restart backoff and request timeouts run on timers; fake ones keep a crash in one test from respawning a worker in the next.
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('starts the requested worker and resolves successful responses', async () => {
    const subject = new MailWorkerClient('mail-worker.js', vi.fn(), vi.fn())
    const result = subject.request({ type: 'accounts:list' })
    const worker = latestWorker()
    expect(worker.path).toBe('mail-worker.js')
    expect(worker.postMessage).toHaveBeenCalledWith({
      kind: 'request', id: expect.any(String), command: { type: 'accounts:list' }
    })
    const request = worker.postMessage.mock.calls[0][0]
    worker.emit('message', { kind: 'response', id: request.id, result: [{ id: 'account-1' }] })
    await expect(result).resolves.toEqual([{ id: 'account-1' }])
  })

  it('terminates an unresponsive worker and rejects every outstanding request', async () => {
    const subject = new MailWorkerClient('mail-worker.js', vi.fn(), vi.fn())
    const first = subject.request({ type: 'accounts:list' })
    const second = subject.request({ type: 'diagnostics:health' })
    const assertions = Promise.all([
      expect(first).rejects.toThrow('worker was closed'),
      expect(second).rejects.toThrow('worker was closed')
    ])
    await subject.terminate()
    await assertions
    expect(latestWorker().terminate).toHaveBeenCalledOnce()
  })

  it('rejects provider errors and ignores unknown response IDs', async () => {
    const subject = new MailWorkerClient('mail-worker.js', vi.fn(), vi.fn())
    latestWorker().emit('message', { kind: 'response', id: 'unknown', result: true })
    const result = subject.request({ type: 'storage:stats' })
    const request = latestWorker().postMessage.mock.calls[0][0]
    latestWorker().emit('message', { kind: 'response', id: request.id, error: { code: 'FAILED', message: 'Database failed' } })
    await expect(result).rejects.toThrow('Database failed')
  })

  it('forwards worker events to the renderer handler', () => {
    const eventHandler = vi.fn()
    new MailWorkerClient('mail-worker.js', vi.fn(), eventHandler)
    const event = { type: 'account-changed', accountId: 'account-1' }
    latestWorker().emit('message', { kind: 'event', event })
    expect(eventHandler).toHaveBeenCalledWith(event)
  })

  it('answers credential requests from the configured provider', async () => {
    const credential = { type: 'oauth' as const, accessToken: 'access-token' }
    const credentialProvider = vi.fn().mockResolvedValue(credential)
    new MailWorkerClient('mail-worker.js', credentialProvider, vi.fn())
    const worker = latestWorker()
    worker.emit('message', { kind: 'credential-request', id: 'credential-1', accountId: 'account-1' })
    await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledWith({
      kind: 'credential-response', id: 'credential-1', credential
    }))
    expect(credentialProvider).toHaveBeenCalledWith('account-1')
  })

  it.each([
    [new Error('Vault locked'), 'Vault locked'],
    ['credential unavailable', 'credential unavailable']
  ])('returns a serializable credential error for %p', async (failure, message) => {
    new MailWorkerClient('mail-worker.js', vi.fn().mockRejectedValue(failure), vi.fn())
    const worker = latestWorker()
    worker.emit('message', { kind: 'credential-request', id: 'credential-1', accountId: 'account-1' })
    await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledWith({
      kind: 'credential-response', id: 'credential-1', error: message
    }))
  })

  it('answers OpenPGP protection requests and refuses them without a protector', async () => {
    const protector = vi.fn().mockResolvedValue('protected')
    new MailWorkerClient('mail-worker.js', vi.fn(), vi.fn(), protector)
    const worker = latestWorker()
    const request = { message: 'raw', from: 'a@example.test', recipients: ['b@example.test'], options: { encrypt: true } }
    worker.emit('message', { kind: 'openpgp-request', id: 'pgp-1', ...request })
    await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledWith({ kind: 'openpgp-response', id: 'pgp-1', message: 'protected' }))
    expect(protector).toHaveBeenCalledWith(request)

    new MailWorkerClient('mail-worker.js', vi.fn(), vi.fn())
    const bare = latestWorker()
    bare.emit('message', { kind: 'openpgp-request', id: 'pgp-2', ...request })
    await vi.waitFor(() => expect(bare.postMessage).toHaveBeenCalledWith(expect.objectContaining({ kind: 'openpgp-response', id: 'pgp-2', error: expect.stringMatching(/not sent/) })))
  })

  it.each([
    [new Error('worker crashed'), 'worker crashed'],
    ['native crash', 'native crash']
  ])('rejects every pending request when the worker errors with %p', async (failure, message) => {
    const subject = new MailWorkerClient('mail-worker.js', vi.fn(), vi.fn())
    const first = subject.request({ type: 'accounts:list' })
    const second = subject.request({ type: 'labels:list', payload: {} })
    latestWorker().emit('error', failure)
    await expect(first).rejects.toThrow(message)
    await expect(second).rejects.toThrow(message)

    // The pending map was cleared, so a late response cannot settle a new request.
    latestWorker().emit('message', { kind: 'response', id: latestWorker().postMessage.mock.calls[0][0].id, result: [] })
  })

  it.each([[9, 'stopped unexpectedly (9)'], [0, 'stopped unexpectedly']])('rejects pending requests when the worker exits with code %d outside close()', async (code, message) => {
    const subject = new MailWorkerClient('mail-worker.js', vi.fn(), vi.fn(), undefined, { onLifecycle: vi.fn() })
    const failedRequest = subject.request({ type: 'accounts:list' })
    latestWorker().emit('exit', code)
    await expect(failedRequest).rejects.toThrow(message)
  })

  it('requests graceful shutdown and always terminates the worker', async () => {
    const subject = new MailWorkerClient('mail-worker.js', vi.fn(), vi.fn())
    const closing = subject.close()
    const worker = latestWorker()
    const shutdown = worker.postMessage.mock.calls[0][0]
    expect(shutdown.command).toEqual({ type: 'shutdown' })
    worker.emit('message', { kind: 'response', id: shutdown.id })
    await closing
    expect(worker.terminate).toHaveBeenCalledOnce()
  })

  it('terminates the worker when graceful shutdown fails, without rejecting close()', async () => {
    const subject = new MailWorkerClient('mail-worker.js', vi.fn(), vi.fn())
    const closing = subject.close()
    const worker = latestWorker()
    worker.emit('error', new Error('shutdown failed'))
    await expect(closing).resolves.toBeUndefined()
    expect(worker.terminate).toHaveBeenCalledOnce()
  })

  describe('crash recovery', () => {
    const initialize = { type: 'initialize' as const, payload: { databasePath: 'db.sqlite', contentPath: 'mail' } }

    function respond(worker = latestWorker(), index = worker.postMessage.mock.calls.length - 1, result?: unknown) {
      worker.emit('message', { kind: 'response', id: worker.postMessage.mock.calls[index][0].id, result })
    }

    function commands(worker = latestWorker()) {
      return worker.postMessage.mock.calls.map(([message]) => message.command)
    }

    async function initialized(options: ConstructorParameters<typeof MailWorkerClient>[4] = {}) {
      const onLifecycle = vi.fn()
      const eventHandler = vi.fn()
      const subject = new MailWorkerClient('mail-worker.js', vi.fn(), eventHandler, undefined, { onLifecycle, ...options })
      const ready = subject.request(initialize)
      respond()
      await ready
      return { subject, onLifecycle, eventHandler }
    }

    /** Lets the replayed configuration commands of a restarting worker succeed one by one. */
    async function completeReplay(count: number) {
      const worker = latestWorker()
      for (let index = 0; index < count; index += 1) {
        await vi.waitFor(() => expect(worker.postMessage.mock.calls.length).toBeGreaterThan(index))
        respond(worker, index)
      }
      await vi.advanceTimersByTimeAsync(0)
    }

    it('respawns after a crash, replays configuration and re-attaches listeners', async () => {
      const { subject, onLifecycle, eventHandler } = await initialized()
      const first = latestWorker()
      const network = subject.request({ type: 'network', payload: { online: false } })
      respond()
      const polling = subject.request({ type: 'polling', payload: { intervalMs: 5_000 } })
      respond()
      await Promise.all([network, polling])

      const lost = subject.request({ type: 'accounts:list' })
      first.emit('error', new Error('boom'))
      first.emit('exit', 1)
      await expect(lost).rejects.toThrow('boom')
      expect(onLifecycle).toHaveBeenCalledWith({ type: 'crashed', message: 'boom', exitCode: undefined, consecutiveCrashes: 1, rejectedRequests: 1, restartInMs: 1_000 })
      expect(workerMock.FakeWorker.instances).toHaveLength(1)

      await vi.advanceTimersByTimeAsync(1_000)
      expect(workerMock.FakeWorker.instances).toHaveLength(2)
      const second = latestWorker()
      expect(second.path).toBe('mail-worker.js')
      await completeReplay(3)
      expect(commands(second)).toEqual([
        initialize,
        { type: 'network', payload: { online: false } },
        { type: 'polling', payload: { intervalMs: 5_000, immediate: true } }
      ])
      expect(onLifecycle).toHaveBeenCalledWith({ type: 'restarting', attempt: 1 })
      expect(onLifecycle).toHaveBeenCalledWith({ type: 'restarted', attempt: 1 })

      const event = { type: 'connectivity', payload: { online: true } }
      second.emit('message', { kind: 'event', event })
      expect(eventHandler).toHaveBeenCalledWith(event)
      first.emit('message', { kind: 'event', event: { type: 'connectivity', payload: { online: false } } })
      expect(eventHandler).toHaveBeenCalledOnce()

      const after = subject.request({ type: 'accounts:list' })
      respond(second, 3, [])
      await expect(after).resolves.toEqual([])
    })

    it('queues requests made during a restart and sends them after the replay', async () => {
      const { subject } = await initialized()
      latestWorker().emit('exit', 1)
      const waiting = subject.request({ type: 'accounts:list' })
      await vi.advanceTimersByTimeAsync(1_000)
      const second = latestWorker()
      const duringReplay = subject.request({ type: 'storage:stats' })
      expect(commands(second)).toEqual([initialize])
      await completeReplay(1)
      expect(commands(second)).toEqual([initialize, { type: 'accounts:list' }, { type: 'storage:stats' }])
      respond(second, 1, [])
      respond(second, 2, { bytes: 1 })
      await expect(waiting).resolves.toEqual([])
      await expect(duringReplay).resolves.toEqual({ bytes: 1 })
    })

    it('times out a queued request instead of letting it hang', async () => {
      const { subject } = await initialized({ restartBaseDelayMs: 60_000, restartMaxDelayMs: 60_000 })
      latestWorker().emit('exit', 1)
      const waiting = subject.request({ type: 'accounts:list' }, { timeoutMs: 500 })
      const assertion = expect(waiting).rejects.toThrow('did not answer "accounts:list"')
      await vi.advanceTimersByTimeAsync(500)
      await assertion
    })

    it('backs off exponentially up to the cap, then gives up and rejects immediately', async () => {
      const { subject, onLifecycle } = await initialized({ restartMaxDelayMs: 3_000, maxConsecutiveCrashes: 4 })
      const delays: Array<number | null> = []
      for (let crash = 1; crash <= 4; crash += 1) {
        const queued = crash === 4 ? subject.request({ type: 'accounts:list' }) : null
        const assertion = queued ? expect(queued).rejects.toThrow(/4 times in a row/) : null
        // The first crash hits the running worker; later ones hit a worker that is still replaying.
        latestWorker().emit('exit', 1)
        await assertion
        const crashed = onLifecycle.mock.calls.map(([event]) => event).filter((event) => event.type === 'crashed').at(-1)!
        delays.push(crashed.restartInMs)
        if (crashed.restartInMs !== null) await vi.advanceTimersByTimeAsync(crashed.restartInMs)
      }
      expect(delays).toEqual([1_000, 2_000, 3_000, null])
      expect(onLifecycle).toHaveBeenCalledWith(expect.objectContaining({ type: 'gave-up', consecutiveCrashes: 4 }))
      const instances = workerMock.FakeWorker.instances.length
      await expect(subject.request({ type: 'accounts:list' })).rejects.toThrow(/not restarted/)
      await vi.advanceTimersByTimeAsync(120_000)
      expect(workerMock.FakeWorker.instances).toHaveLength(instances)
    })

    it('resets the crash count once a restarted worker has stayed up', async () => {
      const { onLifecycle } = await initialized({ stableAfterMs: 10_000 })
      latestWorker().emit('exit', 1)
      await vi.advanceTimersByTimeAsync(1_000)
      await completeReplay(1)
      await vi.advanceTimersByTimeAsync(10_000)
      latestWorker().emit('exit', 1)
      expect(onLifecycle).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'crashed', consecutiveCrashes: 1, restartInMs: 1_000 }))
    })

    it('counts a failed configuration replay as a crash and tries again', async () => {
      const { onLifecycle } = await initialized()
      latestWorker().emit('exit', 1)
      await vi.advanceTimersByTimeAsync(1_000)
      const second = latestWorker()
      second.emit('message', { kind: 'response', id: second.postMessage.mock.calls[0][0].id, error: { code: 'FAILED', message: 'Database is locked' } })
      await vi.advanceTimersByTimeAsync(0)
      expect(second.terminate).toHaveBeenCalledOnce()
      expect(onLifecycle).toHaveBeenCalledWith({ type: 'restart-failed', attempt: 1, message: 'Database is locked' })
      expect(onLifecycle).toHaveBeenCalledWith(expect.objectContaining({ type: 'crashed', consecutiveCrashes: 2, restartInMs: 2_000 }))
      await vi.advanceTimersByTimeAsync(2_000)
      expect(workerMock.FakeWorker.instances).toHaveLength(3)
    })

    it('does not respawn after close(), which waits for the worker to exit', async () => {
      const { subject, onLifecycle } = await initialized()
      const worker = latestWorker()
      let exited!: (code: number) => void
      worker.terminate.mockReturnValue(new Promise<number>((resolve) => { exited = resolve }))
      let closed = false
      const closing = subject.close().then(() => { closed = true })
      respond(worker)
      await vi.advanceTimersByTimeAsync(0)
      expect(worker.terminate).toHaveBeenCalledOnce()
      expect(closed).toBe(false)
      worker.emit('exit', 0)
      exited(0)
      await closing
      await vi.advanceTimersByTimeAsync(120_000)
      expect(workerMock.FakeWorker.instances).toHaveLength(1)
      expect(onLifecycle).not.toHaveBeenCalled()
      await expect(subject.request({ type: 'accounts:list' })).rejects.toThrow('worker was closed')
      await expect(subject.close()).resolves.toBeUndefined()
      expect(worker.terminate).toHaveBeenCalledOnce()
    })

    it('terminates a worker that does not answer shutdown', async () => {
      const { subject } = await initialized({ shutdownTimeoutMs: 2_000 })
      const worker = latestWorker()
      const closing = subject.close()
      await vi.advanceTimersByTimeAsync(2_000)
      await closing
      expect(worker.terminate).toHaveBeenCalledOnce()
    })

    it('cancels a scheduled restart and rejects queued requests when closed while down', async () => {
      const { subject } = await initialized()
      latestWorker().emit('exit', 1)
      const waiting = subject.request({ type: 'accounts:list' })
      const assertion = expect(waiting).rejects.toThrow('worker was closed')
      await subject.close()
      await assertion
      await vi.advanceTimersByTimeAsync(120_000)
      expect(workerMock.FakeWorker.instances).toHaveLength(1)
    })
  })

  describe('request timeouts', () => {
    it('rejects an unanswered request after the default timeout and ignores a late response', async () => {
      const subject = new MailWorkerClient('mail-worker.js', vi.fn(), vi.fn())
      const result = subject.request({ type: 'accounts:list' })
      const assertion = expect(result).rejects.toThrow('did not answer "accounts:list" within 600 seconds')
      await vi.advanceTimersByTimeAsync(DEFAULT_MAIL_WORKER_REQUEST_TIMEOUT_MS)
      await assertion
      const worker = latestWorker()
      worker.emit('message', { kind: 'response', id: worker.postMessage.mock.calls[0][0].id, result: [] })
      // The worker itself is left running for other requests.
      expect(worker.terminate).not.toHaveBeenCalled()
    })

    it.each([
      { type: 'drafts:send', payload: {} },
      { type: 'invitations:send', payload: {} },
      { type: 'import:start', payload: {} },
      { type: 'attachment:extract', payload: {} },
      { type: 'offline:server-search', payload: {} }
    ] as never[])('never applies the default timeout to %j', async (command) => {
      const subject = new MailWorkerClient('mail-worker.js', vi.fn(), vi.fn())
      let settled = false
      const result = subject.request(command)
      void result.finally(() => { settled = true })
      await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
      expect(settled).toBe(false)
      const worker = latestWorker()
      worker.emit('message', { kind: 'response', id: worker.postMessage.mock.calls[0][0].id, result: true })
      await expect(result).resolves.toBe(true)
    })

    it('honours a per-call override, including disabling the timeout', async () => {
      const subject = new MailWorkerClient('mail-worker.js', vi.fn(), vi.fn())
      const short = subject.request({ type: 'accounts:list' }, { timeoutMs: 1_000 })
      const assertion = expect(short).rejects.toThrow('within 1 seconds')
      let settled = false
      void subject.request({ type: 'storage:stats' }, { timeoutMs: null }).finally(() => { settled = true })
      await vi.advanceTimersByTimeAsync(1_000)
      await assertion
      await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
      expect(settled).toBe(false)
    })
  })
})
