import { Archive, AtSign, Clock3, Copy, ExternalLink, FolderInput, Forward, Inbox, Layers, Mail, MailOpen, Pin, PinOff, Reply, ReplyAll, Star, Tag, Tags, Trash2, Zap } from 'lucide-react'
import type { MailAccountSummary, MailActionKind, MailLabel, MailQuickAction, MailThreadSummary } from '@shared/types/mail-types'
import { quickActionCommandId } from '@shared/settings/keymap'
import { copyText, type ContextMenuItem } from '@/ui/ContextMenu'
import { mailboxRestriction } from './mailbox-owners'

/** Everything the conversation context menu reads or runs; supplied by the mail view. */
export interface MailSummaryMenuContext {
  accounts: MailAccountSummary[]
  labels: MailLabel[]
  quickActions: MailQuickAction[]
  /** The checked conversations; actions that apply to "the selection" use them when the menu's conversation is checked. */
  checkedItems: MailThreadSummary[]
  isChecked(item: MailThreadSummary): boolean
  /** True when inbox tabs are configured, which adds "Move to inbox tab…". */
  inboxTabsConfigured: boolean
  keyLabel(commandId: string): string | undefined
  openSummary(item: MailThreadSummary): void
  openMessageWindow(item: MailThreadSummary): void
  composeFromSummary(item: MailThreadSummary, forward?: boolean, replyAll?: boolean): void | Promise<void>
  applyAction(action: MailActionKind, accountId: string, threadIds: string[], showUndo?: boolean, labelId?: string): void | Promise<void>
  togglePin(items: MailThreadSummary[], action: 'pin' | 'unpin'): void | Promise<void>
  assignInboxTab(items: MailThreadSummary[], checked: boolean): void
  organize(item: MailThreadSummary, mode: 'move' | 'label'): void
  snooze(items: MailThreadSummary[]): void
  unsnooze(item: MailThreadSummary): void | Promise<void>
  runQuickAction(quickAction: MailQuickAction, items: MailThreadSummary[]): void | Promise<void>
}

/** The conversation context menu, in display order, as named groups. */
export interface MailSummaryMenuSections {
  /** Open here, open in a new window. */
  open: ContextMenuItem[]
  /** Reply, reply all, forward. */
  respond: ContextMenuItem[]
  /** Mark as read / unread. */
  readState: ContextMenuItem[]
  /** Star, pin, inbox tab, importance. */
  flags: ContextMenuItem[]
  /** Archive / move to inbox, move, labels, snooze, trash. */
  organize: ContextMenuItem[]
  /** One entry per saved quick action. */
  quickActions: ContextMenuItem[]
  /** Copy subject, copy participants. */
  copy: ContextMenuItem[]
}

export function mailSummaryMenuSections(item: MailThreadSummary, context: MailSummaryMenuContext): MailSummaryMenuSections {
  const { accounts, labels, checkedItems, keyLabel } = context
  const account = accounts.find((candidate) => candidate.id === item.accountId)
  const readOnly = Boolean(account?.archived)
  const changeLocked = readOnly || Boolean(mailboxRestriction(labels, item.accountId, item.labelIds))
  const inInbox = item.labelIds.includes('INBOX')
  const inSpam = item.labelIds.includes('SPAM')
  return {
    open: [
      { label: 'Open conversation', icon: MailOpen, action: () => context.openSummary(item) },
      { label: 'Open in new window', icon: ExternalLink, shortcut: keyLabel('mail.openWindow'), action: () => context.openMessageWindow(item) }
    ],
    respond: [
      { label: 'Reply', icon: Reply, shortcut: keyLabel('mail.reply'), separatorBefore: true, disabled: readOnly || item.draft, action: () => context.composeFromSummary(item) },
      { label: 'Reply all', icon: ReplyAll, shortcut: keyLabel('mail.replyAll'), disabled: readOnly || item.draft, action: () => context.composeFromSummary(item, false, true) },
      { label: 'Forward', icon: Forward, shortcut: keyLabel('mail.forward'), disabled: readOnly, action: () => context.composeFromSummary(item, true) }
    ],
    readState: [
      { label: item.unread ? 'Mark as read' : 'Mark as unread', icon: item.unread ? MailOpen : Mail, shortcut: keyLabel(item.unread ? 'mail.markRead' : 'mail.markUnread'), separatorBefore: true, disabled: changeLocked, action: () => context.applyAction(item.unread ? 'read' : 'unread', item.accountId, [item.id]) }
    ],
    flags: [
      { label: item.starred ? 'Remove star' : 'Add star', icon: Star, shortcut: keyLabel('mail.toggleStar'), checked: item.starred, disabled: changeLocked, action: () => context.applyAction(item.starred ? 'unstar' : 'star', item.accountId, [item.id]) },
      { label: item.pinned ? 'Unpin conversation' : 'Pin to top', icon: item.pinned ? PinOff : Pin, checked: Boolean(item.pinned), action: () => context.togglePin(context.isChecked(item) ? checkedItems : [item], item.pinned ? 'unpin' : 'pin') },
      ...(context.inboxTabsConfigured ? [{ label: 'Move to inbox tab…', icon: Layers, action: () => { const checked = context.isChecked(item); context.assignInboxTab(checked ? checkedItems : [item], checked) } }] : []),
      { label: item.important ? 'Mark as not important' : 'Mark as important', icon: Tag, checked: item.important, disabled: changeLocked, action: () => context.applyAction(item.important ? 'unimportant' : 'important', item.accountId, [item.id]) }
    ],
    organize: [
      ...(!item.trashed ? [{ label: inInbox ? 'Archive' : 'Move to inbox', icon: inInbox ? Archive : Inbox, shortcut: inInbox ? keyLabel('mail.archive') : undefined, separatorBefore: true, disabled: changeLocked, action: () => context.applyAction(inInbox ? 'archive' : inSpam ? 'move' : 'unarchive', item.accountId, [item.id], true, inSpam ? 'INBOX' : undefined) }] satisfies ContextMenuItem[] : []),
      { label: 'Move to…', icon: FolderInput, disabled: changeLocked, action: () => context.organize(item, 'move') },
      { label: 'Manage labels…', icon: Tags, disabled: readOnly || accounts.find((account) => account.id === item.accountId)?.provider !== 'gmail', action: () => context.organize(item, 'label') },
      { label: item.snoozedUntil ? 'Return to Inbox now' : 'Snooze…', icon: Clock3, disabled: changeLocked, action: () => item.snoozedUntil ? context.unsnooze(item) : context.snooze([item]) },
      { label: item.trashed ? 'Restore from Trash' : 'Move to Trash', icon: Trash2, shortcut: item.trashed ? undefined : keyLabel('mail.trash'), danger: !item.trashed, disabled: changeLocked, action: () => context.applyAction(item.trashed ? 'untrash' : 'trash', item.accountId, [item.id]) }
    ],
    quickActions: context.quickActions.map((quickAction, index): ContextMenuItem => ({
      label: `Quick action: ${quickAction.name}`, icon: Zap, separatorBefore: index === 0, disabled: changeLocked,
      shortcut: quickAction.shortcut ? keyLabel(quickActionCommandId(quickAction.shortcut)) : undefined,
      action: () => context.runQuickAction(quickAction, context.isChecked(item) ? checkedItems : [item])
    })),
    copy: [
      { label: 'Copy subject', icon: Copy, separatorBefore: true, action: () => copyText(item.subject) },
      { label: 'Copy participants', icon: AtSign, action: () => copyText(item.participants.join(', ')) }
    ]
  }
}

/** The full context menu of a conversation row or of the open conversation. */
export const mailSummaryMenu = (sections: MailSummaryMenuSections): ContextMenuItem[] => [
  ...sections.open, ...sections.respond, ...sections.readState, ...sections.flags, ...sections.organize, ...sections.quickActions, ...sections.copy
]

/**
 * The conversation-level entries repeated inside a single message's menu. That menu has its own open, reply and copy
 * entries, and "Mark as read / unread" has never been part of it, so only these groups are included.
 */
export const mailSummaryMessageMenu = (sections: MailSummaryMenuSections): ContextMenuItem[] => [
  ...sections.flags, ...sections.organize, ...sections.quickActions
]
