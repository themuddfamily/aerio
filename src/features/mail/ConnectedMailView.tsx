import MailUnifiedViewsModal from './components/MailUnifiedViewsModal'
import { useMailUnifiedViews } from './lib/use-mail-unified-views'
import { unifiedViewAccountIds } from '@shared/mail/mail-unified-views'
import { Bookmark, Download, Filter, Mail, MailOpen, Pause, Play, Plus, RefreshCw, Search, Sparkles, Undo2, UserPlus, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { mailboxRestriction } from './lib/mailbox-owners'
import MailComposeModal from './components/MailComposeModal'
import MailAccountSetupModal from './components/MailAccountSetupModal'
import MailAccountSettingsModal from './components/MailAccountSettingsModal'
import MailAttachmentsModal from './components/MailAttachmentsModal'
import MailOrganizeModal from './components/MailOrganizeModal'
import MailMessageSourceModal from './components/MailMessageSourceModal'
import MailRulesModal from './components/MailRulesModal'
import MailFolderManagerModal from './components/MailFolderManagerModal'
import { MailFolderDisplayModal, useMailFolderPreferences } from './components/MailSidebarFolders'
import { folderKey } from './lib/mail-folder-preferences'
import { MailImportModal, MailLocalTransferModal, localFoldersAccountOf } from './components/MailLocalFolders'
import { isLocalFoldersAccount } from '@shared/mail/local-folders'
import MailSearchFiltersPanel from './components/MailSearchFiltersPanel'
import { MailSaveSearchModal, savedSearchFromView, useMailSavedSearches, type MailSearchView } from './components/MailSavedSearches'
import { savedSearchMatchesView } from '@shared/mail/mail-saved-search'
import InboxCategoryTabs, { useInboxCategories } from './components/InboxCategoryTabs'
import MailCategoryAssignModal from './components/MailCategoryAssignModal'
import type { MailCategoryId } from '@shared/types/mail-category-types'
import MailAiSearchDialog from '@/features/ai/components/MailAiSearchDialog'
import { aiFeatureAvailable, useAiAssistantStatus } from '@/features/ai/lib/use-ai-assistant'
import { MailQuickActionsModal, useMailQuickActions } from './components/MailQuickActions'
import { quickActionCommandId } from '@shared/settings/keymap'
import { useKeymap, useKeymapCommands } from '@/lib/use-keymap'
import type { MailSavedSearch, MailSavedSearchInput } from '@shared/types/mail-types'
import MailSnoozeModal from './components/MailSnoozeModal'
import { MailReplyWatchesModal } from './components/MailReplyWatches'
import { MailMergeJobsModal } from './components/MailMerge'
import { useMailMessageTools } from './components/MailMessageTools'
import { MailPaneSeparator, useResizableMailPanes } from './components/MailPaneResizer'
import type {
  MailAccountSummary,
  MailLabel,
  MailMessageDetail,
  MailActionKind,
  MailThreadSummary,
  SyncProgress
} from '@shared/types/mail-types'
import { formatFileSize } from '@shared/util/domain'
import { visibleMailLabels } from './lib/mail-labels'
import { isPinMailAction, pendingOperationsMessage } from '@shared/mail/mail-pins'
import { isMailboxRefreshing, shouldShowDetailedSync } from './lib/mail-sync'
import { useContextMenu, type ContextMenuItem } from '@/ui/ContextMenu'
import { MailFolderOfflineModal, MailSearchCoverageNotice, type OfflineFolderTarget } from './components/MailOfflineSync'
import { confirmServerNotesRemoval } from '@/features/notes/lib/server-notes-removal'
import { folderNames, threadKeyOf, type MailComposeState, type MailFolderId } from './lib/mail-view-model'
import { mailSummaryMenu, mailSummaryMenuSections, mailSummaryMessageMenu } from './lib/mail-summary-menu'
import { useMailList } from './lib/use-mail-list'
import { useMailUnreadCounts } from './lib/use-mail-unread-counts'
import { useMailDrafts } from './lib/use-mail-drafts'
import { useMailActions } from './lib/use-mail-actions'
import { useMailThread } from './lib/use-mail-thread'
import MailSidebar, { type MailSidebarPanel } from './components/MailSidebar'
import MailBulkToolbar from './components/MailBulkToolbar'
import MailListPane from './components/MailListPane'
import MailReadingPane from './components/MailReadingPane'

interface ConnectedMailViewProps {
  onToast(message: string): void
  composeRequest?: { id: number; initialTo?: string }
  searchRequest?: { id: number; query: string }
  quickActionRequest?: { id: number; quickActionId: string }
  /** Command-palette request to pin or unpin the checked conversations, or the open one. */
  pinRequest?: { id: number; action: 'pin' | 'unpin' }
  /** False while another module is shown and this view is only kept mounted (hidden) for its composer; mail shortcuts are off. */
  active?: boolean
  /** Where the composer is rendered. An element outside this view keeps the composer visible while the view is hidden. */
  composerHost?: HTMLElement | null
  /** Reports whether a composer is open or a send can still be undone, i.e. whether the host must keep this view mounted when the user leaves Mail. */
  onKeepMountedChange?(keep: boolean): void
}

/**
 * The main mail view. It owns which mailbox is shown and every dialog; the list, the open conversation, drafts,
 * actions and unread counts live in the hooks under ./lib, and the columns in ./components (MailSidebar,
 * MailListPane, MailReadingPane).
 */
export default function ConnectedMailView({ onToast, composeRequest = { id: 0 }, searchRequest = { id: 0, query: '' }, quickActionRequest = { id: 0, quickActionId: '' }, pinRequest = { id: 0, action: 'pin' }, active = true, composerHost, onKeepMountedChange }: ConnectedMailViewProps) {
  const { showContextMenu } = useContextMenu()
  const mailPanes = useResizableMailPanes()
  const [accounts, setAccounts] = useState<MailAccountSummary[]>([])
  const [labels, setLabels] = useState<MailLabel[]>([])
  const [folder, setFolder] = useState<MailFolderId>('inbox')
  const [labelId, setLabelId] = useState<string>()
  const folderPrefs = useMailFolderPreferences(onToast)
  const [folderDisplay, setFolderDisplay] = useState<{ label: MailLabel; focusAlias?: boolean }>()
  // Offline scope (E36): folder override dialog.
  const [offlineFolder, setOfflineFolder] = useState<OfflineFolderTarget>()
  const [accountId, setAccountId] = useState<string>('all')
  const unifiedViews = useMailUnifiedViews(onToast)
  const [unifiedViewsOpen, setUnifiedViewsOpen] = useState(false)
  const activeUnifiedView = accountId === 'all' ? unifiedViews.views.find((view) => view.id === unifiedViews.selectedId) : undefined
  const availableAccountIds = accounts.map((account) => account.id)
  const scopeAccountIds = accountId !== 'all' ? [accountId] : unifiedViewAccountIds(activeUnifiedView, folder, availableAccountIds)
  const scopeKey = JSON.stringify([unifiedViews.loaded, scopeAccountIds])
  const includesAccount = (id: string) => unifiedViews.loaded && (scopeAccountIds === undefined || scopeAccountIds.includes(id))
  const scopedAccounts = accounts.filter((account) => includesAccount(account.id))

  // Inbox category tabs (E33) only split the Inbox; pinned conversations still list first within a tab.
  const inboxCategories = useInboxCategories(onToast, accountId)
  const [inboxTab, setInboxTab] = useState<MailCategoryId>('primary')
  // `checked` records that the dialog was opened for the checked conversations, so finishing it clears that selection.
  const [categoryTarget, setCategoryTarget] = useState<{ items: MailThreadSummary[]; checked: boolean }>()
  const inboxTabsShown = folder === 'inbox' && !labelId && inboxCategories.active
  const activeInboxTab: MailCategoryId = inboxTabsShown && inboxCategories.tabs.some((tab) => tab.id === inboxTab) ? inboxTab : 'primary'

  const list = useMailList({ accountCount: accounts.length, unifiedLoaded: unifiedViews.loaded, scopeKey, scopeAccountIds, includesAccount, folder, labelId, inboxTabsShown, activeInboxTab, onToast })
  const { page, selected, selectedKey, checkedKeys, setCheckedKeys, checkedItems, search, setSearch, setSearchQuery, applySearch, searchFilters, setSearchFilters, activeSearchFilterCount, searchError, serverSearch, setServerSearch, setLoading, loading, loadPage } = list
  const [searchFiltersOpen, setSearchFiltersOpen] = useState(false)
  const savedSearches = useMailSavedSearches(onToast)
  const [savingSearch, setSavingSearch] = useState<MailSavedSearchInput>()
  const quickActions = useMailQuickActions(onToast)
  const [quickActionsOpen, setQuickActionsOpen] = useState(false)
  const [compose, setCompose] = useState<MailComposeState>()
  const { folderUnreadCounts, accountUnreadCounts, loadUnreadCounts, loadAccountUnreadCounts } = useMailUnreadCounts({ accounts, unifiedLoaded: unifiedViews.loaded, accountId, activeUnifiedView, availableAccountIds, onToast })
  const drafts = useMailDrafts({ accounts, unifiedLoaded: unifiedViews.loaded, scopeKey, scopeAccountIds, includesAccount, folder, search, searchFilters, onCompose: setCompose, onToast })
  const { visibleLocalDrafts, loadDrafts, pendingSend, setPendingSend } = drafts
  const actions = useMailActions({ accounts, selected, checkedItems, setCheckedKeys, items: page.items, quickActions: quickActions.quickActions, quickActionRequest, pinRequest, loadPage, onToast })
  const { pending, setPending, applyAction, applyBulkAction, runQuickAction, togglePin, unsnooze } = actions
  const thread = useMailThread({ selected, selectedKey, setSelectedKey: list.setSelectedKey, onMarkRead: (item) => void applyAction('read', item.accountId, [item.id], false), onToast })
  const { openSummary, replyThreadFor } = thread
  const messageTools = useMailMessageTools({ accounts, onToast, collapseAll: thread.expansion.collapseAll, expandAll: thread.expansion.expandAll, onUpdated: (message, local) => thread.setThread((current) => current && ({ ...current, messages: current.messages.map((item) => item.id === message.id ? { ...item, local } : item) })), onReplyWithText: (message, text) => { const reply = replyThreadFor(message); if (reply) setCompose({ reply, initialBody: text }) } })
  const aiStatus = useAiAssistantStatus()
  const [aiSearchOpen, setAiSearchOpen] = useState(false)
  const [sync, setSync] = useState<SyncProgress[]>([])
  const [organizeMode, setOrganizeMode] = useState<'move' | 'label'>()
  const [snoozeItems, setSnoozeItems] = useState<MailThreadSummary[]>()
  const [rulesOpen, setRulesOpen] = useState(false)
  const [replyWatchesOpen, setReplyWatchesOpen] = useState(false)
  const [mailMergesOpen, setMailMergesOpen] = useState(false)
  const mergeStatuses = useRef(new Map<string, string>())
  const [foldersOpen, setFoldersOpen] = useState<string | true>()
  const [attachmentsOpen, setAttachmentsOpen] = useState(false)
  const [sourceViewer, setSourceViewer] = useState<{ mode: 'headers' | 'source'; subject: string; content: string }>()
  const [accountSetup, setAccountSetup] = useState(false)
  const [settingsAccount, setSettingsAccount] = useState<MailAccountSummary>()
  const [importOpen, setImportOpen] = useState(false)
  const [localTransferOpen, setLocalTransferOpen] = useState(false)
  const localAccount = localFoldersAccountOf(accounts)
  // Local Folders cannot send, so compose and reply only use server accounts.
  const sendableAccounts = accounts.filter((account) => includesAccount(account.id) && !account.archived && !isLocalFoldersAccount(account))
  const reloadLabels = useCallback(() => { void window.aerio.mail.mail.labels().then(setLabels).catch(() => undefined) }, [])
  const handledComposeRequest = useRef(0)
  const searchShellRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const selectedAccount = accounts.find((item) => item.id === selected?.accountId)
  // Read-only shared folders and removed mailboxes (E40); the worker refuses these changes too.
  const selectedRestriction = selected ? mailboxRestriction(labels, selected.accountId, selected.labelIds) : undefined
  const selectedLabels = selected ? visibleMailLabels(selected.accountId, selected.labelIds, labels) : []
  const searchView: MailSearchView = { accountId, folder, labelId, query: search, filters: searchFilters }
  const activeSavedSearch = savedSearches.searches.find((item) => savedSearchMatchesView(item, searchView))

  useEffect(() => {
    if (!searchRequest.id) return
    applySearch(searchRequest.query)
    setSearchFiltersOpen(false)
    requestAnimationFrame(() => searchInputRef.current?.focus())
  }, [applySearch, searchRequest.id, searchRequest.query])

  const refreshAccounts = useCallback(async () => {
    const next = await window.aerio.mail.accounts.list()
    setAccounts(next)
    return next
  }, [])

  useEffect(() => {
    void Promise.all([
      window.aerio.mail.accounts.list(),
      window.aerio.mail.sync.progress()
    ]).then(([accountList, progress]) => {
      const visible = accountList
      setAccounts(visible)
      setSync(progress)
      return window.aerio.mail.mail.labels(visible.map((item) => item.id))
    }).then(setLabels).catch((error) => onToast(error instanceof Error ? error.message : 'Mail could not start')).finally(() => setLoading(false))
  }, [onToast, setLoading])

  // Sends interrupted by a restart wait for review; say so once at startup.
  useEffect(() => {
    void window.aerio.mail.merge?.list().then((jobs) => {
      for (const job of jobs) mergeStatuses.current.set(job.id, job.status)
      const review = jobs.filter((job) => job.status === 'needs-review').length
      if (review) onToast(`${review === 1 ? 'A mail merge needs' : `${review} mail merges need`} review — open Mail merges`)
    }).catch(() => undefined)
  }, [onToast])

  useEffect(() => {
    const unsubscribe = window.aerio.mail.onEvent((event) => {
      if (event.type === 'accounts-changed') setAccounts(event.payload)
      if (event.type === 'sync-progress') {
        setSync((items) => [...items.filter((item) => item.accountId !== event.payload.accountId), event.payload])
        if (event.payload.phase === 'complete') void window.aerio.mail.mail.labels().then(setLabels).catch(() => undefined)
      }
      if (event.type === 'mail-changed') {
        void loadPage()
        void loadUnreadCounts()
        void loadAccountUnreadCounts()
      }
      if (event.type === 'operation' && event.payload.status === 'failed') onToast(event.payload.error ?? 'The mail provider rejected the change')
      // Pin ordering applies immediately; its exact Undo remains available while native keyword writes settle.
      if (event.type === 'operation' && event.payload.status === 'succeeded' && !isPinMailAction(event.payload.kind)) setPending((items) => items.filter((item) => item.id !== event.payload.id))
      if (event.type === 'draft-delivery') {
        setPendingSend((current) => current?.id === event.payload.id ? undefined : current)
        if (event.payload.status === 'sent') onToast('Message sent')
        if (event.payload.status === 'failed') onToast(event.payload.error ?? 'Message could not be sent')
        void loadDrafts()
      }
      if (event.type === 'mail-merge') {
        if (event.payload.status === 'needs-review' && mergeStatuses.current.get(event.payload.id) !== 'needs-review') onToast(`Mail merge “${event.payload.name}” needs review: a send may not have gone out`)
        mergeStatuses.current.set(event.payload.id, event.payload.status)
      }
      if (event.type === 'connectivity' && !event.payload.online) onToast('Offline — changes will be sent when you reconnect')
    })
    return unsubscribe
  }, [loadAccountUnreadCounts, loadDrafts, loadPage, loadUnreadCounts, onToast, setPending, setPendingSend])

  useEffect(() => {
    if (!searchFiltersOpen) return
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !searchShellRef.current?.contains(event.target)) setSearchFiltersOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSearchFiltersOpen(false)
    }
    document.addEventListener('pointerdown', closeOnOutsidePointer)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointer)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [searchFiltersOpen])

  useEffect(() => {
    if (!composeRequest.id || handledComposeRequest.current === composeRequest.id) return
    handledComposeRequest.current = composeRequest.id
    if (sendableAccounts.length) setCompose({ initialTo: composeRequest.initialTo })
    else setAccountSetup(true)
  }, [accounts, composeRequest])

  // An open composer, or a send that can still be undone, must outlive a switch to another module (see App).
  const keepMounted = Boolean(compose) || Boolean(pendingSend)
  useEffect(() => {
    onKeepMountedChange?.(keepMounted)
  }, [keepMounted, onKeepMountedChange])
  useEffect(() => () => onKeepMountedChange?.(false), [onKeepMountedChange])

  const addAccount = () => setAccountSetup(true)

  const toggleSync = async (account: MailAccountSummary, paused: boolean) => {
    try {
      if (paused) await window.aerio.mail.sync.resume(account.id)
      else await window.aerio.mail.sync.pause(account.id)
    } catch (error) {
      onToast(error instanceof Error ? error.message : `Sync could not be ${paused ? 'resumed' : 'paused'}`)
    }
  }

  const accountConnected = async () => {
    try {
      const next = await refreshAccounts()
      setLabels(await window.aerio.mail.mail.labels(next.map((account) => account.id)))
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'The account was added, but its mail could not be loaded')
    }
  }

  const disconnect = async (account: MailAccountSummary) => {
    const keep = window.confirm(`Disconnect ${account.email}?\n\nOK keeps its downloaded mail as a read-only archive. Cancel lets you choose whether to delete it.`)
    const mode = keep ? 'archive' : window.confirm(account.provider === 'pop3'
      ? `Delete all mail stored for ${account.email} on this computer? The POP3 server is not changed, but messages already removed from it, plus your local Sent mail and folders, cannot be recovered.`
      : `Delete all downloaded mail for ${account.email}? The provider mailbox itself will not be changed.`) ? 'delete' : undefined
    if (!mode) return
    // Exchange Notes (docs/features/notes/server-notes.md) are removed with the account; offer to keep a Local copy.
    if (account.provider === 'exchange' && !(await confirmServerNotesRemoval(account.id, account.email))) return
    try {
      await window.aerio.mail.accounts.disconnect(account.id, mode)
      await refreshAccounts()
      onToast('Account disconnected')
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'The account could not be disconnected')
    }
  }

  const removeLocalFolders = async (account: MailAccountSummary) => {
    if (!window.confirm('Remove Local Folders and permanently delete every message stored in them on this computer? This cannot be undone.')) return
    try {
      await window.aerio.mail.accounts.disconnect(account.id, 'delete')
      await refreshAccounts()
      reloadLabels()
      if (accountId === account.id) selectAccount('all')
      onToast('Local Folders removed')
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'Local Folders could not be removed')
    }
  }

  const showStorage = async () => {
    try {
      const stats = await window.aerio.mail.storage()
      onToast(`${formatFileSize(stats.totalBytes)} stored offline · ${formatFileSize(stats.freeBytes)} free`)
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'Storage information is unavailable')
    }
  }

  const startSync = async (targetAccount?: string) => {
    try {
      await window.aerio.mail.sync.start(targetAccount)
      onToast('Checking for mail')
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'Sync could not start')
    }
  }

  const refreshMail = () => {
    if (scopeAccountIds === undefined) void startSync()
    else for (const id of scopeAccountIds) { const account = accounts.find((item) => item.id === id); if (account && !account.archived && !isLocalFoldersAccount(account)) void startSync(id) }
  }

  // Mail shortcuts (shared/settings/keymap.ts) act on the checked conversations, or the open one; they never fire in text fields or dialogs.
  const { label: keyLabel } = useKeymap()
  const shortcutAction = (action: MailActionKind | ((item: MailThreadSummary) => MailActionKind)) => () => {
    const items = checkedItems.length ? checkedItems : selected ? [selected] : []
    if (!items.length) return
    const kind = typeof action === 'function' ? action(items[0]) : action
    if (checkedItems.length) void applyBulkAction(kind)
    else void applyAction(kind, items[0].accountId, [items[0].id])
  }
  useKeymapCommands('mail', {
    'mail.reply': () => { if (selected && !selected.draft) void composeFromSummary(selected) },
    'mail.replyAll': () => { if (selected && !selected.draft) void composeFromSummary(selected, false, true) },
    'mail.forward': () => { if (selected) void composeFromSummary(selected, true) },
    'mail.markRead': shortcutAction('read'),
    'mail.markUnread': shortcutAction('unread'),
    'mail.toggleStar': shortcutAction((item) => item.starred ? 'unstar' : 'star'),
    'mail.archive': shortcutAction('archive'),
    'mail.trash': shortcutAction('trash'),
    'mail.openWindow': () => { if (selected) openMessageWindow(selected) },
    'mail.refresh': () => refreshMail(),
    ...Object.fromEntries(quickActions.quickActions.flatMap((quickAction) => quickAction.shortcut
      ? [[quickActionCommandId(quickAction.shortcut), () => void runQuickAction(quickAction)]] : []))
    // While the view is hidden behind another module its shortcuts must not act on conversations nobody can see.
  }, { blockInTextEntry: true, ignoreDialogs: true, enabled: active })

  function selectAccount(nextAccountId: string) {
    void unifiedViews.select(undefined)
    setAccountId(nextAccountId)
    setLabelId(undefined)
  }

  function openSavedSearch(item: MailSavedSearch) {
    if (item.accountId) void unifiedViews.select(undefined)
    setAccountId(item.accountId && accounts.some((account) => account.id === item.accountId) ? item.accountId : 'all')
    setFolder(item.folder)
    setLabelId(item.labelId)
    applySearch(item.query)
    setSearchFilters(item.filters)
    setSearchFiltersOpen(false)
  }

  async function replaceSavedSearch(item: MailSavedSearch) {
    try {
      await savedSearches.save(savedSearchFromView(searchView, item.name, item.id))
      onToast(`Updated “${item.name}”`)
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'The saved search could not be updated')
    }
  }

  function toggleLabel(label: MailLabel) {
    const selected = accountId === label.accountId && labelId === label.id
    void unifiedViews.select(undefined)
    setAccountId(label.accountId)
    setLabelId(selected ? undefined : label.id)
    setFolder('all')
  }

  const openMessageWindow = (item: MailThreadSummary, messageId?: string) => {
    void window.aerio.window.openMessage({ source: 'connected', accountId: item.accountId, threadId: item.id, messageId, title: item.subject })
      .catch((error) => onToast(error instanceof Error ? error.message : 'The message window could not be opened'))
  }

  const composeFromSummary = async (item: MailThreadSummary, forward = false, replyAll = false) => {
    try {
      const detail = selected?.id === item.id && thread.thread ? thread.thread : await window.aerio.mail.mail.thread(item.accountId, item.id)
      setCompose({ reply: detail, forward, replyAll })
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'Conversation could not be opened')
    }
  }

  /** Opens the Move or Labels dialog for one conversation, which becomes the checked selection. */
  const organizeItem = (item: MailThreadSummary, mode: 'move' | 'label') => {
    setCheckedKeys(new Set([`${item.accountId}:${item.id}`]))
    setOrganizeMode(mode)
  }

  const summaryMenuSections = (item: MailThreadSummary) => mailSummaryMenuSections(item, {
    accounts, labels, quickActions: quickActions.quickActions, checkedItems, isChecked: (entry) => checkedKeys.has(threadKeyOf(entry)),
    inboxTabsConfigured: Boolean(inboxCategories.config), keyLabel,
    openSummary: (entry) => openSummary(entry), openMessageWindow: (entry) => openMessageWindow(entry), composeFromSummary,
    applyAction, togglePin, assignInboxTab: (items, checked) => setCategoryTarget({ items, checked }),
    organize: organizeItem, snooze: setSnoozeItems, unsnooze, runQuickAction
  })

  const showSummaryMenu = (event: React.MouseEvent, item: MailThreadSummary) => {
    if (window.getSelection()?.toString() || (event.target instanceof Element && event.target.closest('a[href], img[src]'))) return
    showContextMenu(event, mailSummaryMenu(summaryMenuSections(item)), item.subject)
  }

  const viewMessageData = async (message: MailMessageDetail, mode: 'headers' | 'source') => {
    try {
      const result = await window.aerio.mail.mail.source(message.accountId, message.id)
      setSourceViewer({ mode, subject: message.subject, content: result[mode] })
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'The original message is not available')
    }
  }

  if (!loading && accounts.length === 0) {
    return (
      <div className="mail-onboarding">
        <section>
          <span className="mail-mark"><Mail size={28} /></span>
          <p className="eyebrow">Aerio mail</p>
          <h1>Your inboxes, together and available offline.</h1>
          <p>Connect Gmail, Outlook, iCloud, Yahoo, Fastmail, Proton Bridge, or another IMAP/SMTP provider. Aerio protects credentials with OS secure storage and blocks remote images until you load them.</p>
          <button className="button primary onboarding-connect" onClick={() => setAccountSetup(true)}><UserPlus size={16} /> Add your first account</button>
          <small>OAuth providers open sign-in in your browser. iCloud, Yahoo, and Fastmail use provider-issued app passwords.</small>
        </section>
        {accountSetup && <MailAccountSetupModal onClose={() => setAccountSetup(false)} onConnected={accountConnected} onToast={onToast} />}
      </div>
    )
  }

  const activeProgress = sync.filter((item) => includesAccount(item.accountId) && shouldShowDetailedSync(item, accounts.find((account) => account.id === item.accountId)))
  const mailboxRefreshing = isMailboxRefreshing(scopedAccounts, sync, accountId)
  const syncUnavailable = !scopedAccounts.some((account) => !account.archived && !isLocalFoldersAccount(account))
  const openSidebarPanel = (panel: MailSidebarPanel) => {
    if (panel === 'attachments') setAttachmentsOpen(true)
    else if (panel === 'rules') setRulesOpen(true)
    else if (panel === 'replyWatches') setReplyWatchesOpen(true)
    else if (panel === 'mailMerges') setMailMergesOpen(true)
    else setQuickActionsOpen(true)
  }
  const listMenu: ContextMenuItem[] = [
    { label: 'New message', icon: Plus, disabled: !sendableAccounts.length, action: () => setCompose({}) },
    { label: 'Check for mail', icon: RefreshCw, separatorBefore: true, disabled: syncUnavailable, action: refreshMail },
    { label: 'Mark visible conversations as read', icon: MailOpen, disabled: !page.items.some((item) => item.unread), action: actions.markVisibleRead }
  ]
  const composer = compose && <MailComposeModal accounts={sendableAccounts} draft={compose.draft} replyTo={compose.reply} replyAll={compose.replyAll} forward={compose.forward} initialTo={compose.initialTo} initialBody={compose.initialBody} onClose={() => { setCompose(undefined); if (folder === 'drafts' || folder === 'scheduled') void loadDrafts() }} onSent={(result) => { if (result.status === 'send-pending') setPendingSend(result); void loadPage(); void loadDrafts() }} onToast={onToast} />
  const sendUndoToast = pendingSend && <div className="undo-toast send-undo-toast"><span>Message will send shortly</span><button onClick={() => void drafts.undoSend()}><Undo2 size={15} /> Undo Send</button><button onClick={() => setPendingSend(undefined)}>Dismiss</button></div>

  return (
    <div ref={mailPanes.containerRef} className="workspace mail-workspace real-mail" style={mailPanes.style}>
      <MailSidebar
        accounts={accounts} scopedAccounts={scopedAccounts} sendableAccounts={sendableAccounts} localAccount={localAccount} labels={labels} sync={sync}
        accountId={accountId} folder={folder} labelId={labelId} unifiedViews={unifiedViews} activeUnifiedView={activeUnifiedView} availableAccountIds={availableAccountIds} includesAccount={includesAccount}
        folderPrefs={folderPrefs} folderUnreadCounts={folderUnreadCounts} accountUnreadCounts={accountUnreadCounts} savedSearches={savedSearches} searchView={searchView} syncUnavailable={syncUnavailable}
        onCompose={() => setCompose({})}
        onOpenFolder={(value) => { setLabelId(undefined); setFolder(value) }}
        onSelectAccount={selectAccount}
        onSelectUnifiedView={(viewId) => { setAccountId('all'); setLabelId(undefined); void unifiedViews.select(viewId) }}
        onManageUnifiedViews={() => unifiedViews.loaded ? setUnifiedViewsOpen(true) : void unifiedViews.reload()}
        onAddAccount={addAccount} onToggleLabel={toggleLabel} onFolderDisplay={setFolderDisplay} onOfflineFolder={setOfflineFolder} onManageFolders={setFoldersOpen} onImport={() => setImportOpen(true)}
        onStartSync={startSync} onRefreshMail={refreshMail} onToggleSync={toggleSync} onShowStorage={showStorage} onAccountSettings={setSettingsAccount} onDisconnect={disconnect} onRemoveLocalFolders={removeLocalFolders}
        onOpenSavedSearch={openSavedSearch} onEditSavedSearch={setSavingSearch} onReplaceSavedSearch={replaceSavedSearch} onOpenPanel={openSidebarPanel}
      />

      <MailPaneSeparator pane="sidebar" value={mailPanes.widths.sidebar} onPointerDown={mailPanes.startResize} onKeyDown={mailPanes.resizeWithKeyboard} onReset={mailPanes.resetWidths} />

      <section className="mail-list-panel">
        <header className="panel-heading">
          <div><h1>{labels.find((label) => label.id === labelId && label.accountId === accountId)?.name ?? folderNames[folder]}{activeUnifiedView ? ` · ${activeUnifiedView.name}` : ''}</h1><p>{folder === 'scheduled' ? `${visibleLocalDrafts.length.toLocaleString()} queued message${visibleLocalDrafts.length === 1 ? '' : 's'}` : `${page.total.toLocaleString()} conversations${folder === 'drafts' && visibleLocalDrafts.length ? ` · ${visibleLocalDrafts.length.toLocaleString()} editable drafts` : ''}`}</p></div>
          <button className="icon-button" aria-label={mailboxRefreshing ? 'Checking for mail' : 'Check for mail'} title={mailboxRefreshing ? 'Checking for mail' : 'Check for mail'} onClick={refreshMail}><RefreshCw className={mailboxRefreshing ? 'spin' : undefined} size={17} /></button>
        </header>
        <div className="mail-search-shell" ref={searchShellRef}>
          <div className="mail-search">
            <Search size={15} />
            <input ref={searchInputRef} aria-label="Search mail" value={search} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') setSearchQuery(search) }} placeholder="Search offline mail…" />
            {(search || activeSearchFilterCount > 0) && <button className="mail-search-clear" aria-label="Clear mail search" title="Clear search and filters" onClick={() => { applySearch(''); setSearchFilters({}); setSearchFiltersOpen(false) }}><X size={14} /></button>}
            {(search.trim() || activeSearchFilterCount > 0) && <button className={`mail-search-clear mail-search-save ${activeSavedSearch ? 'active' : ''}`} aria-label={activeSavedSearch ? `Saved as ${activeSavedSearch.name}` : 'Save search'} title={activeSavedSearch ? `Saved as “${activeSavedSearch.name}”` : 'Save this search to the sidebar'} disabled={Boolean(searchError)} onClick={() => setSavingSearch(activeSavedSearch ?? savedSearchFromView(searchView, search.trim().slice(0, 100)))}><Bookmark size={14} fill={activeSavedSearch ? 'currentColor' : 'none'} /></button>}
            {aiFeatureAvailable(aiStatus, 'search') && <button className="mail-search-clear mail-search-ai" aria-label="Ask AI to search" title="Describe what you're looking for and review the search before it runs" onClick={() => setAiSearchOpen(true)}><Sparkles size={14} /></button>}
            <button className={`mail-search-filter-button ${activeSearchFilterCount ? 'active' : ''}`} aria-expanded={searchFiltersOpen} aria-haspopup="dialog" title="Advanced search filters" onClick={() => setSearchFiltersOpen((open) => !open)}><Filter size={14} /><span>{activeSearchFilterCount || 'Filters'}</span></button>
          </div>
          {searchError && <p className="mail-search-error" role="alert">{searchError}</p>}
          <MailSearchCoverageNotice accounts={scopedAccounts} query={search} active={Boolean(search.trim()) && !searchError} serverResults={serverSearch} online={navigator.onLine} onServerSearch={(id, matched) => setServerSearch({ id, matched })} onLocalResults={() => setServerSearch(undefined)} onToast={onToast} />
          {searchFiltersOpen && <MailSearchFiltersPanel value={searchFilters} onApply={(next) => { setSearchFilters(next); setSearchFiltersOpen(false) }} onClose={() => setSearchFiltersOpen(false)} />}
        </div>
        {inboxTabsShown && <InboxCategoryTabs tabs={inboxCategories.tabs} selected={activeInboxTab} counts={inboxCategories.counts} onSelect={setInboxTab} />}
        {checkedItems.length > 0 && <MailBulkToolbar checkedItems={checkedItems} folder={folder} quickActions={quickActions.quickActions} actions={actions} inboxTabsConfigured={Boolean(inboxCategories.config)} localAccount={localAccount}
          onClear={() => setCheckedKeys(new Set())} onSnooze={setSnoozeItems} onOrganize={setOrganizeMode} onAssignInboxTab={() => setCategoryTarget({ items: checkedItems, checked: true })} onLocalTransfer={() => setLocalTransferOpen(true)} />}
        {activeProgress.map((item) => {
          const account = accounts.find((entry) => entry.id === item.accountId)
          const percent = item.total ? Math.round(item.completed / item.total * 100) : 0
          return <div className="sync-strip" key={item.accountId} onContextMenu={(event) => account && showContextMenu(event, [
            { label: item.phase === 'paused' ? 'Resume sync' : 'Pause sync', icon: item.phase === 'paused' ? Play : Pause, action: () => toggleSync(account, item.phase === 'paused') },
            { label: 'Check for mail now', icon: RefreshCw, action: () => startSync(account.id) },
            { label: 'Offline storage', icon: Download, separatorBefore: true, action: showStorage }
          ], `${account.email} sync`)}><span><strong>{account?.email ?? 'Mail'}</strong><small>{item.message ?? item.phase} · {item.completed.toLocaleString()}/{item.total.toLocaleString()}</small></span><progress max={Math.max(item.total, 1)} value={item.completed} /><button className="icon-button" disabled={!account} aria-label={item.phase === 'paused' ? 'Resume sync' : 'Pause sync'} onClick={() => account && void toggleSync(account, item.phase === 'paused')}>{item.phase === 'paused' ? <Play size={14} /> : <Pause size={14} />}</button><em>{percent}%</em></div>
        })}
        <MailListPane list={list} thread={thread} drafts={visibleLocalDrafts} accounts={accounts} scopedAccounts={scopedAccounts} labels={labels} folder={folder} labelId={labelId} inboxTabId={inboxTabsShown ? activeInboxTab : undefined} listMenu={listMenu}
          onOpenDraft={drafts.openLocalDraft} onCancelDraftDelivery={(draft) => drafts.cancelQueuedDraft(draft)} onDiscardDraft={drafts.discardLocalDraft} onOpenWindow={openMessageWindow} onSummaryMenu={showSummaryMenu} onToast={onToast} />
      </section>

      {unifiedViewsOpen && <MailUnifiedViewsModal accounts={accounts} views={unifiedViews.views} onSave={unifiedViews.save} onRemove={unifiedViews.remove} onClose={() => setUnifiedViewsOpen(false)} />}
      <MailPaneSeparator pane="list" value={mailPanes.widths.list} onPointerDown={mailPanes.startResize} onKeyDown={mailPanes.resizeWithKeyboard} onReset={mailPanes.resetWidths} />

      <MailReadingPane selected={selected} selectedAccount={selectedAccount} selectedRestriction={selectedRestriction} selectedLabels={selectedLabels} thread={thread} actions={actions} quickActions={quickActions.quickActions}
        mailboxSyncing={accounts.some((item) => item.status === 'syncing')} conversationMenu={(item) => mailSummaryMessageMenu(summaryMenuSections(item))} messageToolItems={messageTools.items}
        onCompose={setCompose} onOpenWindow={openMessageWindow} onOrganize={organizeItem} onSnooze={setSnoozeItems} onSummaryMenu={showSummaryMenu} onViewMessageData={viewMessageData} onToast={onToast} />

      {pending.length > 0 && <div className="undo-toast"><span>{pendingOperationsMessage(pending)}</span><button onClick={() => void actions.undo()}><Undo2 size={15} /> Undo</button><button onClick={() => setPending([])}>Dismiss</button></div>}
      {/* While this view is hidden behind another module, Undo Send moves out with the composer so it stays reachable. */}
      {sendUndoToast && (!active && composerHost ? createPortal(sendUndoToast, composerHost) : sendUndoToast)}
      {aiSearchOpen && aiStatus && <MailAiSearchDialog status={aiStatus} onRun={(query) => { applySearch(query); setSearchFiltersOpen(false) }} onClose={() => setAiSearchOpen(false)} />}
      {/* Rendered into the host's element when there is one, so the composer survives this view being hidden (same React parent, so its state is kept). */}
      {composer && (composerHost ? createPortal(composer, composerHost) : composer)}
      {accountSetup && <MailAccountSetupModal onClose={() => setAccountSetup(false)} onConnected={accountConnected} onToast={onToast} />}
      {settingsAccount && <MailAccountSettingsModal account={settingsAccount} onSaved={(updated) => { setAccounts((items) => items.map((item) => item.id === updated.id ? updated : item)); setSettingsAccount(updated) }} onClose={() => setSettingsAccount(undefined)} onToast={onToast} />}
      {organizeMode && <MailOrganizeModal mode={organizeMode} items={checkedItems} accounts={accounts} labels={labels} onApply={actions.applyOrganizeRequests} onClose={() => setOrganizeMode(undefined)} />}
      {categoryTarget && inboxCategories.config && <MailCategoryAssignModal items={categoryTarget.items} config={inboxCategories.config} accounts={accounts} onClose={() => setCategoryTarget(undefined)} onError={onToast} onDone={(message) => { onToast(message); if (categoryTarget.checked) setCheckedKeys(new Set()); void loadPage(); void inboxCategories.reload() }} />}
      {snoozeItems && <MailSnoozeModal count={snoozeItems.length} onApply={(until) => actions.applySnooze(snoozeItems, until)} onClose={() => setSnoozeItems(undefined)} />}
      {savingSearch && <MailSaveSearchModal accounts={accounts} labels={labels} initial={savingSearch} onClose={() => setSavingSearch(undefined)} onSave={async (input) => { const saved = await savedSearches.save(input); openSavedSearch(saved); onToast(`Saved “${saved.name}”`) }} />}
      {replyWatchesOpen && <MailReplyWatchesModal accounts={accounts} onToast={onToast} onClose={() => setReplyWatchesOpen(false)} />}
      {mailMergesOpen && <MailMergeJobsModal accounts={accounts} onToast={onToast} onClose={() => setMailMergesOpen(false)} />}
      {attachmentsOpen && <MailAttachmentsModal accounts={scopedAccounts} onToast={onToast} onClose={() => setAttachmentsOpen(false)} />}
      {quickActionsOpen && <MailQuickActionsModal accounts={accounts} labels={labels} quickActions={quickActions.quickActions} onSave={async (input) => { const saved = await quickActions.save(input); onToast(`Saved “${saved.name}”`) }} onDelete={quickActions.remove} onClose={() => setQuickActionsOpen(false)} />}
      {rulesOpen && <MailRulesModal accounts={accounts} labels={labels} onToast={onToast} onClose={() => setRulesOpen(false)} />}
      {offlineFolder && <MailFolderOfflineModal target={offlineFolder} onClose={() => setOfflineFolder(undefined)} onToast={onToast} />}
      {folderDisplay && <MailFolderDisplayModal label={folderDisplay.label} account={accounts.find((account) => account.id === folderDisplay.label.accountId)} labels={labels} appearance={folderPrefs.appearance.get(folderKey(folderDisplay.label.accountId, folderDisplay.label.id))} favorite={folderPrefs.favorites.get(folderKey(folderDisplay.label.accountId, folderDisplay.label.id))} focusAlias={folderDisplay.focusAlias} onClose={() => setFolderDisplay(undefined)} onSave={async ({ alias, appearance }) => (alias === undefined || await folderPrefs.setAlias(appearance.accountId, appearance.labelId, alias)) && await folderPrefs.setAppearance(appearance)} />}
      {foldersOpen && <MailFolderManagerModal accounts={accounts} labels={labels} initialAccountId={foldersOpen === true ? undefined : foldersOpen} onToast={onToast} isFavorite={folderPrefs.available ? folderPrefs.isFavorite : undefined} onToggleFavorite={(label) => void (folderPrefs.isFavorite(label.accountId, label.id) ? folderPrefs.removeFavorite(label.accountId, label.id) : folderPrefs.addFavorite(label.accountId, label.id))} onClose={() => setFoldersOpen(undefined)} onChanged={(changedAccount, result) => {
        setLabels((items) => [...items.filter((label) => label.accountId !== changedAccount), ...result.labels])
        // Keep the open folder selected across path-based renames; leave it when deleted.
        if (accountId === changedAccount && labelId) {
          if (result.deletedId === labelId) setLabelId(undefined)
          else if (result.renamed[labelId]) setLabelId(result.renamed[labelId])
        }
      }} />}
      {importOpen && <MailImportModal accounts={accounts} labels={labels} onClose={() => setImportOpen(false)} onToast={onToast} onLocalFoldersChanged={reloadLabels} />}
      {localTransferOpen && <MailLocalTransferModal items={checkedItems} accounts={accounts} labels={labels} onClose={() => setLocalTransferOpen(false)} onToast={onToast} onDone={() => { setCheckedKeys(new Set()); void loadPage() }} />}
      {sourceViewer && <MailMessageSourceModal {...sourceViewer} onClose={() => setSourceViewer(undefined)} />}
      {messageTools.dialog}
    </div>
  )
}
