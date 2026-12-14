import { CalendarClock, CheckSquare, Edit3, FileText, LoaderCircle, Paperclip, Pin, Search, Trash2, Undo2 } from 'lucide-react'
import { memo, useCallback, useMemo, useRef } from 'react'
import { mailListGroupStart } from '@shared/mail/mail-pins'
import type { MailAccountSummary, MailDraftRecord, MailLabel, MailThreadSummary } from '@shared/types/mail-types'
import { decodeHtmlEntities } from '@shared/util/html-entities'
import { useContextMenu, type ContextMenuItem } from '@/ui/ContextMenu'
import type { ListWindowRange } from '../lib/list-window'
import { formatMailDateHeading, mailDateGroupKey } from '../lib/mail-date'
import { visibleMailLabels, type VisibleMailLabel } from '../lib/mail-labels'
import { shortDate, threadKeyOf, type MailFolderId } from '../lib/mail-view-model'
import { useListWindow } from '../lib/use-list-window'
import type { MailListState } from '../lib/use-mail-list'
import type { MailThreadState } from '../lib/use-mail-thread'
import { useStableCallback } from '../lib/use-stable-callback'
import MailListRow from './MailListRow'
import { MailOfflineListFooter } from './MailOfflineSync'

/** Heights assumed until rows and headings have been measured; the measured average takes over after the first paint. */
const ROW_HEIGHT_ESTIMATE = 64
const HEADING_HEIGHT_ESTIMATE = 32

interface MailListPaneProps {
  list: Pick<MailListState, 'page' | 'selectedKey' | 'checkedKeys' | 'loading' | 'backgroundRefresh' | 'loadingMore' | 'loadMoreError' | 'serverSearch' | 'messageListRef' | 'loadMoreSentinelRef' | 'loadMore' | 'loadPage' | 'toggleAllVisible' | 'toggleChecked'>
  thread: Pick<MailThreadState, 'expandedListThreadKey' | 'listThreadDetails' | 'listThreadLoadingKey' | 'expandedMessageId' | 'openSummary' | 'toggleListThread'>
  /** Local drafts and queued sends shown above the conversations in Drafts and Scheduled. */
  drafts: MailDraftRecord[]
  accounts: MailAccountSummary[]
  /** The accounts in the current scope, for the offline footer. */
  scopedAccounts: MailAccountSummary[]
  labels: MailLabel[]
  folder: MailFolderId
  labelId: string | undefined
  /** Id of the inbox tab this list is the panel of, while inbox tabs are shown. */
  inboxTabId?: string
  /** The context menu of the list background. */
  listMenu: ContextMenuItem[]
  onOpenDraft(draft: MailDraftRecord): void
  onCancelDraftDelivery(draft: MailDraftRecord): void | Promise<void>
  onDiscardDraft(draft: MailDraftRecord): void | Promise<void>
  onOpenWindow(item: MailThreadSummary, messageId?: string): void
  onSummaryMenu(event: React.MouseEvent, item: MailThreadSummary): void
  onToast(message: string): void
}

interface RowEntry {
  kind: 'row'
  key: string
  item: MailThreadSummary
  index: number
  labels: VisibleMailLabel[]
  preview: string
  accountColor: string | undefined
}

interface HeadingEntry {
  kind: 'heading'
  key: string
  group: 'pinned' | 'date'
  date: string
}

const MailListHeading = memo(function MailListHeading({ entry, measure }: { entry: HeadingEntry; measure(key: string, element: HTMLElement | null): void }) {
  const ref = useCallback((element: HTMLHeadingElement | null) => measure(entry.key, element), [entry.key, measure])
  return entry.group === 'pinned'
    ? <h2 ref={ref} className="mail-date-group mail-pinned-group"><span><Pin size={12} /> Pinned</span></h2>
    : <h2 ref={ref} className="mail-date-group"><span>{formatMailDateHeading(entry.date)}</span></h2>
})

/**
 * The scrolling conversation list: local drafts, the conversations under their Pinned and date headings, and the
 * infinite-scroll sentinel. Only the conversations near the viewport are mounted (see useListWindow).
 */
export default function MailListPane({ list, thread, drafts: visibleLocalDrafts, accounts, scopedAccounts, labels, folder, labelId, inboxTabId, listMenu, onOpenDraft: openLocalDraft, onCancelDraftDelivery: cancelQueuedDraft, onDiscardDraft: discardLocalDraft, onOpenWindow, onSummaryMenu, onToast }: MailListPaneProps) {
  const { showContextMenu } = useContextMenu()
  const { page, selectedKey, checkedKeys, loading, backgroundRefresh, loadingMore, loadMoreError, serverSearch, messageListRef, loadMoreSentinelRef, loadMore, loadPage, toggleAllVisible } = list
  const { expandedListThreadKey, listThreadDetails, listThreadLoadingKey, expandedMessageId } = thread
  // Handlers close over fresh state every render; the rows get identities that never change.
  const toggleChecked = useStableCallback(list.toggleChecked)
  const openSummary = useStableCallback(thread.openSummary)
  const toggleListThread = useStableCallback((item: MailThreadSummary) => { void thread.toggleListThread(item) })
  const openMessageWindow = useStableCallback(onOpenWindow)
  const showSummaryMenu = useStableCallback(onSummaryMenu)

  // Everything a row derives from other state is computed once per list, not once per row per render.
  const accountColors = useMemo(() => new Map(accounts.map((account) => [account.id, account.color])), [accounts])
  const entries = useMemo(() => {
    const result: (RowEntry | HeadingEntry)[] = []
    page.items.forEach((item, index) => {
      const key = threadKeyOf(item)
      const groupStart = mailListGroupStart(page.items[index - 1], item, mailDateGroupKey)
      if (groupStart) result.push({ kind: 'heading', key: `heading:${key}`, group: groupStart, date: item.lastDate })
      result.push({ kind: 'row', key, item, index, labels: visibleMailLabels(item.accountId, item.labelIds, labels).slice(0, 3), preview: decodeHtmlEntities(item.snippet), accountColor: accountColors.get(item.accountId) })
    })
    return result
  }, [page.items, labels, accountColors])
  const entryKeys = useMemo(() => entries.map((entry) => entry.key), [entries])
  const entryIndexes = useMemo(() => new Map(entries.map((entry, index) => [entry.key, index])), [entries])

  // The row holding keyboard focus stays mounted when it scrolls out of the window, so focus is never dropped.
  const focusedKey = useRef<string | undefined>(undefined)
  const pinned = (range: ListWindowRange) => {
    const indexes: number[] = []
    // The open conversation stays in the DOM (and reachable) wherever the list is scrolled.
    const selectedIndex = entryIndexes.get(selectedKey)
    if (selectedIndex !== undefined) indexes.push(selectedIndex)
    const focusedIndex = focusedKey.current === undefined ? undefined : entryIndexes.get(focusedKey.current)
    if (focusedIndex !== undefined) indexes.push(focusedIndex)
    // Headings are sticky: the one the first visible conversation belongs to must exist to stay stuck to the top.
    for (let index = Math.min(range.firstVisible, entries.length - 1); index >= 0; index -= 1) {
      if (entries[index].kind === 'heading') { indexes.push(index); break }
    }
    return indexes
  }
  const listWindow = useListWindow({
    containerRef: messageListRef,
    keys: entryKeys,
    kindOf: (index) => entries[index].kind,
    fallbackSize: (kind) => kind === 'heading' ? HEADING_HEIGHT_ESTIMATE : ROW_HEIGHT_ESTIMATE,
    pinned
  })
  const total = Math.max(page.total, page.items.length)

  return (
    <div className="message-list" id="mail-message-list" role={inboxTabId ? 'tabpanel' : undefined} aria-labelledby={inboxTabId ? `inbox-tab-${inboxTabId.replace(':', '-')}` : undefined} ref={messageListRef} onContextMenu={(event) => showContextMenu(event, listMenu, 'Conversation list')}>
      {visibleLocalDrafts.map((draft) => <button key={`draft:${draft.id}`} className={`message-row local-draft-row ${draft.status === 'failed' ? 'draft-failed' : ''} ${draft.status === 'scheduled' ? 'draft-scheduled' : ''}`} onClick={() => openLocalDraft(draft)} onContextMenu={(event) => showContextMenu(event, [
        { label: ['scheduled', 'send-pending', 'queued'].includes(draft.status) ? 'Cancel delivery and edit' : 'Edit draft', icon: Edit3, action: () => openLocalDraft(draft) },
        ...(['scheduled', 'send-pending', 'queued'].includes(draft.status) ? [{ label: 'Cancel delivery', icon: Undo2, action: () => cancelQueuedDraft(draft) }] satisfies ContextMenuItem[] : []),
        { label: 'Discard draft', icon: Trash2, separatorBefore: true, danger: true, action: () => discardLocalDraft(draft) }
      ], draft.subject || 'Draft')}>
        <span className="avatar draft-avatar">{['scheduled', 'send-pending', 'queued'].includes(draft.status) ? <CalendarClock size={16} /> : <FileText size={16} />}</span>
        <span className="message-copy">
          <span className="message-meta"><strong>{draft.status === 'scheduled' ? 'Scheduled' : draft.status === 'send-pending' ? 'Sending shortly' : draft.status === 'queued' ? 'Outbox' : 'Draft'} · {draft.to.join(', ') || 'No recipients'}</strong><time>{shortDate(draft.deliveryAt ?? draft.updatedAt)}</time></span>
          <span className="message-subject">{draft.subject || '(No subject)'}</span>
          <span className="message-preview">{draft.error || draft.text || 'Empty draft'}</span>
          <span className="message-tags"><em>{draft.status === 'scheduled' && draft.deliveryAt ? `Sends ${new Date(draft.deliveryAt).toLocaleString()}` : draft.status === 'send-pending' ? 'Undo available briefly' : draft.status === 'queued' ? 'Waiting for connection' : draft.status === 'failed' ? 'Save failed' : draft.status === 'local' ? 'Waiting for connection' : 'Editable draft'}</em>{draft.attachmentPaths.length > 0 && <Paperclip size={13} />}</span>
        </span>
      </button>)}
      {page.items.length > 0 && <button className="select-visible-mail" onClick={toggleAllVisible}><CheckSquare size={14} /> {page.items.every((item) => checkedKeys.has(`${item.accountId}:${item.id}`)) ? 'Clear visible selection' : 'Select visible conversations'}</button>}
      {/* Position and set size are stated on each row because rows outside the window are not in the DOM. */}
      {page.items.length > 0 && <div className="message-list-rows" role="list" aria-label="Conversations" ref={listWindow.contentRef}
        onFocus={(event) => { focusedKey.current = event.target.closest('[data-thread-key]')?.getAttribute('data-thread-key') ?? undefined }}
        onBlur={(event) => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) focusedKey.current = undefined }}>
        {/* One flat keyed list: a row keeps its element (and focus) when the segments around it change. */}
        {listWindow.segments.flatMap((segment) => segment.kind === 'spacer'
          ? [<div key={`spacer:${segment.from}`} className="message-list-spacer" role="presentation" aria-hidden="true" style={{ height: segment.height }} />]
          : entries.slice(segment.from, segment.to).map((entry) => entry.kind === 'heading'
            ? <MailListHeading key={entry.key} entry={entry} measure={listWindow.measure} />
            : <MailListRow
                key={entry.key}
                item={entry.item}
                threadKey={entry.key}
                index={entry.index}
                total={total}
                selected={selectedKey === entry.key}
                checked={checkedKeys.has(entry.key)}
                expanded={expandedListThreadKey === entry.key}
                detail={expandedListThreadKey === entry.key ? listThreadDetails[entry.key] : undefined}
                detailLoading={listThreadLoadingKey === entry.key}
                selectedMessageId={selectedKey === entry.key ? expandedMessageId : undefined}
                accountColor={entry.accountColor}
                labels={entry.labels}
                preview={entry.preview}
                measure={listWindow.measure}
                onToggleChecked={toggleChecked}
                onOpen={openSummary}
                onOpenWindow={openMessageWindow}
                onToggleThread={toggleListThread}
                onContextMenu={showSummaryMenu}
              />))}
      </div>}
      {!loading && !page.items.length && !visibleLocalDrafts.length && <div className="empty-state"><Search size={28} /><h3>No conversations here</h3><p>Try another mailbox or search.</p></div>}
      {loading && !backgroundRefresh && <div className="empty-state"><LoaderCircle className="spin" size={28} /><p>Loading local mail…</p></div>}
      {page.nextCursor && <div className="mail-scroll-sentinel" ref={loadMoreSentinelRef} aria-live="polite">{loadingMore ? <><LoaderCircle className="spin" size={17} /><span>Loading more…</span></> : loadMoreError ? <button className="text-button" onClick={() => void loadMore()}>Couldn’t load more · Retry</button> : null}</div>}
      {!page.nextCursor && !loading && !serverSearch && <MailOfflineListFooter accounts={scopedAccounts} folder={folder} labelId={labelId} refreshKey={`${page.total}:${page.items[0]?.id ?? ''}`} onExtended={() => void loadPage()} onToast={onToast} />}
    </div>
  )
}
