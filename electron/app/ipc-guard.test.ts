import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { frameShowsTarget, frameUrlStartsWith, installIpcGuard, LOCKED_MESSAGE, rendererTarget, UNTRUSTED_SENDER_MESSAGE } from './ipc-guard'

const page = resolve('app-bundle', 'dist', 'index.html')
const pageUrl = pathToFileURL(page).href
const top = (url: string) => {
  const frame = { url, parent: null, frameTreeNodeId: 1 }
  return { sender: { id: 1, mainFrame: frame }, senderFrame: frame }
}

describe('renderer frame trust', () => {
  const target = rendererTarget({ file: page })

  it('accepts only the top-level frame showing the app page', () => {
    expect(frameShowsTarget(top(pageUrl), target)).toBe(true)
    expect(frameShowsTarget(top(`${pageUrl}?view=message&threadId=t#top`), target)).toBe(true)
    expect(frameShowsTarget(top(pathToFileURL(resolve('app-bundle', 'dist', 'other.html')).href), target)).toBe(false)
    expect(frameShowsTarget(top(pathToFileURL(resolve('elsewhere', 'dist', 'index.html')).href), target)).toBe(false)
    expect(frameShowsTarget(top('https://evil.example/dist/index.html'), target)).toBe(false)
    expect(frameShowsTarget(top('about:blank'), target)).toBe(false)
    expect(frameShowsTarget(top('not a url'), target)).toBe(false)
    expect(frameShowsTarget(top(pageUrl), undefined)).toBe(false)
  })

  it('rejects subframes, missing frames and frames that are not the sender\'s main frame', () => {
    const main = { url: pageUrl, parent: null, frameTreeNodeId: 1 }
    expect(frameShowsTarget({ sender: { mainFrame: main }, senderFrame: { url: pageUrl, parent: main, frameTreeNodeId: 2 } }, target)).toBe(false)
    expect(frameShowsTarget({ sender: { mainFrame: main }, senderFrame: { url: pageUrl, parent: null, frameTreeNodeId: 2 } }, target)).toBe(false)
    expect(frameShowsTarget({ sender: { mainFrame: main }, senderFrame: { url: pageUrl, parent: null, frameTreeNodeId: 1 } }, target)).toBe(true)
    expect(frameShowsTarget({ sender: { mainFrame: main }, senderFrame: null }, target)).toBe(false)
    expect(frameShowsTarget({ sender: { mainFrame: main } }, target)).toBe(false)
    expect(frameShowsTarget({ get senderFrame(): never { throw new Error('destroyed') } }, target)).toBe(false)
  })

  it('compares Windows paths without regard to case and other platforms exactly', () => {
    const upper = top(pageUrl.replace('index.html', 'INDEX.HTML'))
    expect(frameShowsTarget(upper, target, 'win32')).toBe(true)
    expect(frameShowsTarget(upper, target, 'linux')).toBe(false)
  })

  it('matches the development server by origin only', () => {
    const dev = rendererTarget({ url: 'http://localhost:5173/?workspace=connected' })
    expect(frameShowsTarget(top('http://localhost:5173/?view=message'), dev)).toBe(true)
    expect(frameShowsTarget(top('http://localhost:5174/'), dev)).toBe(false)
    expect(frameShowsTarget(top('https://localhost:5173/'), dev)).toBe(false)
    expect(frameShowsTarget(top(pageUrl), dev)).toBe(false)
  })

  it('checks a service page by URL prefix on its top-level frame', () => {
    expect(frameUrlStartsWith(top('aerio-chat-service://app/index.html'), 'aerio-chat-service://app/')).toBe(true)
    expect(frameUrlStartsWith(top('aerio-chat-service://other/index.html'), 'aerio-chat-service://app/')).toBe(false)
    expect(frameUrlStartsWith({ sender: {}, senderFrame: { url: 'aerio-chat-service://app/index.html', parent: {} } }, 'aerio-chat-service://app/')).toBe(false)
  })
})

describe('installIpcGuard', () => {
  const setup = () => {
    const handlers = new Map<string, (...args: any[]) => any>()
    const listeners = new Map<string, (...args: any[]) => any>()
    const ipc = {
      handle: vi.fn((channel: string, handler: (...args: any[]) => any) => { handlers.set(channel, handler) }),
      on: vi.fn((channel: string, listener: (...args: any[]) => any) => { listeners.set(channel, listener); return ipc }),
      removeListener: vi.fn((channel: string, listener: (...args: any[]) => any) => { if (listeners.get(channel) === listener) listeners.delete(channel); return ipc })
    }
    const state = { locked: false }
    const rejected = vi.fn()
    installIpcGuard(ipc, {
      trusted: (event) => (event.sender as { trusted?: boolean } | undefined)?.trusted === true,
      locked: () => state.locked,
      allowedWhileLocked: (channel) => channel === 'app-lock:unlock',
      rejected
    })
    return { ipc, handlers, listeners, state, rejected }
  }
  const trusted = { sender: { trusted: true } }
  const untrusted = { sender: { trusted: false } }

  it('runs invoke handlers for trusted senders and throws synchronously for everyone else', () => {
    const { ipc, handlers, rejected } = setup()
    const handler = vi.fn((_event: unknown, value: number) => value * 2)
    ipc.handle('mail:threads:list', handler)
    expect(handlers.get('mail:threads:list')!(trusted, 21)).toBe(42)
    expect(() => handlers.get('mail:threads:list')!(untrusted, 21)).toThrow(UNTRUSTED_SENDER_MESSAGE)
    expect(() => handlers.get('mail:threads:list')!(undefined, 21)).toThrow(UNTRUSTED_SENDER_MESSAGE)
    expect(handler).toHaveBeenCalledOnce()
    expect(rejected).toHaveBeenCalledWith('mail:threads:list', 'sender')
  })

  it('refuses every channel outside the allowlist while locked, including ones registered before locking', () => {
    const { ipc, handlers, state, rejected } = setup()
    const read = vi.fn(() => 'private'), unlock = vi.fn(() => 'unlocked')
    ipc.handle('mail:threads:get', read)
    ipc.handle('app-lock:unlock', unlock)
    state.locked = true
    expect(() => handlers.get('mail:threads:get')!(trusted)).toThrow(LOCKED_MESSAGE)
    expect(read).not.toHaveBeenCalled()
    expect(handlers.get('app-lock:unlock')!(trusted)).toBe('unlocked')
    expect(() => handlers.get('app-lock:unlock')!(untrusted)).toThrow(UNTRUSTED_SENDER_MESSAGE)
    expect(rejected).toHaveBeenCalledWith('mail:threads:get', 'locked')
    state.locked = false
    expect(handlers.get('mail:threads:get')!(trusted)).toBe('private')
  })

  it('drops rejected event messages silently and still lets the original listener be removed', () => {
    const { ipc, listeners, state } = setup()
    const listener = vi.fn()
    ipc.on('chat-service:event', listener)
    listeners.get('chat-service:event')!(untrusted, 'x')
    state.locked = true
    listeners.get('chat-service:event')!(trusted, 'x')
    expect(listener).not.toHaveBeenCalled()
    state.locked = false
    listeners.get('chat-service:event')!(trusted, 'x')
    expect(listener).toHaveBeenCalledWith(trusted, 'x')
    const sync: { sender: object; returnValue?: unknown } = { sender: { trusted: false }, returnValue: 'pending' }
    listeners.get('chat-service:event')!(sync)
    expect(sync.returnValue).toBeUndefined()
    ipc.removeListener('chat-service:event', listener)
    expect(listeners.has('chat-service:event')).toBe(false)
  })

  it('tolerates an ipc object that lacks some registration methods and a failing reporter', () => {
    const handlers = new Map<string, (...args: any[]) => any>()
    const ipc = { handle: (channel: string, handler: (...args: any[]) => any) => { handlers.set(channel, handler) } }
    installIpcGuard(ipc, { trusted: () => false, locked: () => false, allowedWhileLocked: () => false, rejected: () => { throw new Error('logger down') } })
    ipc.handle('x', () => 1)
    expect(() => handlers.get('x')!({})).toThrow(UNTRUSTED_SENDER_MESSAGE)
  })
})
