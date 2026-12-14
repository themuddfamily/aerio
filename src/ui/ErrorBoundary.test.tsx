// @vitest-environment jsdom

import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ErrorBoundary from './ErrorBoundary'

let broken = true
function Fragile({ name = 'Fragile content' }: { name?: string }) {
  if (broken) throw new Error('Kaboom in render')
  return <p>{name}</p>
}

beforeEach(() => {
  broken = true
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => vi.restoreAllMocks())

describe('ErrorBoundary', () => {
  it('renders its children while nothing fails', () => {
    broken = false
    render(<ErrorBoundary><Fragile /></ErrorBoundary>)
    expect(screen.getByText('Fragile content')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows a calm fallback with collapsed details and reports the error once', () => {
    const onError = vi.fn()
    render(<ErrorBoundary label="Calendar" onError={onError}><Fragile /></ErrorBoundary>)
    expect(screen.getByRole('alert')).toHaveClass('error-fallback', 'panel')
    expect(screen.getByRole('heading', { name: 'Calendar ran into a problem' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reload Aerio' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument()
    const details = screen.getByText('Error details').closest('details')!
    expect(details.open).toBe(false)
    expect(details).toHaveTextContent('Error: Kaboom in render')
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0][0]).toEqual(new Error('Kaboom in render'))
    expect(onError.mock.calls[0][1].componentStack).toContain('Fragile')
  })

  it('uses whole-window wording when no label is given', () => {
    render(<ErrorBoundary variant="screen"><Fragile /></ErrorBoundary>)
    expect(screen.getByRole('alert')).toHaveClass('screen')
    expect(screen.getByRole('heading', { name: 'Aerio ran into a problem' })).toBeInTheDocument()
  })

  it('renders the children again after Try again, and falls back again if they still throw', () => {
    render(<ErrorBoundary><Fragile /></ErrorBoundary>)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(screen.getByRole('alert')).toBeInTheDocument()
    broken = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByText('Fragile content')).toBeInTheDocument()
  })

  it('reloads through the supplied handler', () => {
    const onReload = vi.fn()
    render(<ErrorBoundary onReload={onReload}><Fragile /></ErrorBoundary>)
    fireEvent.click(screen.getByRole('button', { name: 'Reload Aerio' }))
    expect(onReload).toHaveBeenCalledTimes(1)
  })

  it('offers Close when it can be dismissed and resets afterwards', () => {
    const onDismiss = vi.fn(() => { broken = false })
    render(<ErrorBoundary variant="overlay" onDismiss={onDismiss}><Fragile /></ErrorBoundary>)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('resets when its key changes and keeps sibling content alive', () => {
    const view = (key: string, name: string) => <div><nav>Navigation</nav><ErrorBoundary key={key}><Fragile name={name} /></ErrorBoundary></div>
    const { rerender } = render(view('calendar', 'Calendar view'))
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.getByText('Navigation')).toBeInTheDocument()
    broken = false
    rerender(view('mail', 'Mail view'))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByText('Mail view')).toBeInTheDocument()
  })

  it('survives a reporter that throws and non-Error values', () => {
    function ThrowsString(): never { throw 'plain failure' }
    render(<ErrorBoundary onError={() => { throw new Error('reporter failed') }}><ThrowsString /></ErrorBoundary>)
    expect(screen.getByText('Error details').closest('details')).toHaveTextContent('plain failure')
  })
})
