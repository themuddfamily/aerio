import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Central IPC guard. Every `ipcMain.handle`/`ipcMain.on` registration made after installation is wrapped so a
 * handler runs only for the top-level frame of one of Aerio's own renderer windows showing the app's own page,
 * and — while the app lock is engaged — only for the few channels the lock screen needs.
 */

/** Where a trusted renderer window was sent: the packaged page on disk, or the development server. */
export type RendererTarget = { kind: 'file'; path: string } | { kind: 'url'; origin: string }

interface FrameLike { url?: string; parent?: unknown; frameTreeNodeId?: number }
export interface IpcSenderEvent { sender?: unknown; senderFrame?: unknown }

export const UNTRUSTED_SENDER_MESSAGE = 'Aerio rejected a request from an untrusted window'
export const LOCKED_MESSAGE = 'Unlock Aerio to continue'

export function rendererTarget(input: { file: string } | { url: string }): RendererTarget {
  return 'file' in input ? { kind: 'file', path: resolve(input.file) } : { kind: 'url', origin: new URL(input.url).origin }
}

function topLevelFrame(event: IpcSenderEvent): FrameLike | undefined {
  try {
    // Electron reports no frame once it has navigated away or been destroyed.
    const frame = event.senderFrame as FrameLike | null | undefined
    if (!frame || typeof frame !== 'object' || frame.parent != null) return
    const main = (event.sender as { mainFrame?: FrameLike } | undefined)?.mainFrame
    if (main && main !== frame && !(typeof main.frameTreeNodeId === 'number' && main.frameTreeNodeId === frame.frameTreeNodeId)) return
    return frame
  } catch {
    return
  }
}

/** True when the event comes from the top-level frame of its webContents and that frame shows `target`. */
export function frameShowsTarget(event: IpcSenderEvent, target: RendererTarget | undefined, platform: NodeJS.Platform = process.platform) {
  const frame = target && topLevelFrame(event)
  if (!frame || !target || typeof frame.url !== 'string') return false
  try {
    const url = new URL(frame.url)
    if (target.kind === 'url') return url.origin !== 'null' && url.origin === target.origin
    if (url.protocol !== 'file:') return false
    url.search = ''
    url.hash = ''
    const actual = resolve(fileURLToPath(url)), expected = resolve(target.path)
    return platform === 'win32' ? actual.toLowerCase() === expected.toLowerCase() : actual === expected
  } catch {
    return false
  }
}

/** True when the event comes from the top-level frame of its webContents and that frame's URL starts with `prefix`. */
export function frameUrlStartsWith(event: IpcSenderEvent, prefix: string) {
  const url = topLevelFrame(event)?.url
  return typeof url === 'string' && url.startsWith(prefix)
}

type Listener = (event: any, ...args: any[]) => any
interface GuardableIpc {
  handle?: (channel: string, listener: Listener) => unknown
  handleOnce?: (channel: string, listener: Listener) => unknown
  on?: (channel: string, listener: Listener) => unknown
  once?: (channel: string, listener: Listener) => unknown
  addListener?: (channel: string, listener: Listener) => unknown
  off?: (channel: string, listener: Listener) => unknown
  removeListener?: (channel: string, listener: Listener) => unknown
}

export interface IpcGuardOptions {
  /** Decides whether the sender may use this channel at all. */
  trusted(event: IpcSenderEvent, channel: string): boolean
  locked(): boolean
  /** Channels that keep working while the app lock is engaged. */
  allowedWhileLocked(channel: string): boolean
  rejected?(channel: string, reason: 'sender' | 'locked'): void
}

/**
 * Wraps the registration methods of `ipc` in place, so modules that import `ipcMain` themselves are covered.
 * Invoke handlers throw on a rejected call (the renderer's promise rejects); event listeners drop it.
 */
export function installIpcGuard(ipc: object, options: IpcGuardOptions) {
  const target = ipc as GuardableIpc
  const wrapped = new WeakMap<Listener, Map<string, Listener>>()
  const refusal = (event: IpcSenderEvent, channel: string) => {
    const reason = !options.trusted(event, channel) ? 'sender' as const : options.locked() && !options.allowedWhileLocked(channel) ? 'locked' as const : undefined
    if (reason) { try { options.rejected?.(channel, reason) } catch { /* Reporting must not change the outcome. */ } }
    return reason
  }
  const guard = (channel: string, listener: Listener, invoke: boolean): Listener => {
    if (typeof listener !== 'function') return listener
    const guarded: Listener = function (this: unknown, event, ...args) {
      const reason = refusal(event ?? {}, channel)
      if (reason) {
        if (invoke) throw new Error(reason === 'sender' ? UNTRUSTED_SENDER_MESSAGE : LOCKED_MESSAGE)
        // A dropped synchronous message must still release the waiting renderer.
        try { if (event && 'returnValue' in event) event.returnValue = undefined } catch { /* Sender is gone. */ }
        return
      }
      return listener.call(this, event, ...args)
    }
    if (!invoke) {
      const byChannel = wrapped.get(listener) ?? new Map<string, Listener>()
      byChannel.set(channel, guarded)
      wrapped.set(listener, byChannel)
    }
    return guarded
  }
  const patch = (name: 'handle' | 'handleOnce' | 'on' | 'once' | 'addListener', invoke: boolean) => {
    const original = target[name]
    if (typeof original !== 'function') return
    target[name] = function (this: unknown, channel: string, listener: Listener) {
      return original.call(this === undefined ? target : this, channel, guard(channel, listener, invoke))
    }
  }
  patch('handle', true)
  patch('handleOnce', true)
  patch('on', false)
  patch('once', false)
  patch('addListener', false)
  for (const name of ['off', 'removeListener'] as const) {
    const original = target[name]
    if (typeof original !== 'function') continue
    target[name] = function (this: unknown, channel: string, listener: Listener) {
      return original.call(this === undefined ? target : this, channel, wrapped.get(listener)?.get(channel) ?? listener)
    }
  }
}
