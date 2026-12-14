import { Archive, AtSign, Clock3, Copy, Download, ExternalLink, FileText, FolderInput, Forward, Inbox, LoaderCircle, Mail, MailOpen, MoreVertical, Pin, PinOff, Reply, ReplyAll, Star, Tag, Tags, Trash2, Undo2 } from 'lucide-react'
import { isLocalFoldersAccount } from '@shared/mail/local-folders'
import type { MailAccountSummary, MailAttachment, MailMessageDetail, MailQuickAction, MailThreadSummary } from '@shared/types/mail-types'
import { formatFileSize } from '@shared/util/domain'
import { useKeymap } from '@/lib/use-keymap'
import { copyText, useContextMenu, type ContextMenuItem } from '@/ui/ContextMenu'
import { attachmentSearchStatus } from '../lib/mail-attachment-text'
import type { VisibleMailLabel } from '../lib/mail-labels'
import type { MailComposeState } from '../lib/mail-view-model'
import type { MailActionsState } from '../lib/use-mail-actions'
import type { MailThreadState } from '../lib/use-mail-thread'
import { MailOfflineContentNotice } from './MailOfflineSync'
import { MailQuickActionButtons } from './MailQuickActions'
import MessageToolbar from './MessageToolbar'
import ThreadMessageAccordion from './ThreadMessageAccordion'

interface MailReadingPaneProps {
  /** The open conversation's list row, its account, and what is known about its mailbox. */
  selected: MailThreadSummary | undefined
  selectedAccount: MailAccountSummary | undefined
  /** Why the conversation cannot be changed (read-only shared folder, removed mailbox), if it cannot. */
  selectedRestriction: string | undefined
  selectedLabels: VisibleMailLabel[]
  thread: Pick<MailThreadState, 'thread' | 'expandedMessageId' | 'expansion' | 'threadLoading' | 'remoteImages' | 'loadRemoteImages' | 'replyThreadFor'>
  actions: Pick<MailActionsState, 'applyAction' | 'togglePin' | 'runQuickAction' | 'unsnooze'>
  quickActions: MailQuickAction[]
  /** True while any account is still downloading its mailbox, for the empty state. */
  mailboxSyncing: boolean
  /** The conversation-level entries repeated in a single message's menu. */
  conversationMenu(item: MailThreadSummary): ContextMenuItem[]
  /** Per-message tools (translate, summarize, notes…) contributed by useMailMessageTools. */
  messageToolItems(message: MailMessageDetail): ContextMenuItem[]
  onCompose(compose: MailComposeState): void
  onOpenWindow(item: MailThreadSummary, messageId?: string): void
  onOrganize(item: MailThreadSummary, mode: 'move' | 'label'): void
  onSnooze(items: MailThreadSummary[]): void
  onSummaryMenu(event: React.MouseEvent, item: MailThreadSummary): void
  onViewMessageData(message: MailMessageDetail, mode: 'headers' | 'source'): void | Promise<void>
  onToast(message: string): void
}

/** The reader: the open conversation's toolbar, its messages and attachments, and their menus. */
export default function MailReadingPane({ selected, selectedAccount, selectedRestriction, selectedLabels, thread: threadState, actions, quickActions, mailboxSyncing, conversationMenu, messageToolItems, onCompose: setCompose, onOpenWindow: openMessageWindow, onOrganize, onSnooze, onSummaryMenu: showSummaryMenu, onViewMessageData: viewMessageData, onToast }: MailReadingPaneProps) {
  const { showContextMenu } = useContextMenu()
  const { label: keyLabel } = useKeymap()
  const { thread, expandedMessageId, expansion, threadLoading, remoteImages, loadRemoteImages, replyThreadFor } = threadState
  const { applyAction, togglePin, runQuickAction, unsnooze } = actions

  const showReaderMoreMenu = (event: React.MouseEvent) => {
    if (!selected || !thread) return
    const message = thread.messages.find((item) => item.id === expandedMessageId) ?? thread.messages.at(-1)
    if (!message) return
    const readOnly = Boolean(selectedAccount?.archived)
    const changeLocked = readOnly || Boolean(selectedRestriction)
    const canManageLabels = selectedAccount?.provider === 'gmail' && !readOnly
    const selectForOrganizing = (mode: 'move' | 'label') => onOrganize(selected, mode)
    showContextMenu(event, [
      { label: 'Open in new window', icon: ExternalLink, action: () => openMessageWindow(selected, message.id) },
      { label: 'Reply all', icon: ReplyAll, shortcut: keyLabel('mail.replyAll'), disabled: readOnly, action: () => setCompose({ reply: thread, replyAll: true }) },
      { label: 'Forward', icon: Forward, shortcut: keyLabel('mail.forward'), disabled: readOnly, action: () => setCompose({ reply: thread, forward: true }) },
      { label: selected.important ? 'Mark as not important' : 'Mark as important', icon: Tag, checked: selected.important, separatorBefore: true, disabled: changeLocked, action: () => applyAction(selected.important ? 'unimportant' : 'important', selected.accountId, [selected.id]) },
      { label: 'Move to…', icon: FolderInput, disabled: changeLocked, action: () => selectForOrganizing('move') },
      { label: 'Manage tags / labels…', icon: Tags, disabled: !canManageLabels, action: () => selectForOrganizing('label') },
      { label: selected.snoozedUntil ? 'Return to Inbox now' : 'Snooze…', icon: Clock3, disabled: changeLocked, action: () => selected.snoozedUntil ? unsnooze(selected) : onSnooze([selected]) },
      { label: 'View message headers', icon: AtSign, separatorBefore: true, action: () => viewMessageData(message, 'headers') },
      { label: 'View message source', icon: FileText, action: () => viewMessageData(message, 'source') },
      { label: 'Copy subject', icon: Copy, separatorBefore: true, action: () => copyText(selected.subject) },
      ...messageToolItems(message),
      ...(message.messageIdHeader ? [{ label: 'Copy message ID', icon: Copy, action: () => copyText(message.messageIdHeader!) }] satisfies ContextMenuItem[] : [])
    ], 'More message actions')
  }

  const openAttachment = async (message: MailMessageDetail, attachment: MailAttachment) => {
    try {
      const result = await window.aerio.mail.attachments.open(message.accountId, message.id, attachment.id, attachment.filename)
      if (result.error) onToast(result.error)
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'Attachment could not be opened')
    }
  }

  const saveAttachment = async (message: MailMessageDetail, attachment: MailAttachment) => {
    try {
      const result = await window.aerio.mail.attachments.save(message.accountId, message.id, attachment.id, attachment.filename)
      if (result.error) onToast(result.error)
      else if (result.savedPath) onToast(`Saved ${attachment.filename}`)
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'Attachment could not be saved')
    }
  }

  const showAttachmentMenu = (event: React.MouseEvent, message: MailMessageDetail, attachment: MailAttachment) => showContextMenu(event, [
    { label: 'Open attachment', icon: Download, action: () => openAttachment(message, attachment) },
    { label: 'Save as…', icon: Download, action: () => saveAttachment(message, attachment) },
    { label: 'Copy filename', icon: Copy, separatorBefore: true, action: () => copyText(attachment.filename) }
  ], attachment.filename)

  const showProviderMessageMenu = (event: React.MouseEvent, message: MailMessageDetail) => {
    if (event.type === 'contextmenu' && (window.getSelection()?.toString() || (event.target instanceof Element && event.target.closest('a[href], img[src]')))) return
    const replyThread = replyThreadFor(message)
    showContextMenu(event, [
      { label: 'Reply', icon: Reply, disabled: selectedAccount?.archived || isLocalFoldersAccount(selectedAccount) || !replyThread, action: () => setCompose({ reply: replyThread }) },
      { label: 'Reply all', icon: ReplyAll, disabled: selectedAccount?.archived || isLocalFoldersAccount(selectedAccount) || !replyThread, action: () => setCompose({ reply: replyThread, replyAll: true }) },
      { label: 'Forward', icon: Forward, disabled: selectedAccount?.archived || isLocalFoldersAccount(selectedAccount) || !replyThread, action: () => setCompose({ reply: replyThread, forward: true }) },
      ...(selected ? conversationMenu(selected) : []),
      ...messageToolItems(message),
      { label: 'View message headers', icon: AtSign, separatorBefore: true, action: () => viewMessageData(message, 'headers') },
      { label: 'View message source', icon: FileText, action: () => viewMessageData(message, 'source') },
      ...message.attachments.map((attachment) => ({ label: `Save attachment: ${attachment.filename}`, icon: Download, action: () => saveAttachment(message, attachment) })),
      { label: 'Copy sender name', icon: Copy, separatorBefore: true, action: () => copyText(message.fromName || message.fromEmail) },
      { label: 'Copy sender address', icon: AtSign, action: () => copyText(message.fromEmail) },
      { label: 'Copy message text', icon: Copy, action: () => copyText(message.text) }
    ], message.subject)
  }

  return (
    <section className="reader-panel">
      {selected && thread ? <>
        {selectedRestriction && <p className="mailbox-readonly-banner" role="status">{selectedRestriction}</p>}
        <div className="reader-toolbar">
          <div className="reader-toolbar-primary">
            <MessageToolbar onToast={onToast} commands={{
              reply: <button className="reader-toolbar-action" disabled={selectedAccount?.archived || isLocalFoldersAccount(selectedAccount)} title="Reply" onClick={() => setCompose({ reply: thread })}><Reply size={17} /><span>Reply</span></button>,
              replyAll: <button className="reader-toolbar-action" disabled={selectedAccount?.archived || isLocalFoldersAccount(selectedAccount)} title="Reply all" onClick={() => setCompose({ reply: thread, replyAll: true })}><ReplyAll size={17} /><span>Reply all</span></button>,
              read: <button className="reader-toolbar-action" disabled={selectedAccount?.archived || Boolean(selectedRestriction)} title={selected.unread ? 'Mark read' : 'Mark unread'} onClick={() => void applyAction(selected.unread ? 'read' : 'unread')}>{selected.unread ? <MailOpen size={17} /> : <Mail size={17} />}<span>{selected.unread ? 'Read' : 'Unread'}</span></button>,
              archive: <button className="reader-toolbar-action" disabled={selectedAccount?.archived || selected.trashed || Boolean(selectedRestriction)} title={selected.labelIds.includes('INBOX') ? 'Archive' : 'Move to inbox'} onClick={() => void applyAction(selected.labelIds.includes('INBOX') ? 'archive' : selected.labelIds.includes('SPAM') ? 'move' : 'unarchive', undefined, undefined, true, selected.labelIds.includes('SPAM') ? 'INBOX' : undefined)}>{selected.labelIds.includes('INBOX') ? <Archive size={17} /> : <Inbox size={17} />}<span>{selected.labelIds.includes('INBOX') ? 'Archive' : 'Inbox'}</span></button>,
              trash: <button className="reader-toolbar-action" disabled={selectedAccount?.archived || Boolean(selectedRestriction)} title={selected.trashed ? 'Restore from Trash' : 'Move to Trash'} onClick={() => void applyAction(selected.trashed ? 'untrash' : 'trash')}>{selected.trashed ? <Undo2 size={17} /> : <Trash2 size={17} />}<span>{selected.trashed ? 'Restore' : 'Trash'}</span></button>,
              star: <button className={`reader-toolbar-action ${selected.starred ? 'active' : ''}`} disabled={selectedAccount?.archived || Boolean(selectedRestriction)} title={selected.starred ? 'Unstar' : 'Star'} onClick={() => void applyAction(selected.starred ? 'unstar' : 'star')}><Star size={17} fill={selected.starred ? 'currentColor' : 'none'} /><span>{selected.starred ? 'Unstar' : 'Star'}</span></button>,
              pin: <button className={`reader-toolbar-action ${selected.pinned ? 'active' : ''}`} title={selected.pinned ? 'Unpin conversation' : 'Pin to top'} onClick={() => void togglePin([selected], selected.pinned ? 'unpin' : 'pin')}>{selected.pinned ? <PinOff size={17} /> : <Pin size={17} />}<span>{selected.pinned ? 'Unpin' : 'Pin'}</span></button>,
              forward: <button className="reader-toolbar-action" disabled={selectedAccount?.archived || isLocalFoldersAccount(selectedAccount)} title="Forward" onClick={() => setCompose({ reply: thread, forward: true })}><Forward size={17} /><span>Forward</span></button>
            }} />
            <MailQuickActionButtons quickActions={quickActions} disabled={selectedAccount?.archived || Boolean(selectedRestriction)} className="reader-toolbar-action" onRun={(quickAction) => void runQuickAction(quickAction, [selected])} />
          </div>
          <div className="reader-toolbar-secondary">
            <button className="icon-button" aria-label="More message actions" title="More" onClick={showReaderMoreMenu}><MoreVertical size={18} /></button>
          </div>
        </div>
        <article className="message-reader mail-thread" onContextMenu={(event) => showSummaryMenu(event, selected)}>
          <header><div className="reader-labels">{selectedLabels.slice(0, 5).map((label) => <span key={label.id}>{label.name}</span>)}</div><h2>{thread.subject}</h2></header>
          {(selected.pinned || selected.pinSync?.mode === 'imap-keyword') && <p className="provider-source-note" role="status">{selected.pinSync?.reason ?? 'Pins stay on this computer; this provider has no verified dedicated pin mapping in Aerio.'}</p>}
          {thread.messages.map((message) => <ThreadMessageAccordion
            key={message.id}
            message={message}
            expanded={expansion.isExpanded(message.id)}
            onLoadRemoteImages={remoteImages ? undefined : () => void loadRemoteImages()}
            onToggle={() => expansion.toggle(message.id)}
            onReply={selectedAccount?.archived || isLocalFoldersAccount(selectedAccount) ? undefined : () => setCompose({ reply: replyThreadFor(message) })}
            onToast={onToast}
            onReplyWithText={selectedAccount?.archived || isLocalFoldersAccount(selectedAccount) ? undefined : (text) => setCompose({ reply: replyThreadFor(message), initialBody: text })}
            onMoreActions={(event) => showProviderMessageMenu(event, message)}
            onContextMenu={(event) => showProviderMessageMenu(event, message)}
          >
            <MailOfflineContentNotice message={message} />
            {message.attachments.length > 0 && <div className="reader-attachments"><h3>{message.attachments.length} attachment{message.attachments.length === 1 ? '' : 's'}</h3>{message.attachments.map((attachment) => <div className="attachment-card" key={attachment.id} title={attachmentSearchStatus(attachment.textIndex)?.label} onContextMenu={(event) => showAttachmentMenu(event, message, attachment)}><span className="file-icon">{attachment.filename.split('.').pop()?.slice(0, 4).toUpperCase()}</span><span><strong>{attachment.filename}</strong><small>{[formatFileSize(attachment.size), attachmentSearchStatus(attachment.textIndex)?.notice].filter(Boolean).join(' · ')}</small></span><button className="icon-button" title="Open" onClick={() => void openAttachment(message, attachment)}><Download size={16} /></button><button className="button ghost small" onClick={() => void saveAttachment(message, attachment)}>Save as</button></div>)}</div>}
          </ThreadMessageAccordion>)}
          {!selectedAccount?.archived && !isLocalFoldersAccount(selectedAccount) && <div className="quick-actions"><button className="button ghost" onClick={() => setCompose({ reply: thread })}><Reply size={16} /> Reply</button><button className="button ghost" onClick={() => setCompose({ reply: thread, replyAll: true })}><ReplyAll size={16} /> Reply all</button></div>}
        </article>
      </> : <div className="empty-state grow">{threadLoading ? <><LoaderCircle className="spin" size={34} /><h3>Opening conversation</h3><p>Loading the selected thread from local storage.</p></> : mailboxSyncing ? <><LoaderCircle className="spin" size={34} /><h3>Downloading your mailbox</h3><p>Conversations appear here as soon as they are available.</p></> : <><Inbox size={34} /><h3>Select a conversation</h3><p>Choose a conversation to read it here.</p></>}</div>}
    </section>
  )
}
