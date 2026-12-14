import { initializeProviderChat } from './chat/providers/main'
import { initializeAppleScript } from './platform/apple-script'
import { createRequire } from 'node:module'
import { SpotlightRuntime, spotlightIdFromUrl, type SpotlightNative } from './platform/spotlight'
import { SpotlightStore, spotlightDomain } from './platform/spotlight-store'
import { registerSpotlightIpc } from './platform/spotlight-ipc'
import { TeamsChatAdapter } from './chat/providers/teams'
import { SlackChatAdapter } from './chat/providers/slack'
import { RocketChatAdapter } from './chat/providers/rocketchat'
import { XmppChatAdapter } from './chat/providers/xmpp'
import { IceWarpChatAdapter } from './chat/providers/icewarp'
import { registerTaskDelegations } from './productivity/tasks/task-delegations-ipc'
import { SettingsSyncService } from './settings-sync/settings-sync'
import { settingsSyncAdapter } from './settings-sync/settings-sync-data'
import { registerSettingsSync } from './settings-sync/settings-sync-ipc'
import { AppProfileRegistry, configureProfilePaths, profileDirectory, registerAppProfiles, selectedProfileDirectory } from './app/app-profiles'
import { MailUnifiedViewsStore, registerMailUnifiedViews } from './mail/unified-views'
import { registerMessageToolbar } from './app/message-toolbar'
import { MailNotificationService } from './mail/mail-notifications'
import { normalizeMailNotifications } from '@shared/mail/mail-notifications'
import { initializeNetworkProxy } from './network-proxy/network-proxy'
import type { ProxyRuntimeConfig } from './network-proxy/network-proxy-store'
import { normalizeMessageToolbar } from '@shared/mail/message-toolbar'
import { CalendarWeatherService, registerCalendarWeather } from './productivity/calendar/calendar-weather'
import { startEventReminders } from './productivity/calendar/event-reminders'
import { app, autoUpdater, BrowserWindow, dialog, ipcMain, Menu, net, Notification, protocol, safeStorage, shell } from 'electron'
import { platform, release, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { applicationMenuTemplate } from './platform/mac-integration'
import type { AppPreferences, Settings } from '@shared/types/types'
import type { MailAccountSummary, MailDraftResult, MailLabel } from '@shared/types/mail-types'
import { OAuthVault } from './mail/providers/oauth-vault'
import { DEFAULT_GOOGLE_CLIENT_ID, DEFAULT_MICROSOFT_CLIENT_ID, parseOAuthEnvironment } from './mail/providers/oauth-config'
import { MailWorkerClient, type MailWorkerLifecycleEvent } from './mail/worker/worker-client'
import { registerContactMerge } from './productivity/contacts/contact-merge-ipc'
import { DuplicateCleanupService } from './productivity/duplicate-cleanup'
import { DuplicateCleanupStore } from './productivity/duplicate-cleanup-store'
import { registerDuplicateCleanup } from './productivity/duplicate-cleanup-ipc'
import { DiagnosticLogger, type DiagnosticRecord } from './app/diagnostics'
import { UpdateManager } from './app/update-manager'
import { createQuitCoordinator } from './app/quit-coordinator'
import { createAppLock, registerAppLockIpc } from './app/app-lock'
import { createWindowManager, registerWindowIpc } from './app/windows'
import { createPreferencesStore } from './app/preferences-store'
import { registerFileAndNotificationIpc, registerUpdateIpc } from './app/app-ipc'
import { broadcast, showMessageBox, showOpenDialog, showSaveDialog } from './app/main-helpers'
import { clearTemporaryFiles } from './app/attachment-safety'
import { frameShowsTarget, frameUrlStartsWith, installIpcGuard } from './app/ipc-guard'
import { ProductivityStore } from './productivity/store'
import { createProductivityService } from './productivity/productivity-service'
import { registerProductivityIpc } from './productivity/productivity-ipc'
import { validContact } from './productivity/productivity-validation'
import { registerTaskIpc } from './productivity/tasks/task-ipc'
import { TaskStore } from './productivity/tasks/task-store'
import { TaskService } from './productivity/tasks/task-service'
import { GoogleTasksConnector } from './productivity/tasks/google-tasks-connector'
import { MicrosoftTasksConnector } from './productivity/tasks/microsoft-tasks-connector'
import { registerTaskExtras } from './productivity/tasks/task-extras-ipc'
import { CalDavTasksConnector, davTaskAccounts } from './productivity/dav/caldav-tasks'
import { registerTaskIcs } from './productivity/tasks/task-ics-ipc'
import { MessageLocalStore } from './mail/store/message-local-store'
import { registerMessageTools } from './mail/messages/message-tools'
import { AiAssistantStore, registerAiAssistant } from './mail/ai/ai-assistant'
import { MailTemplateStore } from './mail/compose/template-store'
import { registerMailTemplates } from './mail/compose/template-tools'
import { registerMailIdentities } from './mail/compose/identity-ipc'
import { createDraftValidator } from './mail/compose/draft-validation'
import { accountColor, registerMailAccountIpc } from './mail/mail-account-ipc'
import { registerMailIpc } from './mail/mail-ipc'
import { registerPop3Ipc } from './mail/pop3/pop3-ipc'
import { registerMailMerge } from './mail/compose/mail-merge-ipc'
import { AutomaticRepliesService, registerAutomaticReplies } from './mail/rules/automatic-replies'
import { AvailabilityService, registerAvailability } from './productivity/calendar/availability'
import { CloudAttachmentService, CloudAttachmentStateStore, registerCloudAttachments } from './mail/cloud/cloud-attachments'
import { LinkedCloudStorageService, registerCloudStorage } from './mail/cloud/cloud-linked-storage'
import { CloudStorageAccountStore } from './mail/cloud/cloud-storage-accounts'
import { assertSecureCredentialStorage } from './mail/store/secure-storage'
import { InterchangeStore } from './productivity/interchange-store'
import { registerCalendarContactInterchange } from './productivity/interchange-ipc'
import { InvitationStore } from './productivity/calendar/invitation-store'
import { registerMeetingInvitations } from './productivity/calendar/invitation-ipc'
import { DavStore } from './productivity/dav/dav-store'
import { DavCredentialVault } from './productivity/dav/dav-credentials'
import { DavService } from './productivity/dav/dav-service'
import { registerDavAccounts } from './productivity/dav/dav-ipc'
import { ExchangeStore } from './exchange/exchange-store'
import { ExchangeProductivityService } from './exchange/exchange-productivity'
import { registerExchangeAccounts } from './exchange/exchange-ipc'
import { ewsClientFor } from './exchange/exchange-config'
import { DirectoryStore } from './directory/directory-store'
import { DirectoryService } from './directory/directory-service'
import { registerDirectory } from './directory/directory-ipc'
import { setupServerNotes } from './productivity/notes/server-notes-setup'
import { registerMailImport } from './mail/import/mail-import-ipc'
import { registerOfflineSync } from './mail/offline/offline-sync-ipc'
import { registerMailArchiving } from './mail/archive/mail-archive-ipc'
import { registerMailInboxCategories } from './mail/categories/inbox-categories-ipc'
import { registerMailboxOwnerIpc } from './mail/mailbox-owners/mailbox-owner-ipc'
import type { InvitationMessageSource } from '@shared/types/invitation-types'
import type { MailSenderIdentity } from '@shared/types/mail-identity-types'
import { mailPollingIntervalForWindow } from './mail/providers/polling-policy'
import { registerRemoteImageProtocol } from './mail/messages/image-protocol'
import { applyPendingProfileRestore, finalizeProfileRestore } from './profile-backup/profile-backup'
import { PROFILE_BACKUP_LAYOUT } from './profile-backup/profile-backup-layout'
import { registerProfileBackup } from './profile-backup/profile-backup-tools'
import { OpenPgpKeyring } from './mail/openpgp/openpgp-keyring'
import { assertOpenPgpSendable, registerOpenPgp } from './mail/openpgp/openpgp-ipc'
import { SmimeStore } from './mail/smime/smime-store'
import { assertSmimeSendable, protectOutgoingMessage, registerSmime } from './mail/smime/smime-ipc'
import { initializeChat, type ChatRuntime } from './chat/chat-main'
import { registerChatIpc } from './chat/chat-ipc'
import { CHAT_SERVICE_SCHEME } from './chat/service-host'
import { initializeMeetingHosts, type MeetingHosts } from './productivity/meetings/meeting-host-ipc'
import { parseMeetingHostEnvironment } from './productivity/meetings/meeting-host-providers'
import { registerMcpAutomation } from './mcp/automation-ipc'
import { bridgeEndpoint, isMcpBridgeLaunch, mcpLaunchCommand, startMcpBridgeMode } from './mcp/bridge-mode'

const builtInGoogleClientSecret = import.meta.env.MAIN_VITE_GOOGLE_CLIENT_SECRET
const builtInOAuthClients = parseOAuthEnvironment({
  googleClientId: builtInGoogleClientSecret
    ? import.meta.env.MAIN_VITE_GOOGLE_CLIENT_ID || DEFAULT_GOOGLE_CLIENT_ID
    : undefined,
  googleClientSecret: builtInGoogleClientSecret,
  microsoftClientId: import.meta.env.MAIN_VITE_MICROSOFT_CLIENT_ID || DEFAULT_MICROSOFT_CLIENT_ID,
  dropboxAppKey: import.meta.env.MAIN_VITE_DROPBOX_APP_KEY
})
const builtInMeetingHostClients = parseMeetingHostEnvironment({
  zoomClientId: import.meta.env.MAIN_VITE_ZOOM_CLIENT_ID,
  zoomClientSecret: import.meta.env.MAIN_VITE_ZOOM_CLIENT_SECRET,
  webexClientId: import.meta.env.MAIN_VITE_WEBEX_CLIENT_ID,
  webexClientSecret: import.meta.env.MAIN_VITE_WEBEX_CLIENT_SECRET
})

// `--mcp` runs only the stdio automation bridge (E48); it must not claim the app's single-instance lock.
const mcpBridgeMode = isMcpBridgeLaunch(process.argv)
// Keep one lock at the installation's original data root, even when a profile has its own data directory.
const profileRoot = app.getPath('userData')
const hasSingleInstanceLock = !mcpBridgeMode && app.requestSingleInstanceLock()
let appProfiles: AppProfileRegistry | undefined
let profileStartupFailed = false
if (hasSingleInstanceLock) {
  try {
    appProfiles = new AppProfileRegistry(profileRoot, process.argv)
    configureProfilePaths(app, appProfiles.directory)
  } catch (error) {
    profileStartupFailed = true
    dialog.showErrorBox('Aerio profile could not be opened', error instanceof Error ? error.message : String(error))
    app.quit()
  }
}
if (mcpBridgeMode && !bridgeEndpoint(process.argv, process.env)) {
  try { configureProfilePaths(app, selectedProfileDirectory(profileRoot, process.argv)) }
  catch (error) { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); app.exit(2) }
}
const hideTestWindows = process.env.AERIO_TEST_HIDDEN === '1'

if (mcpBridgeMode) void startMcpBridgeMode(app)
else if (!hasSingleInstanceLock) app.quit()
if (process.platform === 'win32') app.setAppUserModelId('com.aerio.desktop')

protocol.registerSchemesAsPrivileged([
  { scheme: 'aerio-image', privileges: { secure: true, standard: true, supportFetchAPI: true, bypassCSP: false } },
  // The hidden chat service page needs a secure, standard origin for its encrypted IndexedDB crypto store and WASM fetch.
  { scheme: CHAT_SERVICE_SCHEME, privileges: { secure: true, standard: true, supportFetchAPI: true, bypassCSP: false } }
])

const preferencesStore = createPreferencesStore()
const { loadPreferences, savePreferences } = preferencesStore
const windows = createWindowManager({
  moduleDirectory: import.meta.dirname,
  hideTestWindows,
  appLockStatus: () => appLock.status(),
  lockApplication: () => appLock.lock(),
  loadPreferences: () => loadPreferences(),
  updateMailPolling: (immediate) => updateMailPolling(immediate),
  diagnostic: (record) => diagnostic(record)
})
const { messageWindows, iconPath, validMessageWindowRequest, createMessageWindow, createWindow, openMainWindow, stopTrayMonitor, createTray } = windows
let oauthVault: OAuthVault | null = null
let mailWorker: MailWorkerClient | null = null
let networkProxyRuntime: ProxyRuntimeConfig | undefined
let openPgpKeyring: OpenPgpKeyring | null = null
let smimeStore: SmimeStore | null = null
const accountProviders = new Map<string, MailAccountSummary['provider']>()
const approvedAttachmentPaths = new Set<string>()
let diagnostics: DiagnosticLogger | null = null
let updates: UpdateManager | null = null
let productivityStore: ProductivityStore | null = null
let interchangeStore: InterchangeStore | null = null
let invitationStore: InvitationStore | null = null
let meetingHosts: MeetingHosts | null = null
let interchangeService: ReturnType<typeof registerCalendarContactInterchange> | null = null
let davStore: DavStore | null = null
let davService: DavService | null = null
let davIpc: ReturnType<typeof registerDavAccounts> | null = null
let exchangeStore: ExchangeStore | null = null
let exchangeService: ExchangeProductivityService | null = null
let exchangeIpc: ReturnType<typeof registerExchangeAccounts> | null = null
// Organization directory and offline address book (E41); directory.sqlite is a rebuildable cache.
let directoryStore: DirectoryStore | null = null
let directoryService: DirectoryService | null = null
let directoryIpc: ReturnType<typeof registerDirectory> | null = null
let serverNotes: ReturnType<typeof setupServerNotes> | null = null
let taskService: TaskService | null = null
let taskPolling: NodeJS.Timeout | undefined
let unifiedViewsStore: MailUnifiedViewsStore | null = null
let calendarWeather: CalendarWeatherService | null = null
let calendarReminders: ReturnType<typeof startEventReminders> | null = null
let taskExtras: ReturnType<typeof registerTaskExtras> | null = null
let taskNetworkOnline = true
let messageLocalStore: MessageLocalStore | null = null
let mailTemplateStore: MailTemplateStore | null = null
let profileBackups: ReturnType<typeof registerProfileBackup> | null = null
let providerChatRuntime: ReturnType<typeof initializeProviderChat> | null = null
let aiAssistantRuntime: ReturnType<typeof registerAiAssistant> | undefined
let chatRuntime: ChatRuntime | null = null
let mcpAutomation: ReturnType<typeof registerMcpAutomation> | null = null
let appleScriptAutomation: ReturnType<typeof initializeAppleScript> | null = null
let spotlightRuntime: SpotlightRuntime | null = null
let pendingSpotlightId: string | undefined
let settingsSync: SettingsSyncService | undefined
let readyToOpenWindows = false
// The lock screen needs its own status and unlock, the title-bar controls, and nothing that returns workspace
// data. The two saves flush edits made just before locking and return no data; `mail:network` only reports
// connectivity; turning the lock off still demands the passphrase.
const IPC_ALLOWED_WHILE_LOCKED = new Set([
  'app-lock:status', 'app-lock:unlock', 'app-lock:lock', 'app-lock:disable',
  'window:minimize', 'window:maximize', 'window:close', 'window:is-maximized',
  'preferences:save', 'productivity:local-save', 'mail:network'
])
const appLock = createAppLock({
  database: () => preferencesStore.database,
  locking: () => {
    openPgpKeyring?.lock()
    smimeStore?.lock()
    for (const window of messageWindows.values()) window.close()
  },
  published: (status) => {
    if (status.locked) mailNotificationService?.clear()
    aiAssistantRuntime?.lockChanged()
    broadcast('app-lock:status-changed', status)
    // Locking clears Chat's decrypted renderer state and transient verification emoji; unlocking opens a pending notification route.
    providerChatRuntime?.broadcast()
    chatRuntime?.lockChanged(status.locked)
    mcpAutomation?.lockChanged()
    spotlightRuntime?.lockChanged()
    // A window that started locked could not read its account snapshot; send it once unlocked.
    if (!status.locked) { try { davIpc?.broadcast() } catch { /* The renderer asks again when Calendar or Contacts sync. */ } }
  }
})
const appLockStatus = () => appLock.status()
const lockApplication = () => appLock.lock()
const mailAttachmentTempDirectory = () => join(tmpdir(), 'aerio-attachments')
const taskAttachmentTempDirectory = () => join(app.getPath('temp'), 'aerio-task-attachments')
const validateDraft = createDraftValidator(approvedAttachmentPaths)
// What the extracted modules need from the composition root. The services above are created during startup
// and released at quit, so they are read through getters: a module always sees the current instance.
const context = {
  appLock,
  accountProviders,
  approvedAttachmentPaths,
  hideTestWindows,
  iconPath,
  get mainWindow() { return windows.mainWindow },
  get updates() { return updates },
  get diagnostics() { return diagnostics },
  get messageLocalStore() { return messageLocalStore },
  get directoryService() { return directoryService },
  get invitationStore() { return invitationStore },
  get chatRuntime() { return chatRuntime },
  get taskNetworkOnline() { return taskNetworkOnline },
  set taskNetworkOnline(online: boolean) { taskNetworkOnline = online },
  get davService() { return davService },
  get davIpc() { return davIpc },
  get exchangeService() { return exchangeService },
  get exchangeIpc() { return exchangeIpc },
  get taskService() { return taskService },
  get taskExtras() { return taskExtras },
  get serverNotes() { return serverNotes },
  get mailTemplateStore() { return mailTemplateStore },
  get productivity() { return productivity },
  requireProductivityStore,
  requireVault,
  requireMailWorker,
  requireMeetingHosts,
  requireDavService,
  requireExchangeService,
  requireOpenPgp,
  requireSmime,
  loadPreferences,
  validateDraft,
  mailAttachmentTempDirectory,
  broadcastProductivity,
  diagnostic
}
const productivity = createProductivityService(context)
const { syncProductivity, createProductivityEvent, deleteProductivityEvent, googleCalendarConnector, microsoftCalendarConnector, writableContactsConnector } = productivity
const CHAT_SERVICE_CHANNEL = 'chat-service:'
const MAIL_WORKER_QUIT_TIMEOUT_MS = 15_000
// Installed before any handler is registered, here or in another module, so each one is guarded.
installIpcGuard(ipcMain, {
  trusted: (event, channel) => {
    // The hidden chat service pages may only answer on their own channels; nothing else may use those.
    if (channel.startsWith(CHAT_SERVICE_CHANNEL)) {
      const id = (event.sender as { id?: unknown } | undefined)?.id
      return typeof id === 'number' && Boolean(chatRuntime?.isServiceSender(id)) && frameUrlStartsWith(event, `${CHAT_SERVICE_SCHEME}://app/`)
    }
    return typeof event.sender === 'object' && event.sender !== null && frameShowsTarget(event, windows.trustedTarget(event.sender))
  },
  locked: () => appLock.locked,
  allowedWhileLocked: (channel) => IPC_ALLOWED_WHILE_LOCKED.has(channel) || channel.startsWith(CHAT_SERVICE_CHANNEL),
  rejected: (channel, reason) => { if (reason === 'sender') diagnostic({ level: 'warn', component: 'app', event: 'ipc-sender-rejected', details: { channel } }) }
})
if (process.platform === 'darwin' && hasSingleInstanceLock) {
  const openIndexed = (id: string) => {
    if (spotlightRuntime && readyToOpenWindows) void spotlightRuntime.open(id).catch(() => {})
    else pendingSpotlightId = id
  }
  app.on('open-url', (event, url) => { const id = spotlightIdFromUrl(url); if (id) { event.preventDefault(); openIndexed(id) } })
  app.on('continue-activity', (event, type, userInfo) => {
    if (type !== 'com.apple.corespotlightitem' || !userInfo || typeof userInfo !== 'object') return
    const value = userInfo as Record<string, unknown>, id = value.kCSSearchableItemActivityIdentifier ?? value.CSSearchableItemActivityIdentifier
    const parsed = typeof id === 'string' ? spotlightIdFromUrl(`aerio://spotlight/${id}`) : undefined
    if (parsed) { event.preventDefault(); openIndexed(parsed) }
  })
}

function diagnostic(record: Omit<DiagnosticRecord, 'timestamp'>) {
  diagnostics?.log(record)
}

async function initializePreferencesDatabase() {
  preferencesStore.open(app.getPath('userData'))
  appLock.initialize()
}

function requireMailWorker() {
  if (!mailWorker) throw new Error('The mail engine is not ready')
  return mailWorker
}

function requireOpenPgp() {
  if (!openPgpKeyring) throw new Error('OpenPGP is not ready. The message was not sent; your draft is kept.')
  return openPgpKeyring
}

function requireSmime() {
  if (!smimeStore) throw new Error('S/MIME is not ready. The message was not sent; your draft is kept.')
  return smimeStore
}

function requireVault() {
  if (!oauthVault) throw new Error('Secure mail storage is not ready')
  return oauthVault
}

function requireProductivityStore() {
  if (!productivityStore) throw new Error('Calendar and contacts storage is not ready')
  return productivityStore
}

function requireMeetingHosts() {
  if (!meetingHosts) throw new Error('Online meeting accounts are not ready')
  return meetingHosts
}

function requireDavService() {
  if (!davService) throw new Error('Calendar and contacts accounts are not ready')
  return davService
}

function broadcastProductivity() {
  if (!productivityStore) return
  const snapshot = productivityStore.snapshot()
  broadcast('productivity:changed', { snapshot })
}

function requireExchangeService() {
  if (!exchangeService) throw new Error('Exchange accounts are not ready')
  return exchangeService
}

let mailNotificationService: MailNotificationService | undefined
function showNewMailNotification(payload: Extract<import('@shared/types/mail-types').MailWorkerEvent, { type: 'new-mail' }>['payload']) {
  mailNotificationService ??= new MailNotificationService({
    platform: process.platform, create: (options) => new Notification(options),
    supported: () => !hideTestWindows && Notification.isSupported(), enabled: () => loadPreferences().settings.notifications,
    preferences: () => normalizeMailNotifications(loadPreferences().settings.mailNotifications),
    locked: () => appLockStatus().locked, focused: () => BrowserWindow.getAllWindows().some((window) => !window.isDestroyed() && window.isFocused?.()),
    icon: iconPath(), open: (reference) => {
      openMainWindow()
      if (reference.threadId && !appLockStatus().locked) createMessageWindow({ source: 'connected', accountId: reference.accountId, threadId: reference.threadId, title: reference.subject || 'New message' })
    },
    perform: async (action, reference) => {
      if (appLockStatus().locked || !reference.threadId) return
      await requireMailWorker().request({ type: 'mail:action', payload: { accountId: reference.accountId, threadIds: [reference.threadId], action } })
    },
    failed: () => diagnostic({ level: 'warn', component: 'ui', event: 'mail-notification-action-failed', message: 'The notification action could not be applied' })
  })
  mailNotificationService.show(payload)
}

function showReplyWatchNotification(payload: Extract<import('@shared/types/mail-types').MailWorkerEvent, { type: 'reply-watch' }>['payload']) {
  if (hideTestWindows || !Notification.isSupported() || !loadPreferences().settings.notifications) return
  const { watch, reason } = payload
  const subject = watch.subject || '(No subject)'
  const notification = new Notification({
    title: reason === 'replied' ? `Reply from ${watch.replyFrom || 'a recipient'}` : 'No reply yet',
    body: reason === 'replied' ? subject : `${subject} — the reply deadline has passed`,
    icon: iconPath()
  })
  notification.on('click', () => {
    openMainWindow()
    const threadId = watch.replyThreadId ?? watch.threadId
    if (threadId && !appLockStatus().locked) createMessageWindow({ source: 'connected', accountId: watch.accountId, threadId, title: subject })
  })
  notification.show()
}

function updateMailPolling(immediate = false) {
  if (!mailWorker || !windows.mainWindow) return
  const intervalMs = mailPollingIntervalForWindow({
    visible: windows.mainWindow.isVisible(),
    focused: windows.mainWindow.isFocused(),
    minimized: windows.mainWindow.isMinimized()
  })
  void mailWorker.request({ type: 'polling', payload: { intervalMs, immediate } }).catch((error) => {
    diagnostic({ level: 'error', component: 'mail-worker', event: 'polling-update-failed', message: error instanceof Error ? error.message : String(error) })
  })
}

async function initializeMail() {
  const userData = app.getPath('userData')
  oauthVault = new OAuthVault(join(userData, 'oauth-vault.dat'), builtInOAuthClients)
  if (oauthVault.unreadable) diagnostic({ level: 'error', component: 'app', event: 'credential-vault-unreadable', message: 'Saved credentials could not be read. Accounts stay signed out until the vault can be read or is reset in Settings.' })
  // Deliberately outside the profile-backup allowlist: keys leave only by explicit export.
  openPgpKeyring = new OpenPgpKeyring(join(userData, 'openpgp-keyring.dat'), { storage: safeStorage, isLocked: () => appLock.locked })
  smimeStore = new SmimeStore(join(userData, 'smime-certificates.dat'), { storage: safeStorage, isLocked: () => appLock.locked })
  mailWorker = new MailWorkerClient(
    join(import.meta.dirname, 'mail-worker.js'),
    (accountId) => requireVault().credential(accountId, accountProviders.get(accountId) ?? 'gmail'),
    (event) => {
      diagnostic({
        level: event.type === 'sync-progress' && event.payload.phase === 'error' ? 'error' : 'info',
        component: 'mail-worker',
        event: event.type,
        accountId: 'accountId' in event.payload ? event.payload.accountId : undefined,
        details: event.payload as unknown as Record<string, unknown>
      })
      if (event.type === 'new-mail') showNewMailNotification(event.payload)
      if (['mail-changed', 'accounts-changed', 'draft-delivery'].includes(event.type)) spotlightRuntime?.mailChanged()
      if (event.type === 'accounts-changed') for (const account of event.payload) if (account.provider === 'exchange' && account.status === 'needs-auth') exchangeService?.markNeedsAuth(account.id)
      if (event.type === 'reply-watch') showReplyWatchNotification(event.payload)
      windows.mainWindow?.webContents.send('mail:event', event)
      for (const window of messageWindows.values()) if (!window.isDestroyed()) window.webContents.send('mail:event', event)
    },
    (request) => protectOutgoingMessage(requireOpenPgp, requireSmime, request),
    { onLifecycle: onMailWorkerLifecycle }
  )
  await mailWorker.request({
    type: 'initialize',
    payload: {
      databasePath: join(userData, 'aerio.sqlite'),
      contentPath: join(userData, 'mail'),
      proxy: networkProxyRuntime
    }
  })
  await resumeMailAccounts()
}

/** Runs after the mail worker starts, and again after it restarts: accounts whose sign-in lapsed are verified and synchronized. */
async function resumeMailAccounts() {
  const accounts = await requireMailWorker().request<MailAccountSummary[]>({ type: 'accounts:list' })
  for (const account of accounts) {
    accountProviders.set(account.id, account.provider)
    if (account.status !== 'needs-auth' || account.archived || !account.syncEnabled) continue
    void (async () => {
      try {
        await requireMailWorker().request({ type: 'accounts:verify', payload: { accountId: account.id } })
        await requireMailWorker().request({ type: 'sync:start', payload: { accountId: account.id } })
        diagnostic({ level: 'info', component: 'mail-worker', event: 'authentication-recovered', accountId: account.id })
      } catch (error) {
        diagnostic({
          level: 'error',
          component: 'mail-worker',
          event: 'authentication-recovery-failed',
          accountId: account.id,
          message: error instanceof Error ? error.message : String(error)
        })
      }
    })()
  }
  return accounts
}

function onMailWorkerLifecycle(event: MailWorkerLifecycleEvent) {
  const { type, ...details } = event
  diagnostic({
    level: type === 'restarting' || type === 'restarted' ? 'info' : 'error',
    component: 'mail-worker',
    event: `worker-${type}`,
    message: 'message' in event ? event.message : undefined,
    details
  })
  if (type === 'restarted') {
    // The client already replayed initialize, network and polling; main repeats its own start-up step and refreshes every window.
    void resumeMailAccounts().then((accounts) => {
      for (const window of BrowserWindow.getAllWindows()) { try { window.webContents.send('mail:event', { type: 'accounts-changed', payload: accounts }) } catch { /* Closing window. */ } }
    }).catch((error) => {
      diagnostic({ level: 'error', component: 'mail-worker', event: 'worker-resume-failed', message: error instanceof Error ? error.message : String(error) })
    })
  }
  if (type === 'gave-up') void reportMailEngineStopped()
}

/** The worker client stopped restarting the mail engine; only a restart of Aerio brings mail back. */
async function reportMailEngineStopped() {
  if (hideTestWindows || quitCoordinator.stage !== 'running') return
  const options: Electron.MessageBoxOptions = {
    type: 'error',
    title: 'Aerio mail stopped',
    message: 'The mail engine stopped and could not be restarted.',
    detail: 'Mail will not sync, send or open until Aerio restarts. Calendar, contacts, tasks and notes keep working. Unsent drafts are kept.',
    buttons: ['Restart Aerio', 'Later'],
    defaultId: 0,
    cancelId: 1,
    noLink: true
  }
  try {
    // A window hidden in the tray cannot carry the dialog.
    const owner = windows.mainWindow
    const result = await showMessageBox(owner && !owner.isDestroyed() && owner.isVisible() ? owner : null, options)
    if (result.response !== 0) return
    app.relaunch()
    app.quit()
  } catch (error) {
    diagnostic({ level: 'error', component: 'app', event: 'mail-engine-dialog-failed', message: error instanceof Error ? error.message : String(error) })
  }
}

function registerIpc() {
  unifiedViewsStore = new MailUnifiedViewsStore(join(app.getPath('userData'), 'mail-unified-views.sqlite'))
  registerMailUnifiedViews({ ipc: ipcMain, store: unifiedViewsStore, accounts: () => requireMailWorker().request<MailAccountSummary[]>({ type: 'accounts:list' }), locked: () => appLockStatus().locked,
    changed: (snapshot) => broadcast('mail:unified-views:changed', snapshot) })

  registerTaskIpc(ipcMain, context)
  messageLocalStore = new MessageLocalStore(join(app.getPath('userData'), 'message-local.sqlite'))
  mailTemplateStore = new MailTemplateStore(join(app.getPath('userData'), 'mail-templates.sqlite'), join(app.getPath('userData'), 'template-attachments'), (path) => approvedAttachmentPaths.has(path))
  try { mailTemplateStore.cleanupOrphanedFiles() } catch { /* Orphaned template files are retried on the next launch. */ }
  registerMailTemplates({ store: () => {
    if (!mailTemplateStore) throw new Error('Template storage is not ready')
    return mailTemplateStore
  }, approveAttachment: (path) => approvedAttachmentPaths.add(path) })
  registerMailIdentities({ worker: requireMailWorker })
  registerPop3Ipc({ worker: requireMailWorker, vault: requireVault, accountColor, locked: () => appLockStatus().locked, setProvider: (accountId, provider) => { if (provider) accountProviders.set(accountId, provider); else accountProviders.delete(accountId) } })
  registerMailMerge({ worker: requireMailWorker, validateMessage: (draft) => validateDraft(draft) })
  registerOpenPgp({ keyring: requireOpenPgp(), worker: requireMailWorker })
  registerSmime({ store: requireSmime(), worker: requireMailWorker })
  registerMessageTools({ worker: requireMailWorker, productivity: requireProductivityStore, local: messageLocalStore, changed: (local) => {
    broadcast('productivity:changed', { local })
  } })
  aiAssistantRuntime = registerAiAssistant({ worker: requireMailWorker, locked: () => appLockStatus().locked, store: new AiAssistantStore(join(app.getPath('userData'), 'ai-assistant.json'), join(app.getPath('userData'), 'ai-assistant-key.dat')) })
  const automaticReplies = new AutomaticRepliesService({
    account: async (accountId) => (await requireMailWorker().request<MailAccountSummary[]>({ type: 'accounts:list' })).find((item) => item.id === accountId),
    googleToken: (accountId) => requireVault().accessToken(accountId),
    microsoftToken: (accountId) => requireVault().microsoftAccessToken(accountId),
    grantedScopes: (accountId, provider) => requireVault().grantedScopes(accountId, provider)
  })
  registerAutomaticReplies(ipcMain, () => automaticReplies)
  const availability = new AvailabilityService({
    calendars: () => requireProductivityStore().snapshot().calendars,
    accountEmail: async (accountId) => (await requireMailWorker().request<MailAccountSummary[]>({ type: 'accounts:list' })).find((item) => item.id === accountId)?.email,
    googleToken: (accountId) => requireVault().accessToken(accountId),
    microsoftToken: (accountId) => requireVault().microsoftAccessToken(accountId),
    grantedScopes: (accountId, provider) => requireVault().grantedScopes(accountId, provider)
  })
  registerAvailability(ipcMain, () => availability)
  // Upload session URLs are short-lived capabilities; keep them encrypted at rest.
  const cloudState = new CloudAttachmentStateStore(join(app.getPath('userData'), 'cloud-uploads.dat'), {
    encode: (value) => { assertSecureCredentialStorage(safeStorage); return safeStorage.encryptString(value).toString('base64') },
    decode: (value) => { assertSecureCredentialStorage(safeStorage); return safeStorage.decryptString(Buffer.from(value, 'base64')) }
  })
  // Dropbox, ownCloud and Nextcloud (E46): secrets in OS secure storage like DAV app passwords.
  const linkedCloudStorage = new LinkedCloudStorageService({
    accounts: new CloudStorageAccountStore(join(app.getPath('userData'), 'cloud-storage-accounts.json'), new DavCredentialVault(join(app.getPath('userData'), 'cloud-storage-credentials.dat'), safeStorage)),
    state: cloudState,
    isApprovedPath: (path) => approvedAttachmentPaths.has(path),
    openExternal: (url) => shell.openExternal(url),
    builtInDropboxAppKey: builtInOAuthClients.dropboxAppKey
  })
  registerCloudStorage(ipcMain, () => linkedCloudStorage, () => appLockStatus().locked)
  const cloudAttachments = new CloudAttachmentService({
    account: async (accountId) => (await requireMailWorker().request<MailAccountSummary[]>({ type: 'accounts:list' })).find((item) => item.id === accountId),
    googleToken: (accountId) => requireVault().accessToken(accountId),
    microsoftToken: (accountId) => requireVault().microsoftAccessToken(accountId),
    grantedScopes: (accountId, provider) => requireVault().grantedScopes(accountId, provider),
    authorize: async (account, scopes) => {
      const expected = { accountId: account.id, email: account.email }
      if (account.provider === 'gmail') await requireVault().authorize(expected, { additionalScopes: scopes })
      else await requireVault().authorizeMicrosoft(expected, { additionalScopes: scopes })
    },
    isApprovedPath: (path) => approvedAttachmentPaths.has(path),
    state: cloudState,
    linked: linkedCloudStorage
  })
  registerCloudAttachments(ipcMain, () => cloudAttachments)
  if (appProfiles) registerAppProfiles({ ipcMain, registry: appProfiles, argv: process.argv, locked: () => appLockStatus().locked,
    beforeSwitch: () => spotlightRuntime?.beforeProfileSwitch() ?? Promise.resolve(),
    switchFailed: () => spotlightRuntime?.profileSwitchCancelled(),
    canSwitch: () => {
      if (appLockStatus().locked) throw new Error('Unlock Aerio before switching application profiles.')
      return !BrowserWindow.getAllWindows().some((window) => window !== windows.mainWindow && (window.isVisible() || new URL(window.webContents.getURL() || 'about:blank').searchParams.get('view') === 'message'))
    },
    restart: (args) => {
      app.relaunch({ args })
      // Acknowledge the IPC before the old renderer and its response channel close.
      setTimeout(() => app.quit(), 100)
    }
  })
  settingsSync = new SettingsSyncService({ directory: app.getPath('userData'), storage: safeStorage, locked: () => appLockStatus().locked,
    adapter: settingsSyncAdapter({ load: loadPreferences, save: savePreferences, templates: () => mailTemplateStore!, worker: requireMailWorker,
      applied: (preferences) => {
        for (const window of BrowserWindow.getAllWindows()) {
          try {
            window.webContents.send('settings-sync:applied', preferences)
            window.webContents.send('message-toolbar:changed', normalizeMessageToolbar(preferences.settings.messageToolbar))
          } catch { /* A closing reader will load the stored settings next time. */ }
        }
        void requireMailWorker().request<MailAccountSummary[]>({ type: 'accounts:list' }).then((accounts) => {
          for (const window of BrowserWindow.getAllWindows()) { try { window.webContents.send('mail:event', { type: 'accounts-changed', payload: accounts }) } catch { /* Closing reader. */ } }
        }).catch(() => {})
      }
    })
  })
  registerTaskDelegations(ipcMain, requireMailWorker, () => { if (appLockStatus().locked) throw new Error('Unlock Aerio before opening task assignments.') })
  registerSettingsSync(ipcMain, settingsSync)
  settingsSync.start()
  registerMessageToolbar({ ipcMain, load: loadPreferences, save: savePreferences,
    broadcast: (commands) => broadcast('message-toolbar:changed', commands) })
  ipcMain.handle('preferences:load', () => loadPreferences())
  ipcMain.handle('preferences:save', (_event, preferences: AppPreferences) => savePreferences(preferences))
  registerAppLockIpc(ipcMain, appLock)
  registerFileAndNotificationIpc(ipcMain, context)
  registerProductivityIpc(ipcMain, context)
  registerContactMerge(ipcMain, () => ({
    store: requireProductivityStore(),
    connector: (accountId, provider) => provider === 'exchange'
      ? {
        createContact: (contact) => requireExchangeService().createContact(accountId, contact),
        updateContact: (current, contact) => requireExchangeService().updateContact(current, contact),
        deleteContact: (contact) => requireExchangeService().deleteContact(contact)
      }
      : writableContactsConnector(accountId, provider as 'gmail' | 'microsoft'),
    log: (event, accountId, details) => diagnostic({ level: 'info', component: 'provider', event, accountId, details })
  }), validContact)
  registerUpdateIpc(ipcMain, context)
  registerWindowIpc(ipcMain, windows)
  registerMailAccountIpc(ipcMain, context)
  registerMailIpc(ipcMain, context)
}

if (hasSingleInstanceLock) app.on('second-instance', () => {
  if (readyToOpenWindows) openMainWindow()
})

if (hasSingleInstanceLock && !profileStartupFailed) app.whenReady().then(async () => {
  try { networkProxyRuntime = await initializeNetworkProxy(() => appLock.locked) }
  catch (error) {
    dialog.showErrorBox('Network proxy unavailable', error instanceof Error ? error.message : 'Proxy settings could not be applied. No direct fallback was used.')
    app.quit()
    return
  }
  diagnostics = new DiagnosticLogger(join(app.getPath('userData'), 'logs', 'aerio.jsonl'))
  diagnostic({ level: 'info', component: 'app', event: 'startup', details: { version: app.getVersion(), packaged: app.isPackaged } })
  const menu = applicationMenuTemplate(process.platform, () => openMainWindow())
  Menu.setApplicationMenu(menu ? Menu.buildFromTemplate(menu) : null)
  // A staged full-profile restore is swapped in before any profile database opens.
  try {
    const restored = applyPendingProfileRestore(app.getPath('userData'))
    if (restored) diagnostic({ level: restored.status === 'applied' ? 'info' : 'error', component: 'app', event: `profile-restore-${restored.status}`, message: restored.error, details: { ...restored.report } })
  } catch (error) {
    diagnostic({ level: 'error', component: 'app', event: 'profile-restore-failed', message: error instanceof Error ? error.message : String(error) })
  }
  // Attachments opened in an earlier session are not kept; anything left from a crash goes after a day.
  clearTemporaryFiles(mailAttachmentTempDirectory(), 24 * 60 * 60 * 1_000)
  clearTemporaryFiles(taskAttachmentTempDirectory(), 24 * 60 * 60 * 1_000)
  await initializePreferencesDatabase()
  await initializeMail()
  productivityStore = new ProductivityStore(join(app.getPath('userData'), 'productivity.sqlite'))
  interchangeStore = new InterchangeStore(join(app.getPath('userData'), 'productivity.sqlite'))
  invitationStore = new InvitationStore(join(app.getPath('userData'), 'productivity.sqlite'))
  meetingHosts = initializeMeetingHosts({
    userData: app.getPath('userData'),
    databasePath: join(app.getPath('userData'), 'productivity.sqlite'),
    storage: safeStorage,
    builtIn: builtInMeetingHostClients,
    openExternal: (url) => shell.openExternal(url),
    isLocked: () => appLock.locked,
    log: (event, details) => diagnostic({ level: 'info', component: 'provider', event, details })
  })
  taskService =new TaskService(new TaskStore(join(app.getPath('userData'), 'provider-tasks.sqlite')), {
    accounts: async () => [...await requireMailWorker().request<MailAccountSummary[]>({ type: 'accounts:list' }), ...davTaskAccounts(davService)],
    access: (id, provider) => provider === 'dav' ? { read: true, write: true } : provider === 'gmail'
      ? { read: requireVault().hasGoogleTasksAccess(id), write: requireVault().hasGoogleTasksAccess(id, true) }
      : { read: requireVault().hasMicrosoftTasksAccess(id), write: requireVault().hasMicrosoftTasksAccess(id, true) },
    connector: (id, provider) => provider === 'dav' ? new CalDavTasksConnector(id, requireDavService(), davStore!) : provider === 'gmail'
      ? new GoogleTasksConnector(id, () => requireVault().accessToken(id), requireVault().hasGoogleTasksAccess(id, true))
      : new MicrosoftTasksConnector(id, () => requireVault().microsoftAccessToken(id), requireVault().hasMicrosoftTasksAccess(id, true)),
    online: () => taskNetworkOnline && net.isOnline(),
    changed: (snapshot) => { broadcast('tasks:changed', snapshot); taskExtras?.connectedChanged() }
  })
  taskExtras = registerTaskExtras({
    ipcMain,
    userData: app.getPath('userData'),
    tempDirectory: app.getPath('temp'),
    service: () => taskService ?? undefined,
    localTasks: () => requireProductivityStore().localSnapshot().tasks,
    isLocked: () => appLockStatus().locked,
    notificationsEnabled: () => Boolean(loadPreferences().settings.notifications) && !hideTestWindows,
    chooseFiles: async (event, title) => {
      const owner = BrowserWindow.fromWebContents(event.sender)
      const options: Electron.OpenDialogOptions = { title, properties: ['openFile', 'multiSelections'] }
      const result = await showOpenDialog(owner, options)
      return result.canceled ? [] : result.filePaths
    },
    openPath: (path) => shell.openPath(path),
    showNotification: (title, body) => {
      if (!Notification.isSupported()) return
      const notification = new Notification({ title: title.slice(0, 80), body: body.slice(0, 240), icon: iconPath() })
      notification.on('click', () => openMainWindow())
      notification.show()
    },
    broadcast
  })
  calendarWeather = new CalendarWeatherService(join(app.getPath('userData'), 'calendar-weather.sqlite'))
  registerCalendarWeather({ ipc: ipcMain, service: calendarWeather, locked: () => appLockStatus().locked })
  calendarReminders = startEventReminders({
    userData: app.getPath('userData'),
    events: () => [...requireProductivityStore().snapshot().events, ...(interchangeStore?.snapshot().events ?? [])],
    enabled: () => Boolean(loadPreferences().settings.notifications) && !hideTestWindows,
    locked: () => appLockStatus().locked,
    notify: (title, body) => {
      if (!Notification.isSupported()) return
      const notification = new Notification({ title, body: body.slice(0, 240), icon: iconPath() })
      notification.on('click', () => openMainWindow())
      notification.show()
    }
  })
  // .ics task import/export for local and connected lists (E45).
  registerTaskIcs({
    ipcMain,
    service: () => taskService ?? undefined,
    localTasks: () => requireProductivityStore().localSnapshot().tasks,
    davStore: () => davStore ?? undefined,
    isLocked: () => appLockStatus().locked,
    openFile: async (event) => {
      const owner = BrowserWindow.fromWebContents(event.sender)
      const options: Electron.OpenDialogOptions = { title: 'Import tasks', filters: [{ name: 'iCalendar tasks', extensions: ['ics', 'ical', 'icalendar', 'vcs'] }], properties: ['openFile'] }
      const result = await showOpenDialog(owner, options)
      return result.canceled ? undefined : result.filePaths[0]
    },
    saveFile: async (event, defaultName) => {
      const owner = BrowserWindow.fromWebContents(event.sender)
      const options: Electron.SaveDialogOptions = { title: 'Export tasks', defaultPath: defaultName, filters: [{ name: 'iCalendar', extensions: ['ics'] }] }
      const result = await showSaveDialog(owner, options)
      return result.canceled ? undefined : result.filePath
    },
    diagnostic: (event, details) => diagnostic({ level: 'info', component: 'provider', event, details })
  })
  taskPolling = setInterval(() => { void taskService?.poll().catch(() => {}) }, 60_000)
  taskPolling.unref()
  registerIpc()
  // Matrix chat (E30). Its service starts only when the gate passes; IPC answers either way so the
  // renderer can show the gate diagnostic. Chat data is kept out of profile backups.
  chatRuntime = initializeChat({
    isLocked: () => appLockStatus().locked,
    notificationsEnabled: () => Boolean(loadPreferences().settings.notifications),
    online: () => taskNetworkOnline && net.isOnline(),
    mainWindow: () => windows.mainWindow,
    openMainWindow: () => openMainWindow(),
    iconPath,
    quietNotifications: hideTestWindows,
    log: (event, details, error) => diagnostic({ level: error ? 'error' : 'info', component: 'provider', event, details, message: error === undefined ? undefined : error instanceof Error ? error.message : String(error) })
  })
  registerChatIpc(ipcMain, {
    service: () => chatRuntime?.service(),
    unavailable: () => chatRuntime!.snapshot(),
    isServiceSender: (senderId) => chatRuntime?.isServiceSender(senderId) ?? false,
    isLocked: () => appLockStatus().locked
  })
  providerChatRuntime = initializeProviderChat({
    userData: app.getPath('userData'),
    adapters: [new TeamsChatAdapter({
      configured: () => { try { return requireVault().microsoftStatus().configured } catch { return false } },
      authorize: (expected, scopes) => requireVault().authorizeMicrosoft(expected, { additionalScopes: scopes }),
      token: (accountId) => requireVault().microsoftAccessToken(accountId),
      scopes: (accountId) => requireVault().grantedScopes(accountId, 'microsoft')
    }), new SlackChatAdapter(), new RocketChatAdapter(), new XmppChatAdapter(), new IceWarpChatAdapter()],
    locked: () => appLockStatus().locked, online: () => taskNetworkOnline && net.isOnline(),
    notificationsEnabled: () => Boolean(loadPreferences().settings.notifications), quietNotifications: hideTestWindows,
    isServiceSender: (id) => chatRuntime?.isServiceSender(id) ?? false, openMainWindow: () => openMainWindow()
  })
  registerMailImport({ ipcMain, worker: requireMailWorker, localAccount: (account) => accountProviders.set(account.id, account.provider) })
  registerOfflineSync({ ipcMain, worker: requireMailWorker, isLocked: () => appLockStatus().locked })
  // External automation (E48): the local MCP channel listens only while enabled in Settings.
  mcpAutomation = registerMcpAutomation({
    ipcMain,
    userData: app.getPath('userData'),
    launch: mcpLaunchCommand(app),
    worker: requireMailWorker,
    isLocked: () => appLockStatus().locked,
    validateDraft: (input) => validateDraft(input),
    approveAttachmentPaths: (paths) => { for (const path of paths) approvedAttachmentPaths.add(path) },
    sendDraft: (input) => {
      const draft = validateDraft(input, true)
      return assertOpenPgpSendable(requireOpenPgp(), requireMailWorker(), draft)
        .then(() => assertSmimeSendable(requireSmime(), requireMailWorker(), draft))
        .then(() => requireMailWorker().request<MailDraftResult>({ type: 'drafts:send', payload: draft }))
    },
    openMessage: (input) => createMessageWindow(input),
    changed: (status) => broadcast('mcp:changed', status),
    diagnostic: (level, event, details, message) => diagnostic({ level, component: 'app', event, details, message })
  })
  if (process.platform === 'darwin') {
    try {
      appleScriptAutomation = initializeAppleScript({ platform: process.platform,
        addonPath: join(app.isPackaged ? join(process.resourcesPath, 'native') : join(app.getAppPath(), 'dist-native'), 'apple-script.node'),
        runtime: () => mcpAutomation, locked: () => appLockStatus().locked })
    } catch { diagnostic({ level: 'error', component: 'app', event: 'applescript-unavailable', message: 'The native AppleScript integration could not be loaded.' }) }
    let native: SpotlightNative | undefined
    try { native = createRequire(import.meta.url)(join(app.isPackaged ? join(process.resourcesPath, 'native') : join(app.getAppPath(), 'dist-native'), 'spotlight.node')) as SpotlightNative } catch { /* Report the missing native component in Settings. */ }
    spotlightRuntime = new SpotlightRuntime({
      store: new SpotlightStore(join(app.getPath('userData'), 'mac-spotlight.sqlite'), app.getPath('userData')), native,
      inactiveDomains: appProfiles?.snapshot().profiles.filter((profile) => profile.id !== appProfiles?.currentId).map((profile) => spotlightDomain(profileDirectory(profileRoot, profile.id))),
      unavailableReason: native?.available ? undefined : 'The native Spotlight component is unavailable in this build or system.',
      worker: requireMailWorker, locked: () => appLockStatus().locked,
      changed: (status) => BrowserWindow.getAllWindows().filter((window) => !chatRuntime?.isServiceSender(window.webContents.id)).forEach((window) => window.webContents.send('spotlight:changed', status)),
      openMainWindow: () => openMainWindow(), openMessage: (input) => createMessageWindow(input)
    })
    spotlightRuntime.start()
  }
  registerSpotlightIpc({ ipc: ipcMain, runtime: () => spotlightRuntime, isServiceSender: (id) => chatRuntime?.isServiceSender(id) ?? false, locked: () => appLockStatus().locked })
  registerMailArchiving({ ipcMain, worker: requireMailWorker, isLocked: () => appLockStatus().locked })
  registerMailInboxCategories({ ipcMain, worker: requireMailWorker })
  profileBackups = registerProfileBackup({
    userData: app.getPath('userData'),
    appVersion: app.getVersion(),
    defaultDirectory: join(app.getPath('documents'), 'Aerio Backups'),
    layout: PROFILE_BACKUP_LAYOUT,
    isLocked: () => appLock.locked,
    relaunch: () => { app.relaunch(); app.quit() },
    log: (event, details, error) => diagnostic({ level: error ? 'error' : 'info', component: 'app', event, details, message: error === undefined ? undefined : error instanceof Error ? error.message : String(error) })
  })
  // Every store opened on the restored data, so the rollback copy is no longer needed.
  try { finalizeProfileRestore(app.getPath('userData')) } catch { /* Retried on the next launch. */ }
  interchangeService = registerCalendarContactInterchange({
    productivity: requireProductivityStore,
    interchange: () => {
      if (!interchangeStore) throw new Error('Calendar import and subscription storage is not ready')
      return interchangeStore
    },
    diagnostic: (record) => diagnostic({ ...record, component: 'provider' })
  })
  // Duplicate cleanup (E32): removals go through the mail Trash queue, calendar deletes, and the task queue.
  const requireInterchange = () => {
    if (!interchangeStore) throw new Error('Calendar import and subscription storage is not ready')
    return interchangeStore
  }
  const requireTasks = () => {
    if (!taskService) throw new Error('Task storage is not ready')
    return taskService
  }
  const duplicateCleanup = new DuplicateCleanupService({
    store: new DuplicateCleanupStore(join(app.getPath('userData'), 'productivity.sqlite')),
    accounts: () => requireMailWorker().request<MailAccountSummary[]>({ type: 'accounts:list' }),
    mail: {
      labels: (accountIds) => requireMailWorker().request<import('@shared/types/mail-types').MailLabel[]>({ type: 'labels:list', payload: { accountIds } }),
      scan: (scopes) => requireMailWorker().request<import('./mail/mail-duplicates').MailDuplicateScan>({ type: 'duplicates:scan', payload: { scopes } }),
      trash: (input) => requireMailWorker().request<import('./mail/mail-duplicates').MailDuplicateTrashResult>({ type: 'duplicates:trash', payload: input }),
      undo: (operationId) => requireMailWorker().request<boolean>({ type: 'mail:undo', payload: { operationId } })
    },
    calendar: {
      synced: () => requireProductivityStore().snapshot(),
      local: () => requireInterchange().snapshot(),
      deleteSynced: (eventId) => deleteProductivityEvent(eventId),
      createSynced: (event) => createProductivityEvent(event),
      deleteLocal: (eventIds) => { for (const id of eventIds) requireInterchange().deleteEvent(id) },
      restoreLocal: (calendarId, events) => requireInterchange().saveEvents(calendarId, events)
    },
    tasks: {
      snapshot: () => requireTasks().snapshot(),
      delete: (id) => requireTasks().delete(id),
      undo: (operationId) => requireTasks().undo(operationId),
      create: (accountId, listId, input, parentId, local) => requireTasks().create(accountId, listId, input, parentId, local),
      local: () => requireProductivityStore().localSnapshot(),
      saveLocal: (snapshot) => {
        requireProductivityStore().saveLocal(snapshot)
        broadcast('productivity:changed', { local: snapshot })
      }
    },
    changed: (kind) => {
      if (kind !== 'event') return
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send('productivity:changed', { snapshot: requireProductivityStore().snapshot() })
        if (interchangeStore) window.webContents.send('interchange:changed', interchangeStore.snapshot())
      }
    },
    log: (event, details) => diagnostic({ level: 'info', component: 'app', event, details })
  })
  registerDuplicateCleanup(ipcMain, () => duplicateCleanup, () => appLockStatus().locked)
  registerMeetingInvitations({
    source: (accountId, messageId) => requireMailWorker().request<InvitationMessageSource>({ type: 'invitations:source', payload: { accountId, messageId } }),
    sendMail: (input) => requireMailWorker().request<void>({ type: 'invitations:send', payload: input }),
    respondProvider: async (calendar, remoteId, addresses, input) => {
      if (calendar.provider === 'gmail') await googleCalendarConnector(calendar.accountId).respondToEvent(calendar, remoteId, addresses, input)
      else if (calendar.provider === 'microsoft') await microsoftCalendarConnector(calendar.accountId).respondToEvent(calendar, remoteId, input)
      else throw new Error('This calendar has no response API; answer the invitation email instead')
    },
    addresses: async (accountId) => (await requireMailWorker().request<MailSenderIdentity[]>({ type: 'identities:list', payload: { accountIds: [accountId] } })).map((identity) => identity.email),
    sync: syncProductivity,
    productivity: requireProductivityStore,
    interchange: () => {
      if (!interchangeStore) throw new Error('Calendar import and subscription storage is not ready')
      return interchangeStore
    },
    invitations: () => {
      if (!invitationStore) throw new Error('Meeting invitation storage is not ready')
      return invitationStore
    },
    changed: () => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send('productivity:changed', { snapshot: requireProductivityStore().snapshot() })
        if (interchangeStore) window.webContents.send('interchange:changed', interchangeStore.snapshot())
      }
    },
    diagnostic: (record) => diagnostic({ ...record, component: 'provider' })
  })
  davStore = new DavStore(join(app.getPath('userData'), 'dav.sqlite'))
  const davCredentials = new DavCredentialVault(join(app.getPath('userData'), 'dav-credentials.dat'), safeStorage)
  davService = new DavService({
    store: davStore,
    productivity: requireProductivityStore,
    credentials: davCredentials,
    online: () => taskNetworkOnline && net.isOnline(),
    diagnostic: (record) => diagnostic({ ...record, component: 'provider' }),
    // CalDAV task lists appear in Tasks (E45).
    tasksChanged: (accountId) => { void taskService?.accountChanged().then(() => taskService?.sync(accountId)).catch(() => {}) },
    accountRemoved: (accountId) => { void taskService?.removeAccount(accountId).catch(() => {}) }
  })
  davIpc = registerDavAccounts({ service: requireDavService, productivityChanged: broadcastProductivity, accountRemoved: (accountId) => serverNotes?.removeAccount(accountId) })
  exchangeStore = new ExchangeStore(join(app.getPath('userData'), 'exchange.sqlite'))
  exchangeService = new ExchangeProductivityService({
    store: exchangeStore,
    productivity: requireProductivityStore,
    client: (accountId) => ewsClientFor(requireVault().exchangeCredential(accountId)),
    online: () => taskNetworkOnline && net.isOnline(),
    diagnostic: (record) => diagnostic({ ...record, component: 'provider' }),
    // Calendars/contacts of attached shared mailboxes and subscribed public folders (E40).
    sharedFolders: (accountId) => requireMailWorker().request({ type: 'owners:productivity-folders', payload: { accountId } })
  })
  registerMailboxOwnerIpc({
    ipcMain,
    worker: requireMailWorker,
    isLocked: () => appLockStatus().locked,
    productivityChanged: (accountId) => {
      // Microsoft 365: shared calendars are part of the Graph Calendar sync.
      if (accountProviders.get(accountId) === 'microsoft') { void syncProductivity(accountId).then(() => broadcastProductivity()).catch(() => undefined); return }
      if (!exchangeService?.hasAccount(accountId)) return
      void exchangeService.sync(accountId).catch(() => undefined).then(() => exchangeIpc?.broadcast()).catch(() => undefined)
    }
  })
  exchangeIpc = registerExchangeAccounts({
    ipcMain,
    service: requireExchangeService,
    vault: requireVault,
    worker: requireMailWorker,
    accountColor,
    accountAdded: (account) => accountProviders.set(account.id, account.provider),
    accountRemoved: (accountId) => accountProviders.delete(accountId),
    broadcast: (snapshot) => broadcast('exchange:changed', snapshot),
    productivityChanged: broadcastProductivity
  })
  directoryStore = new DirectoryStore(join(app.getPath('userData'), 'directory.sqlite'))
  const directory = new DirectoryService({
    store: directoryStore,
    accounts: async () => (await requireMailWorker().request<MailAccountSummary[]>({ type: 'accounts:list' })).filter((account) => !account.archived),
    googleToken: (accountId) => requireVault().accessToken(accountId),
    microsoftToken: (accountId) => requireVault().microsoftAccessToken(accountId),
    grantedScopes: (accountId, provider) => requireVault().grantedScopes(accountId, provider),
    ewsClient: (accountId) => ewsClientFor(requireVault().exchangeCredential(accountId)),
    authorize: async (account, scopes) => {
      const expected = { accountId: account.id, email: account.email }
      if (account.provider === 'gmail') await requireVault().authorize(expected, { additionalScopes: scopes })
      else await requireVault().authorizeMicrosoft(expected, { additionalScopes: scopes })
    },
    online: () => taskNetworkOnline && net.isOnline(),
    changed: (snapshot) => broadcast('directory:changed', snapshot),
    diagnostic: (record) => diagnostic({ ...record, component: 'provider' })
  })
  directoryService = directory
  directoryIpc = registerDirectory({ ipcMain, service: () => directory, locked: () => appLockStatus().locked })
  // Server-synchronized Notes (docs/features/notes/server-notes.md): CalDAV VJOURNAL and Exchange Notes folders.
  serverNotes = setupServerNotes({
    userData: app.getPath('userData'), ipcMain, davStore: () => davStore, davCredentials, exchangeStore: () => exchangeStore,
    exchangeEmail: (accountId) => { try { return requireVault().exchangeCredential(accountId).email } catch { return undefined } },
    ewsClient: (accountId) => ewsClientFor(requireVault().exchangeCredential(accountId)),
    localSnapshot: () => requireProductivityStore().localSnapshot(),
    saveLocal: (snapshot) => {
      requireProductivityStore().saveLocal(snapshot)
      broadcast('productivity:changed', { local: snapshot })
    },
    online: () => taskNetworkOnline && net.isOnline(), isLocked: () => appLock.locked,
    broadcast: (snapshot) => broadcast('server-notes:changed', snapshot),
    chooseVNoteFile: async (event) => {
      const owner = BrowserWindow.fromWebContents(event.sender)
      const dialogOptions: Electron.OpenDialogOptions = { title: 'Import vNote file', filters: [{ name: 'vNote files', extensions: ['vnt'] }, { name: 'All files', extensions: ['*'] }], properties: ['openFile'] }
      const result = await showOpenDialog(owner, dialogOptions)
      return result.canceled ? undefined : result.filePaths[0]
    },
    diagnostic: (record) => diagnostic({ ...record, component: 'provider' })
  })
  registerRemoteImageProtocol()
  readyToOpenWindows = true
  createWindow()
  if (pendingSpotlightId && spotlightRuntime) { const id = pendingSpotlightId; pendingSpotlightId = undefined; void spotlightRuntime.open(id).catch(() => {}) }
  void taskService.poll().catch(() => {})
  if (!hideTestWindows) createTray()
  updates = new UpdateManager(
    (status) => broadcast('app:update:status-changed', status),
    (event, message, details) => diagnostic({
      level: event.endsWith('error') ? 'error' : 'info',
      component: 'app',
      event,
      message,
      details
    })
  )
  updates.start()

  app.on('activate', () => {
    if (!windows.mainWindow) createWindow()
    else if (!hideTestWindows) windows.mainWindow.show()
  })
})

function releaseServices() {
  mailNotificationService?.clear()
  windows.markQuitting()
  stopTrayMonitor()
  if (taskPolling) clearInterval(taskPolling)
  unifiedViewsStore?.close()
  settingsSync?.close()
  calendarWeather?.close()
  calendarReminders?.close()
  taskExtras?.dispose()
  profileBackups?.stop()
  providerChatRuntime?.close()
  void chatRuntime?.dispose().catch(() => {})
  void mcpAutomation?.stop().catch(() => {})
  appleScriptAutomation?.close()
  void spotlightRuntime?.close().catch(() => {})
  void taskService?.close().catch(() => {})
  updates?.stop()
  interchangeService?.dispose()
  davIpc?.dispose()
  davStore?.close()
  davStore = null
  exchangeIpc?.dispose()
  serverNotes?.close()
  serverNotes = null
  exchangeStore?.close()
  exchangeStore = null
  directoryIpc?.dispose()
  directoryStore?.close()
  directoryStore = null
  interchangeStore?.close()
  interchangeStore = null
  invitationStore?.close()
  invitationStore = null
  meetingHosts?.close()
  meetingHosts = null
  productivityStore?.close()
  messageLocalStore?.close()
  mailTemplateStore?.close()
  diagnostic({ level: 'info', component: 'app', event: 'shutdown' })
}

// The first quit request releases the services and is held until the mail worker has flushed and its thread
// has exited (see quit-coordinator.ts). The preferences database stays open until `will-quit`, because
// closing windows still read the close-to-tray setting.
const quitCoordinator = createQuitCoordinator({
  release: releaseServices,
  closeWorker: () => mailWorker?.close(),
  quit: () => app.quit(),
  timeoutMs: MAIL_WORKER_QUIT_TIMEOUT_MS
})
app.on('before-quit', (event) => quitCoordinator.beforeQuit(event))
// electron-updater announces an install this way on every platform; that quit is never held back.
autoUpdater.on('before-quit-for-update', () => quitCoordinator.updateInstalling())

app.on('will-quit', () => {
  preferencesStore.close()
  // Only the application instance owns these; the `--mcp` bridge process must leave them alone.
  if (hasSingleInstanceLock) {
    clearTemporaryFiles(mailAttachmentTempDirectory())
    clearTemporaryFiles(taskAttachmentTempDirectory())
  }
})

process.on('unhandledRejection', (error) => diagnostic({ level: 'error', component: 'app', event: 'unhandled-rejection', message: error instanceof Error ? error.message : String(error) }))
process.on('uncaughtExceptionMonitor', (error) => diagnostic({ level: 'error', component: 'app', event: 'uncaught-exception', message: error.message, details: { stack: error.stack } }))

app.on('window-all-closed', () => {
  // A tray preference cannot keep a windowless, unreachable process alive.
  if (process.platform !== 'darwin') app.quit()
})
