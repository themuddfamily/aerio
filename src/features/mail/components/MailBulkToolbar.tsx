import { Archive, Clock3, FolderInput, HardDrive, Inbox, Layers, MailOpen, Pin, PinOff, Star, Tags, Trash2, X } from 'lucide-react'
import { pinActionFor } from '@shared/mail/mail-pins'
import type { MailAccountSummary, MailQuickAction, MailThreadSummary } from '@shared/types/mail-types'
import type { MailFolderId } from '../lib/mail-view-model'
import type { MailActionsState } from '../lib/use-mail-actions'
import { MailQuickActionButtons } from './MailQuickActions'

interface MailBulkToolbarProps {
  checkedItems: MailThreadSummary[]
  folder: MailFolderId
  quickActions: MailQuickAction[]
  actions: Pick<MailActionsState, 'applyBulkAction' | 'togglePin' | 'unsnoozeMany' | 'runQuickAction'>
  /** True when inbox tabs are configured, which adds the Tab button. */
  inboxTabsConfigured: boolean
  localAccount: MailAccountSummary | undefined
  onClear(): void
  onSnooze(items: MailThreadSummary[]): void
  onOrganize(mode: 'move' | 'label'): void
  onAssignInboxTab(): void
  onLocalTransfer(): void
}

/** The toolbar shown above the list while conversations are checked. */
export default function MailBulkToolbar({ checkedItems, folder, quickActions, actions, inboxTabsConfigured, localAccount, onClear, onSnooze, onOrganize, onAssignInboxTab, onLocalTransfer }: MailBulkToolbarProps) {
  const { applyBulkAction, togglePin, unsnoozeMany, runQuickAction } = actions
  return (
    <div className="bulk-mail-toolbar">
      <button className="icon-button" title="Clear selection" onClick={onClear}><X size={16} /></button>
      <strong>{checkedItems.length.toLocaleString()} selected</strong>
      <span className="toolbar-divider" />
      <button className="button ghost small" onClick={() => void applyBulkAction('archive')}><Archive size={15} /> Archive</button>
      <button className="button ghost small" onClick={() => void applyBulkAction('read')}><MailOpen size={15} /> Read</button>
      <button className="button ghost small" onClick={() => void applyBulkAction('star')}><Star size={15} /> Star</button>
      {pinActionFor(checkedItems) === 'pin' ? <button className="button ghost small" onClick={() => void togglePin(checkedItems, 'pin')}><Pin size={15} /> Pin</button> : <button className="button ghost small" onClick={() => void togglePin(checkedItems, 'unpin')}><PinOff size={15} /> Unpin</button>}
      <button className="button ghost small" onClick={() => folder === 'snoozed' ? void unsnoozeMany(checkedItems) : onSnooze(checkedItems)}>{folder === 'snoozed' ? <Inbox size={15} /> : <Clock3 size={15} />} {folder === 'snoozed' ? 'Return now' : 'Snooze'}</button>
      <button className="button ghost small" onClick={() => onOrganize('move')}><FolderInput size={15} /> Move</button>
      <button className="button ghost small" onClick={() => onOrganize('label')}><Tags size={15} /> Labels</button>
      {inboxTabsConfigured && <button className="button ghost small" onClick={onAssignInboxTab}><Layers size={15} /> Tab</button>}
      {localAccount && checkedItems.some((item) => item.accountId !== localAccount.id) && <button className="button ghost small" onClick={onLocalTransfer}><HardDrive size={15} /> Local Folders</button>}
      <MailQuickActionButtons quickActions={quickActions} className="button ghost small" onRun={(quickAction) => void runQuickAction(quickAction, checkedItems)} />
      <span className="spacer" />
      <button className="button danger-subtle small" onClick={() => void applyBulkAction('trash')}><Trash2 size={15} /> Trash</button>
    </div>
  )
}
