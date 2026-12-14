import { useEffect, useMemo, useRef } from 'react'

interface MessageHtmlProps {
  className?: string
  html: string
}

/**
 * Class names the main-process sanitizer puts on blocked-image placeholders.
 * Keep in step with GENERATED_PLACEHOLDER_CLASSES in electron/mail/messages/message-security.ts.
 */
const PLACEHOLDER_CLASSES = new Set(['remote-image-blocked', 'remote-image-compact', 'remote-image-tracker', 'remote-image-proportional'])
/** Image sources that never reach the network directly: the image proxy, carried parts, embedded data. */
const SAFE_IMAGE_SOURCE = /^(?:aerio-image:\/\/fetch\/|cid:|data:image\/)/i
/** Applied to every rendered body; see `.message-html-content` in src/styles/mail/workspace.css. */
const CONTAINER_CLASS = 'message-html-content'

/**
 * Second line of defence behind the main-process sanitizers. Message markup is
 * rendered inside the app document, so whatever its source it may not carry
 * class names that application CSS would style (`.modal-backdrop` would cover
 * the window), fetch images directly, or run inline handlers. Markup written in
 * the composer uses no classes at all, so nothing legitimate is lost.
 */
export function hardenMessageHtml(html: string, ownerDocument: Document = document) {
  // Template content is inert: nothing in it loads or runs while it is inspected.
  const template = ownerDocument.createElement('template')
  template.innerHTML = html
  for (const element of Array.from(template.content.querySelectorAll('*'))) {
    for (const { name } of Array.from(element.attributes)) {
      if (/^on/i.test(name)) element.removeAttribute(name)
    }
    if (element.hasAttribute('class')) {
      const kept = Array.from(element.classList).filter((name) => PLACEHOLDER_CLASSES.has(name))
      if (kept.length) element.setAttribute('class', kept.join(' '))
      else element.removeAttribute('class')
    }
    if (element.localName === 'img' || element.localName === 'source') {
      element.removeAttribute('srcset')
      const source = element.getAttribute('src')
      // eslint-disable-next-line no-control-regex
      if (source !== null && !SAFE_IMAGE_SOURCE.test(source.replace(/[\t\n\r]/g, '').replace(/^[\u0000- ]+/, ''))) element.removeAttribute('src')
    }
  }
  return template.innerHTML
}

/** Render message markup and expose each link destination through its native tooltip. */
export default function MessageHtml({ className = '', html }: MessageHtmlProps) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const safeHtml = useMemo(() => hardenMessageHtml(html), [html])
  const content = useMemo(() => ({ __html: safeHtml }), [safeHtml])

  useEffect(() => {
    bodyRef.current?.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((link) => {
      const destination = link.getAttribute('href')?.trim()
      if (destination) link.title = destination
    })
  }, [safeHtml])

  return <div ref={bodyRef} className={`${CONTAINER_CLASS} ${className}`.trim()} dangerouslySetInnerHTML={content} />
}
