import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAppLock, registerAppLockIpc } from './app-lock'

function setup(initial?: { salt: string; verifier: string }) {
  let record = initial
  const database = {
    prepare: (sql: string) => ({
      get: () => sql.includes('SELECT salt, verifier') ? record : undefined,
      run: (...args: string[]) => {
        if (sql.includes('INSERT INTO app_lock')) record = { salt: args[0], verifier: args[1] }
        if (sql.includes('DELETE FROM app_lock')) record = undefined
      }
    })
  }
  const options = { database: vi.fn(() => database as never), locking: vi.fn(), published: vi.fn() }
  return { lock: createAppLock(options), options, record: () => record, setRecord: (value: typeof record) => { record = value } }
}

afterEach(() => { vi.useRealTimers() })

describe('app lock', () => {
  it('enables with a valid passphrase, stores only a salted verifier, and publishes each change', () => {
    const { lock, options, record } = setup()
    expect(lock.status()).toEqual({ enabled: false, locked: false })
    for (const weak of [undefined, 42, 'short', '        ', ' padded ', 'x'.repeat(257)]) expect(() => lock.enable(weak)).toThrow(/8 to 256 characters/)
    expect(record()).toBeUndefined()

    expect(lock.enable('correct horse battery')).toEqual({ enabled: true, locked: false })
    expect(record()!.salt).toMatch(/^[A-Za-z0-9+/]{22}==$/)
    expect(record()!.verifier).toMatch(/^[A-Za-z0-9+/]{43}=$/)
    expect(JSON.stringify(record())).not.toContain('correct horse')
    expect(options.published).toHaveBeenLastCalledWith({ enabled: true, locked: false })
    expect(() => lock.enable('another passphrase')).toThrow(/already enabled/)

    expect(lock.lock()).toEqual({ enabled: true, locked: true })
    expect(lock.locked).toBe(true)
    expect(options.locking).toHaveBeenCalledOnce()
    // Unlocked keys are dropped before anything hears about the lock.
    expect(options.locking.mock.invocationCallOrder[0]).toBeLessThan(options.published.mock.invocationCallOrder.at(-1)!)

    expect(() => lock.unlock('wrong passphrase')).toThrow(/incorrect/)
    expect(lock.locked).toBe(true)
    expect(lock.unlock('correct horse battery')).toEqual({ enabled: true, locked: false })
    expect(() => lock.disable('wrong passphrase')).toThrow(/incorrect/)
    expect(lock.disable('correct horse battery')).toEqual({ enabled: false, locked: false })
    expect(record()).toBeUndefined()
  })

  it('starts locked when a lock is configured and does nothing when none is', () => {
    const configured = setup()
    configured.lock.enable('correct horse battery')
    const restarted = setup(configured.record())
    expect(restarted.lock.locked).toBe(false)
    restarted.lock.initialize()
    expect(restarted.lock.status()).toEqual({ enabled: true, locked: true })

    const none = setup()
    none.lock.initialize()
    expect(none.lock.locked).toBe(false)
    expect(none.lock.lock()).toEqual({ enabled: false, locked: false })
    expect(none.options.locking).not.toHaveBeenCalled()
    expect(none.options.published).not.toHaveBeenCalled()
    expect(none.lock.unlock('anything at all')).toEqual({ enabled: false, locked: false })
    expect(() => none.lock.disable('anything at all')).toThrow(/not enabled/)
  })

  it('blocks further attempts for thirty seconds after five wrong passphrases, even the right one', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-14T10:00:00Z'))
    const { lock } = setup()
    lock.enable('correct horse battery')
    lock.lock()
    for (let attempt = 0; attempt < 5; attempt += 1) expect(() => lock.unlock(`wrong passphrase ${attempt}`)).toThrow(/incorrect/)
    expect(() => lock.unlock('correct horse battery')).toThrow(/Too many attempts. Try again in 30 seconds/)
    vi.advanceTimersByTime(29_000)
    expect(() => lock.unlock('correct horse battery')).toThrow(/Try again in 1 seconds/)
    expect(() => lock.disable('correct horse battery')).toThrow(/Too many attempts/)
    expect(lock.locked).toBe(true)
    vi.advanceTimersByTime(1_000)
    expect(lock.unlock('correct horse battery')).toEqual({ enabled: true, locked: false })
    // A success clears the count: four more mistakes do not block.
    lock.lock()
    for (let attempt = 0; attempt < 4; attempt += 1) expect(() => lock.unlock('still wrong')).toThrow(/incorrect/)
    expect(lock.unlock('correct horse battery').locked).toBe(false)
  })

  it('rejects malformed input and stored data, and reports a database that is not open', () => {
    const { lock, setRecord, options } = setup()
    lock.enable('correct horse battery')
    lock.lock()
    for (const bad of [undefined, null, 42, {}, 'x'.repeat(257)]) expect(() => lock.unlock(bad)).toThrow(/Enter the app-lock passphrase/)
    setRecord({ salt: 'not base64', verifier: 'nope' })
    expect(() => lock.status()).toThrow(/app-lock data is invalid/)
    options.database.mockReturnValue(null as never)
    expect(() => lock.status()).toThrow(/database is not ready/)
  })

  it('registers the five lock channels', () => {
    const { lock } = setup()
    const handlers = new Map<string, (event: unknown, ...args: any[]) => unknown>()
    registerAppLockIpc({ handle: (channel, listener) => handlers.set(channel, listener) }, lock)
    expect([...handlers.keys()]).toEqual(['app-lock:status', 'app-lock:enable', 'app-lock:disable', 'app-lock:lock', 'app-lock:unlock'])
    expect(handlers.get('app-lock:enable')!({}, 'correct horse battery')).toEqual({ enabled: true, locked: false })
    expect(handlers.get('app-lock:lock')!({})).toEqual({ enabled: true, locked: true })
    expect(handlers.get('app-lock:status')!({})).toEqual({ enabled: true, locked: true })
    expect(handlers.get('app-lock:unlock')!({}, 'correct horse battery')).toEqual({ enabled: true, locked: false })
    expect(handlers.get('app-lock:disable')!({}, 'correct horse battery')).toEqual({ enabled: false, locked: false })
  })
})
