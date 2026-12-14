import sanitizeHtml from 'sanitize-html'
import { CLOUD_LINK_ATTRIBUTE } from '@shared/mail/cloud-attachments'
import { INLINE_IMAGE_ATTRIBUTE, INLINE_IMAGE_MAX_BYTES, isValidContentId, parseDataImage } from '@shared/mail/mail-rich-text'
import { composerSanitizeOptions } from './outgoing-html'

/**
 * A stored draft is loaded back into the composer's editor, so it may hold only what the composer itself
 * writes. Compared with the outgoing sanitizer, embedded `data:image/...` pictures stay embedded (with the
 * Content-ID the composer gave them) and the cloud-link marker survives; everything else follows the same
 * allowlist: no scripts, frames, handlers, classes, ids, remote or file images, or non-http(s)/mailto links.
 */
const options = composerSanitizeOptions(['data'], (attribs) => {
  const image = attribs.src ? parseDataImage(attribs.src) : undefined
  if (!image || image.bytes > INLINE_IMAGE_MAX_BYTES) delete attribs.src
  if (!isValidContentId(attribs[INLINE_IMAGE_ATTRIBUTE])) delete attribs[INLINE_IMAGE_ATTRIBUTE]
}, {
  attributes: [CLOUD_LINK_ATTRIBUTE],
  // The marker only means something on a link that still goes somewhere, and its value is a provider id.
  settle: (attribs) => {
    const provider = attribs[CLOUD_LINK_ATTRIBUTE]
    if (provider !== undefined && (!attribs.href || !/^[a-z0-9-]{1,40}$/.test(provider))) delete attribs[CLOUD_LINK_ATTRIBUTE]
  }
})

// Drafts autosave every second or so and are validated again when sent, mostly with a body that has not
// changed since the last pass. Sanitizing is idempotent, so a body equal to a recent result needs no work.
const recentlyClean: string[] = []
const RECENT_LIMIT = 2

/**
 * Sanitizes draft HTML for storage. The result is written the way a browser serializes `innerHTML`
 * (`<br>`, `&nbsp;`), so markup that came straight from the composer comes back unchanged apart from
 * normalized `style` values, and sanitizing twice equals sanitizing once.
 */
export function sanitizeDraftHtml(html: string) {
  if (!html || recentlyClean.includes(html)) return html
  const clean = sanitizeHtml(html, options)
    // Every `<`, `>` and `"` in text and attribute values is escaped, so ` />` can only be the end of a void tag.
    .replaceAll(' />', '>')
    .replaceAll(' ', '&nbsp;')
  recentlyClean.unshift(clean)
  recentlyClean.length = Math.min(recentlyClean.length, RECENT_LIMIT)
  return clean
}
