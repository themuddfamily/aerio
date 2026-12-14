import { statSync } from 'node:fs'
import { basename } from 'node:path'
import type { MailDraftInput } from '@shared/types/mail-types'
import { isCompleteMailAddress } from '@shared/mail/mail-address'
import { inlineImageBytes } from '@shared/mail/mail-rich-text'
import { normalizeSendOptions } from '@shared/mail/mail-send-options'
import { normalizeOpenPgpOptions } from '../openpgp/openpgp-draft-store'
import { assertSingleProtection, normalizeSmimeOptions } from '../smime/smime-draft-store'
import { sanitizeDraftHtml } from './draft-html'
import { validateDraftSender } from './identity-ipc'

/** Checks applied to every draft before it reaches the mail worker, and to dates a renderer asks to schedule for. */

/** `approvedAttachmentPaths` holds the files the user picked through Aerio; a draft may attach nothing else. */
export function createDraftValidator(approvedAttachmentPaths: Pick<Set<string>, 'has'>) {
  function validateDraft(input: MailDraftInput, forSend = false) {
    if (!input || typeof input !== 'object' || typeof input.accountId !== 'string' || !input.accountId || input.accountId.length > 200) throw new Error('Choose a valid sending account')
    if (!Array.isArray(input.to) || !Array.isArray(input.cc) || !Array.isArray(input.bcc) || !Array.isArray(input.attachmentPaths)) throw new Error('The draft is invalid')
    if (input.id !== undefined && (typeof input.id !== 'string' || !input.id || input.id.length > 200)) throw new Error('The draft id is invalid')
    if (input.expectedUpdatedAt !== undefined && (typeof input.expectedUpdatedAt !== 'string' || !Number.isFinite(Date.parse(input.expectedUpdatedAt)))) throw new Error('The draft revision is invalid')
    if (input.expectedRemoteRevision !== undefined && (typeof input.expectedRemoteRevision !== 'string' || !input.expectedRemoteRevision || input.expectedRemoteRevision.length > 1_000)) throw new Error('The provider draft revision is invalid')
    const addresses = [...input.to, ...input.cc, ...input.bcc]
    if (addresses.length > 500) throw new Error('A message cannot contain more than 500 recipients')
    if (forSend && !addresses.length) throw new Error('Add at least one recipient')
    if (addresses.some((address) => typeof address !== 'string' || address.length > 500)) throw new Error('A recipient entry is too long')
    if (forSend && addresses.some((address) => !isCompleteMailAddress(address))) throw new Error('Finish or correct the recipient email addresses')
    if (typeof input.subject !== 'string' || input.subject.length > 998) throw new Error('The subject is too long')
    if (typeof input.text !== 'string' || (input.html !== undefined && typeof input.html !== 'string') || input.text.length > 20_000_000 || (input.html?.length ?? 0) > 20_000_000) throw new Error('The message body is too large')
    if (input.attachmentPaths.length > 50) throw new Error('A message cannot contain more than 50 attachments')
    // Every way of saving, sending or merging a draft comes through here (composer, MCP tools, mail merge),
    // and the stored body is later placed in the composer's DOM: keep only what the composer itself writes.
    if (input.html !== undefined) input.html = sanitizeDraftHtml(input.html)
    validateDraftSender(input, forSend)
    input.sendOptions = normalizeSendOptions(input.sendOptions)
    input.openPgp = normalizeOpenPgpOptions(input.openPgp)
    input.smime = normalizeSmimeOptions(input.smime)
    assertSingleProtection(input)
    if (input.attachmentPaths.some((path) => typeof path !== 'string' || !approvedAttachmentPaths.has(path))) {
      throw new Error('A draft referenced a file that was not selected through Aerio')
    }
    // Embedded images become MIME parts too, so they share the attachment budget.
    let attachmentBytes = inlineImageBytes(input.html)
    for (const path of input.attachmentPaths) {
      try {
        const details = statSync(path)
        if (!details.isFile()) throw new Error('not a file')
        attachmentBytes += details.size
      } catch {
        throw new Error(`An attachment is no longer available: ${basename(path)}`)
      }
    }
    if (attachmentBytes > 20 * 1024 * 1024) throw new Error('Attachments and inline images exceed Aerio’s 20 MB sending limit')
    return input
  }

  return validateDraft
}

export function validateFutureDate(value: unknown, label: string) {
  if (typeof value !== 'string' || !value || value.length > 100) throw new Error(`Choose a valid ${label.toLowerCase()}`)
  const timestamp = new Date(value).getTime()
  if (!Number.isFinite(timestamp) || timestamp <= Date.now()) throw new Error(`${label} must be in the future`)
  if (timestamp > Date.now() + 366 * 24 * 60 * 60 * 1_000) throw new Error(`${label} cannot be more than one year away`)
  return new Date(timestamp).toISOString()
}
