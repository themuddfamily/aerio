import type { MailDraftRecord, MailFolderUnreadCounts, MailPage, MailQuery, MailThreadDetail } from '@shared/types/mail-types'

/** Constants, small helpers and shared types of the main mail view (ConnectedMailView and its hooks/panes). */
export type MailFolderId = NonNullable<MailQuery['folder']>

/** What an open composer was started from. */
export interface MailComposeState {
  draft?: MailDraftRecord
  reply?: MailThreadDetail
  replyAll?: boolean
  forward?: boolean
  initialTo?: string
  initialBody?: string
}

export const emptyPage: MailPage = { items: [], total: 0 }
export const SEARCH_DEBOUNCE_MS = 250
export const MAIL_PAGE_SIZE = 50
/** The largest page the list IPC serves (electron/mail/store/database.ts clamps pageSize to 100). */
export const MAIL_PAGE_SIZE_MAX = 100
export const threadKeyOf = (item: { accountId: string; id: string }) => `${item.accountId}:${item.id}`
export const emptyUnreadCounts: MailFolderUnreadCounts = {
  inbox: 0, starred: 0, important: 0, sent: 0, drafts: 0, scheduled: 0,
  snoozed: 0, archive: 0, spam: 0, trash: 0, all: 0
}
export const folderNames: Record<MailFolderId, string> = {
  inbox: 'Inbox', starred: 'Starred', important: 'Important', sent: 'Sent',
  drafts: 'Drafts', scheduled: 'Scheduled', snoozed: 'Snoozed', archive: 'Archive', spam: 'Spam', trash: 'Trash', all: 'All mail'
}

export function shortDate(date: string) {
  const value = new Date(date)
  const today = new Date()
  return value.toDateString() === today.toDateString()
    ? new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(value)
    : new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).format(value)
}
