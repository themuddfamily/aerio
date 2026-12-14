import { afterEach, describe, expect, it, vi } from 'vitest'
import { createQuitCoordinator } from './quit-coordinator'

const deferred = () => {
  let resolve: () => void = () => {}
  let reject: (error: Error) => void = () => {}
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
const event = () => ({ preventDefault: vi.fn() })
const setup = (closeWorker: () => Promise<unknown> | undefined) => {
  const options = { release: vi.fn(), closeWorker: vi.fn(closeWorker), quit: vi.fn(), timeoutMs: 15_000 }
  return { options, coordinator: createQuitCoordinator(options) }
}

afterEach(() => { vi.useRealTimers() })

describe('quit coordinator', () => {
  it('holds the first quit until the worker has closed, then quits once and lets that quit through', async () => {
    const closing = deferred()
    const { options, coordinator } = setup(() => closing.promise)
    const first = event()
    coordinator.beforeQuit(first)
    expect(first.preventDefault).toHaveBeenCalledOnce()
    expect(options.release).toHaveBeenCalledOnce()
    expect(coordinator.stage).toBe('closing')

    const second = event()
    coordinator.beforeQuit(second)
    expect(second.preventDefault).toHaveBeenCalledOnce()
    expect(options.release).toHaveBeenCalledOnce()
    expect(options.closeWorker).toHaveBeenCalledOnce()
    await Promise.resolve()
    expect(options.quit).not.toHaveBeenCalled()

    closing.resolve()
    await vi.waitFor(() => expect(options.quit).toHaveBeenCalledOnce())
    expect(coordinator.stage).toBe('closed')
    const last = event()
    coordinator.beforeQuit(last)
    expect(last.preventDefault).not.toHaveBeenCalled()
    expect(options.release).toHaveBeenCalledOnce()
    expect(options.quit).toHaveBeenCalledOnce()
  })

  it('quits after the timeout when the worker never exits, and still quits when closing fails', async () => {
    vi.useFakeTimers()
    const stuck = setup(() => new Promise(() => {}))
    stuck.coordinator.beforeQuit(event())
    await vi.advanceTimersByTimeAsync(14_999)
    expect(stuck.options.quit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(stuck.options.quit).toHaveBeenCalledOnce()
    expect(stuck.coordinator.stage).toBe('closed')

    const failing = setup(() => Promise.reject(new Error('terminate failed')))
    failing.coordinator.beforeQuit(event())
    await vi.advanceTimersByTimeAsync(0)
    expect(failing.options.quit).toHaveBeenCalledOnce()
    // The timer of a finished wait is cleared, so nothing quits a second time.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(failing.options.quit).toHaveBeenCalledOnce()
    expect(stuck.options.quit).toHaveBeenCalledOnce()
  })

  it('does not hold the quit when there is no worker or when closing it throws', () => {
    const none = setup(() => undefined)
    const first = event()
    none.coordinator.beforeQuit(first)
    expect(first.preventDefault).not.toHaveBeenCalled()
    expect(none.options.release).toHaveBeenCalledOnce()
    expect(none.coordinator.stage).toBe('closed')
    expect(none.options.quit).not.toHaveBeenCalled()

    const throwing = setup(() => { throw new Error('no worker') })
    const second = event()
    throwing.coordinator.beforeQuit(second)
    expect(second.preventDefault).not.toHaveBeenCalled()
    expect(throwing.coordinator.stage).toBe('closed')
  })

  it('never holds back an update install, before or during the wait', async () => {
    const closing = deferred()
    const early = setup(() => closing.promise)
    early.coordinator.updateInstalling()
    const first = event()
    early.coordinator.beforeQuit(first)
    expect(first.preventDefault).not.toHaveBeenCalled()
    expect(early.options.release).toHaveBeenCalledOnce()
    // The worker is still told to shut down; nothing waits for it.
    expect(early.options.closeWorker).toHaveBeenCalledOnce()
    expect(early.coordinator.stage).toBe('closed')
    closing.resolve()
    await Promise.resolve()
    expect(early.options.quit).not.toHaveBeenCalled()

    const late = setup(() => new Promise(() => {}))
    late.coordinator.beforeQuit(event())
    late.coordinator.updateInstalling()
    const install = event()
    late.coordinator.beforeQuit(install)
    expect(install.preventDefault).not.toHaveBeenCalled()
  })
})
