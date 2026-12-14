// @vitest-environment jsdom

import { act, render, screen, waitFor } from '@testing-library/react'
import { createPortal } from 'react-dom'
import { useDialogFocus } from './dialog-focus'
import { fireEvent } from '@testing-library/dom'
import { describe, expect, it, vi } from 'vitest'

function Harness({
  onClose,
  active = true,
  closeEnabled = true,
  children
}: {
  onClose: () => void
  active?: boolean
  closeEnabled?: boolean
  children?: React.ReactNode
}) {
  const ref = useDialogFocus<HTMLDivElement>(onClose, active, closeEnabled)
  return <div ref={ref} role="dialog" tabIndex={-1}>{children}</div>
}

function visible(element: Element) {
  Object.defineProperty(element, 'getClientRects', { configurable: true, value: () => [{ width: 10, height: 10 }] })
}

describe('useDialogFocus', () => {
  it('focuses autofocus, the first control, or the dialog itself', async () => {
    const first = render(<Harness onClose={vi.fn()}><button>First</button><button autoFocus>Preferred</button></Harness>)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Preferred' })).toHaveFocus())
    first.unmount()

    const second = render(<Harness onClose={vi.fn()}><button>First</button></Harness>)
    await waitFor(() => expect(screen.getByRole('button', { name: 'First' })).toHaveFocus())
    second.unmount()

    render(<Harness onClose={vi.fn()} />)
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveFocus())
  })

  it('does not manage focus while inactive', async () => {
    const outside = document.createElement('button')
    document.body.append(outside)
    outside.focus()
    render(<Harness onClose={vi.fn()} active={false}><button>Inside</button></Harness>)
    await Promise.resolve()
    expect(outside).toHaveFocus()
    outside.remove()
  })

  it('closes on Escape using the latest callback and close-enabled value', () => {
    const first = vi.fn()
    const second = vi.fn()
    const { rerender } = render(<Harness onClose={first}><button>Inside</button></Harness>)
    rerender(<Harness onClose={second} closeEnabled={false}><button>Inside</button></Harness>)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(first).not.toHaveBeenCalled()
    expect(second).not.toHaveBeenCalled()

    rerender(<Harness onClose={second}><button>Inside</button></Harness>)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(second).toHaveBeenCalledOnce()
  })

  it('ignores keys originating in a context menu', () => {
    const onClose = vi.fn()
    render(<Harness onClose={onClose}><div role="menu"><button>Menu action</button></div></Harness>)
    fireEvent.keyDown(screen.getByRole('button', { name: 'Menu action' }), { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('wraps Tab focus between visible controls in both directions', () => {
    render(<><button>Outside</button><Harness onClose={vi.fn()}><button>First</button><button aria-hidden="true">Hidden</button><button>Last</button></Harness></>)
    const first = screen.getByRole('button', { name: 'First' })
    const last = screen.getByRole('button', { name: 'Last' })
    visible(first)
    visible(last)

    last.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(first).toHaveFocus()
    first.focus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(last).toHaveFocus()

    screen.getByRole('button', { name: 'Outside' }).focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(first).toHaveFocus()
    screen.getByRole('button', { name: 'Outside' }).focus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(last).toHaveFocus()
  })

  it('keeps Tab on a dialog without visible controls and ignores other keys', () => {
    render(<Harness onClose={vi.fn()}><button>Invisible in jsdom</button></Harness>)
    const dialog = screen.getByRole('dialog')
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(dialog).toHaveFocus()
    fireEvent.keyDown(document, { key: 'A' })
    expect(dialog).toHaveFocus()
  })

  it('restores the previously focused element after unmount', async () => {
    const outside = document.createElement('button')
    outside.textContent = 'Previous'
    document.body.append(outside)
    outside.focus()
    const view = render(<Harness onClose={vi.fn()}><button>Inside</button></Harness>)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Inside' })).toHaveFocus())
    view.unmount()
    await waitFor(() => expect(outside).toHaveFocus())
    outside.remove()
  })
})

// fireEvent needs a window, which a detached pop-out document does not have.
const escapeIn = (target: Document) => { target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) }
const settle = () => act(async () => { await Promise.resolve() })

function opener(label = 'Opener') {
  const button = document.createElement('button')
  button.textContent = label
  document.body.append(button)
  button.focus()
  return button
}

describe('useDialogFocus opener', () => {
  it('returns focus to the opener of a dialog whose field autofocuses', async () => {
    const button = opener()
    const view = render(<Harness onClose={vi.fn()}><input aria-label="Name" autoFocus /></Harness>)
    // React focused the field before any effect ran, so the opener is no longer the active element.
    expect(screen.getByLabelText('Name')).toHaveFocus()
    view.unmount()
    await waitFor(() => expect(button).toHaveFocus())
    button.remove()
  })

  it('returns focus when a mounted dialog is deactivated and captures the opener again on reopening', async () => {
    const first = opener('First opener')
    const second = document.createElement('button')
    document.body.append(second)
    const { rerender } = render(<Harness onClose={vi.fn()}><input aria-label="Name" autoFocus /></Harness>)
    rerender(<Harness onClose={vi.fn()} active={false}><input aria-label="Name" /></Harness>)
    await waitFor(() => expect(first).toHaveFocus())

    second.focus()
    rerender(<Harness onClose={vi.fn()}><input aria-label="Name" /></Harness>)
    await waitFor(() => expect(screen.getByLabelText('Name')).toHaveFocus())
    rerender(<Harness onClose={vi.fn()} active={false}><input aria-label="Name" /></Harness>)
    await waitFor(() => expect(second).toHaveFocus())
    first.remove()
    second.remove()
  })

  it('does not focus an opener that was removed or disabled', async () => {
    const removed = opener('Removed')
    const first = render(<Harness onClose={vi.fn()}><input aria-label="Name" autoFocus /></Harness>)
    removed.remove()
    const focus = vi.spyOn(removed, 'focus')
    first.unmount()
    await settle()
    expect(focus).not.toHaveBeenCalled()
    expect(document.body).toHaveFocus()

    const disabled = opener('Disabled')
    const second = render(<Harness onClose={vi.fn()}><input aria-label="Name" autoFocus /></Harness>)
    disabled.disabled = true
    second.unmount()
    await settle()
    expect(disabled).not.toHaveFocus()
    disabled.remove()
  })

  it('leaves focus alone when it was moved elsewhere before the dialog closed', async () => {
    const button = opener()
    const elsewhere = document.createElement('button')
    document.body.append(elsewhere)
    const view = render(<Harness onClose={vi.fn()}><input aria-label="Name" autoFocus /></Harness>)
    elsewhere.focus()
    view.unmount()
    await settle()
    expect(elsewhere).toHaveFocus()
    button.remove()
    elsewhere.remove()
  })
})

describe('useDialogFocus stack', () => {
  function Nested({ outerClose, innerClose, inner = true }: { outerClose: () => void; innerClose: () => void; inner?: boolean }) {
    return <Harness onClose={outerClose}>
      <button>Outer first</button>
      {inner && <Harness onClose={innerClose}><button>Inner first</button><button>Inner last</button></Harness>}
      <button>Outer last</button>
    </Harness>
  }

  it('closes only the top dialog on Escape, including dialogs mounted together', () => {
    const outerClose = vi.fn()
    const innerClose = vi.fn()
    // Mounted in one commit: the inner dialog registers first but must still be on top.
    const { rerender } = render(<Nested outerClose={outerClose} innerClose={innerClose} />)
    fireEvent.keyDown(screen.getByRole('button', { name: 'Inner first' }), { key: 'Escape' })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(innerClose).toHaveBeenCalledTimes(2)
    expect(outerClose).not.toHaveBeenCalled()

    rerender(<Nested outerClose={outerClose} innerClose={innerClose} inner={false} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(outerClose).toHaveBeenCalledOnce()
    expect(innerClose).toHaveBeenCalledTimes(2)

    // Opened later, the usual case.
    rerender(<Nested outerClose={outerClose} innerClose={innerClose} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(innerClose).toHaveBeenCalledTimes(3)
    expect(outerClose).toHaveBeenCalledOnce()
  })

  it('keeps lower dialogs inert while the top dialog cannot be closed', () => {
    const outerClose = vi.fn()
    render(<Harness onClose={outerClose}><Harness onClose={vi.fn()} closeEnabled={false}><button>Busy</button></Harness></Harness>)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(outerClose).not.toHaveBeenCalled()
  })

  it('copes with dialogs that unmount out of order', () => {
    const close = { a: vi.fn(), b: vi.fn(), c: vi.fn() }
    function Three({ a = true, b = true, c = true }: { a?: boolean; b?: boolean; c?: boolean }) {
      return <>
        {a && <Harness key="a" onClose={close.a} />}
        {b && <Harness key="b" onClose={close.b} />}
        {c && <Harness key="c" onClose={close.c} />}
      </>
    }
    const { rerender } = render(<Three b={false} c={false} />)
    rerender(<Three c={false} />)
    rerender(<Three />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(close.c).toHaveBeenCalledOnce()

    // The middle dialog goes first; the top one stays on top.
    rerender(<Three b={false} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(close.c).toHaveBeenCalledTimes(2)
    expect(close.b).not.toHaveBeenCalled()

    // The bottom dialog goes while the top is still open.
    rerender(<Three a={false} b={false} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(close.c).toHaveBeenCalledTimes(3)

    rerender(<Three b={false} c={false} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(close.a).toHaveBeenCalledOnce()

    rerender(<Three a={false} b={false} c={false} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(close.a).toHaveBeenCalledOnce()
    expect(close.b).not.toHaveBeenCalled()
  })

  it('traps Tab in the top dialog and hands the trap back when it closes', async () => {
    const { rerender } = render(<Nested outerClose={vi.fn()} innerClose={vi.fn()} inner={false} />)
    const outerFirst = screen.getByRole('button', { name: 'Outer first' })
    const outerLast = screen.getByRole('button', { name: 'Outer last' })
    visible(outerFirst)
    visible(outerLast)
    outerLast.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(outerFirst).toHaveFocus()

    rerender(<Nested outerClose={vi.fn()} innerClose={vi.fn()} />)
    const innerFirst = screen.getByRole('button', { name: 'Inner first' })
    const innerLast = screen.getByRole('button', { name: 'Inner last' })
    visible(innerFirst)
    visible(innerLast)
    await waitFor(() => expect(innerFirst).toHaveFocus())
    innerLast.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(innerFirst).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(innerLast).toHaveFocus()
    // Focus that strays into the lower dialog is pulled back into the top one.
    outerLast.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(innerFirst).toHaveFocus()

    // Closing the top dialog returns focus to its opener inside the lower dialog, which traps Tab again.
    rerender(<Nested outerClose={vi.fn()} innerClose={vi.fn()} inner={false} />)
    await waitFor(() => expect(outerFirst).toHaveFocus())
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(outerLast).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(outerFirst).toHaveFocus()
  })

  it('focuses the dialog underneath when the opener of the closed dialog is gone', async () => {
    function Stacked({ top, trigger }: { top: boolean; trigger: boolean }) {
      return <>
        <Harness key="lower" onClose={vi.fn()}>{trigger && <button>Trigger</button>}</Harness>
        {top && <Harness key="top" onClose={vi.fn()}><input aria-label="Top field" autoFocus /></Harness>}
      </>
    }
    const { rerender } = render(<Stacked top={false} trigger />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Trigger' })).toHaveFocus())
    rerender(<Stacked top trigger />)
    expect(screen.getByLabelText('Top field')).toHaveFocus()
    rerender(<Stacked top={false} trigger={false} />)
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveFocus())
  })

  it('leaves Escape to an open context menu wherever focus is', () => {
    const onClose = vi.fn()
    render(<Harness onClose={onClose}><button>Inside</button></Harness>)
    const menu = document.createElement('div')
    menu.className = 'context-menu'
    menu.setAttribute('role', 'menu')
    menu.innerHTML = '<button>Copy</button>'
    document.body.append(menu)
    fireEvent.keyDown(menu.querySelector('button')!, { key: 'Escape' })
    fireEvent.keyDown(screen.getByRole('button', { name: 'Inside' }), { key: 'Escape' })
    fireEvent.keyDown(screen.getByRole('button', { name: 'Inside' }), { key: 'Tab' })
    expect(onClose).not.toHaveBeenCalled()
    menu.remove()
    fireEvent.keyDown(screen.getByRole('button', { name: 'Inside' }), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('keeps a separate stack for each window', () => {
    const other = document.implementation.createHTMLDocument('Popout')
    const mainClose = vi.fn()
    const popoutClose = vi.fn()
    const nestedClose = vi.fn()
    function Windows({ nested }: { nested: boolean }) {
      return <>
        <Harness onClose={mainClose} />
        {createPortal(<Harness onClose={popoutClose}>{nested && <Harness onClose={nestedClose}><button>Nested</button></Harness>}</Harness>, other.body)}
      </>
    }
    const { rerender, unmount } = render(<Windows nested />)
    // The nested dialog was given no document; it follows the window it is rendered in.
    escapeIn(other)
    expect(nestedClose).toHaveBeenCalledOnce()
    expect(popoutClose).not.toHaveBeenCalled()
    expect(mainClose).not.toHaveBeenCalled()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(mainClose).toHaveBeenCalledOnce()
    expect(nestedClose).toHaveBeenCalledOnce()

    rerender(<Windows nested={false} />)
    escapeIn(other)
    expect(popoutClose).toHaveBeenCalledOnce()

    unmount()
    escapeIn(other)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(popoutClose).toHaveBeenCalledOnce()
    expect(mainClose).toHaveBeenCalledOnce()
  })
})
