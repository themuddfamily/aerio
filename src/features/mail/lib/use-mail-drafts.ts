import { useCallback, useEffect, useRef, useState } from 'react'
import type { MailAccountSummary, MailDraftRecord, MailDraftResult, MailSearchFilters } from '@shared/types/mail-types'
import type { MailComposeState, MailFolderId } from './mail-view-model'

interface MailDraftsOptions {
  accounts: MailAccountSummary[]
  unifiedLoaded: boolean
  /** Identifies the account scope; covers everything `includesAccount` and `scopeAccountIds` read. */
  scopeKey: string
  scopeAccountIds: string[] | undefined
  includesAccount(id: string): boolean
  folder: MailFolderId
  /** The text in the search box (not the debounced query): local drafts filter as the user types. */
  search: string
  searchFilters: MailSearchFilters
  onCompose(compose: MailComposeState): void
  onToast(message: string): void
}

/** Local drafts and queued sends of the mail view: the Drafts/Scheduled rows, cancel/discard, and Undo Send. */
export function useMailDrafts({ accounts, unifiedLoaded, scopeKey, scopeAccountIds, includesAccount, folder, search, searchFilters, onCompose, onToast }: MailDraftsOptions) {
  const [localDrafts, setLocalDrafts] = useState<MailDraftRecord[]>([])
  const [pendingSend, setPendingSend] = useState<MailDraftResult>()
  const draftsRequest = useRef(0)

  const loadDrafts = useCallback(async () => {
    const request = ++draftsRequest.current
    if (!accounts.length || !unifiedLoaded) {
      setLocalDrafts([])
      return
    }
    try {
      const drafts = await window.aerio.mail.drafts.list(scopeAccountIds)
      if (request === draftsRequest.current) setLocalDrafts(drafts)
    } catch (error) {
      if (request === draftsRequest.current) onToast(error instanceof Error ? error.message : 'Drafts could not be loaded')
    }
  }, [scopeKey, accounts.length, onToast])

  useEffect(() => {
    if (!pendingSend?.undoUntil) return
    const delay = Math.max(0, new Date(pendingSend.undoUntil).getTime() - Date.now())
    const timer = setTimeout(() => setPendingSend(undefined), delay)
    return () => clearTimeout(timer)
  }, [pendingSend])

  useEffect(() => {
    if (folder === 'drafts' || folder === 'scheduled') void loadDrafts()
  }, [folder, loadDrafts])

  const discardLocalDraft = async (draft: MailDraftRecord) => {
    if (!window.confirm(`Discard “${draft.subject || '(No subject)'}”?`)) return
    try {
      const result = await window.aerio.mail.drafts.delete(draft.id)
      onToast(result.status === 'discard-queued' ? 'Offline — draft will be discarded after reconnecting' : 'Draft discarded')
      await loadDrafts()
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'Draft could not be discarded')
    }
  }

  const cancelQueuedDraft = async (draft: MailDraftRecord, edit = false) => {
    try {
      const result = await window.aerio.mail.drafts.cancelSend(draft.id)
      setPendingSend((current) => current?.id === draft.id ? undefined : current)
      await loadDrafts()
      onToast(draft.status === 'scheduled' ? 'Scheduled delivery cancelled' : 'Send undone — message returned to Drafts')
      if (edit) onCompose({ draft: { ...draft, ...result, deliveryAt: undefined, undoUntil: undefined } })
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'The queued message could not be cancelled')
    }
  }

  const openLocalDraft = (draft: MailDraftRecord) => {
    if (['scheduled', 'send-pending', 'queued'].includes(draft.status)) void cancelQueuedDraft(draft, true)
    else onCompose({ draft })
  }

  const undoSend = async () => {
    if (!pendingSend) return
    try {
      const draft = localDrafts.find((item) => item.id === pendingSend.id) ?? await window.aerio.mail.drafts.get(pendingSend.id)
      if (draft) await cancelQueuedDraft(draft)
      else setPendingSend(undefined)
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'The send could not be undone')
    }
  }

  const visibleLocalDrafts = (folder === 'drafts' || folder === 'scheduled') ? localDrafts.filter((draft) => {
    if (!includesAccount(draft.accountId)) return false
    const delivery = ['scheduled', 'send-pending', 'queued'].includes(draft.status)
    if (folder === 'scheduled' ? !delivery : delivery) return false
    const term = search.trim().toLowerCase()
    if (term && !`${draft.subject} ${draft.to.join(' ')} ${draft.cc.join(' ')} ${draft.bcc.join(' ')} ${draft.text} ${draft.attachmentPaths.join(' ')}`.toLowerCase().includes(term)) return false
    const account = accounts.find((item) => item.id === draft.accountId)
    const includes = (value: string, needle?: string) => !needle?.trim() || value.toLowerCase().includes(needle.trim().toLowerCase())
    if (!includes(`${account?.displayName ?? ''} ${account?.email ?? ''}`, searchFilters.from)) return false
    if (!includes([...draft.to, ...draft.cc, ...draft.bcc].join(' '), searchFilters.to)) return false
    if (!includes(draft.subject, searchFilters.subject)) return false
    if (!includes(draft.attachmentPaths.join(' '), searchFilters.attachmentName)) return false
    const draftDate = draft.updatedAt.slice(0, 10)
    if (searchFilters.dateFrom && draftDate < searchFilters.dateFrom) return false
    if (searchFilters.dateTo && draftDate > searchFilters.dateTo) return false
    if (typeof searchFilters.hasAttachments === 'boolean' && (draft.attachmentPaths.length > 0) !== searchFilters.hasAttachments) return false
    if (searchFilters.unread === true || searchFilters.starred === true || searchFilters.important === true) return false
    return true
  }) : []

  return { localDrafts, visibleLocalDrafts, loadDrafts, pendingSend, setPendingSend, discardLocalDraft, cancelQueuedDraft, openLocalDraft, undoSend }
}
