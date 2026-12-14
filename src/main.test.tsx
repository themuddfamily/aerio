// @vitest-environment jsdom

import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const rootMocks = vi.hoisted(() => ({
  render: vi.fn(),
  createRoot: vi.fn(() => ({ render: rootMocks.render })),
  appLoads: 0,
  messageWindowLoads: 0,
  appThrows: false,
  publishNotice: vi.fn((_message: string) => true)
}))

vi.mock('react-dom/client', () => ({ default: { createRoot: rootMocks.createRoot } }))
vi.mock('./app/notices', () => ({ publishNotice: rootMocks.publishNotice }))
vi.mock('./app/App', () => {
  rootMocks.appLoads += 1
  return {
    default: () => {
      if (rootMocks.appThrows) throw new Error('Root render failed')
      return <div>Application root</div>
    }
  }
})
vi.mock('./features/mail/MessageWindow', () => {
  rootMocks.messageWindowLoads += 1
  return { default: () => <div>Message window root</div> }
})

async function start(search = '') {
  window.history.replaceState({}, '', `/${search}`)
  document.body.innerHTML = '<div id="root"></div>'
  vi.resetModules()
  await import('./main')
  const tree = rootMocks.render.mock.calls.at(-1)?.[0]
  return render(tree)
}

function rejectUnhandled(reason: unknown) {
  const event = new Event('unhandledrejection') as Event & { reason?: unknown }
  event.reason = reason
  act(() => { window.dispatchEvent(event) })
}

beforeEach(() => {
  vi.clearAllMocks()
  rootMocks.appLoads = 0
  rootMocks.messageWindowLoads = 0
  rootMocks.appThrows = false
  rootMocks.publishNotice.mockImplementation(() => true)
})
afterEach(() => vi.restoreAllMocks())

describe('renderer entry point', () => {
  it('mounts the main application by default without loading the message window', async () => {
    const view = await start()
    expect(rootMocks.createRoot).toHaveBeenCalledWith(document.getElementById('root'))
    // The startup screen holds the window until the application chunk arrives.
    expect(view.container.querySelector('.loading-screen')).toBeInTheDocument()
    expect(await screen.findByText('Application root')).toBeInTheDocument()
    expect(view.container.querySelector('.loading-screen')).not.toBeInTheDocument()
    expect(rootMocks.appLoads).toBe(1)
    expect(rootMocks.messageWindowLoads).toBe(0)
  })

  it('mounts the standalone reader for message-window URLs without loading the application', async () => {
    const view = await start('?view=message&source=connected&accountId=a&threadId=t')
    expect(view.container.querySelector('.loading-screen')).not.toBeInTheDocument()
    expect(await screen.findByText('Message window root')).toBeInTheDocument()
    expect(rootMocks.messageWindowLoads).toBe(1)
    expect(rootMocks.appLoads).toBe(0)
  })

  it('shows the fallback instead of a blank window when the root throws while rendering', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    rootMocks.appThrows = true
    await start()
    expect(await screen.findByRole('alert')).toHaveClass('error-fallback', 'screen')
    expect(screen.getByRole('heading', { name: 'Aerio ran into a problem' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reload Aerio' })).toBeInTheDocument()
    expect(logged).toHaveBeenCalledWith('[Aerio] The window failed to render:', expect.objectContaining({ message: 'Root render failed' }))
    rootMocks.appThrows = false
    act(() => { screen.getByRole('button', { name: 'Try again' }).click() })
    expect(await screen.findByText('Application root')).toBeInTheDocument()
  })

  it('surfaces unhandled rejections through the application notice bridge, once per repeated error', async () => {
    await start()
    await screen.findByText('Application root')
    rejectUnhandled(new Error('Background sync failed'))
    rejectUnhandled(new Error('Background sync failed'))
    expect(rootMocks.publishNotice.mock.calls).toEqual([['Something went wrong in the background. Aerio is still running.']])
  })

  it('logs unhandled errors when no application toast is mounted, and replaces handlers on re-entry', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    rootMocks.publishNotice.mockImplementation(() => false)
    await start('?view=message')
    await screen.findByText('Message window root')
    await start('?view=message')
    await screen.findByText('Message window root')
    const reason = new Error('Reader failed quietly')
    rejectUnhandled(reason)
    rejectUnhandled(reason)
    expect(logged.mock.calls.filter((call) => call[0] === '[Aerio] Unhandled renderer error:')).toEqual([['[Aerio] Unhandled renderer error:', reason]])
  })
})
