import { useCallback, useEffect, useRef, useState } from 'react'
import { unifiedViewAccountIds, UNIFIED_MAIL_FOLDERS } from '@shared/mail/mail-unified-views'
import type { MailAccountSummary, MailAccountUnreadCounts, MailFolderUnreadCounts } from '@shared/types/mail-types'
import type { MailUnifiedView } from '@shared/types/mail-unified-view-types'
import { emptyUnreadCounts } from './mail-view-model'

interface MailUnreadCountsOptions {
  accounts: MailAccountSummary[]
  unifiedLoaded: boolean
  accountId: string
  activeUnifiedView: MailUnifiedView | undefined
  availableAccountIds: string[]
  onToast(message: string): void
}

/** Unread badges of the sidebar: per folder for the current account scope, and per account. */
export function useMailUnreadCounts({ accounts, unifiedLoaded, accountId, activeUnifiedView, availableAccountIds, onToast }: MailUnreadCountsOptions) {
  const [rawUnreadCounts, setFolderUnreadCounts] = useState<MailFolderUnreadCounts>(emptyUnreadCounts)
  const [unreadSnapshotKey, setUnreadSnapshotKey] = useState('')
  const [accountUnreadCounts, setAccountUnreadCounts] = useState<MailAccountUnreadCounts>({})
  const unreadCountRequest = useRef(0)
  const accountUnreadCountRequest = useRef(0)
  const unreadScopeKey = JSON.stringify([unifiedLoaded, accountId, activeUnifiedView, availableAccountIds])
  const folderUnreadCounts = unreadSnapshotKey === unreadScopeKey ? rawUnreadCounts : emptyUnreadCounts
  const accountKeys = accounts.map((item) => item.id).join('\n')

  const loadUnreadCounts = useCallback(async () => {
    const request = ++unreadCountRequest.current
    if (!accounts.length || !unifiedLoaded) { setFolderUnreadCounts(emptyUnreadCounts); setUnreadSnapshotKey(unreadScopeKey); return }
    try {
      const requests = new Map<string, Promise<MailFolderUnreadCounts>>()
      const entries = await Promise.all(UNIFIED_MAIL_FOLDERS.map(async ({ id }) => {
        const members = accountId !== 'all' ? [accountId] : unifiedViewAccountIds(activeUnifiedView, id, availableAccountIds)
        const key = JSON.stringify(members) ?? 'all'
        if (!requests.has(key)) requests.set(key, window.aerio.mail.mail.unreadCounts(members))
        const counts = await requests.get(key)!
        return [id, counts[id]] as const
      }))
      if (request === unreadCountRequest.current) { setFolderUnreadCounts(Object.fromEntries(entries) as MailFolderUnreadCounts); setUnreadSnapshotKey(unreadScopeKey) }
    } catch (error) {
      if (request === unreadCountRequest.current) onToast(error instanceof Error ? error.message : 'Unread counts could not be loaded')
    }
  }, [unreadScopeKey, onToast])

  const loadAccountUnreadCounts = useCallback(async () => {
    const request = ++accountUnreadCountRequest.current
    if (!accountKeys) {
      setAccountUnreadCounts({})
      return
    }
    try {
      const counts = await window.aerio.mail.mail.accountUnreadCounts()
      if (request === accountUnreadCountRequest.current) setAccountUnreadCounts(counts)
    } catch (error) {
      if (request === accountUnreadCountRequest.current) onToast(error instanceof Error ? error.message : 'Account unread counts could not be loaded')
    }
  }, [accountKeys, onToast])

  useEffect(() => { void loadUnreadCounts() }, [loadUnreadCounts])

  useEffect(() => { void loadAccountUnreadCounts() }, [loadAccountUnreadCounts])

  return { folderUnreadCounts, accountUnreadCounts, loadUnreadCounts, loadAccountUnreadCounts }
}
