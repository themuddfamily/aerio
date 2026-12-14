import { describe, expect, it } from 'vitest'
import { cloudLinkHtml } from '@shared/mail/cloud-attachments'
import { inlineImageBytes, INLINE_IMAGE_MAX_BYTES } from '@shared/mail/mail-rich-text'
import { sanitizeDraftHtml } from './draft-html'
import { prepareOutgoingHtml } from './outgoing-html'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

/** Sanitizes without help from the "recently clean" shortcut, which remembers the last two results. */
const sanitize = (html: string) => {
  sanitizeDraftHtml('<p>evict one</p>')
  sanitizeDraftHtml('<p>evict two</p>')
  return sanitizeDraftHtml(html)
}

// What the rich composer writes, as the browser serializes it: toolbar formatting, a link, lists, the
// inserted table, an embedded picture, a cloud link, the signature block and quoted content.
const composed = [
  '<div style="text-align: center">Hello&nbsp; <b>bold</b> <i>italic</i> <u>under</u> <strike>struck</strike> ' +
    '<span style="color: rgb(192, 57, 43); background-color: rgb(255, 245, 157); font-family: Georgia, serif; font-size: large">colour</span> ' +
    '<font face="Verdana" color="#c0392b" size="4">legacy</font> &amp; &lt;not a tag&gt; "quoted"</div>',
  '<h2 align="center">Heading</h2><ul><li>one</li></ul><ol><li>two</li></ol><pre>code  spaced</pre><hr>',
  '<div dir="rtl"><a href="https://example.test/a?b=1&amp;c=2" title="Example">link</a> <a href="mailto:ada@example.test">mail</a></div>',
  '<table style="border-collapse: collapse; width: 100%"><colgroup><col span="2" width="50%"></colgroup><tbody><tr>' +
    '<td style="border: 1px solid #c8c8c8; padding: 4px 8px"><br></td><td style="border: 1px solid #c8c8c8; padding: 4px 8px" colspan="2" align="right">Cell</td></tr></tbody></table><div><br></div>',
  `<div><img src="data:image/png;base64,${png}" alt="A &quot;chart&quot;" data-aerio-cid="chart-1@aerio.local" style="max-width: 100%"><img src="data:image/gif;base64,R0lGOD==" alt="" data-aerio-cid="5f0c2a0e-1111-4222-8333-444455556666@aerio.local" width="20" height="10"></div>`,
  '<div><a href="https://drive.example.test/f/1?x=1&amp;y=2" title="Google Drive, 2 MB · Anyone with the link can view" data-aerio-cloud-link="google-drive">report.pdf</a> (Google Drive, 2 MB · Anyone with the link can view)</div>',
  '<div data-aerio-signature-spacer=""><br></div><div data-aerio-signature="sig-1">-- <br><b>Ada Lovelace</b><br><span style="color: #123456">Analyst</span></div>',
  '<div data-aerio-quote="forward"><br><br>---------- Forwarded message ----------<br>From: Ada &lt;ada@example.test&gt;<br>Subject: Plan<br><br>Body</div>',
  '<div data-aerio-quote="reply">On Monday Ada wrote:<blockquote style="border-left: 2px solid #cccccc; padding-left: 8px">Earlier <i>text</i></blockquote></div>'
].join('')

describe('draft HTML', () => {
  it('returns real composer output byte for byte', () => {
    expect(sanitize(composed)).toBe(composed)
    // Each block on its own, so a failure names the part that changed.
    for (const part of composed.split(/(?=<div|<table|<h2)/)) expect(sanitize(part)).toBe(part)
  })

  it('keeps the cloud link exactly as the composer inserts it', () => {
    const html = cloudLinkHtml({ provider: 'onedrive', url: 'https://1drv.example.test/s?a=1&b=2', name: 'Q3 <final>.xlsx', size: 2048, scopeLabel: 'Anyone with the link can view' } as Parameters<typeof cloudLinkHtml>[0])
    const clean = sanitize(html)
    expect(clean).toContain('<a href="https://1drv.example.test/s?a=1&amp;b=2" title="OneDrive, ')
    expect(clean).toContain('data-aerio-cloud-link="onedrive">Q3 &lt;final&gt;.xlsx</a>')
  })

  it('keeps the meaning of styles the browser writes with a trailing semicolon, and drops what never reaches a recipient', () => {
    expect(sanitize('<span style="color: rgb(192, 57, 43); font-size: x-large;">a</span><blockquote style="margin: 0 0 0 40px; border: none; padding: 0px;">b</blockquote>'))
      .toBe('<span style="color: rgb(192, 57, 43); font-size: x-large">a</span><blockquote style="border: none; padding: 0px">b</blockquote>')
  })

  it('stores exactly the pictures the outgoing sanitizer will send', () => {
    const clean = sanitize(composed)
    const { html, images } = prepareOutgoingHtml(clean)
    expect(images.map((image) => image.contentId)).toEqual(['chart-1@aerio.local', '5f0c2a0e-1111-4222-8333-444455556666@aerio.local'])
    expect(inlineImageBytes(clean)).toBe(inlineImageBytes(composed))
    expect(html).toBe(prepareOutgoingHtml(composed).html)
  })

  it('removes scripts, frames, handlers, classes, ids and unknown markers', () => {
    const clean = sanitize('<div class="modal-backdrop" id="root" onclick="x()" ONMOUSEOVER="x()" data-aerio-cloud-link="dropbox" data-other="1" contenteditable="true" style="position: fixed; color: red">Text' +
      '<script>alert(1)</script><style>div{display:none}</style><iframe src="https://x.test">framed</iframe><object data="x"></object><embed src="x">' +
      '<form action="https://x.test"><input name="password" value="v"><button>Sign in</button></form><svg onload="x()"><a href="https://x.test">s</a></svg>' +
      '<meta http-equiv="refresh" content="0;url=https://x.test"><link rel="stylesheet" href="https://x.test/a.css"><base href="https://x.test/"><!-- note --></div>')
    expect(clean).toBe('<div style="color: red">TextframedSign in<a href="https://x.test">s</a></div>')
    expect(clean).not.toMatch(/script|iframe|onclick|onmouseover|onload|class=|id=|data-other|contenteditable|position|<form|<input|<svg|<meta|<link|<base|<!--/i)
  })

  it('removes remote, file, vector and oversized images and keeps only a valid Content-ID', () => {
    const large = 'A'.repeat(Math.ceil((INLINE_IMAGE_MAX_BYTES + 3) / 3) * 4)
    const clean = sanitize('<p><img src="https://tracker.test/p.gif"><img src="http://tracker.test/p.gif"><img src="//tracker.test/p.gif"><img src="file:///C:/secret.png"><img src="cid:other@example.test">' +
      `<img src="data:image/svg+xml;base64,AAAA"><img src="data:text/html;base64,AAAA"><img src="data:image/png;base64,${large}"><img srcset="https://tracker.test/2x.png 2x" alt="none">` +
      `<img src="data:image/png;base64,${png}" srcset="https://tracker.test/2x.png 2x" onerror="x()" class="avatar" data-aerio-cid="bad id" style="background: url(https://tracker.test/s.png); max-width: 100%"></p>`)
    expect(clean).toBe(`<p><img src="data:image/png;base64,${png}"></p>`)
    expect(sanitize('<span style="background-image: url(https://tracker.test/x)">x</span><td background="https://tracker.test/y">y</td>')).toBe('<span>x</span><td>y</td>')
  })

  it('removes links that are not http, https or mailto, and a cloud-link marker without a safe link or provider', () => {
    expect(sanitize('<a href="javascript:alert(1)">a</a><a href=" JaVaScRiPt:alert(1)">b</a><a href="data:text/html,<script>x</script>">c</a><a href="file:///C:/x" target="_blank" rel="opener">d</a><a href="//x.test">e</a><a href="/local">f</a>'))
      .toBe('<a>a</a><a>b</a><a>c</a><a>d</a><a>e</a><a>f</a>')
    expect(sanitize('<a href="javascript:x()" data-aerio-cloud-link="dropbox">a</a><a href="https://ok.test/" data-aerio-cloud-link="x&quot; onclick=&quot;y">b</a><a href="https://ok.test/" data-aerio-cloud-link="dropbox">c</a>'))
      .toBe('<a>a</a><a href="https://ok.test/">b</a><a href="https://ok.test/" data-aerio-cloud-link="dropbox">c</a>')
  })

  it('gives the same result when applied again', () => {
    const hostile = '<div class=x onclick=y>Unclosed <b>bold <table><tr><td>cell<p style="color:RED;;width:10px">a&nbsp;b &amp;amp; &lt;script&gt; /> " \' </td></table><img src=data:image/png;base64,iVBORw== alt><br/><hr/>' +
      '<a href=https://a.test/?q="x">q</a><col><textarea><b>raw</b></textarea>'
    for (const html of [composed, hostile, '', 'plain text & more', '<br>', ' \n<p>edge</p> ']) {
      const once = sanitize(html)
      expect(sanitize(once)).toBe(once)
      // The shortcut for a body that was just sanitized returns the same text.
      expect(sanitizeDraftHtml(once)).toBe(once)
    }
    expect(sanitize(hostile)).toContain('a&nbsp;b &amp;amp; &lt;script&gt; /&gt; " \' ')
  })

  it('handles a draft with a large embedded picture well inside the autosave interval', () => {
    const picture = `<img src="data:image/png;base64,${'A'.repeat(6_000_000)}" data-aerio-cid="big@aerio.local">`
    const html = `${'<div>line</div>'.repeat(500)}${picture}`
    const started = performance.now()
    expect(sanitize(html)).toBe(html)
    expect(performance.now() - started).toBeLessThan(1_000)
  })
})
