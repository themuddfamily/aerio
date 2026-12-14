import { describe, expect, it, vi } from 'vitest'
import type { MailAccountSummary, MailQuickAction, MailThreadSummary } from '@shared/types/mail-types'
import { mailSummaryMenu, mailSummaryMenuSections, mailSummaryMessageMenu, type MailSummaryMenuContext } from './mail-summary-menu'

const account = (overrides: Partial<MailAccountSummary> = {}) => ({ id: 'account', provider: 'gmail', email: 'me@example.test', displayName: 'Me', color: '#123456', status: 'ready', archived: false, signature: '', notifications: true, syncEnabled: true, ...overrides }) as MailAccountSummary
const summary = (overrides: Partial<MailThreadSummary> = {}) => ({ id: 'thread-1', accountId: 'account', subject: 'Launch plans', snippet: '', participants: ['Ada', 'Grace'], senderEmail: 'ada@example.test', lastDate: '2026-08-08T10:00:00Z', unread: true, starred: false, important: false, hasAttachments: false, labelIds: ['INBOX'], messageCount: 1, ...overrides }) as MailThreadSummary
const quickAction = (id: string, name: string) => ({ id, name, steps: [], showInToolbar: false }) as unknown as MailQuickAction

const context = (overrides: Partial<MailSummaryMenuContext> = {}): MailSummaryMenuContext => ({
  accounts: [account()], labels: [], quickActions: [], checkedItems: [], isChecked: () => false, inboxTabsConfigured: false, keyLabel: (id) => `<${id}>`,
  openSummary: vi.fn(), openMessageWindow: vi.fn(), composeFromSummary: vi.fn(), applyAction: vi.fn(), togglePin: vi.fn(), assignInboxTab: vi.fn(), organize: vi.fn(), snooze: vi.fn(), unsnooze: vi.fn(), runQuickAction: vi.fn(),
  ...overrides
})
const labelsOf = (items: { label: string }[]) => items.map((item) => item.label)

describe('mailSummaryMenuSections', () => {
  it('groups the conversation menu into named sections in display order', () => {
    const sections = mailSummaryMenuSections(summary(), context({ inboxTabsConfigured: true, quickActions: [quickAction('qa-1', 'File it'), quickAction('qa-2', 'Triage')] }))
    expect(labelsOf(sections.open)).toEqual(['Open conversation', 'Open in new window'])
    expect(labelsOf(sections.respond)).toEqual(['Reply', 'Reply all', 'Forward'])
    expect(labelsOf(sections.readState)).toEqual(['Mark as read'])
    expect(labelsOf(sections.flags)).toEqual(['Add star', 'Pin to top', 'Move to inbox tab…', 'Mark as important'])
    expect(labelsOf(sections.organize)).toEqual(['Archive', 'Move to…', 'Manage labels…', 'Snooze…', 'Move to Trash'])
    expect(labelsOf(sections.quickActions)).toEqual(['Quick action: File it', 'Quick action: Triage'])
    expect(labelsOf(sections.copy)).toEqual(['Copy subject', 'Copy participants'])
    expect(labelsOf(mailSummaryMenu(sections))).toEqual([
      'Open conversation', 'Open in new window', 'Reply', 'Reply all', 'Forward', 'Mark as read',
      'Add star', 'Pin to top', 'Move to inbox tab…', 'Mark as important',
      'Archive', 'Move to…', 'Manage labels…', 'Snooze…', 'Move to Trash',
      'Quick action: File it', 'Quick action: Triage', 'Copy subject', 'Copy participants'
    ])
    // Each group after the first starts with a separator, wherever its optional entries fall.
    expect(mailSummaryMenu(sections).filter((item) => item.separatorBefore).map((item) => item.label)).toEqual(['Reply', 'Mark as read', 'Archive', 'Quick action: File it', 'Copy subject'])
  })

  it('builds the per-message sub-menu from the flag, organize and quick-action sections, however many optional entries there are', () => {
    // The sub-menu used to be `summaryMenu(item).slice(6, -2)`; these are the entries that slice selected.
    const full = mailSummaryMenuSections(summary(), context({ inboxTabsConfigured: true, quickActions: [quickAction('qa-1', 'File it')] }))
    expect(labelsOf(mailSummaryMessageMenu(full))).toEqual(labelsOf(mailSummaryMenu(full).slice(6, -2)))
    expect(labelsOf(mailSummaryMessageMenu(full))).toEqual(['Add star', 'Pin to top', 'Move to inbox tab…', 'Mark as important', 'Archive', 'Move to…', 'Manage labels…', 'Snooze…', 'Move to Trash', 'Quick action: File it'])

    // No inbox tabs, no quick actions, and a trashed conversation (which has no Archive entry).
    const minimal = mailSummaryMenuSections(summary({ trashed: true, starred: true, pinned: true, important: true, snoozedUntil: '2026-09-01T00:00:00Z', unread: false }), context())
    expect(labelsOf(mailSummaryMessageMenu(minimal))).toEqual(['Remove star', 'Unpin conversation', 'Mark as not important', 'Move to…', 'Manage labels…', 'Return to Inbox now', 'Restore from Trash'])
    expect(labelsOf(mailSummaryMessageMenu(minimal))).toEqual(labelsOf(mailSummaryMenu(minimal).slice(6, -2)))
    // It never repeats the entries a message menu already has, nor the read toggle.
    const repeated = new Set(labelsOf(mailSummaryMessageMenu(full)))
    for (const label of ['Open conversation', 'Open in new window', 'Reply', 'Reply all', 'Forward', 'Mark as read', 'Copy subject', 'Copy participants']) expect(repeated.has(label)).toBe(false)
  })

  it('locks changes for archived accounts and restricted mailboxes, and limits labels to Gmail', () => {
    const disabled = (sections: ReturnType<typeof mailSummaryMenuSections>) => mailSummaryMenu(sections).filter((item) => item.disabled).map((item) => item.label)
    expect(disabled(mailSummaryMenuSections(summary(), context()))).toEqual([])
    expect(disabled(mailSummaryMenuSections(summary(), context({ accounts: [account({ archived: true })] })))).toEqual(['Reply', 'Reply all', 'Forward', 'Mark as read', 'Add star', 'Mark as important', 'Archive', 'Move to…', 'Manage labels…', 'Snooze…', 'Move to Trash'])
    expect(disabled(mailSummaryMenuSections(summary({ draft: true }), context({ accounts: [account({ provider: 'imap' as MailAccountSummary['provider'] })] })))).toEqual(['Reply', 'Reply all', 'Manage labels…'])
  })

  it('runs actions on the conversation, or on the checked selection when the conversation is part of it', async () => {
    const item = summary({ labelIds: ['SPAM'] })
    const other = summary({ id: 'thread-2' })
    const run = async (ctx: MailSummaryMenuContext, label: string) => { await mailSummaryMenu(mailSummaryMenuSections(item, ctx)).find((entry) => entry.label === label)!.action() }

    const single = context({ inboxTabsConfigured: true, quickActions: [quickAction('qa-1', 'File it')] })
    await run(single, 'Open conversation'); expect(single.openSummary).toHaveBeenCalledWith(item)
    await run(single, 'Reply all'); expect(single.composeFromSummary).toHaveBeenCalledWith(item, false, true)
    await run(single, 'Forward'); expect(single.composeFromSummary).toHaveBeenCalledWith(item, true)
    await run(single, 'Mark as read'); expect(single.applyAction).toHaveBeenCalledWith('read', 'account', ['thread-1'])
    // Leaving Spam is a move to the Inbox, not an unarchive.
    await run(single, 'Move to inbox'); expect(single.applyAction).toHaveBeenCalledWith('move', 'account', ['thread-1'], true, 'INBOX')
    await run(single, 'Pin to top'); expect(single.togglePin).toHaveBeenCalledWith([item], 'pin')
    await run(single, 'Move to inbox tab…'); expect(single.assignInboxTab).toHaveBeenCalledWith([item], false)
    await run(single, 'Move to…'); expect(single.organize).toHaveBeenCalledWith(item, 'move')
    await run(single, 'Manage labels…'); expect(single.organize).toHaveBeenCalledWith(item, 'label')
    await run(single, 'Snooze…'); expect(single.snooze).toHaveBeenCalledWith([item])
    await run(single, 'Quick action: File it'); expect(single.runQuickAction).toHaveBeenCalledWith(single.quickActions[0], [item])

    const checkedItems = [item, other]
    const checked = context({ inboxTabsConfigured: true, quickActions: [quickAction('qa-1', 'File it')], checkedItems, isChecked: () => true })
    await run(checked, 'Pin to top'); expect(vi.mocked(checked.togglePin).mock.calls[0][0]).toBe(checkedItems)
    await run(checked, 'Move to inbox tab…'); expect(checked.assignInboxTab).toHaveBeenCalledWith(checkedItems, true)
    // The same array, so the caller can tell the action ran on the checked selection and clear it.
    await run(checked, 'Quick action: File it'); expect(vi.mocked(checked.runQuickAction).mock.calls[0][1]).toBe(checkedItems)
  })
})
