// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { BACKGROUND_ERROR_NOTICE, installGlobalErrorHandlers } from './global-errors'
import { publishNotice, subscribeNotices } from './notices'

let uninstall: (() => void) | undefined
afterEach(() => { uninstall?.(); uninstall = undefined })

function reject(reason: unknown) {
  const event = new Event('unhandledrejection') as Event & { reason?: unknown }
  event.reason = reason
  window.dispatchEvent(event)
}
function fail(error: unknown, message = 'Script error') {
  window.dispatchEvent(new ErrorEvent('error', { error, message }))
}

function install(overrides: Parameters<typeof installGlobalErrorHandlers>[0] = {}) {
  const clock = { time: 1_000 }
  const notify = vi.fn(() => true)
  const log = vi.fn()
  uninstall = installGlobalErrorHandlers({ notify, log, now: () => clock.time, windowMs: 10_000, ...overrides })
  return { clock, notify, log }
}

describe('global error handlers', () => {
  it('surfaces unhandled rejections and uncaught errors as one calm notice', () => {
    const { notify, log } = install()
    reject(new Error('Sync exploded'))
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith(BACKGROUND_ERROR_NOTICE)
    expect(BACKGROUND_ERROR_NOTICE).not.toContain('Sync exploded')
    expect(log).not.toHaveBeenCalled()
  })

  it('drops identical errors inside the window and reports them again afterwards', () => {
    const { clock, notify } = install()
    fail(new Error('Same failure'))
    fail(new Error('Same failure'))
    reject(new Error('Same failure'))
    expect(notify).toHaveBeenCalledTimes(1)
    clock.time += 10_001
    fail(new Error('Same failure'))
    expect(notify).toHaveBeenCalledTimes(2)
  })

  it('shows a single notice for a burst of different errors', () => {
    const { clock, notify } = install()
    for (let index = 0; index < 80; index += 1) reject(new Error(`Failure ${index}`))
    expect(notify).toHaveBeenCalledTimes(1)
    clock.time += 10_001
    reject(new Error('Later failure'))
    expect(notify).toHaveBeenCalledTimes(2)
  })

  it('logs instead when no surface can show the notice', () => {
    const error = new Error('Nobody listening')
    const { log } = install({ notify: () => false })
    reject(error)
    expect(log).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalledWith('[Aerio] Unhandled renderer error:', error)
  })

  it('ignores cancelled requests and benign layout warnings', () => {
    const { notify, log } = install()
    reject(new DOMException('The operation was aborted', 'AbortError'))
    fail(undefined, 'ResizeObserver loop completed with undelivered notifications.')
    expect(notify).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
  })

  it('handles message-only errors and values that are not errors', () => {
    const { clock, notify } = install()
    fail(undefined, 'Uncaught failure text')
    clock.time += 10_001
    reject({ code: 42 })
    clock.time += 10_001
    const circular: Record<string, unknown> = {}
    circular.self = circular
    reject(circular)
    expect(notify).toHaveBeenCalledTimes(3)
  })

  it('never loops when showing the notice itself fails', () => {
    const notify = vi.fn((): boolean => {
      reject(new Error('Raised while notifying'))
      throw new Error('Toast failed')
    })
    install({ notify })
    expect(() => reject(new Error('Original failure'))).not.toThrow()
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('stops listening once removed', () => {
    const { notify } = install()
    uninstall?.()
    reject(new Error('After removal'))
    expect(notify).not.toHaveBeenCalled()
  })
})

describe('notices', () => {
  it('delivers to subscribers and reports whether anyone was listening', () => {
    expect(publishNotice('Nobody home')).toBe(false)
    const first = vi.fn(() => { throw new Error('listener failed') })
    const second = vi.fn()
    const stopFirst = subscribeNotices(first)
    const stopSecond = subscribeNotices(second)
    expect(publishNotice('Hello')).toBe(true)
    expect(first).toHaveBeenCalledWith('Hello')
    expect(second).toHaveBeenCalledWith('Hello')
    stopFirst()
    stopSecond()
    expect(publishNotice('Gone')).toBe(false)
  })
})
