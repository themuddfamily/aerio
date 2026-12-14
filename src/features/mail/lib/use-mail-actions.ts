import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { pinActionFor, threadIdsByAccount } from '@shared/mail/mail-pins'
import { quickActionTargets, summarizeQuickActionRun } from '@shared/mail/mail-quick-actions'
import type { ApplyMailActionInput, MailAccountSummary, MailActionKind, MailQuickAction, MailThreadSummary, PendingOperation } from '@shared/types/mail-types'

interface MailActionsOptions {
  accounts: MailAccountSummary[]
  /** The open conversation, the default target of an action. */
  selected: MailThreadSummary | undefined
  checkedItems: MailThreadSummary[]
  setCheckedKeys: Dispatch<SetStateAction<Set<string>>>
  /** Every conversation loaded in the list. */
  items: MailThreadSummary[]
  quickActions: MailQuickAction[]
  quickActionRequest: { id: number; quickActionId: string }
  pinRequest: { id: number; action: 'pin' | 'unpin' }
  loadPage(): Promise<void>
  onToast(message: string): void
}

/**
 * Changes to conversations in the mail view: single and bulk actions, pins, snooze, saved quick actions, and the
 * Undo offered for the operations they queue.
 */
export function useMailActions({ accounts, selected, checkedItems, setCheckedKeys, items: pageItems, quickActions, quickActionRequest, pinRequest, loadPage, onToast }: MailActionsOptions) {
  const [pending, setPending] = useState<PendingOperation[]>([])
  // Requests that existed before this view mounted were meant for an earlier instance.
  const handledQuickActionRequest = useRef(quickActionRequest.id)
  const handledPinRequest = useRef(pinRequest.id)

  useEffect(() => {
    const undoUntil = pending.map((item) => item.undoUntil).filter(Boolean).sort()[0]
    if (!undoUntil) return
    const delay = Math.max(0, new Date(undoUntil).getTime() - Date.now())
    const timer = setTimeout(() => setPending([]), delay)
    return () => clearTimeout(timer)
  }, [pending])

  async function applyAction(action: MailActionKind, targetAccount = selected?.accountId, threadIds = selected ? [selected.id] : [], showUndo = true, labelId?: string) {
    if (!targetAccount || !threadIds.length) return
    try {
      const operation = await window.aerio.mail.mail.action({ accountId: targetAccount, threadIds, action, labelId })
      if (showUndo) setPending([operation])
      await loadPage()
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'The change could not be queued')
    }
  }

  const undo = async () => {
    if (!pending.length) return
    try {
      // Undo newest first so each operation's snapshot restores onto the state it captured (multi-step quick actions).
      const restored: boolean[] = []
      for (const operation of [...pending].reverse()) restored.push(await window.aerio.mail.mail.undo(operation.id))
      if (restored.some(Boolean)) {
        onToast('Change undone')
        setPending([])
        await loadPage()
      }
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'The change could not be undone')
    }
  }

  const markVisibleRead = async () => {
    const groups = new Map<string, string[]>()
    for (const item of pageItems.filter((entry) => entry.unread)) groups.set(item.accountId, [...(groups.get(item.accountId) ?? []), item.id])
    for (const [targetAccount, ids] of groups) await applyAction('read', targetAccount, ids, false)
    if (groups.size) onToast('Visible conversations marked as read')
  }

  const applyOrganizeRequests = async (requests: ApplyMailActionInput[]) => {
    try {
      const operations: PendingOperation[] = []
      for (const request of requests) operations.push(await window.aerio.mail.mail.action(request))
      setPending(operations)
      setCheckedKeys(new Set())
      await loadPage()
      onToast(`${checkedItems.length.toLocaleString()} conversation${checkedItems.length === 1 ? '' : 's'} updated`)
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'The bulk change could not be queued')
    }
  }

  // Quick actions run on the checked conversations, or the open conversation when nothing is checked.
  const runQuickAction = async (quickAction: MailQuickAction, items = checkedItems.length ? checkedItems : selected ? [selected] : []) => {
    if (!items.length) {
      onToast(`Select a conversation to run “${quickAction.name}”`)
      return
    }
    try {
      const result = await window.aerio.mail.quickActions.run(quickAction.id, quickActionTargets(items))
      if (result.operations.length) setPending(result.operations)
      if (items === checkedItems) setCheckedKeys(new Set())
      await loadPage()
      onToast(summarizeQuickActionRun(quickAction, result, accounts))
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'The quick action could not be run')
    }
  }

  useEffect(() => {
    if (!quickActionRequest.id || handledQuickActionRequest.current === quickActionRequest.id) return
    handledQuickActionRequest.current = quickActionRequest.id
    const quickAction = quickActions.find((item) => item.id === quickActionRequest.quickActionId)
    if (quickAction) void runQuickAction(quickAction)
    else onToast('That quick action no longer exists')
    // Only a new palette request triggers a run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quickActionRequest.id])

  // Archived/unsupported accounts retain local pins; verified IMAP conversations queue their dedicated keyword.
  const togglePin = async (items: MailThreadSummary[], action = pinActionFor(items)) => {
    if (!items.length) {
      onToast(`Select a conversation to ${action}`)
      return
    }
    try {
      const operations: PendingOperation[] = []
      for (const [targetAccount, threadIds] of threadIdsByAccount(items)) operations.push(await window.aerio.mail.mail.action({ accountId: targetAccount, threadIds, action }))
      setPending(operations)
      if (items === checkedItems) setCheckedKeys(new Set())
      await loadPage()
    } catch (error) {
      onToast(error instanceof Error ? error.message : `The conversation could not be ${action === 'pin' ? 'pinned' : 'unpinned'}`)
    }
  }

  useEffect(() => {
    if (!pinRequest.id || handledPinRequest.current === pinRequest.id) return
    handledPinRequest.current = pinRequest.id
    void togglePin(checkedItems.length ? checkedItems : selected ? [selected] : [], pinRequest.action)
    // Only a new palette request triggers a change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinRequest.id])

  const applyBulkAction = async (action: MailActionKind) => {
    const groups = new Map<string, string[]>()
    for (const item of checkedItems) groups.set(item.accountId, [...(groups.get(item.accountId) ?? []), item.id])
    await applyOrganizeRequests([...groups].map(([targetAccount, threadIds]) => ({ accountId: targetAccount, threadIds, action })))
  }

  const applySnooze = async (items: MailThreadSummary[], until: string) => {
    const groups = new Map<string, string[]>()
    for (const item of items) groups.set(item.accountId, [...(groups.get(item.accountId) ?? []), item.id])
    try {
      for (const [targetAccount, threadIds] of groups) await window.aerio.mail.mail.snooze(targetAccount, threadIds, until)
      setCheckedKeys(new Set())
      await loadPage()
      onToast(`${items.length === 1 ? 'Conversation' : `${items.length.toLocaleString()} conversations`} snoozed until ${new Date(until).toLocaleString()}`)
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'The conversations could not be snoozed')
      throw error
    }
  }

  const unsnoozeMany = async (items: MailThreadSummary[]) => {
    const groups = new Map<string, string[]>()
    for (const item of items) groups.set(item.accountId, [...(groups.get(item.accountId) ?? []), item.id])
    try {
      for (const [targetAccount, threadIds] of groups) await window.aerio.mail.mail.unsnooze(targetAccount, threadIds)
      setCheckedKeys(new Set())
      await loadPage()
      onToast(items.length === 1 ? 'Conversation returned to Inbox' : `${items.length.toLocaleString()} conversations returned to Inbox`)
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'The conversations could not be restored')
    }
  }
  const unsnooze = (item: MailThreadSummary) => unsnoozeMany([item])

  return { pending, setPending, applyAction, undo, markVisibleRead, applyOrganizeRequests, applyBulkAction, runQuickAction, togglePin, applySnooze, unsnoozeMany, unsnooze }
}

export type MailActionsState = ReturnType<typeof useMailActions>
