import { ChevronRight, LoaderCircle, Paperclip, Pin, Star } from 'lucide-react'
import { memo, useCallback } from 'react'
import SenderAvatar from '@/ui/SenderAvatar'
import type { MailThreadDetail, MailThreadSummary } from '@shared/types/mail-types'
import { formatMailArrivalTooltip, formatMailListTime } from '../lib/mail-date'
import type { VisibleMailLabel } from '../lib/mail-labels'
import { shortDate } from '../lib/mail-view-model'
import ThreadListPreview from './ThreadListPreview'

export interface MailListRowProps {
  item: MailThreadSummary
  /** `accountId:threadId`, the row's key in the list. */
  threadKey: string
  /** Position among the loaded conversations; also what range selection counts from. */
  index: number
  /** Conversations in the whole list, including ones not loaded or not mounted. */
  total: number
  selected: boolean
  checked: boolean
  /** The conversation's replies are listed under the row. */
  expanded: boolean
  detail?: MailThreadDetail
  detailLoading: boolean
  /** The message open in the reader, when this row is the open conversation. */
  selectedMessageId?: string
  accountColor?: string
  /** The label badges to show (already limited to the first few). */
  labels: VisibleMailLabel[]
  /** The snippet with HTML entities decoded. */
  preview: string
  /** Receives the row's element so the list can measure it. */
  measure?(key: string, element: HTMLElement | null): void
  onToggleChecked(item: MailThreadSummary, index: number, range: boolean): void
  onOpen(item: MailThreadSummary, messageId?: string): void
  onOpenWindow(item: MailThreadSummary, messageId?: string): void
  onToggleThread(item: MailThreadSummary): void
  onContextMenu(event: React.MouseEvent, item: MailThreadSummary): void
}

/**
 * One conversation in the list. Memoized: every prop is a primitive, a stable handler, or a value precomputed by
 * MailListPane, so typing in the search box or a toast elsewhere does not re-render the rows.
 */
function MailListRow({ item, threadKey, index, total, selected, checked, expanded: listExpanded, detail: listDetail, detailLoading, selectedMessageId, accountColor, labels: itemLabels, preview, measure, onToggleChecked, onOpen, onOpenWindow, onToggleThread, onContextMenu }: MailListRowProps) {
  const stackRef = useCallback((element: HTMLDivElement | null) => measure?.(threadKey, element), [measure, threadKey])
  return (
    <div ref={stackRef} role="listitem" aria-setsize={total} aria-posinset={index + 1} data-thread-key={threadKey} className={`message-thread-stack ${listExpanded ? 'expanded' : ''}`}>
    <div role="button" tabIndex={0} aria-current={selected ? 'true' : undefined} aria-pressed={checked} className={`message-row ${selected ? 'selected' : ''} ${checked ? 'checked' : ''} ${item.unread ? 'unread' : ''} ${item.pinned ? 'pinned' : ''}`} onClick={(event) => { if (event.ctrlKey || event.metaKey || event.shiftKey) onToggleChecked(item, index, event.shiftKey); else onOpen(item) }} onDoubleClick={(event) => { if (!event.ctrlKey && !event.metaKey && !event.shiftKey) onOpenWindow(item) }} onKeyDown={(event) => { if ((event.key === 'Enter' || event.key === ' ') && (event.ctrlKey || event.metaKey)) { event.preventDefault(); onToggleChecked(item, index, event.shiftKey) } else if (event.key === 'Enter' && event.shiftKey) { event.preventDefault(); onOpenWindow(item) } else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen(item) } }} onContextMenu={(event) => onContextMenu(event, item)}>
      <span className="message-unread-dot" aria-hidden="true" />
      <SenderAvatar email={item.senderEmail} name={item.participants[0]} fallbackColor={accountColor} />
      <span className="message-copy">
        <span className="message-meta"><strong>{item.participants.join(', ') || 'Unknown sender'}</strong><time dateTime={item.lastDate} title={formatMailArrivalTooltip(item.lastDate)}>{formatMailListTime(item.lastDate)}</time></span>
        <span className="message-subject">{item.subject}</span>
        <span className="message-preview-line">
          <span className="message-preview">{preview}</span>
          {item.messageCount > 1 && <button type="button" className={`thread-list-toggle ${listExpanded ? 'expanded' : ''}`} aria-label={`${listExpanded ? 'Collapse' : 'Expand'} ${item.messageCount} messages in ${item.subject}`} aria-expanded={listExpanded} onClick={(event) => { event.stopPropagation(); void onToggleThread(item) }} onDoubleClick={(event) => event.stopPropagation()}><span>{item.messageCount}</span><ChevronRight size={13} /></button>}
        </span>
        {(itemLabels.length > 0 || item.snoozedUntil || item.hasAttachments) && <span className="message-tags">
          {itemLabels.map((label) => <em className="mail-label-badge" key={label.id} title={label.name}>{label.name}</em>)}
          {item.snoozedUntil && <em>Snoozed until {new Date(item.snoozedUntil).toLocaleString()}</em>}
          {item.hasAttachments && <Paperclip size={13} />}
        </span>}
      </span>
      <span className="row-flags">{item.pinned && <Pin size={13} aria-label="Pinned" />}{item.starred && <Star size={13} fill="currentColor" />}</span>
    </div>
    {listExpanded && <div className="thread-list-region">
      {detailLoading && !listDetail && <div className="thread-list-loading"><LoaderCircle className="spin" size={14} /> Loading thread…</div>}
      {listDetail && <ThreadListPreview thread={listDetail} selectedMessageId={selectedMessageId} dateLabel={shortDate} onSelect={(message) => onOpen(item, message.id)} onOpenWindow={(message) => onOpenWindow(item, message.id)} onContextMenu={(event) => onContextMenu(event, item)} />}
    </div>}
    </div>
  )
}

export default memo(MailListRow)
