// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import MessageHtml, { hardenMessageHtml } from './MessageHtml'

describe('hardenMessageHtml', () => {
  it('removes every class except the blocked-image placeholder classes', () => {
    const html = hardenMessageHtml([
      '<div class="modal-backdrop command-backdrop">Overlay</div>',
      '<p class="  toast  remote-image-blocked evil ">Mixed</p>',
      '<span class="remote-image-blocked remote-image-compact remote-image-tracker remote-image-proportional" role="img" aria-label="Blocked" style="--blocked-image-width: 40px">Remote image blocked</span>',
      '<table class="settings-table"><tbody><tr><td class="danger">Cell</td></tr></tbody></table>'
    ].join(''))
    const host = document.createElement('div')
    host.innerHTML = html
    expect(Array.from(host.querySelectorAll('[class]')).map((element) => element.className)).toEqual([
      'remote-image-blocked',
      'remote-image-blocked remote-image-compact remote-image-tracker remote-image-proportional'
    ])
    expect(host.querySelector('div')).not.toHaveAttribute('class')
    expect(host.querySelector('td')).toHaveTextContent('Cell')
    // Everything the placeholder needs besides its classes is untouched.
    expect(host.querySelector('span')).toHaveAttribute('style', '--blocked-image-width: 40px')
    expect(host.querySelector('span')).toHaveAttribute('aria-label', 'Blocked')
  })

  it('keeps proxied, carried and embedded images and drops sources that would load directly', () => {
    const host = document.createElement('div')
    host.innerHTML = hardenMessageHtml([
      '<img alt="proxied" src="aerio-image://fetch/aHR0cHM6Ly9leGFtcGxlLnRlc3QvYS5wbmc">',
      '<img alt="carried" src="cid:logo@aerio.local">',
      '<img alt="embedded" src="data:image/png;base64,AAAA">',
      '<img alt="remote" src="https://tracker.test/pixel.gif" srcset="https://tracker.test/2x.gif 2x">',
      '<img alt="relative" src="//tracker.test/pixel.gif">',
      '<img alt="spaced" src=" \n https://tracker.test/pixel.gif">',
      '<img alt="file" src="file:///C:/secret.png">',
      '<img alt="document" src="data:text/html,<p>no</p>">'
    ].join(''))
    const sources = Object.fromEntries(Array.from(host.querySelectorAll('img')).map((image) => [image.alt, image.getAttribute('src')]))
    expect(sources).toEqual({
      proxied: 'aerio-image://fetch/aHR0cHM6Ly9leGFtcGxlLnRlc3QvYS5wbmc',
      carried: 'cid:logo@aerio.local',
      embedded: 'data:image/png;base64,AAAA',
      remote: null, relative: null, spaced: null, file: null, document: null
    })
    expect(host.querySelector('[srcset]')).toBeNull()
  })

  it('removes inline event handlers and leaves composer formatting alone', () => {
    const composed = '<div style="text-align: center" dir="rtl"><b>Bold</b> <a href="https://example.test" title="Example">link</a></div><table border="1" style="border-collapse: collapse"><tbody><tr><td style="border: 1px solid #c8c8c8; padding: 4px 8px" align="right">Cell</td></tr></tbody></table><div data-aerio-signature="sig">-- <br>Ada</div>'
    expect(hardenMessageHtml(composed)).toBe(composed)
    const host = document.createElement('div')
    host.innerHTML = hardenMessageHtml('<p onclick="steal()" ONMOUSEOVER="steal()">Text</p><img alt="x" src="cid:a@b" onerror="steal()">')
    expect(host.querySelector('p')!.attributes).toHaveLength(0)
    expect(host.querySelector('img')).not.toHaveAttribute('onerror')
  })
})

describe('MessageHtml', () => {
  it('renders hardened markup inside the contained body and keeps link tooltips across updates', async () => {
    const { container, rerender } = render(<MessageHtml className="message-body mail-html" html={'<div class="modal-backdrop"><a href=" https://example.test/a ">First</a></div>'} />)
    const body = container.firstElementChild!
    expect(body).toHaveClass('message-html-content', 'message-body', 'mail-html')
    expect(body.querySelector('.modal-backdrop')).toBeNull()
    await waitFor(() => expect(screen.getByRole('link', { name: 'First' })).toHaveAttribute('title', 'https://example.test/a'))

    // An unrelated re-render keeps the same nodes; new markup gets its tooltips again.
    const link = screen.getByRole('link', { name: 'First' })
    rerender(<MessageHtml className="message-body" html={'<div class="modal-backdrop"><a href=" https://example.test/a ">First</a></div>'} />)
    expect(screen.getByRole('link', { name: 'First' })).toBe(link)
    rerender(<MessageHtml className="message-body" html={'<a href="https://example.test/b">Second</a>'} />)
    await waitFor(() => expect(screen.getByRole('link', { name: 'Second' })).toHaveAttribute('title', 'https://example.test/b'))
    expect(screen.queryByRole('link', { name: 'First' })).not.toBeInTheDocument()
  })

  it('is styled so descendants cannot draw outside the message body', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/mail/workspace.css'), 'utf8')
    const rule = css.match(/\.message-html-content\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(rule).toMatch(/contain:\s*layout paint/)
    expect(rule).toMatch(/isolation:\s*isolate/)
    expect(rule).toMatch(/overflow-x:\s*auto/)
  })
})
