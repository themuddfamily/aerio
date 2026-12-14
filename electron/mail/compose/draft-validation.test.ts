import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import type { MailDraftInput } from '@shared/types/mail-types'
import { createDraftValidator, validateFutureDate } from './draft-validation'

const directory = mkdtempSync(join(tmpdir(), 'aerio-draft-validation-'))
const file = join(directory, 'report.txt')
writeFileSync(file, 'report')
afterAll(() => rmSync(directory, { recursive: true, force: true }))
afterEach(() => { vi.useRealTimers() })

const draft = (overrides: Partial<MailDraftInput> = {}): MailDraftInput => ({
  accountId: 'account-1', to: ['ada@example.test'], cc: [], bcc: [], subject: 'Hello', text: 'Hi', attachmentPaths: [], ...overrides
} as MailDraftInput)

describe('createDraftValidator', () => {
  const approved = new Set<string>()
  const validateDraft = createDraftValidator(approved)

  it('accepts a plain draft and normalizes its send and protection options', () => {
    const result = validateDraft(draft())
    expect(result).toMatchObject({ accountId: 'account-1', to: ['ada@example.test'], subject: 'Hello' })
    expect(validateDraft(draft(), true)).toMatchObject({ accountId: 'account-1' })
  })

  it('attaches only files that were picked through Aerio, and reads the approval set live', () => {
    expect(() => validateDraft(draft({ attachmentPaths: [file] }))).toThrow(/not selected through Aerio/)
    approved.add(file)
    expect(validateDraft(draft({ attachmentPaths: [file] })).attachmentPaths).toEqual([file])
    const missing = join(directory, 'gone.txt')
    approved.add(missing)
    expect(() => validateDraft(draft({ attachmentPaths: [missing] }))).toThrow('An attachment is no longer available: gone.txt')
    approved.add(directory)
    expect(() => validateDraft(draft({ attachmentPaths: [directory] }))).toThrow(/no longer available/)
  })

  it('allows unfinished recipients while saving but not while sending', () => {
    expect(validateDraft(draft({ to: ['ada@'] })).to).toEqual(['ada@'])
    expect(() => validateDraft(draft({ to: ['ada@'] }), true)).toThrow(/Finish or correct the recipient/)
    expect(validateDraft(draft({ to: [] })).to).toEqual([])
    expect(() => validateDraft(draft({ to: [] }), true)).toThrow(/Add at least one recipient/)
  })

  it('sanitizes the HTML body of every draft it passes, for saving and for sending', () => {
    const composed = '<div style="color: #c0392b">Hi&nbsp;<b>Ada</b><br></div><div data-aerio-signature="sig-1">-- <br>Me</div>'
    expect(validateDraft(draft({ html: composed })).html).toBe(composed)
    const hostile = '<div class="modal-backdrop" onclick="x()">Hi<script>x()</script><img src="https://tracker.test/p.gif"><a href="javascript:x()">go</a></div>'
    expect(validateDraft(draft({ html: hostile })).html).toBe('<div>Hi<a>go</a></div>')
    expect(validateDraft(draft({ html: hostile }), true).html).toBe('<div>Hi<a>go</a></div>')
    expect(validateDraft(draft()).html).toBeUndefined()
    expect(validateDraft(draft({ html: '' })).html).toBe('')
    // The size limit is judged on what was submitted, before anything is parsed.
    expect(() => validateDraft(draft({ html: `<script>${'x'.repeat(20_000_001)}</script>` }))).toThrow(/message body is too large/)
  })

  it.each([
    ['a missing account', { accountId: '' }, /valid sending account/],
    ['recipients that are not a list', { to: 'ada@example.test' as never }, /draft is invalid/],
    ['an empty draft id', { id: '' }, /draft id is invalid/],
    ['an unreadable revision', { expectedUpdatedAt: 'yesterday' }, /draft revision is invalid/],
    ['more than 500 recipients', { to: new Array(501).fill('ada@example.test') }, /more than 500 recipients/],
    ['an over-long recipient', { to: ['x'.repeat(501)] }, /recipient entry is too long/],
    ['an over-long subject', { subject: 'x'.repeat(999) }, /subject is too long/],
    ['a non-text body', { text: 42 as never }, /message body is too large/],
    ['more than 50 attachments', { attachmentPaths: new Array(51).fill(file) }, /more than 50 attachments/]
  ])('rejects %s', (_label, overrides, message) => {
    expect(() => validateDraft(draft(overrides))).toThrow(message)
  })
})

describe('validateFutureDate', () => {
  it('returns the instant in ISO form when it lies within the next year', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-14T10:00:00Z'))
    expect(validateFutureDate('2026-12-14T13:00:00+02:00', 'Reminder time')).toBe('2026-12-14T11:00:00.000Z')
  })

  it('rejects anything that is not a date in the future, at most a year away', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-14T10:00:00Z'))
    expect(validateFutureDate('2026-12-14T10:00:01Z', 'Reminder time')).toBe('2026-12-14T10:00:01.000Z')
    expect(validateFutureDate('2027-12-15T09:59:59Z', 'Reminder time')).toBe('2027-12-15T09:59:59.000Z')
    for (const value of [undefined, 42, '', 'x'.repeat(101)]) expect(() => validateFutureDate(value, 'Reminder time')).toThrow('Choose a valid reminder time')
    expect(() => validateFutureDate('soon', 'Reply deadline')).toThrow('Reply deadline must be in the future')
    expect(() => validateFutureDate('2026-12-14T10:00:00Z', 'Scheduled send time')).toThrow('Scheduled send time must be in the future')
    expect(() => validateFutureDate('2027-12-15T10:00:01Z', 'Scheduled send time')).toThrow('Scheduled send time cannot be more than one year away')
  })
})
