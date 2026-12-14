import {
  Archive, CalendarClock, Clock3, Copy, Download, Eye, FileText, Filter, FolderInput, Import as ImportIcon, Inbox, Mail, Paperclip, Pause, Play, Plus, RefreshCw, Send, Settings2,
  Star, Tag, Trash2, UserPlus, Users, WifiOff, Zap
} from 'lucide-react'
import { isLocalFoldersAccount } from '@shared/mail/local-folders'
import { unifiedViewAccountIds } from '@shared/mail/mail-unified-views'
import type { MailAccountSummary, MailAccountUnreadCounts, MailFolderUnreadCounts, MailLabel, MailSavedSearch, MailSavedSearchInput, SyncProgress } from '@shared/types/mail-types'
import { copyText, useContextMenu, type ContextMenuItem } from '@/ui/ContextMenu'
import { folderNames, type MailFolderId } from '../lib/mail-view-model'
import type { useMailUnifiedViews } from '../lib/use-mail-unified-views'
import { LocalFoldersSidebar } from './MailLocalFolders'
import { mailboxOfflineTarget, offlineFolderMenuItems, type OfflineFolderTarget } from './MailOfflineSync'
import { MailSavedSearchList, type MailSearchView, type useMailSavedSearches } from './MailSavedSearches'
import { MailFavoritesSidebar, MailFolderTreeSidebar, favoriteMenuItems, folderPreferenceMenuItems, type useMailFolderPreferences } from './MailSidebarFolders'

type UnifiedViews = ReturnType<typeof useMailUnifiedViews>

export type MailSidebarPanel = 'attachments' | 'rules' | 'replyWatches' | 'mailMerges' | 'quickActions'

interface MailSidebarProps {
  accounts: MailAccountSummary[]
  /** The accounts in the current scope (one account, a unified view, or all of them). */
  scopedAccounts: MailAccountSummary[]
  /** Accounts that can send; Local Folders and archives cannot. */
  sendableAccounts: MailAccountSummary[]
  localAccount: MailAccountSummary | undefined
  labels: MailLabel[]
  sync: SyncProgress[]
  accountId: string
  folder: MailFolderId
  labelId: string | undefined
  unifiedViews: UnifiedViews
  activeUnifiedView: UnifiedViews['views'][number] | undefined
  availableAccountIds: string[]
  includesAccount(id: string): boolean
  folderPrefs: ReturnType<typeof useMailFolderPreferences>
  folderUnreadCounts: MailFolderUnreadCounts
  accountUnreadCounts: MailAccountUnreadCounts
  savedSearches: ReturnType<typeof useMailSavedSearches>
  searchView: MailSearchView
  /** True when no account in scope can be checked for mail. */
  syncUnavailable: boolean
  onCompose(): void
  onOpenFolder(folder: MailFolderId): void
  onSelectAccount(accountId: string): void
  onSelectUnifiedView(viewId: string): void
  onManageUnifiedViews(): void
  onAddAccount(): void
  onToggleLabel(label: MailLabel): void
  onFolderDisplay(target: { label: MailLabel; focusAlias?: boolean }): void
  onOfflineFolder(target: OfflineFolderTarget): void
  /** Opens the folder manager for one account, or for the first account when `true`. */
  onManageFolders(target: string | true): void
  onImport(): void
  onStartSync(accountId?: string): void | Promise<void>
  onRefreshMail(): void
  onToggleSync(account: MailAccountSummary, paused: boolean): void | Promise<void>
  onShowStorage(): void | Promise<void>
  onAccountSettings(account: MailAccountSummary): void
  onDisconnect(account: MailAccountSummary): void | Promise<void>
  onRemoveLocalFolders(account: MailAccountSummary): void | Promise<void>
  onOpenSavedSearch(search: MailSavedSearch): void
  onEditSavedSearch(search: MailSavedSearchInput): void
  onReplaceSavedSearch(search: MailSavedSearch): void | Promise<void>
  onOpenPanel(panel: MailSidebarPanel): void
}

/** The mail view's left column: compose, favorites, mailboxes, accounts and unified views, folder trees, saved searches and tools. */
export default function MailSidebar({
  accounts, scopedAccounts, sendableAccounts, localAccount, labels, sync, accountId, folder, labelId, unifiedViews, activeUnifiedView, availableAccountIds, includesAccount,
  folderPrefs, folderUnreadCounts, accountUnreadCounts, savedSearches, searchView, syncUnavailable,
  onCompose, onOpenFolder, onSelectAccount: selectAccount, onSelectUnifiedView, onManageUnifiedViews, onAddAccount: addAccount, onToggleLabel: toggleLabel, onFolderDisplay: setFolderDisplay, onOfflineFolder: setOfflineFolder,
  onManageFolders: setFoldersOpen, onImport, onStartSync: startSync, onRefreshMail: refreshMail, onToggleSync: toggleSync, onShowStorage: showStorage, onAccountSettings: setSettingsAccount, onDisconnect: disconnect,
  onRemoveLocalFolders: removeLocalFolders, onOpenSavedSearch: openSavedSearch, onEditSavedSearch: setSavingSearch, onReplaceSavedSearch: replaceSavedSearch, onOpenPanel
}: MailSidebarProps) {
  const { showContextMenu } = useContextMenu()

  const showAccountMenu = (event: React.MouseEvent, account?: MailAccountSummary) => {
    const progress = account ? sync.find((item) => item.accountId === account.id) : undefined
    showContextMenu(event, [
      { label: account ? `Open ${account.email}` : 'Open all accounts', icon: Mail, action: () => selectAccount(account?.id ?? 'all') },
      { label: 'New message', icon: Plus, disabled: account ? account.archived || isLocalFoldersAccount(account) : !sendableAccounts.length, action: () => onCompose() },
      { label: 'Check for mail', icon: RefreshCw, separatorBefore: true, disabled: account?.archived || isLocalFoldersAccount(account), action: () => startSync(account?.id) },
      ...(account && progress ? [{ label: progress.phase === 'paused' ? 'Resume sync' : 'Pause sync', icon: progress.phase === 'paused' ? Play : Pause, action: () => toggleSync(account, progress.phase === 'paused') }] satisfies ContextMenuItem[] : []),
      { label: 'Offline storage', icon: Download, action: showStorage },
      ...(account ? [{ label: 'Account settings…', icon: Settings2, separatorBefore: true, action: () => setSettingsAccount(account) }] satisfies ContextMenuItem[] : []),
      ...(account ? [{ label: 'Copy email address', icon: Copy, separatorBefore: true, action: () => copyText(account.email) }] satisfies ContextMenuItem[] : []),
      ...(account && !account.archived && !isLocalFoldersAccount(account) ? [{ label: 'Disconnect account…', icon: Settings2, separatorBefore: true, danger: true, action: () => disconnect(account) }] satisfies ContextMenuItem[] : []),
      ...(account && isLocalFoldersAccount(account) ? [
        { label: 'Import mail…', icon: ImportIcon, separatorBefore: true, action: () => onImport() },
        { label: 'Remove Local Folders…', icon: Trash2, danger: true, action: () => void removeLocalFolders(account) }
      ] satisfies ContextMenuItem[] : [])
    ], account?.email ?? 'All accounts')
  }

  const showFolderMenu = (event: React.MouseEvent, value: MailFolderId) => showContextMenu(event, [
    { label: `Open ${folderNames[value]}`, icon: Mail, action: () => onOpenFolder(value) },
    { label: 'New message', icon: Plus, separatorBefore: true, disabled: !sendableAccounts.length, action: () => onCompose() },
    { label: 'Check for mail', icon: RefreshCw, disabled: syncUnavailable, action: refreshMail },
    ...offlineFolderMenuItems(accounts.find((account) => account.id === accountId), mailboxOfflineTarget(value, folderNames[value]), setOfflineFolder)
  ], folderNames[value])
  const folderButton = (value: MailFolderId, icon: React.ReactNode) => {
    const unread = folderUnreadCounts[value]
    return (
      <button aria-label={`${folderNames[value]}${unread > 0 ? ` ${unread.toLocaleString()} unread conversation${unread === 1 ? '' : 's'}` : ''}`} className={`sidebar-item ${folder === value && !labelId ? 'active' : ''}`} onClick={() => onOpenFolder(value)} onContextMenu={(event) => showFolderMenu(event, value)}>
        {icon}<span>{folderNames[value]}</span>
        {unread > 0 && <em className="mail-unread-count" aria-hidden="true">{unread.toLocaleString()}</em>}
      </button>
    )
  }
  const allAccountsUnread = Object.values(accountUnreadCounts).reduce((total, count) => total + count, 0)
  const accountLabel = (label: string, unread: number) => `${label}${unread > 0 ? ` ${unread.toLocaleString()} unread conversation${unread === 1 ? '' : 's'}` : ''}`
  const accountBadge = (unread: number) => unread > 0 ? <em className="mail-unread-count" aria-hidden="true">{unread.toLocaleString()}</em> : null

  return (
    <aside className="context-sidebar">
      <button className="compose-button" disabled={!sendableAccounts.length} onClick={() => onCompose()}><Plus size={18} /> New message</button>
      <MailFavoritesSidebar favorites={activeUnifiedView ? folderPrefs.preferences.favorites.filter((favorite) => includesAccount(favorite.accountId)) : folderPrefs.preferences.favorites} accounts={activeUnifiedView ? scopedAccounts : accounts} labels={labels} appearance={folderPrefs.appearance} selectedAccountId={accountId} selectedLabelId={labelId} onOpen={toggleLabel} onReorder={(order) => void folderPrefs.reorder(order)} onRemove={(favorite) => void folderPrefs.removeFavorite(favorite.accountId, favorite.labelId)} onContextMenu={(event, row, index, rows) => showContextMenu(event, favoriteMenuItems(row, index, rows, {
        open: toggleLabel, reorder: (order) => void folderPrefs.reorder(order), rename: () => row.label && setFolderDisplay({ label: row.label, focusAlias: true }), remove: () => void folderPrefs.removeFavorite(row.favorite.accountId, row.favorite.labelId)
      }), row.name)} />
      <div className="sidebar-group">
        <span className="sidebar-label">Mailboxes</span>
        {folderButton('inbox', <Inbox size={17} />)}
        {folderButton('starred', <Star size={17} />)}
        {folderButton('important', <Tag size={17} />)}
        {folderButton('snoozed', <Clock3 size={17} />)}
        {folderButton('drafts', <FileText size={17} />)}
        {folderButton('scheduled', <CalendarClock size={17} />)}
        {folderButton('sent', <Send size={17} />)}
        {folderButton('archive', <Archive size={17} />)}
        {folderButton('spam', <WifiOff size={17} />)}
        {folderButton('trash', <Trash2 size={17} />)}
        {folderButton('all', <Mail size={17} />)}
      </div>
      <div className="sidebar-group">
        <span className="sidebar-label">Accounts</span>
        <button aria-label={accountLabel('All accounts', allAccountsUnread)} className={`sidebar-item ${accountId === 'all' && !activeUnifiedView ? 'active' : ''}`}
          disabled={!unifiedViews.loaded} onClick={() => selectAccount('all')} onContextMenu={(event) => showAccountMenu(event)}><span className="account-dot multi" /><span>All accounts</span>{accountBadge(allAccountsUnread)}</button>
        {unifiedViews.views.map((view) => {
          const members = unifiedViewAccountIds(view, folder, availableAccountIds) ?? []
          const unread = members.reduce((sum, id) => sum + (accountUnreadCounts[id] ?? 0), 0)
          return <button className={`sidebar-item ${activeUnifiedView?.id === view.id ? 'active' : ''}`} key={view.id} onClick={() => onSelectUnifiedView(view.id)} title={`${members.length} accounts in this folder`}><span className="account-dot multi" /><span>{view.name}</span>{accountBadge(unread)}</button>
        })}
        {unifiedViews.available && <button className="sidebar-item" onClick={onManageUnifiedViews}><Settings2 size={16} /><span>{unifiedViews.loaded ? 'Manage unified views' : 'Retry loading unified views'}</span></button>}
        {accounts.map((account) => { const unread = accountUnreadCounts[account.id] ?? 0; return <button aria-label={accountLabel(account.email, unread)} className={`sidebar-item mail-account-row ${accountId === account.id ? 'active' : ''}`} key={account.id} onClick={() => selectAccount(account.id)} onContextMenu={(event) => showAccountMenu(event, account)} title={`${account.email} · ${account.provider}${account.archived ? ' · offline archive' : ''}`}><span className="account-dot" style={{ background: account.color }} /><span>{account.email}{account.archived ? ' · archive' : ''}<small className="provider-name">{account.provider}</small></span>{accountBadge(unread)}<i className={`account-state ${account.status}`} /></button> })}
        <button className="sidebar-item" onClick={addAccount}><UserPlus size={16} /><span>Add mail account</span></button>
      </div>
        <MailFolderTreeSidebar accounts={scopedAccounts.filter((account) => account.id !== localAccount?.id)} labels={labels} accountFilter={accountId} appearance={folderPrefs.appearance} favorites={folderPrefs.favorites} selectedAccountId={accountId} selectedLabelId={labelId} showHidden={folderPrefs.showHidden} onToggleHidden={folderPrefs.toggleShowHidden} onOpen={toggleLabel} onContextMenu={(event, label) => { const selected = labelId === label.id && accountId === label.accountId; showContextMenu(event, [
          { label: selected ? `Clear ${label.name} filter` : `Open ${label.name}`, icon: Tag, action: () => toggleLabel(label) },
          { label: 'New message', icon: Plus, separatorBefore: true, disabled: !sendableAccounts.some((account) => account.id === label.accountId), action: () => onCompose() },
          { label: 'Check account for mail', icon: RefreshCw, disabled: Boolean(accounts.find((account) => account.id === label.accountId)?.archived), action: () => startSync(label.accountId) },
          ...folderPreferenceMenuItems(folderPrefs, label, () => setFolderDisplay({ label })),
          ...offlineFolderMenuItems(accounts.find((account) => account.id === label.accountId), { labelId: label.id, name: label.name }, setOfflineFolder),
          { label: 'Manage folders and labels…', icon: FolderInput, separatorBefore: true, disabled: Boolean(accounts.find((account) => account.id === label.accountId)?.archived), action: () => setFoldersOpen(label.accountId) }
        ], label.name) }} />
      {localAccount && includesAccount(localAccount.id) && <LocalFoldersSidebar account={localAccount} labels={labels} selectedAccountId={accountId} selectedLabelId={labelId} onOpen={toggleLabel} onManage={() => setFoldersOpen(localAccount.id)} onImport={() => onImport()} appearance={folderPrefs.appearance} showHidden={folderPrefs.showHidden} onToggleHidden={folderPrefs.toggleShowHidden} onContextMenu={(event, label) => showContextMenu(event, [
        { label: `Open ${label.name}`, icon: FolderInput, action: () => toggleLabel(label) },
        ...folderPreferenceMenuItems(folderPrefs, label, () => setFolderDisplay({ label })),
        { label: 'Manage Local Folders…', icon: Settings2, separatorBefore: true, action: () => setFoldersOpen(localAccount.id) },
        { label: 'Import mail…', icon: ImportIcon, action: () => onImport() }
      ], label.name)} />}
      <MailSavedSearchList searches={savedSearches.searches} view={searchView} onOpen={openSavedSearch} onEdit={setSavingSearch} onReplace={(item) => void replaceSavedSearch(item)} onDelete={(item) => { if (window.confirm(`Delete the saved search “${item.name}”? Mail is not affected.`)) void savedSearches.remove(item) }} />
      <div className="mail-sidebar-footer">
        <button onClick={() => onOpenPanel('attachments')}><Paperclip size={14} /> All attachments</button>
        <button onClick={() => onOpenPanel('rules')}><Filter size={14} /> Mail rules</button>
        <button onClick={() => onOpenPanel('replyWatches')}><Eye size={14} /> Reply watches</button>
        {window.aerio.mail.merge && <button onClick={() => onOpenPanel('mailMerges')}><Users size={14} /> Mail merges</button>}
        <button disabled={!accounts.some((account) => !account.archived)} onClick={() => setFoldersOpen(accountId === 'all' ? true : accountId)}><FolderInput size={14} /> Folders &amp; labels</button>
        <button onClick={() => onOpenPanel('quickActions')}><Zap size={14} /> Quick actions</button>
        <button onClick={() => onImport()}><ImportIcon size={14} /> Import mail</button>
        <button onClick={() => void showStorage()}><Download size={14} /> Offline storage</button>
        {sendableAccounts.map((account) => <button key={account.id} title={`Settings for ${account.email}`} onClick={() => setSettingsAccount(account)} onContextMenu={(event) => showAccountMenu(event, account)}><Settings2 size={14} /> {account.email.split('@')[0]}</button>)}
      </div>
    </aside>
  )
}
