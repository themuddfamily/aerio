import sanitizeHtml from 'sanitize-html'
import type { MailRemoteContentReport } from '@shared/types/mail-types'
import { MESSAGE_PLACEHOLDER_CLASSES } from '@shared/mail/message-placeholder-classes'
import { describeTrackingReasons } from '@shared/mail/tracking-reasons'
import { classifyTrackingImage, RemoteContentRecorder, type TrackingClassification } from './tracking-protection'

const encodeRemote = (url: string) => Buffer.from(url, 'utf8').toString('base64url')

const imageDimension = (value: string | undefined, maximum: number) => {
  const match = value?.trim().match(/^(\d{1,5})(?:px)?$/i)
  if (!match) return undefined
  return Math.min(Math.max(Number(match[1]), 1), maximum)
}

/**
 * Class names the sanitizer itself emits on blocked-image placeholders (one list, shared with the renderer).
 * Sender supplied classes are always removed, because message markup is rendered
 * inside the app document where application styles would otherwise apply.
 */
const GENERATED_PLACEHOLDER_CLASSES = [...MESSAGE_PLACEHOLDER_CLASSES]

type ImageSource =
  | { kind: 'remote'; url: string }
  | { kind: 'embedded'; url: string }
  | { kind: 'rejected' }

/**
 * Classifies a sender supplied image source the way a browser would read it:
 * tabs and line breaks are ignored and surrounding control characters and
 * spaces are trimmed. Only http(s), cid: and data:image/ sources are accepted;
 * everything else, including the app's own aerio-image: protocol, is rejected.
 */
const classifyImageSource = (value: string | undefined): ImageSource => {
  // eslint-disable-next-line no-control-regex
  const source = (value ?? '').replace(/[\t\n\r]/g, '').replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '')
  if (/^https?:/i.test(source)) {
    try {
      const url = new URL(source)
      if ((url.protocol === 'http:' || url.protocol === 'https:') && url.hostname) return { kind: 'remote', url: url.href }
    } catch {
      // Fall through: an unparseable address is never loaded.
    }
    return { kind: 'rejected' }
  }
  if (/^cid:/i.test(source) || /^data:image\//i.test(source)) return { kind: 'embedded', url: source }
  return { kind: 'rejected' }
}

const blockedImageAttributes = (attributes: Record<string, string>, classification: TrackingClassification) => {
  const width = imageDimension(attributes.width, 1600)
  const height = imageDimension(attributes.height, 1200)
  const compact = width !== undefined && height !== undefined && width <= 96 && height <= 96
  const tracker = classification.tracker
  const className = [
    'remote-image-blocked',
    compact ? 'remote-image-compact' : '',
    tracker ? 'remote-image-tracker' : '',
    width && height ? 'remote-image-proportional' : ''
  ].filter(Boolean).join(' ')
  const style = [
    width ? `--blocked-image-width:${width}px` : '',
    height ? `--blocked-image-height:${height}px` : '',
    width && height ? `--blocked-image-aspect:${width}/${height}` : ''
  ].filter(Boolean).join(';')
  const description = attributes.alt?.trim()
  if (tracker) {
    const explanation = `Suspected tracking image blocked because ${describeTrackingReasons(classification.reasons)}`
    return { class: className, title: explanation, role: 'img', 'aria-label': explanation }
  }

  return {
    class: className,
    title: description || 'Remote image blocked',
    role: 'img',
    'aria-label': description ? `Remote image blocked: ${description}` : 'Remote image blocked',
    ...(style ? { style } : {})
  }
}

export function sanitizeMessageHtml(html: string, allowRemoteImages = false) {
  return sanitizeMessageHtmlWithReport(html, allowRemoteImages).html
}

/**
 * Sanitizes message HTML and reports remote images and suspected trackers.
 * Permitting remote images never unblocks suspected trackers: they keep an
 * explanatory placeholder and are never routed through the image proxy.
 */
export function sanitizeMessageHtmlWithReport(html: string, allowRemoteImages = false): { html: string; remoteContent: MailRemoteContentReport } {
  const recorder = new RemoteContentRecorder()
  const sanitized = sanitizeHtml(html, {
    allowedTags: [
      'a', 'abbr', 'address', 'article', 'aside', 'b', 'blockquote', 'br', 'caption', 'center',
      'cite', 'code', 'col', 'colgroup', 'dd', 'del', 'details', 'div', 'dl', 'dt', 'em',
      'figcaption', 'figure', 'font', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header',
      'hr', 'i', 'img', 'ins', 'kbd', 'li', 'main', 'mark', 'ol', 'p', 'pre', 'q', 's',
      'section', 'small', 'span', 'strike', 'strong', 'sub', 'summary', 'sup', 'table',
      'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'tt', 'u', 'ul'
    ],
    allowedAttributes: {
      '*': ['dir', 'lang', 'title'],
      a: ['href', 'name', 'target'],
      img: ['src', 'alt', 'title', 'width', 'height'],
      span: ['style', 'role', 'aria-label'],
      table: ['border', 'cellpadding', 'cellspacing', 'width'],
      td: ['align', 'colspan', 'rowspan', 'valign', 'width'],
      th: ['align', 'colspan', 'rowspan', 'valign', 'width'],
      font: ['color', 'face', 'size']
    },
    // Only the placeholder span generated below may carry classes.
    allowedClasses: { span: GENERATED_PLACEHOLDER_CLASSES },
    allowedSchemes: ['http', 'https', 'mailto'],
    // Scheme filtering runs after transformTags, so an img only ever reaches it
    // with a source accepted by classifyImageSource or rewritten to the proxy.
    allowedSchemesByTag: { img: ['cid', 'data', 'aerio-image'] },
    allowProtocolRelative: false,
    disallowedTagsMode: 'discard',
    allowedStyles: {
      span: {
        '--blocked-image-width': [/^\d{1,4}px$/],
        '--blocked-image-height': [/^\d{1,4}px$/],
        '--blocked-image-aspect': [/^\d{1,4}\/\d{1,4}$/]
      }
    },
    transformTags: {
      a: (_tag, attributes) => {
        const href = attributes.href ?? ''
        const safeHref = /^https?:\/\//i.test(href) || /^mailto:/i.test(href) ? href : '#'
        return {
          tagName: 'a',
          attribs: {
            ...attributes,
            href: safeHref,
            title: safeHref,
            target: '_blank',
            rel: 'noreferrer noopener'
          }
        }
      },
      img: (_tag, attributes) => {
        const source = classifyImageSource(attributes.src)
        const { src: _untrustedSource, class: _untrustedClass, ...rest } = attributes
        if (source.kind === 'rejected') return { tagName: 'img', attribs: rest }
        if (source.kind === 'embedded') return { tagName: 'img', attribs: { ...rest, src: source.url } }
        const classification = classifyTrackingImage({
          src: source.url,
          width: imageDimension(attributes.width, 1600),
          height: imageDimension(attributes.height, 1200),
          style: attributes.style
        })
        recorder.recordImage(classification)
        if (!allowRemoteImages || classification.tracker) {
          return {
            tagName: 'span',
            attribs: blockedImageAttributes(attributes, classification),
            text: classification.tracker ? 'Tracking image blocked' : 'Remote image blocked'
          }
        }
        return {
          tagName: 'img',
          attribs: { ...rest, src: `aerio-image://fetch/${encodeRemote(source.url)}` }
        }
      },
      span: (_tag, attributes) => {
        const { style: _untrustedStyle, class: _untrustedClass, ...attribs } = attributes
        return { tagName: 'span', attribs }
      }
    }
  })
  return { html: sanitized, remoteContent: recorder.report() }
}
