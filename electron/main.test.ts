import { beforeAll, describe, expect, it, vi, type Mock } from 'vitest'
import { basename, dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const mocks = vi.hoisted(() => {
  // Native Electron objects are mocked: exercise the production window,
  // tray, and notification paths without creating any operating-system UI.
  delete process.env.AERIO_TEST_HIDDEN
  process.argv.push('--aerio-login')
  delete process.env.AERIO_CAPTURE_PATH
  delete process.env.ELECTRON_RENDERER_URL

  const ipcHandlers = new Map<string, (...args: any[]) => any>()
  const appHandlers = new Map<string, (...args: any[]) => any>()
  const protocolHandlers = new Map<string, (request: { url: string }) => Promise<Response>>()
  const windows: any[] = []
  const notifications: any[] = []
  const trays: any[] = []
  let preferencesPayload: string | undefined
  let appLockRecord: { salt: string; verifier: string } | undefined
  let accounts: any[] = [{
    id: 'a1b2', provider: 'gmail', email: 'person@example.test', displayName: 'Person', color: '#123456',
    status: 'ready', archived: false, signature: '', notifications: true, syncEnabled: true
  }]
  let workerFailure: Error | undefined
  let dialogOpenResult: any = { canceled: true, filePaths: [] }
  let dialogSaveResult: any = { canceled: true }
  let dialogMessageResult: any = { response: 1 }
  let storeSnapshot: any = { calendars: [], events: [], contacts: [], sync: [] }
  let statResult: any = { size: 12, isFile: () => true }
  let readResult: string | Buffer | Error = new Error('missing')
  let existsResult: boolean | ((path: string) => boolean) = false
  let loginEnabled = false

  class FakeWebContents {
    handlers = new Map<string, (...args: any[]) => any>()
    onceHandlers = new Map<string, (...args: any[]) => any>()
    send = vi.fn()
    setWindowOpenHandler = vi.fn((handler: (...args: any[]) => any) => { this.handlers.set('window-open', handler) })
    on = vi.fn((event: string, handler: (...args: any[]) => any) => { this.handlers.set(event, handler) })
    once = vi.fn((event: string, handler: (...args: any[]) => any) => { this.onceHandlers.set(event, handler) })
    getURL = vi.fn(() => 'file:///aerio/index.html')
    // The IPC guard trusts only the top-level frame showing the page this window was sent to.
    mainFrame = { url: 'about:blank', parent: null, frameTreeNodeId: 1 }
    capturePage = vi.fn(async () => ({ toPNG: () => Buffer.from('capture') }))
  }

  class FakeBrowserWindow {
    static getAllWindows = vi.fn(() => windows.filter((window) => !window.destroyed))
    static fromWebContents = vi.fn((sender: any) => windows.find((window) => window.webContents === sender))
    webContents = new FakeWebContents()
    handlers = new Map<string, (...args: any[]) => any>()
    onceHandlers = new Map<string, (...args: any[]) => any>()
    destroyed = false
    minimized = false
    maximized = false
    visible = true
    focused = true
    constructor(public options: any) { windows.push(this) }
    on = vi.fn((event: string, handler: (...args: any[]) => any) => { this.handlers.set(event, handler); return this })
    once = vi.fn((event: string, handler: (...args: any[]) => any) => { this.onceHandlers.set(event, handler); return this })
    loadFile = vi.fn(async (path: string) => { this.webContents.mainFrame.url = `file://${path.startsWith('/') ? '' : '/'}${path.replaceAll('\\', '/')}` })
    loadURL = vi.fn(async (url: string) => { this.webContents.mainFrame.url = url })
    isDestroyed = vi.fn(() => this.destroyed)
    isMinimized = vi.fn(() => this.minimized)
    isMaximized = vi.fn(() => this.maximized)
    isVisible = vi.fn(() => this.visible)
    isFocused = vi.fn(() => this.focused)
    minimize = vi.fn(() => { this.minimized = true })
    maximize = vi.fn(() => { this.maximized = true })
    unmaximize = vi.fn(() => { this.maximized = false })
    restore = vi.fn(() => { this.minimized = false })
    show = vi.fn(() => { this.visible = true })
    hide = vi.fn(() => { this.visible = false })
    focus = vi.fn(() => { this.focused = true })
    close = vi.fn()
    getBounds = vi.fn(() => ({ x: 10, y: 20, width: 1200, height: 800 }))
  }

  class FakeDatabaseSync {
    exec = vi.fn()
    close = vi.fn()
    prepare = vi.fn((sql: string) => ({
      get: vi.fn(() => sql.includes('SELECT payload') && preferencesPayload ? { payload: preferencesPayload } : sql.includes('SELECT salt, verifier') ? appLockRecord : undefined),
      run: vi.fn((...args: any[]) => {
        if (sql.includes('INSERT INTO app_preferences')) preferencesPayload = args[1]
        if (sql.includes('INSERT INTO app_lock')) appLockRecord = { salt: args[0], verifier: args[1] }
        if (sql.includes('DELETE FROM app_lock')) appLockRecord = undefined
      })
    }))
  }

  const vault = {
    status: vi.fn(() => ({ configured: true })), microsoftStatus: vi.fn(() => ({ configured: true })),
    configureMicrosoft: vi.fn((clientId: string) => ({ clientId })), importConfig: vi.fn(() => ({ configured: true })),
    authorize: vi.fn(async () => ({ accountId: 'abcdef', email: 'google@example.test' })),
    authorizeMicrosoft: vi.fn(async () => ({ accountId: '123456', email: 'ms@example.test', displayName: 'Microsoft Person' })),
    credential: vi.fn(() => ({ type: 'oauth', accessToken: 'token' })), accessToken: vi.fn(async () => 'google-token'),
    microsoftAccessToken: vi.fn(async () => 'microsoft-token'), hasGoogleCalendarWriteAccess: vi.fn(() => true),
    hasMicrosoftCalendarWriteAccess: vi.fn(() => true), hasGoogleContactsWriteAccess: vi.fn(() => true),
    hasMicrosoftContactsWriteAccess: vi.fn(() => true),
    remove: vi.fn(async () => undefined), imapSettings: vi.fn(() => ({ imapHost: 'imap.example.test' })),
    imapCredential: vi.fn(() => ({ provider: 'imap', email: 'imap@example.test', username: 'imap@example.test', password: 'old' })),
    storeImap: vi.fn(),
    unreadable: false, discardUnreadable: vi.fn((): string | undefined => undefined)
  }
  const worker = {
    request: vi.fn(async (command: any): Promise<any> => {
      if (workerFailure) { const error = workerFailure; workerFailure = undefined; throw error }
      switch (command.type) {
        case 'accounts:list': return accounts
        case 'mail:thread': return { accountId: command.payload.accountId, id: command.payload.threadId, subject: 'Test conversation', messages: [] }
        case 'drafts:list': return [{ id: 'draft-1', attachmentPaths: ['C:\\approved.txt'] }]
        case 'drafts:get': return { id: command.payload.id, attachmentPaths: ['C:\\approved-get.txt'] }
        case 'drafts:stage-message-attachments': return [{ path: 'C:\\staged.txt', name: 'staged.txt', size: 1 }]
        case 'diagnostics:health': return { integrity: 'ok' }
        default: return { command: command.type, payload: command.payload }
      }
    }),
    close: vi.fn(async () => undefined)
  }
  let workerEvent: ((event: any) => void) | undefined
  let workerLifecycle: ((event: any) => void) | undefined
  const MailWorkerClient = vi.fn(function (_path: string, _credential: any, event: (value: any) => void, _openPgp?: unknown, options?: { onLifecycle?: (event: any) => void }) {
    workerEvent = event
    workerLifecycle = options?.onLifecycle
    return worker
  })

  const store = {
    snapshot: vi.fn(() => storeSnapshot), localSnapshot: vi.fn(() => ({ tasks: [], notes: [] })), saveLocal: vi.fn(),
    accountData: vi.fn(() => ({ calendars: [], events: [], contacts: [] })), checkpoints: vi.fn(() => ({})),
    setSyncing: vi.fn(), setError: vi.fn(), replaceAccount: vi.fn((_id: string, _provider: string, data: any) => {
      storeSnapshot = { ...storeSnapshot, ...data }
    }), removeAccount: vi.fn(), upsertEvent: vi.fn(), deleteEvent: vi.fn(), upsertContact: vi.fn(), deleteContact: vi.fn(), upsertContactGroup: vi.fn(), deleteContactGroup: vi.fn(), close: vi.fn()
  }
  const google = {
    sync: vi.fn(async () => ({ calendars: [], events: [], contacts: [], checkpoints: { contacts: 'google-token' } })),
    createEvent: vi.fn(async (_calendar: any, input: any) => ({ ...input, accountId: 'a1b2', provider: 'gmail', remoteId: 'remote', readOnly: false })),
    updateEvent: vi.fn(async (_calendar: any, _current: any, input: any) => ({ ...input, accountId: 'a1b2', provider: 'gmail', remoteId: 'remote', readOnly: false })),
    deleteEvent: vi.fn(async () => undefined),
    updateEventSeries: vi.fn(async () => undefined),
    deleteEventSeries: vi.fn(async () => undefined),
    createContact: vi.fn(async (input: any) => ({ ...input, id: 'a1b2:google-contact:people/new', accountId: 'a1b2', provider: 'gmail', remoteId: 'people/new', readOnly: false })),
    updateContact: vi.fn(async (_current: any, input: any) => ({ ...input, accountId: 'a1b2', provider: 'gmail', remoteId: 'people/existing', readOnly: false })),
    deleteContact: vi.fn(async () => undefined),
    useContactGroups: vi.fn(),
    createContactGroup: vi.fn(async (name: string) => ({ id: 'abcdef:google-group:contactGroups/new', remoteId: 'contactGroups/new', accountId: 'abcdef', provider: 'gmail', name, system: false, readOnly: false })),
    renameContactGroup: vi.fn(async (group: any, name: string) => ({ ...group, name })),
    deleteContactGroup: vi.fn(async () => undefined),
    modifyContactGroupMembers: vi.fn(async (_group: any, add: any[]) => ({ contacts: add.map((contact) => ({ ...contact, groupIds: ['contactGroups/team'], groups: ['Team'] })), skipped: 0 }))
  }
  const microsoft = {
    sync: vi.fn(async () => ({ calendars: [], events: [], contacts: [], checkpoints: { contacts: 'microsoft-token' } })),
    createEvent: vi.fn(async (_calendar: any, input: any) => ({ ...input, accountId: '123456', provider: 'microsoft', remoteId: 'remote', readOnly: false })),
    updateEvent: vi.fn(async (_calendar: any, _current: any, input: any) => ({ ...input, accountId: '123456', provider: 'microsoft', remoteId: 'remote', readOnly: false })),
    deleteEvent: vi.fn(async () => undefined),
    createContact: vi.fn(async (input: any) => ({ ...input, id: '123456:microsoft-contact:new', accountId: '123456', provider: 'microsoft', remoteId: 'new', readOnly: false })),
    updateContact: vi.fn(async (_current: any, input: any) => ({ ...input, accountId: '123456', provider: 'microsoft', remoteId: 'existing', readOnly: false })),
    deleteContact: vi.fn(async () => undefined)
  }
  const updateManager = {
    status: vi.fn(() => ({ phase: 'idle', currentVersion: '0.4.0' })), check: vi.fn(async () => ({ phase: 'current' })),
    download: vi.fn(async () => ({ phase: 'ready' })), install: vi.fn(), start: vi.fn(), stop: vi.fn()
  }
  const taskService = {
    createList: vi.fn(async () => ({})), renameList: vi.fn(async () => ({})), deleteList: vi.fn(async () => ({})), resolveList: vi.fn(async () => ({})),
    exportBackup: vi.fn(async () => ({ format: 'aerio-provider-tasks', schemaVersion: 1, exportedAt: '2026-10-01T10:00:00Z', accounts: [], entities: [], operations: [], occurrences: [], resolutions: [] })),
    restoreBackup: vi.fn(async () => ({ lists: [], tasks: [], remoteTasks: [], operations: [], accounts: [] })),
    snapshot: vi.fn(async () => ({ lists: [], tasks: [], operations: [], accounts: [] })),
    sync: vi.fn(async () => ({ lists: [], tasks: [], operations: [], accounts: [] })),
    create: vi.fn(async () => ({})), update: vi.fn(async () => ({})), delete: vi.fn(async () => ({})),
    move: vi.fn(async () => ({})), setLocal: vi.fn(async () => ({})), undo: vi.fn(async () => ({})), resolve: vi.fn(async () => ({})),
    flush: vi.fn(async () => {}), poll: vi.fn(async () => {}), accountChanged: vi.fn(async () => {}), stopAccount: vi.fn(async () => {}), removeAccount: vi.fn(async () => {}), resumeAccount: vi.fn(), close: vi.fn(async () => {})
  }
  const diagnosticLogger = { log: vi.fn(), exportBundle: vi.fn() }
  const imapClient = { verify: vi.fn(async () => undefined) }
  const image = {
    isEmpty: vi.fn(() => false), getSize: vi.fn(() => ({ width: 512, height: 256 })),
    resize: vi.fn(() => image), toDataURL: vi.fn(() => 'data:image/png;base64,AA=='), toPNG: vi.fn(() => Buffer.from('png')),
    setTemplateImage: vi.fn()
  }

  return {
    ipcHandlers, appHandlers, protocolHandlers, windows, notifications, trays, FakeBrowserWindow, FakeDatabaseSync,
    setLinuxLoginItem: vi.fn(),
    linuxTrayHostAvailable: vi.fn(async () => true),
    vault, worker, openPgp: { lock: vi.fn(), protect: vi.fn() }, assertOpenPgpSendable: vi.fn(async () => undefined), smime: { lock: vi.fn(), protect: vi.fn() }, assertSmimeSendable: vi.fn(async () => undefined), MailWorkerClient, store, google, microsoft, updateManager, taskService, diagnosticLogger, imapClient, image,
    get accounts() { return accounts }, set accounts(value: any[]) { accounts = value },
    failWorker(error: Error) { workerFailure = error }, emitWorker(event: any) { workerEvent?.(event) },
    emitWorkerLifecycle(event: any) { if (!workerLifecycle) throw new Error('The mail worker client was created without onLifecycle'); workerLifecycle(event) },
    setOpenResult(value: any) { dialogOpenResult = value }, setSaveResult(value: any) { dialogSaveResult = value },
    setMessageResult(value: any) { dialogMessageResult = value },
    autoUpdaterHandlers: new Map<string, (...args: any[]) => any>(),
    setStoreSnapshot(value: any) { storeSnapshot = value },
    setStatResult(value: any) { statResult = value },
    setReadResult(value: string | Buffer | Error) { readResult = value },
    setExistsResult(value: boolean | ((path: string) => boolean)) { existsResult = value },
    app: {
      isPackaged: false, setPath: vi.fn(), relaunch: vi.fn(), exit: vi.fn(), requestSingleInstanceLock: vi.fn(() => true), quit: vi.fn(), setAppUserModelId: vi.fn(),
      getPath: vi.fn(() => process.platform === 'win32' ? 'C:\\aerio-test' : '/tmp/aerio-test'), getAppPath: vi.fn(() => process.platform === 'win32' ? 'C:\\aerio' : '/tmp/aerio'), getVersion: vi.fn(() => '0.4.0'),
      on: vi.fn((event: string, handler: (...args: any[]) => any) => { appHandlers.set(event, handler) }),
      whenReady: vi.fn(() => Promise.resolve()), setLoginItemSettings: vi.fn((settings: { openAtLogin: boolean }) => { loginEnabled = settings.openAtLogin }),
      getLoginItemSettings: vi.fn(() => ({ openAtLogin: loginEnabled, status: loginEnabled ? 'enabled' : 'not-registered', wasOpenedAtLogin: false }))
    },
    ipcMain: { handle: vi.fn((channel: string, handler: (...args: any[]) => any) => ipcHandlers.set(channel, handler)) },
    dialog: {
      showErrorBox: vi.fn(), showOpenDialog: vi.fn(async () => dialogOpenResult), showSaveDialog: vi.fn(async () => dialogSaveResult),
      showMessageBox: vi.fn(async (..._args: any[]) => dialogMessageResult)
    },
    protocol: {
      registerSchemesAsPrivileged: vi.fn(),
      handle: vi.fn((scheme: string, handler: (request: { url: string }) => Promise<Response>) => protocolHandlers.set(scheme, handler))
    },
    shell: { openExternal: vi.fn(async () => undefined), openPath: vi.fn(async () => '') },
    nativeImage: { createFromPath: vi.fn(() => image), createFromBuffer: vi.fn(() => image), createEmpty: vi.fn(() => image) },
    Notification: class {
      static isSupported: Mock<() => boolean> = vi.fn(() => true)
      handlers = new Map<string, (...args: any[]) => any>()
      on = vi.fn((event: string, handler: (...args: any[]) => any) => { this.handlers.set(event, handler) })
      show = vi.fn()
      constructor(public options: any) { notifications.push(this) }
    },
    Menu: { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn((template: any[]) => template) },
    Tray: class {
      handlers = new Map<string, (...args: any[]) => any>()
      setToolTip = vi.fn(); setContextMenu = vi.fn()
      isDestroyed = vi.fn(() => false); destroy = vi.fn()
      on = vi.fn((event: string, handler: (...args: any[]) => any) => { this.handlers.set(event, handler) })
      constructor() { trays.push(this) }
    },
    fs: {
      existsSync: vi.fn((path: string) => typeof existsResult === 'function' ? existsResult(path) : existsResult), mkdirSync: vi.fn(), renameSync: vi.fn(),
      readdirSync: vi.fn((_path: string): string[] => []), lstatSync: vi.fn((_path: string) => ({ mtimeMs: Date.now() })), rmSync: vi.fn(),
      copyFileSync: vi.fn(), unlinkSync: vi.fn(),
      readFileSync: vi.fn(() => { if (readResult instanceof Error) throw readResult; return readResult }),
      statSync: vi.fn(() => { if (statResult instanceof Error) throw statResult; return statResult }), writeFileSync: vi.fn()
    },
    lookup: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]),
    net: { fetch: vi.fn(async () => new Response(Uint8Array.from([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/png' } })) },
    validateImap: vi.fn((input: any) => input)
  }
})

vi.mock('electron', () => ({
  autoUpdater: { on: vi.fn((event: string, handler: (...args: any[]) => any) => { mocks.autoUpdaterHandlers.set(event, handler) }) },
  app: mocks.app, BrowserWindow: mocks.FakeBrowserWindow, dialog: mocks.dialog, ipcMain: mocks.ipcMain,
  Menu: mocks.Menu, nativeImage: mocks.nativeImage, net: mocks.net, Notification: mocks.Notification,
  protocol: mocks.protocol, shell: mocks.shell, Tray: mocks.Tray,
  safeStorage: { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'basic_text', encryptString: (value: string) => Buffer.from(value), decryptString: (value: Buffer) => value.toString() }
}))
vi.mock('node:fs', () => mocks.fs)
vi.mock('node:dns/promises', () => ({ lookup: mocks.lookup }))
vi.mock('node:sqlite', () => ({ DatabaseSync: mocks.FakeDatabaseSync }))
vi.mock('./platform/linux-login', () => ({ setLinuxLoginItem: mocks.setLinuxLoginItem }))
vi.mock('./platform/tray-availability', () => ({ linuxTrayHostAvailable: mocks.linuxTrayHostAvailable }))
vi.mock('./mail/providers/oauth-vault', () => ({ OAuthVault: vi.fn(function () { return mocks.vault }) }))
vi.mock('./mail/worker/worker-client', () => ({ MailWorkerClient: mocks.MailWorkerClient }))
vi.mock('./mail/ai/ai-assistant', () => ({ AiAssistantStore: vi.fn(), registerAiAssistant: vi.fn() }))
vi.mock('./network-proxy/network-proxy', () => ({ initializeNetworkProxy: vi.fn(async () => ({ mode: 'system', server: '', bypass: '' })), fetchWithNetworkProxy: (...args: any[]) => (mocks.net.fetch as any)(...args) }))
vi.mock('./mail/openpgp/openpgp-keyring', () => ({ OpenPgpKeyring: vi.fn(function () { return mocks.openPgp }) }))
vi.mock('./mail/openpgp/openpgp-ipc', () => ({ registerOpenPgp: vi.fn(), assertOpenPgpSendable: mocks.assertOpenPgpSendable }))
vi.mock('./mail/smime/smime-store', () => ({ SmimeStore: vi.fn(function () { return mocks.smime }) }))
vi.mock('./mail/smime/smime-ipc', () => ({ registerSmime: vi.fn(), assertSmimeSendable: mocks.assertSmimeSendable, protectOutgoingMessage: vi.fn() }))
vi.mock('./mail/providers/imap-client', () => ({ ImapSmtpClient: vi.fn(function () { return mocks.imapClient }) }))
vi.mock('./mail/providers/provider-presets', () => ({ PROVIDER_PRESETS: [{ id: 'gmail' }], validateImapAccount: mocks.validateImap }))
vi.mock('./app/diagnostics', () => ({ DiagnosticLogger: vi.fn(function () { return mocks.diagnosticLogger }) }))
vi.mock('./app/update-manager', () => ({ UpdateManager: vi.fn(function () { return mocks.updateManager }) }))
vi.mock('./productivity/store', () => ({ ProductivityStore: vi.fn(function () { return mocks.store }) }))
vi.mock('./productivity/tasks/task-service', () => ({ TaskService: vi.fn(function () { return mocks.taskService }) }))
vi.mock('./productivity/google-connector', () => ({ GoogleProductivityConnector: vi.fn(function () { return mocks.google }) }))
vi.mock('./productivity/microsoft-connector', () => ({ MicrosoftProductivityConnector: vi.fn(function () { return mocks.microsoft }) }))
const davMocks = vi.hoisted(() => ({
  store: { close: vi.fn() },
  service: { hasAccount: vi.fn(() => false) },
  ipc: { broadcast: vi.fn(), flushNow: vi.fn(async () => undefined), dispose: vi.fn() }
}))
vi.mock('./productivity/dav/dav-store', () => ({ DavStore: vi.fn(function () { return davMocks.store }) }))
vi.mock('./productivity/dav/dav-service', () => ({ DavService: vi.fn(function () { return davMocks.service }) }))
vi.mock('./productivity/dav/dav-ipc', () => ({ registerDavAccounts: vi.fn(() => davMocks.ipc) }))
const meetingMocks = vi.hoisted(() => ({
  coordinator: {
    prepare: vi.fn(async (_calendar: unknown, event: unknown) => ({ event })),
    finish: vi.fn((_prepared: unknown, saved: unknown) => saved),
    settle: vi.fn(async () => undefined),
    decorate: vi.fn((events: unknown[]) => events),
    eventDeleted: vi.fn(async () => undefined)
  }
}))
vi.mock('./productivity/meetings/meeting-host-ipc', () => ({ initializeMeetingHosts: vi.fn(() => ({ coordinator: meetingMocks.coordinator, vault: {}, close: vi.fn() })) }))
const exchangeMocks = vi.hoisted(() => ({
  store: { close: vi.fn() },
  service: { hasAccount: vi.fn((_id: string): boolean => false), occurrenceTarget: vi.fn((_id: string): unknown => undefined), markNeedsAuth: vi.fn(), removeAccount: vi.fn() },
  ipc: { broadcast: vi.fn(), flushNow: vi.fn(async () => undefined), dispose: vi.fn() }
}))
vi.mock('./exchange/exchange-store', () => ({ ExchangeStore: vi.fn(function () { return exchangeMocks.store }) }))
vi.mock('./exchange/exchange-productivity', () => ({ ExchangeProductivityService: vi.fn(function () { return exchangeMocks.service }) }))
vi.mock('./exchange/exchange-ipc', () => ({ registerExchangeAccounts: vi.fn(() => exchangeMocks.ipc) }))
const serverNotesMocks = vi.hoisted(() => ({ setup: { service: { localSaved: vi.fn() }, ipc: {}, removeAccount: vi.fn(), close: vi.fn() } }))
vi.mock('./productivity/notes/server-notes-setup', () => ({ setupServerNotes: vi.fn(() => serverNotesMocks.setup) }))
const chatMocks = vi.hoisted(() => {
  const gate = { enabled: false, preview: false, checks: [], sdkVersion: 'matrix-js-sdk 45.2.0', message: 'Chat stays unavailable until these checks pass: two-device interoperability.' }
  const service = { timeline: vi.fn(() => ({ items: [] })), snapshot: vi.fn(() => ({ gate: { ...gate, enabled: true }, accounts: [], rooms: [], verifications: [] })) }
  const runtime = {
    current: undefined as undefined | typeof service,
    service: vi.fn(() => runtime.current),
    snapshot: vi.fn(() => ({ gate, accounts: [], rooms: [], verifications: [] })),
    isServiceSender: vi.fn((id: number) => id === 9999),
    lockChanged: vi.fn(), networkChanged: vi.fn(), dispose: vi.fn(async () => {})
  }
  return { gate, service, runtime, initializeChat: vi.fn((_options: any) => runtime) }
})
vi.mock('./chat/chat-main', () => ({ initializeChat: chatMocks.initializeChat }))
const mcpMocks = vi.hoisted(() => {
  const runtime = { lockChanged: vi.fn(), stop: vi.fn(async () => {}) }
  return { runtime, register: vi.fn((_options: any) => runtime) }
})
vi.mock('./mcp/automation-ipc', () => ({ registerMcpAutomation: mcpMocks.register }))
const templateMocks = vi.hoisted(() => {
  const prepared = { count: 1, commit: vi.fn(), rollback: vi.fn() }
  const backup = { format: 'aerio-mail-templates', schemaVersion: 1, exportedAt: '2026-10-01T00:00:00Z', templates: [], attachments: [] }
  const template = { id: 'template', kind: 'template', name: 'T', subject: '', html: '', text: '', attachments: [{ id: 'f', name: 'f.txt', size: 1, path: 'C:/aerio/template-attachments/f.txt' }], createdAt: '', updatedAt: '' }
  return {
    backup, prepared, template,
    store: {
      cleanupOrphanedFiles: vi.fn(), close: vi.fn(), list: vi.fn(() => [template]), save: vi.fn((input: any) => ({ ...template, ...input })), delete: vi.fn(),
      markUsed: vi.fn(() => template), exportBackup: vi.fn(() => backup), restore: vi.fn(() => 1), prepareRestore: vi.fn(() => prepared)
    }
  }
})
vi.mock('./mail/compose/template-store', () => ({
  MailTemplateStore: vi.fn(function () { return templateMocks.store }),
  parseMailTemplateBackup: (value: any) => value?.format === 'aerio-mail-templates' ? value : undefined
}))

const event = () => {
  const sender = mocks.windows[0]?.webContents ?? {}
  return { sender, senderFrame: sender.mainFrame }
}
const invoke = (channel: string, ...args: any[]) => {
  const handler = mocks.ipcHandlers.get(channel)
  if (!handler) throw new Error(`Missing IPC handler: ${channel}`)
  return handler(event(), ...args)
}
// A trusted renderer whose BrowserWindow can no longer be resolved, to reach the ownerless dialog paths.
const invokeOwnerless = (channel: string, ...args: any[]) => {
  mocks.FakeBrowserWindow.fromWebContents.mockReturnValueOnce(undefined)
  return invoke(channel, ...args)
}

describe('Electron main process', { concurrent: false }, () => {
  beforeAll(async () => {
    mocks.setExistsResult((path) => path.endsWith('icon.png') || path.endsWith('trayTemplate.png'))
    await import('./main')
    await vi.waitFor(() => expect(mocks.ipcHandlers.size).toBeGreaterThan(40))
    process.argv.splice(process.argv.indexOf('--aerio-login'), 1)
  })

  it('boots storage, mail, updates, a secured renderer window, and the remote-image protocol', async () => {
    expect(mocks.app.requestSingleInstanceLock).toHaveBeenCalledOnce()
    const profileRoot = process.platform === 'win32' ? 'C:\\aerio-test' : '/tmp/aerio-test'
    expect(mocks.app.setPath).toHaveBeenCalledWith('userData', profileRoot)
    expect(mocks.app.setPath).toHaveBeenCalledWith('sessionData', profileRoot)
    expect(mocks.app.requestSingleInstanceLock.mock.invocationCallOrder[0]).toBeLessThan(mocks.app.setPath.mock.invocationCallOrder[0])
    expect(mocks.MailWorkerClient).toHaveBeenCalledOnce()
    expect(mocks.worker.request).toHaveBeenCalledWith(expect.objectContaining({ type: 'initialize' }))
    expect(mocks.updateManager.start).toHaveBeenCalledOnce()
    expect(mocks.windows).toHaveLength(1)
    const window = mocks.windows[0]
    window.handlers.get('ready-to-show')?.()
    expect(window.show).toHaveBeenCalledOnce()
    expect(window.minimize).toHaveBeenCalledOnce()
    window.restore()
    expect(mocks.trays).toHaveLength(1)
    expect(mocks.trays[0].setToolTip).toHaveBeenCalledWith('Aerio')
    expect(mocks.windows[0].options.webPreferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false })
    expect(mocks.protocolHandlers.has('aerio-image')).toBe(true)
    expect(await invoke('preferences:load')).toMatchObject({ schemaVersion: 1, settings: { theme: 'system' } })
    // Attachments left in the temporary folders by an earlier session are swept at startup.
    expect(mocks.fs.readdirSync).toHaveBeenCalledWith(join(tmpdir(), 'aerio-attachments'))
    expect(mocks.fs.readdirSync).toHaveBeenCalledWith(join(mocks.app.getPath(), 'aerio-task-attachments'))
    expect(mocks.fs.rmSync).not.toHaveBeenCalled()
  })

  it('exposes provider task IPC and rejects malformed identities before calling the service', async () => {
    expect(await invoke('tasks:snapshot')).toMatchObject({ lists: [], tasks: [], operations: [], accounts: [] })
    await invoke('tasks:sync', 'a1b2')
    expect(mocks.taskService.sync).toHaveBeenCalledWith('a1b2')
    await invoke('tasks:create', 'a1b2', 'list', { title: 'Task', completed: false }, 'parent')
    expect(mocks.taskService.create).toHaveBeenCalledWith('a1b2', 'list', { title: 'Task', completed: false }, 'parent', undefined)
    await invoke('tasks:update', 'task', { completed: true })
    await invoke('tasks:resolve', 'operation', { action: 'discard' })
    expect(mocks.taskService.update).toHaveBeenCalledWith('task', { completed: true }, undefined)
    expect(mocks.taskService.resolve).toHaveBeenCalledWith('operation', { action: 'discard' })
    await invoke('tasks:list:create', 'a1b2', 'New list')
    await invoke('tasks:list:rename', 'list', 'Renamed')
    await invoke('tasks:list:delete', 'list')
    await invoke('tasks:list:resolve', 'list-operation', { action: 'discard' })
    expect(mocks.taskService.createList).toHaveBeenCalledWith('a1b2', 'New list')
    expect(mocks.taskService.renameList).toHaveBeenCalledWith('list', 'Renamed')
    expect(mocks.taskService.deleteList).toHaveBeenCalledWith('list')
    expect(mocks.taskService.resolveList).toHaveBeenCalledWith('list-operation', { action: 'discard' })
    expect(() => invoke('tasks:sync', null)).toThrow('Invalid task identity')
    expect(() => invoke('tasks:delete', '')).toThrow('Invalid task identity')
    expect(() => invoke('tasks:move', 'task', {})).toThrow('Invalid task identity')
    expect(() => invoke('mail:network', 'online')).toThrow('Invalid network state')
  })

  it('exports and validates connected-task backups independently of local productivity data', async () => {
    mocks.setSaveResult({ canceled: false, filePath: 'C:\\backup\\tasks.json' })
    expect(await invoke('tasks:export')).toEqual({ savedPath: 'C:\\backup\\tasks.json' })
    const write = mocks.fs.writeFileSync.mock.calls.find((call) => call[0] === 'C:\\backup\\tasks.json')!
    const backup = JSON.parse(String(write[1]))
    expect(backup).toMatchObject({ format: 'aerio-provider-tasks', schemaVersion: 1 })
    mocks.setOpenResult({ canceled: false, filePaths: ['C:\\backup\\tasks.json'] })
    mocks.setStatResult({ size: 100, isFile: () => true })
    mocks.setReadResult(JSON.stringify(backup))
    expect(await invoke('tasks:import')).toMatchObject({ lists: [], tasks: [], accounts: [] })
    expect(mocks.taskService.restoreBackup).toHaveBeenCalledWith(backup)
    mocks.setReadResult(JSON.stringify({ ...backup, accessToken: 'forbidden-field' }))
    await expect(invoke('tasks:import')).rejects.toThrow('invalid or unsupported')
    mocks.setReadResult('{bad json')
    await expect(invoke('tasks:import')).rejects.toThrow('not a readable')
    mocks.setStatResult({ size: 151 * 1024 * 1024, isFile: () => true })
    await expect(invoke('tasks:import')).rejects.toThrow('smaller than 150 MB')
    mocks.setSaveResult({ canceled: true }); mocks.setOpenResult({ canceled: true, filePaths: [] })
    expect(await invoke('tasks:export')).toEqual({})
    expect(await invoke('tasks:import')).toBeUndefined()
    mocks.setStatResult({ size: 12, isFile: () => true }); mocks.setReadResult(new Error('missing'))
  })

  it('wires Chat behind its gate with lock, network, sender and quit handling', async () => {
    expect(mocks.protocol.registerSchemesAsPrivileged).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ scheme: 'aerio-chat-service', privileges: expect.objectContaining({ secure: true, standard: true }) })]))
    const options = chatMocks.initializeChat.mock.calls[0][0]
    expect(options).toMatchObject({ quietNotifications: false })
    expect(options.isLocked()).toBe(false)
    // Closed gate: the snapshot carries only the diagnostic and commands are refused with it.
    expect(await invoke('chat:snapshot')).toMatchObject({ gate: { enabled: false }, accounts: [], rooms: [] })
    expect(() => invoke('chat:timeline', 'account', 'room')).toThrow(/Chat stays unavailable/)
    chatMocks.runtime.current = chatMocks.service
    invoke('chat:timeline', 'account', '!room:example.org')
    expect(chatMocks.service.timeline).toHaveBeenCalledWith('account', '!room:example.org')
    expect(() => invoke('chat:timeline', 'account', 42)).toThrow(/Invalid chat identifier/)
    // The hidden chat service can never drive renderer commands.
    expect(() => mocks.ipcHandlers.get('chat:snapshot')!({ sender: { id: 9999 }, senderFrame: { url: 'aerio-chat-service://app/index.html', parent: null } })).toThrow(/untrusted window/)
    invoke('app-lock:enable', 'chat lock fixture passphrase')
    invoke('app-lock:lock')
    expect(chatMocks.runtime.lockChanged).toHaveBeenLastCalledWith(true)
    expect(options.isLocked()).toBe(true)
    expect(() => invoke('chat:timeline', 'account', '!room:example.org')).toThrow(/Unlock Aerio/)
    invoke('app-lock:unlock', 'chat lock fixture passphrase')
    expect(chatMocks.runtime.lockChanged).toHaveBeenLastCalledWith(false)
    invoke('app-lock:disable', 'chat lock fixture passphrase')
    await invoke('mail:network', false)
    await invoke('mail:network', true)
    expect(chatMocks.runtime.networkChanged).toHaveBeenCalledTimes(2)
    chatMocks.runtime.current = undefined
  })

  it('wires external automation (MCP) to the app lock, draft validation, and the protected send path', async () => {
    expect(mocks.app.requestSingleInstanceLock).toHaveBeenCalledOnce()
    const profileRoot = process.platform === 'win32' ? 'C:\\aerio-test' : '/tmp/aerio-test'
    expect(mocks.app.setPath).toHaveBeenCalledWith('userData', profileRoot)
    expect(mocks.app.setPath).toHaveBeenCalledWith('sessionData', profileRoot)
    expect(mocks.app.requestSingleInstanceLock.mock.invocationCallOrder[0]).toBeLessThan(mocks.app.setPath.mock.invocationCallOrder[0])
    const options = mcpMocks.register.mock.calls[0][0]
    expect(options.userData).toBe(mocks.app.getPath())
    expect(options.launch).toEqual({ command: 'node', args: [expect.stringMatching(/dist-electron[\\/]mcp[\\/]bridge\.js$/)] })
    expect(options.isLocked()).toBe(false)
    invoke('app-lock:enable', 'mcp lock fixture passphrase')
    invoke('app-lock:lock')
    expect(options.isLocked()).toBe(true)
    expect(mcpMocks.runtime.lockChanged).toHaveBeenCalled()
    expect(() => options.openMessage({ source: 'connected', accountId: 'a1b2', threadId: 'thread', title: 'Locked' })).toThrow(/Unlock Aerio/)
    invoke('app-lock:unlock', 'mcp lock fixture passphrase')
    invoke('app-lock:disable', 'mcp lock fixture passphrase')
    const draft = { id: 'mcp-draft', accountId: 'a1b2', to: ['reader@example.test'], cc: [], bcc: [], subject: 'Hello', text: 'Body', attachmentPaths: [] as string[] }
    expect(() => options.validateDraft({ ...draft, attachmentPaths: ['C:\\mcp-unapproved.txt'] })).toThrow(/not selected through Aerio/)
    options.approveAttachmentPaths(['C:\\mcp-approved.txt'])
    expect(options.validateDraft({ ...draft, attachmentPaths: ['C:\\mcp-approved.txt'] })).toMatchObject({ attachmentPaths: ['C:\\mcp-approved.txt'] })
    expect(() => options.sendDraft({ ...draft, to: ['unfinished'] })).toThrow(/Finish or correct/)
    mocks.assertOpenPgpSendable.mockClear()
    mocks.assertSmimeSendable.mockClear()
    mocks.worker.request.mockClear()
    await options.sendDraft(draft)
    expect(mocks.assertOpenPgpSendable).toHaveBeenCalledWith(mocks.openPgp, mocks.worker, expect.objectContaining({ id: 'mcp-draft' }))
    expect(mocks.assertSmimeSendable).toHaveBeenCalledWith(mocks.smime, mocks.worker, expect.objectContaining({ id: 'mcp-draft' }))
    expect(mocks.worker.request).toHaveBeenCalledWith(expect.objectContaining({ type: 'drafts:send', payload: expect.objectContaining({ id: 'mcp-draft' }) }))
    // A protection failure keeps the draft out of the Outbox, exactly like the renderer's send.
    mocks.assertSmimeSendable.mockRejectedValueOnce(new Error('No S/MIME certificate for: reader@example.test.'))
    mocks.worker.request.mockClear()
    await expect(options.sendDraft({ ...draft, smime: { sign: true } })).rejects.toThrow(/No S\/MIME certificate/)
    expect(mocks.worker.request).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'drafts:send' }))
    options.changed({ listening: true })
    expect(mocks.windows[0].webContents.send).toHaveBeenCalledWith('mcp:changed', { listening: true })
    options.diagnostic('info', 'mcp-tool-call', { tool: 'list_accounts' })
    expect(mocks.diagnosticLogger.log).toHaveBeenCalledWith(expect.objectContaining({ level: 'info', component: 'app', event: 'mcp-tool-call', details: { tool: 'list_accounts' } }))
  })

  it('validates and saves preferences and local productivity data', async () => {
    const preferences = { schemaVersion: 1 as const, settings: { theme: 'dark', density: 'compact', closeToTray: false, notifications: true, startModule: 'calendar' } }
    expect(invoke('preferences:save', preferences)).toHaveProperty('savedAt')
    expect(await invoke('preferences:load')).toMatchObject(preferences)
    expect(() => invoke('preferences:save', { settings: { theme: 'ultraviolet' } })).toThrow(/invalid/)

    await invoke('productivity:local-save', {
      tasks: [{ id: 'task', listId: 'Today', title: 'Test', priority: 'normal', completed: false, subtasks: [] }],
      notes: [{ id: 'note', folder: 'Notes', title: 'Note', content: 'Body', tags: [], pinned: false, archived: false, updatedAt: '2026-08-08T10:00:00Z' }]
    })
    expect(mocks.store.saveLocal).toHaveBeenCalled()
    expect(() => invoke('productivity:local-save', { tasks: 'bad', notes: [] })).toThrow(/invalid/)
    expect(() => invoke('productivity:sync', '')).toThrow(/valid account/)
    await expect(invoke('productivity:sync', 'a1b2')).resolves.toMatchObject({ calendars: [] })
    expect(mocks.google.sync).toHaveBeenCalledWith({ calendars: [], events: [], contacts: [] }, {})
    expect(mocks.store.replaceAccount).toHaveBeenCalledWith('a1b2', 'gmail', expect.any(Object), { contacts: 'google-token' })
    expect(invoke('productivity:snapshot')).toBe(mocks.store.snapshot())
    expect(invoke('productivity:local-snapshot')).toEqual({ tasks: [], notes: [] })
  })

  it('enables, locks, unlocks, and disables the local app lock', () => {
    expect(invoke('app-lock:status')).toEqual({ enabled: false, locked: false })
    expect(() => invoke('app-lock:enable', 'short')).toThrow(/8 to 256/)
    expect(invoke('app-lock:enable', 'correct horse battery staple')).toEqual({ enabled: true, locked: false })
    expect(invoke('app-lock:lock')).toEqual({ enabled: true, locked: true })
    // Locking also drops every cached OpenPGP passphrase.
    expect(mocks.openPgp.lock).toHaveBeenCalled()
    expect(mocks.smime.lock).toHaveBeenCalled()
    expect(mocks.windows[0].webContents.send).toHaveBeenCalledWith('app-lock:status-changed', { enabled: true, locked: true })
    expect(() => invoke('window:open-message', { source: 'connected', accountId: 'a1b2', threadId: 'thread', title: 'Locked' })).toThrow(/Unlock Aerio/)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    for (let attempt = 0; attempt < 5; attempt += 1) expect(() => invoke('app-lock:unlock', 'wrong passphrase')).toThrow(/incorrect/)
    expect(() => invoke('app-lock:unlock', 'correct horse battery staple')).toThrow(/Too many attempts/)
    expect(() => invoke('app-lock:disable', 'correct horse battery staple')).toThrow(/Too many attempts/)
    clock.mockReturnValue(1_029_999)
    expect(() => invoke('app-lock:unlock', 'correct horse battery staple')).toThrow(/1 seconds/)
    expect(invoke('app-lock:status')).toEqual({ enabled: true, locked: true })
    clock.mockReturnValue(1_030_000)
    expect(invoke('app-lock:unlock', 'correct horse battery staple')).toEqual({ enabled: true, locked: false })
    // Successful authentication clears the previous failed-attempt count.
    invoke('app-lock:lock')
    for (let attempt = 0; attempt < 4; attempt += 1) expect(() => invoke('app-lock:unlock', 'wrong passphrase')).toThrow(/incorrect/)
    expect(invoke('app-lock:unlock', 'correct horse battery staple')).toEqual({ enabled: true, locked: false })
    clock.mockRestore()
    expect(() => invoke('app-lock:disable', 'wrong passphrase')).toThrow(/incorrect/)
    expect(invoke('app-lock:disable', 'correct horse battery staple')).toEqual({ enabled: false, locked: false })
  })

  it('rejects every unsafe preference and local-data shape while preserving valid profile fields', () => {
    const base = { theme: 'system', density: 'comfortable', closeToTray: true, notifications: true, startModule: 'mail' }
    for (const settings of [
      null, { ...base, density: 'wide' }, { ...base, closeToTray: 'yes' }, { ...base, notifications: 1 },
      { ...base, startModule: 'weather' }, { ...base, profile: null }, { ...base, profile: { displayName: 123 } }
    ]) expect(() => invoke('preferences:save', { schemaVersion: 1, settings })).toThrow(/invalid/)
    const profile = { ...base, profile: { displayName: 'Aerio User', email: 'person@example.test', avatarDataUrl: 'data:image/png;base64,AA==' } }
    expect(invoke('preferences:save', { schemaVersion: 1, settings: profile })).toHaveProperty('savedAt')
    for (const snapshot of [
      null, { tasks: [], notes: 'bad' }, { tasks: [{ id: 1, title: 'Task' }], notes: [] },
      { tasks: [], notes: [{ id: 'note', title: 'Note' }] }
    ]) expect(() => invoke('productivity:local-save', snapshot)).toThrow(/invalid/)
  })

  it('routes standard account, message, action, rule, sync, and diagnostics commands', async () => {
    expect(await invoke('gmail:credentials:status')).toEqual({ configured: true })
    expect(await invoke('mail:credentials:microsoft-status')).toEqual({ configured: true })
    expect(await invoke('mail:credentials:microsoft-configure', 'client')).toEqual({ clientId: 'client' })
    expect(await invoke('mail:providers:presets')).toEqual([{ id: 'gmail' }])
    for (const [channel, args] of [
      ['mail:accounts:list', []], ['mail:labels:list', [['a1b2']]], ['mail:recipients:suggest', ['ada', ['a1b2']]],
      ['mail:threads:list', [{ folder: 'inbox' }]], ['mail:folders:unread-counts', [['a1b2']]], ['mail:accounts:unread-counts', []], ['mail:threads:get', ['a1b2', 'thread', true]],
      ['mail:message:source', ['a1b2', 'message']], ['mail:actions:apply', [{ action: 'archive' }]],
      ['mail:actions:undo', ['operation']], ['mail:rules:list', [['a1b2']]], ['mail:sync:start', ['a1b2']],
      ['mail:sync:pause', ['a1b2']], ['mail:sync:resume', ['a1b2']], ['mail:sync:rebuild', ['a1b2']],
      ['mail:sync:progress', []], ['mail:storage', []], ['mail:diagnostics:health', []], ['mail:network', [true]]
    ] as Array<[string, any[]]>) await invoke(channel, ...args)
    const routed = mocks.worker.request.mock.calls.map(([command]) => command.type)
    expect(routed).toEqual(expect.arrayContaining(['mail:list', 'mail:unread-counts', 'mail:account-unread-counts', 'mail:thread', 'mail:action', 'rules:list', 'sync:rebuild', 'storage:stats']))
  })

  it('routes read-receipt requests with the stored policy instead of renderer input', async () => {
    const settings = { theme: 'dark', density: 'compact', closeToTray: false, notifications: true, startModule: 'mail' }
    invoke('preferences:save', { schemaVersion: 1, settings: { ...settings, readReceiptPolicy: 'always' } })
    await invoke('mail:receipts:inspect', 'a1b2', 'message')
    expect(mocks.worker.request).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'receipts:inspect', payload: { accountId: 'a1b2', messageId: 'message', policy: 'always' } }))
    invoke('preferences:save', { schemaVersion: 1, settings: { ...settings, readReceiptPolicy: 'sometimes' } })
    expect(await invoke('preferences:load')).toMatchObject({ settings: { readReceiptPolicy: 'ask' } })
    await invoke('mail:receipts:respond', 'a1b2', 'message', 'decline')
    expect(mocks.worker.request).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'receipts:respond', payload: { accountId: 'a1b2', messageId: 'message', decision: 'decline', policy: 'ask' } }))
    expect(() => invoke('mail:receipts:respond', 'a1b2', 'message', 'always')).toThrow(/valid read receipt/)
    expect(() => invoke('mail:receipts:inspect', '', 'message')).toThrow(/valid message/)
    const draft = { accountId: 'a1b2', to: ['reader@example.test'], cc: [], bcc: [], subject: 'Hello', text: 'Body', attachmentPaths: [], sendOptions: { importance: 'high', requestReadReceipt: 'yes' } }
    await invoke('mail:drafts:save', draft)
    expect(mocks.worker.request).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'drafts:save', payload: expect.objectContaining({ sendOptions: { importance: 'high' } }) }))
  })

  it('persists validated keyboard shortcut overrides and migrates stored ones', async () => {
    const settings = { theme: 'dark', density: 'compact', closeToTray: false, notifications: true, startModule: 'mail' }
    invoke('preferences:save', { schemaVersion: 1, settings: { ...settings, keyboardShortcuts: { version: 1, bindings: {
      'mail.archive': ['ctrl+e', 'Ctrl+E'], 'mail.trash': [], 'app.palette': ['Mod+J'], 'mail.reply': ['Mod+R'], 'unknown.command': ['Ctrl+P'], 'mail.forward': ['Hyper+F']
    } } } })
    expect(await invoke('preferences:load')).toMatchObject({ settings: { keyboardShortcuts: { version: 1, bindings: { 'mail.archive': ['Ctrl+E'], 'mail.trash': [], 'app.commandPalette': ['Mod+J'] } } } })
    expect((await invoke('preferences:load')).settings.keyboardShortcuts.bindings).not.toHaveProperty('mail.reply')
    invoke('preferences:save', { schemaVersion: 1, settings: { ...settings, keyboardShortcuts: 'Ctrl+K' } })
    expect((await invoke('preferences:load')).settings).not.toHaveProperty('keyboardShortcuts')
  })

  it('accepts unfinished recipients while saving but requires complete recipients when sending', async () => {
    const draft = { id: 'draft', accountId: 'a1b2', to: ['unfinished'], cc: [], bcc: [], subject: 'Hello', text: 'Body', attachmentPaths: [] }
    await expect(invoke('mail:drafts:save', draft)).resolves.toMatchObject({ command: 'drafts:save' })
    expect(() => invoke('mail:drafts:send', draft)).toThrow(/Finish or correct/)
    const sendable = { ...draft, to: ['reader@example.test'] }
    await invoke('mail:drafts:send', sendable)
    await invoke('mail:drafts:schedule', sendable, new Date(Date.now() + 60_000).toISOString())
    // A Sign/Encrypt draft that cannot be protected is never handed to the worker.
    mocks.assertOpenPgpSendable.mockRejectedValueOnce(new Error('No OpenPGP public key for: reader@example.test.'))
    mocks.worker.request.mockClear()
    await expect(invoke('mail:drafts:send', { ...sendable, openPgp: { encrypt: true, ignored: 1 } })).rejects.toThrow(/No OpenPGP public key/)
    expect(mocks.assertOpenPgpSendable).toHaveBeenLastCalledWith(mocks.openPgp, mocks.worker, expect.objectContaining({ openPgp: { encrypt: true } }))
    expect(mocks.worker.request).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'drafts:send' }))
    // S/MIME is checked the same way, and a draft cannot ask for both methods.
    mocks.assertSmimeSendable.mockRejectedValueOnce(new Error('No S/MIME certificate for: reader@example.test.'))
    await expect(invoke('mail:drafts:send', { ...sendable, smime: { sign: true, ignored: 1 } })).rejects.toThrow(/No S\/MIME certificate/)
    expect(mocks.assertSmimeSendable).toHaveBeenLastCalledWith(mocks.smime, mocks.worker, expect.objectContaining({ smime: { sign: true } }))
    expect(() => invoke('mail:drafts:save', { ...sendable, openPgp: { sign: true }, smime: { encrypt: true } })).toThrow(/either OpenPGP or S\/MIME/)
    expect(mocks.worker.request).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'drafts:send' }))
    await expect(invoke('mail:drafts:list', ['a1b2'])).resolves.toHaveLength(1)
    await expect(invoke('mail:drafts:get', 'draft-1')).resolves.toMatchObject({ id: 'draft-1' })
    await invoke('mail:drafts:stage-message-attachments', 'draft', 'a1b2', 'message')
    await invoke('mail:drafts:save', { ...sendable, attachmentPaths: ['C:\\approved.txt', 'C:\\approved-get.txt', 'C:\\staged.txt'] })
    await invoke('mail:drafts:cancel-send', 'draft')
    await invoke('mail:drafts:delete', 'draft')
  })

  it('rejects malformed draft, snooze, rule, account, and message-window requests', async () => {
    const emptyDraft = { accountId: '', to: [], cc: [], bcc: [], subject: '', text: '', attachmentPaths: [] }
    expect(() => invoke('mail:drafts:save', emptyDraft)).toThrow(/sending account/)
    expect(() => invoke('mail:drafts:send', { ...emptyDraft, accountId: 'a1b2' })).toThrow(/recipient/)
    expect(() => invoke('mail:drafts:cancel-send', '')).toThrow(/queued message id/)
    await expect(invoke('mail:drafts:get', '')).rejects.toThrow(/draft id/)
    await expect(invoke('mail:drafts:stage-message-attachments', '', 'a1b2', 'message')).rejects.toThrow(/staging/)
    expect(() => invoke('mail:snooze', '', [], new Date(Date.now() + 60_000).toISOString())).toThrow(/valid conversations/)
    expect(() => invoke('mail:unsnooze', 'a1b2', [])).toThrow(/valid conversations/)
    expect(() => invoke('mail:rules:delete', '')).toThrow(/rule id/)
    expect(() => invoke('mail:rules:run', '')).toThrow(/rule id/)
    expect(() => invoke('mail:accounts:verify', '')).toThrow(/account id/)
    expect(() => invoke('window:open-message', { source: 'connected' })).toThrow(/Invalid message/)
  })

  it('enforces draft limits, approved attachments, and safe future dates', () => {
    const draft = { id: 'draft', accountId: 'a1b2', to: ['reader@example.test'], cc: [], bcc: [], subject: 'Subject', text: 'Body', attachmentPaths: [] }
    for (const [change, message] of [
      [{ to: 'bad' }, /draft is invalid/], [{ id: '' }, /draft id/],
      [{ to: Array.from({ length: 501 }, () => 'a@example.test') }, /500 recipients/],
      [{ to: ['x'.repeat(501)] }, /recipient entry/], [{ subject: 'x'.repeat(999) }, /subject/],
      [{ text: 'x'.repeat(20_000_001) }, /body/], [{ attachmentPaths: Array.from({ length: 51 }, (_, i) => `file-${i}`) }, /50 attachments/],
      [{ attachmentPaths: ['C:\\not-approved.txt'] }, /not selected through Aerio/]
    ] as Array<[Record<string, unknown>, RegExp]>) expect(() => invoke('mail:drafts:save', { ...draft, ...change })).toThrow(message)
    expect(() => invoke('mail:drafts:schedule', draft, new Date(Date.now() - 1_000).toISOString())).toThrow(/future/)
    expect(() => invoke('mail:drafts:schedule', draft, new Date(Date.now() + 367 * 86_400_000).toISOString())).toThrow(/one year/)
    expect(() => invoke('mail:drafts:schedule', draft, 'not-a-date')).toThrow(/future/)
    mocks.setStatResult({ size: 12, isFile: () => false })
    expect(() => invoke('mail:drafts:save', { ...draft, attachmentPaths: ['C:\\approved.txt'] })).toThrow(/no longer available/)
    mocks.setStatResult({ size: 21 * 1024 * 1024, isFile: () => true })
    expect(() => invoke('mail:drafts:save', { ...draft, attachmentPaths: ['C:\\approved.txt'] })).toThrow(/20 MB/)
    mocks.setStatResult({ size: 12, isFile: () => true })
  })

  it('normalizes account settings, creates all account types, reconnects OAuth, and disconnects accounts', async () => {
    await invoke('mail:accounts:update', { accountId: 'a1b2', displayName: '  Renamed  ', color: '#abcdef', signature: '', notifications: true, syncEnabled: true })
    expect(() => invoke('mail:accounts:update', { displayName: '', color: '#bad', signature: '' })).toThrow(/sender name/)
    await expect(invoke('mail:accounts:connect')).resolves.toMatchObject({ provider: 'gmail', email: 'google@example.test' })
    await expect(invoke('mail:accounts:connect-microsoft')).resolves.toMatchObject({ provider: 'microsoft', displayName: 'Microsoft Person' })
    await expect(invoke('mail:accounts:connect-imap', { provider: 'imap', email: 'imap@example.test', username: 'imap@example.test', password: 'secret', imapHost: 'imap.example.test' }))
      .resolves.toMatchObject({ provider: 'imap' })

    mocks.accounts = [{ ...mocks.accounts[0], provider: 'gmail' }]
    await invoke('mail:accounts:reconnect', 'a1b2')
    expect(mocks.vault.authorize).toHaveBeenCalled()
    await invoke('mail:accounts:disconnect', 'a1b2', 'archive')
    expect(mocks.store.removeAccount).toHaveBeenCalledWith('a1b2')
    // Server-synchronized notes of the account are removed with it (docs/features/notes/server-notes.md).
    expect(serverNotesMocks.setup.removeAccount).toHaveBeenCalledWith('a1b2')
  })

  it('validates reconnect and IMAP settings and cleans up failed account connections', async () => {
    mocks.accounts = []
    await expect(invoke('mail:accounts:reconnect', 'missing')).rejects.toThrow(/not found/)
    mocks.accounts = [{ id: 'imap-id', provider: 'imap', email: 'imap@example.test' }]
    await expect(invoke('mail:accounts:reconnect', 'imap-id')).rejects.toThrow(/IMAP account/)
    expect(invoke('mail:accounts:imap-settings', 'imap-id')).toEqual({ imapHost: 'imap.example.test' })
    await expect(invoke('mail:accounts:imap-update', 'imap-id', { password: ' new ' })).resolves.toEqual({ imapHost: 'imap.example.test' })
    await expect(invoke('mail:accounts:imap-update', 'imap-id', null)).rejects.toThrow(/valid IMAP/)
    await expect(invoke('mail:accounts:imap-update', 'imap-id', { password: 3 })).rejects.toThrow(/valid password/)

    mocks.failWorker(new Error('cannot add'))
    await expect(invoke('mail:accounts:connect')).rejects.toThrow('cannot add')
    expect(mocks.vault.remove).toHaveBeenCalledWith('abcdef')
    mocks.failWorker(new Error('cannot add Microsoft'))
    await expect(invoke('mail:accounts:connect-microsoft')).rejects.toThrow('cannot add Microsoft')
    expect(mocks.worker.request).toHaveBeenCalledWith(expect.objectContaining({ type: 'accounts:disconnect' }))
    mocks.failWorker(new Error('cannot add IMAP'))
    await expect(invoke('mail:accounts:connect-imap', { provider: 'imap', email: 'imap@example.test', username: 'imap@example.test', password: 'secret', imapHost: 'imap.example.test' }))
      .rejects.toThrow('cannot add IMAP')
  })

  it('handles attachments, profile images, credential imports, and diagnostic exports', async () => {
    mocks.setOpenResult({ canceled: false, filePaths: [join(mocks.app.getPath(), 'folder', 'report.pdf')] })
    await expect(invoke('files:choose')).resolves.toEqual([expect.objectContaining({ name: 'report.pdf', size: 12, mime: 'pdf' })])
    await expect(invoke('profile:image:choose')).resolves.toBe('data:image/png;base64,AA==')
    await expect(invoke('gmail:credentials:import')).resolves.toEqual({ configured: true })

    mocks.setSaveResult({ canceled: false, filePath: 'C:\\saved\\attachment.txt' })
    await expect(invoke('mail:attachment:save', 'a1b2', 'message', 'attachment', 'bad:<name>.txt')).resolves.toEqual({ savedPath: 'C:\\saved\\attachment.txt' })
    await expect(invoke('mail:attachment:open', 'a1b2', 'message', 'attachment', 'bad:<name>.txt')).resolves.toEqual({})
    await expect(invoke('mail:diagnostics:export')).resolves.toEqual({ savedPath: 'C:\\saved\\attachment.txt' })
    expect(mocks.diagnosticLogger.exportBundle).toHaveBeenCalled()
  })

  it('manages note attachments inside Aerio storage and cleans up removed files', async () => {
    mocks.setOpenResult({ canceled: false, filePaths: ['C:/folder/brief.pdf'] })
    mocks.setStatResult({ size: 12, isFile: () => true })
    const attachments = await invoke('productivity:note-attachments-choose')
    expect(attachments).toEqual([expect.objectContaining({ name: 'brief.pdf', size: 12, mime: 'pdf' })])
    expect(dirname(attachments[0].path)).toBe(resolve(mocks.app.getPath(), 'note-attachments'))
    expect(basename(attachments[0].path)).toMatch(/^.+\.pdf$/)
    expect(mocks.fs.copyFileSync).toHaveBeenCalledWith('C:/folder/brief.pdf', attachments[0].path)

    mocks.setExistsResult(true)
    await expect(invoke('productivity:note-attachment-open', attachments[0].path)).resolves.toEqual({})
    expect(mocks.shell.openPath).toHaveBeenCalledWith(attachments[0].path)
    await expect(invoke('productivity:note-attachment-open', 'C:/outside.txt')).rejects.toThrow(/no longer available/)

    const previous = { tasks: [], notes: [{ id: 'note', folder: 'Notes', title: 'Note', content: '', tags: [], pinned: false, archived: false, updatedAt: '2026-08-08T10:00:00Z', attachments }] }
    mocks.store.localSnapshot.mockReturnValueOnce(previous as any)
    await invoke('productivity:local-save', { ...previous, notes: [{ ...previous.notes[0], attachments: [] }] })
    expect(mocks.fs.unlinkSync).toHaveBeenCalledWith(attachments[0].path)

    mocks.setOpenResult({ canceled: true, filePaths: [] })
    await expect(invoke('productivity:note-attachments-choose')).resolves.toEqual([])
    mocks.setOpenResult({ canceled: false, filePaths: ['C:/folder/huge.zip'] })
    mocks.setStatResult({ size: 26 * 1024 * 1024, isFile: () => true })
    await expect(invoke('productivity:note-attachments-choose')).rejects.toThrow(/25 MB/)
    mocks.setStatResult({ size: 12, isFile: () => true })
    mocks.setExistsResult(false)
  })

  it('handles cancelled and invalid file dialogs without touching mail data', async () => {
    mocks.setOpenResult({ canceled: true, filePaths: [] })
    await expect(invoke('files:choose')).resolves.toEqual([])
    await expect(invoke('profile:image:choose')).resolves.toBeUndefined()
    await expect(invoke('gmail:credentials:import')).resolves.toEqual({ configured: true })
    mocks.setSaveResult({ canceled: true })
    await expect(invoke('mail:attachment:save', 'a1b2', 'message', 'attachment', 'file.txt')).resolves.toEqual({})
    await expect(invoke('mail:diagnostics:export')).resolves.toEqual({})
    mocks.shell.openPath.mockResolvedValueOnce('No application')
    await expect(invoke('mail:attachment:open', 'a1b2', 'message', 'attachment', 'file.txt')).resolves.toEqual({ error: 'No application' })
  })

  it('never launches programs, scripts or shortcuts from attachments but still saves them', async () => {
    mocks.shell.openPath.mockClear()
    mocks.worker.request.mockClear()
    for (const filename of ['invoice.pdf.exe', 'INVOICE.PDF.EXE', 'photo.jpg.lnk', 'run.js', 'report.hta', 'setup.exe. .', 'update.ps1', 'installer.command', 'tool.desktop', 'evil.exe::$DATA', 42 as any]) {
      await expect(invoke('mail:attachment:open', 'a1b2', 'message', 'attachment', filename)).resolves.toEqual({ error: expect.stringMatching(/can't be opened directly\. Save it instead\./) })
    }
    expect(mocks.shell.openPath).not.toHaveBeenCalled()
    expect(mocks.worker.request).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'attachment:extract' }))

    await expect(invoke('mail:attachment:open', 'a1b2', 'message', 'attachment', 'report.pdf')).resolves.toEqual({})
    const extracted = mocks.worker.request.mock.calls.map(([command]) => command).find((command) => command.type === 'attachment:extract')
    expect(dirname(extracted.payload.targetPath)).toBe(join(tmpdir(), 'aerio-attachments'))
    expect(mocks.shell.openPath).toHaveBeenCalledExactlyOnceWith(extracted.payload.targetPath)

    mocks.setSaveResult({ canceled: false, filePath: 'C:\\saved\\invoice.pdf.exe' })
    await expect(invoke('mail:attachment:save', 'a1b2', 'message', 'attachment', 'invoice.pdf.exe')).resolves.toEqual({ savedPath: 'C:\\saved\\invoice.pdf.exe' })
    mocks.setSaveResult({ canceled: true })

    mocks.shell.openPath.mockClear()
    mocks.setExistsResult(true)
    try {
      await expect(invoke('productivity:note-attachment-open', join(mocks.app.getPath(), 'note-attachments', 'tool.bat'))).resolves.toEqual({ error: expect.stringMatching(/can't be opened directly/) })
      expect(mocks.shell.openPath).not.toHaveBeenCalled()
      await expect(invoke('productivity:note-attachment-open', join(mocks.app.getPath(), 'note-attachments', 'brief.pdf'))).resolves.toEqual({})
      expect(mocks.shell.openPath).toHaveBeenCalledOnce()
    } finally {
      mocks.setExistsResult((path) => path.endsWith('icon.png') || path.endsWith('trayTemplate.png'))
    }
  })

  it('rejects IPC from anything but the top-level frame of an Aerio window on the app page', async () => {
    const contents = mocks.windows[0].webContents
    const page = contents.mainFrame.url
    expect(page).toMatch(/^file:\/\/\/.*dist\/index\.html$/)
    const call = (channel: string, value: any) => mocks.ipcHandlers.get(channel)!(value)
    mocks.worker.request.mockClear()
    mocks.diagnosticLogger.log.mockClear()
    const untrusted = [
      undefined,
      {},
      { sender: contents },
      { sender: contents, senderFrame: null },
      // A subframe of the app window, even one showing the app page.
      { sender: contents, senderFrame: { url: page, parent: contents.mainFrame, frameTreeNodeId: 2 } },
      // A top-level frame object that is not this window's main frame.
      { sender: contents, senderFrame: { url: page, parent: null, frameTreeNodeId: 7 } },
      // The app window after it somehow navigated away.
      { sender: contents, senderFrame: { ...contents.mainFrame, url: 'https://evil.example/index.html' } },
      { sender: contents, senderFrame: { ...contents.mainFrame, url: 'file:///C:/Users/Public/index.html' } },
      { sender: contents, senderFrame: { ...contents.mainFrame, url: 'about:blank' } },
      // A webContents Aerio never opened, claiming the app page.
      { sender: { id: 77, mainFrame: { url: page, parent: null } }, senderFrame: { url: page, parent: null } },
      // The hidden chat service page on a renderer channel.
      { sender: { id: 9999 }, senderFrame: { url: 'aerio-chat-service://app/index.html', parent: null } }
    ]
    for (const channel of ['mail:threads:list', 'mail:threads:get', 'mail:message:source', 'mail:attachment:open', 'mail:attachment:save', 'productivity:snapshot', 'preferences:load', 'app-lock:status', 'app-lock:unlock', 'tasks:snapshot', 'chat:snapshot', 'window:close']) {
      for (const value of untrusted) expect(() => call(channel, value), channel).toThrow(/untrusted window/)
    }
    expect(mocks.worker.request).not.toHaveBeenCalled()
    expect(mocks.diagnosticLogger.log).toHaveBeenCalledWith(expect.objectContaining({ event: 'ipc-sender-rejected', details: { channel: 'mail:threads:list' } }))
    // The same frame object under a different identity still counts when Electron reports the same frame id.
    expect(call('app-lock:status', { sender: contents, senderFrame: { ...contents.mainFrame, url: `${page}?view=message#x` } })).toEqual({ enabled: false, locked: false })
    await expect(invoke('mail:threads:list', { accountIds: ['a1b2'] })).resolves.toMatchObject({ command: 'mail:list' })
  })

  it('refuses workspace data over IPC while locked and keeps the lock screen channels working', async () => {
    const window = mocks.windows[0]
    invoke('app-lock:enable', 'ipc lock fixture passphrase')
    invoke('app-lock:lock')
    mocks.worker.request.mockClear()
    mocks.store.snapshot.mockClear()
    mocks.shell.openPath.mockClear()
    mocks.dialog.showSaveDialog.mockClear()
    try {
      const reads: [string, ...any[]][] = [
        ['mail:threads:list', { accountIds: ['a1b2'] }], ['mail:threads:get', 'a1b2', 'thread'], ['mail:message:source', 'a1b2', 'message'],
        ['mail:attachment:open', 'a1b2', 'message', 'attachment', 'report.pdf'], ['mail:attachment:save', 'a1b2', 'message', 'attachment', 'report.pdf'],
        ['mail:attachments:list', {}], ['mail:accounts:list'], ['mail:drafts:list'], ['mail:labels:list'], ['mail:recipients:suggest', 'a'],
        ['productivity:snapshot'], ['productivity:local-snapshot'], ['productivity:local-export'], ['tasks:snapshot'], ['tasks:export'],
        ['preferences:load'], ['files:choose'], ['window:open-message', { source: 'connected', accountId: 'a1b2', threadId: 'thread', title: 'Locked' }],
        ['app-lock:enable', 'another passphrase'], ['mail:diagnostics:export'], ['gmail:credentials:status']
      ]
      for (const [channel, ...args] of reads) expect(() => invoke(channel, ...args), channel).toThrow(/Unlock Aerio/)
      // Every registered channel is covered, not only the ones listed above.
      const allowed = ['app-lock:status', 'app-lock:unlock', 'app-lock:lock', 'app-lock:disable', 'window:minimize', 'window:maximize', 'window:close', 'window:is-maximized', 'preferences:save', 'productivity:local-save', 'mail:network']
      for (const channel of mocks.ipcHandlers.keys()) {
        if (!allowed.includes(channel)) expect(() => invoke(channel), channel).toThrow(/Unlock Aerio/)
      }
      expect(mocks.worker.request).not.toHaveBeenCalled()
      expect(mocks.store.snapshot).not.toHaveBeenCalled()
      expect(mocks.shell.openPath).not.toHaveBeenCalled()
      expect(mocks.dialog.showSaveDialog).not.toHaveBeenCalled()

      expect(invoke('app-lock:status')).toEqual({ enabled: true, locked: true })
      expect(invoke('app-lock:lock')).toEqual({ enabled: true, locked: true })
      expect(invoke('window:is-maximized')).toBe(false)
      window.minimize.mockClear()
      invoke('window:minimize')
      expect(window.minimize).toHaveBeenCalledOnce()
      window.restore()
      invoke('window:maximize'); invoke('window:maximize')
      await invoke('mail:network', true)
      // Edits made just before locking are still written.
      expect(() => invoke('productivity:local-save', { tasks: [], notes: [] })).not.toThrow()
      expect(() => invoke('app-lock:unlock', 'wrong passphrase')).toThrow(/incorrect/)
      expect(() => invoke('mail:threads:get', 'a1b2', 'thread')).toThrow(/Unlock Aerio/)
      // Being locked never makes an untrusted sender acceptable.
      expect(() => mocks.ipcHandlers.get('app-lock:unlock')!({ sender: {}, senderFrame: { url: window.webContents.mainFrame.url, parent: null } }, 'ipc lock fixture passphrase')).toThrow(/untrusted window/)
      davMocks.ipc.broadcast.mockClear()
      expect(invoke('app-lock:unlock', 'ipc lock fixture passphrase')).toEqual({ enabled: true, locked: false })
      // State a locked window could not fetch at startup is pushed once it unlocks.
      expect(davMocks.ipc.broadcast).toHaveBeenCalledOnce()
      await expect(invoke('mail:threads:get', 'a1b2', 'thread')).resolves.toMatchObject({ id: 'thread' })
      expect(invoke('productivity:snapshot')).toBeDefined()
    } finally {
      try { invoke('app-lock:unlock', 'ipc lock fixture passphrase') } catch { /* Already unlocked. */ }
      invoke('app-lock:disable', 'ipc lock fixture passphrase')
    }
  })

  it('routes mail templates, authorizes used template attachments for drafts, and backs templates up with local data', async () => {
    expect(invoke('mail:templates:list', 'weekly')).toEqual([templateMocks.template])
    expect(templateMocks.store.list).toHaveBeenCalledWith('weekly')
    expect(() => invoke('mail:templates:list', 'x'.repeat(501))).toThrow(/too long/)
    expect(() => invoke('mail:templates:delete', '')).toThrow(/valid template/)
    invoke('mail:templates:delete', 'template')
    invoke('mail:templates:save', { kind: 'snippet', name: 'S', html: '' })
    const draft = { id: 'draft', accountId: 'a1b2', to: [], cc: [], bcc: [], subject: '', text: '', attachmentPaths: [templateMocks.template.attachments[0].path] }
    expect(() => invoke('mail:drafts:save', draft)).toThrow(/not selected through Aerio/)
    invoke('mail:templates:use', 'template')
    await expect(invoke('mail:drafts:save', draft)).resolves.toMatchObject({ command: 'drafts:save' })

    mocks.setSaveResult({ canceled: false, filePath: 'C:/templates.json' })
    await expect(invoke('mail:templates:export')).resolves.toEqual({ savedPath: 'C:/templates.json' })
    mocks.setOpenResult({ canceled: false, filePaths: ['C:/templates.json'] })
    mocks.setStatResult({ size: 1024, isFile: () => true })
    mocks.setReadResult(JSON.stringify(templateMocks.backup))
    await expect(invoke('mail:templates:import')).resolves.toEqual({ restored: 1 })
    expect(templateMocks.store.restore).toHaveBeenCalledWith(templateMocks.backup, 'merge')
    mocks.setReadResult(JSON.stringify({ format: 'other' }))
    await expect(invoke('mail:templates:import')).rejects.toThrow(/invalid or was created/)

    const local = { tasks: [], notes: [], contacts: [] }
    mocks.store.localSnapshot.mockReturnValueOnce(local as any)
    mocks.setSaveResult({ canceled: false, filePath: 'C:/local.json' })
    await invoke('productivity:local-export')
    const exported = JSON.parse(mocks.fs.writeFileSync.mock.calls.find(([path]) => path === 'C:/local.json')![1])
    expect(exported.mailTemplates).toEqual(templateMocks.backup)
    mocks.setReadResult(JSON.stringify(exported))
    templateMocks.prepared.commit.mockClear(); templateMocks.prepared.rollback.mockClear()
    await invoke('productivity:local-import')
    expect(templateMocks.store.prepareRestore).toHaveBeenCalledWith(templateMocks.backup, 'replace')
    expect(templateMocks.prepared.commit).toHaveBeenCalled()
    mocks.store.saveLocal.mockImplementationOnce(() => { throw new Error('disk full') })
    templateMocks.prepared.commit.mockClear()
    await expect(invoke('productivity:local-import')).rejects.toThrow('disk full')
    expect(templateMocks.prepared.rollback).toHaveBeenCalled()
    expect(templateMocks.prepared.commit).not.toHaveBeenCalled()
    mocks.setReadResult(JSON.stringify({ ...exported, mailTemplates: { format: 'tampered' } }))
    await expect(invoke('productivity:local-import')).rejects.toThrow(/invalid|unsupported/)
    mocks.setOpenResult({ canceled: true, filePaths: [] }); mocks.setSaveResult({ canceled: true })
  })

  it('exports and restores validated local-data backups', async () => {
    const snapshot = {
      tasks: [{ id: 'task', listId: 'Today', title: 'Task', priority: 'normal', completed: false, subtasks: [] }],
      notes: [{ id: 'note', folder: 'Notes', title: 'Note', content: 'Body', tags: [], pinned: false, archived: false, updatedAt: '2026-08-08T10:00:00Z' }],
      contacts: [{ id: 'contact', name: 'Ada', email: 'ada@example.test', group: 'Personal', favorite: false, color: '#4d8f78', source: 'local' }]
    }
    mocks.store.localSnapshot.mockReturnValueOnce(snapshot as any)
    mocks.setSaveResult({ canceled: false, filePath: 'C:\\backup.json' })
    await expect(invoke('productivity:local-export')).resolves.toEqual({ savedPath: 'C:\\backup.json' })
    expect(mocks.fs.writeFileSync).toHaveBeenCalledWith('C:\\backup.json', expect.stringContaining('aerio-local-data'), expect.objectContaining({ encoding: 'utf8' }))

    mocks.setOpenResult({ canceled: false, filePaths: ['C:\\backup.json'] })
    mocks.setStatResult({ size: 1024, isFile: () => true })
    mocks.setReadResult(JSON.stringify({ format: 'aerio-local-data', schemaVersion: 1, exportedAt: '2026-08-08T10:00:00Z', data: snapshot }))
    await expect(invoke('productivity:local-import')).resolves.toEqual(snapshot)
    expect(mocks.store.saveLocal).toHaveBeenCalledWith(snapshot)

    mocks.setReadResult('{broken')
    await expect(invoke('productivity:local-import')).rejects.toThrow(/not a readable/)
    mocks.setOpenResult({ canceled: true, filePaths: [] })
    mocks.setSaveResult({ canceled: true })
  })

  it('rejects malformed backup identities and attachment metadata before writing files or replacing local data', async () => {
    const attachment = { id: 'file', name: 'brief.txt', size: 5, mime: 'txt', path: 'old-computer/brief.txt' }
    const note = { id: 'note', folder: 'Notes', title: 'Note', content: 'Body', tags: [], pinned: false, archived: false, updatedAt: '2026-10-01T09:00:00Z', attachments: [attachment] }
    const task = { id: 'task', listId: 'Today', title: 'Task', priority: 'normal', completed: false, subtasks: [] }
    const contact = { id: 'contact', name: 'Ada', email: 'ada@example.test', group: 'Personal', favorite: false, color: '#4d8f78', source: 'local' }
    const backup = { format: 'aerio-local-data', schemaVersion: 2, exportedAt: '2026-10-01T09:00:00Z', data: { tasks: [task], notes: [note], contacts: [contact] }, attachments: [{ id: 'file', name: 'brief.txt', size: 5, mime: 'txt', dataBase64: 'aGVsbG8=' }] }
    const invalid = [
      { ...backup, exportedAt: 'not a date' },
      { ...backup, data: { ...backup.data, tasks: [task, task] } },
      { ...backup, data: { ...backup.data, notes: [note, note] } },
      { ...backup, data: { ...backup.data, contacts: [contact, contact] } },
      { ...backup, data: { ...backup.data, notes: [{ ...note, attachments: [attachment, attachment] }] } },
      { ...backup, attachments: [] },
      { ...backup, attachments: [{ ...backup.attachments[0], name: 'different.txt' }] },
      { ...backup, attachments: [{ ...backup.attachments[0], size: 4 }] },
      { ...backup, attachments: [{ ...backup.attachments[0], mime: 'exe' }] },
      { ...backup, attachments: [...backup.attachments, { ...backup.attachments[0], id: 'unreferenced' }] },
      { ...backup, attachments: [...backup.attachments, backup.attachments[0]] },
      { ...backup, attachments: [{ ...backup.attachments[0], dataBase64: 'invalid!' }] }
    ]
    mocks.setOpenResult({ canceled: false, filePaths: ['C:/invalid-backup.json'] })
    mocks.setStatResult({ size: 2048, isFile: () => true })
    try {
      for (const candidate of invalid) {
        mocks.fs.writeFileSync.mockClear(); mocks.store.saveLocal.mockClear()
        mocks.setReadResult(JSON.stringify(candidate))
        await expect(invoke('productivity:local-import')).rejects.toThrow(/invalid|unsupported/)
        expect(mocks.fs.writeFileSync).not.toHaveBeenCalled()
        expect(mocks.store.saveLocal).not.toHaveBeenCalled()
      }
    } finally { mocks.setOpenResult({ canceled: true, filePaths: [] }) }
  })

  it('refuses to export conflicting shared attachment identities instead of silently dropping a file', async () => {
    const attachment = { id: 'shared', name: 'brief.txt', size: 5, mime: 'txt', path: join(mocks.app.getPath(), 'note-attachments', 'brief.txt') }
    const note = { id: 'one', folder: 'Notes', title: 'Note', content: '', tags: [], pinned: false, archived: false, updatedAt: '2026-10-01T09:00:00Z', attachments: [attachment] }
    mocks.store.localSnapshot.mockReturnValueOnce({ tasks: [], contacts: [], notes: [note, { ...note, id: 'two', attachments: [{ ...attachment, path: join(mocks.app.getPath(), 'note-attachments', 'other.txt') }] }] } as any)
    mocks.setExistsResult(true); mocks.setReadResult(Buffer.from('hello')); mocks.setSaveResult({ canceled: false, filePath: 'C:/backup.json' })
    mocks.fs.writeFileSync.mockClear()
    try {
      await expect(invoke('productivity:local-export')).rejects.toThrow(/conflicting attachment references/)
      expect(mocks.fs.writeFileSync).not.toHaveBeenCalled()
    } finally { mocks.setExistsResult(false); mocks.setSaveResult({ canceled: true }) }
  })

  it('removes a partially written restored attachment when file creation fails', async () => {
    const attachment = { id: 'file', name: 'brief.txt', size: 5, mime: 'txt', path: 'old/brief.txt' }
    const backup = { format: 'aerio-local-data', schemaVersion: 2, exportedAt: '2026-10-01T09:00:00Z', data: { tasks: [], contacts: [], notes: [{ id: 'note', folder: 'Notes', title: 'Note', content: '', tags: [], pinned: false, archived: false, updatedAt: '2026-10-01T09:00:00Z', attachments: [attachment] }] }, attachments: [{ ...attachment, path: undefined, dataBase64: 'aGVsbG8=' }] }
    mocks.setOpenResult({ canceled: false, filePaths: ['C:/backup.json'] })
    mocks.setStatResult({ size: 2048, isFile: () => true }); mocks.setReadResult(JSON.stringify(backup)); mocks.setExistsResult(true)
    mocks.fs.writeFileSync.mockClear(); mocks.fs.unlinkSync.mockClear(); mocks.store.saveLocal.mockClear()
    mocks.fs.writeFileSync.mockImplementationOnce(() => { throw new Error('disk full') })
    try {
      await expect(invoke('productivity:local-import')).rejects.toThrow('disk full')
      expect(mocks.fs.unlinkSync).toHaveBeenCalledWith(mocks.fs.writeFileSync.mock.calls[0][0])
      expect(mocks.store.saveLocal).not.toHaveBeenCalled()
    } finally { mocks.setExistsResult(false); mocks.setOpenResult({ canceled: true, filePaths: [] }) }
  })

  it('embeds managed note attachments in backups and materializes them on restore', async () => {
    const attachment = { id: 'attachment-1', name: 'brief.txt', size: 5, mime: 'txt', path: join(mocks.app.getPath(), 'note-attachments', 'stored.txt') }
    const snapshot = {
      tasks: [], contacts: [],
      notes: [{ id: 'note', folder: 'Notes', title: 'Note', content: 'Body', tags: [], pinned: false, archived: false, updatedAt: '2026-08-08T10:00:00Z', attachments: [attachment] }]
    }
    mocks.store.localSnapshot.mockReturnValueOnce(snapshot as any)
    mocks.setExistsResult(true)
    mocks.setReadResult(Buffer.from('hello'))
    mocks.setSaveResult({ canceled: false, filePath: 'C:/backup-with-files.json' })
    await invoke('productivity:local-export')
    const exported = JSON.parse(mocks.fs.writeFileSync.mock.calls.find(([path]) => path === 'C:/backup-with-files.json')![1])
    expect(exported).toMatchObject({ schemaVersion: 3, taskAttachments: [], attachments: [{ id: 'attachment-1', dataBase64: 'aGVsbG8=' }] })

    mocks.fs.writeFileSync.mockClear()
    mocks.setOpenResult({ canceled: false, filePaths: ['C:/backup-with-files.json'] })
    mocks.setStatResult({ size: 2048, isFile: () => true })
    mocks.setReadResult(JSON.stringify(exported))
    const restored = await invoke('productivity:local-import')
    expect(restored.notes[0].attachments[0]).toMatchObject({ id: 'attachment-1', name: 'brief.txt', size: 5 })
    expect(dirname(restored.notes[0].attachments[0].path)).toBe(resolve(mocks.app.getPath(), 'note-attachments'))
    expect(basename(restored.notes[0].attachments[0].path)).toMatch(/^.+\.txt$/)
    expect(mocks.fs.writeFileSync).toHaveBeenCalledWith(restored.notes[0].attachments[0].path, Buffer.from('hello'), { mode: 0o600 })
    expect(mocks.store.saveLocal).toHaveBeenCalledWith(restored)

    const unsafeLegacy = { ...exported, schemaVersion: 1, attachments: undefined }
    mocks.setReadResult(JSON.stringify(unsafeLegacy))
    await expect(invoke('productivity:local-import')).rejects.toThrow(/invalid|unsupported/)
    mocks.setExistsResult(false)
    mocks.setOpenResult({ canceled: true, filePaths: [] })
  })

  it('stores rich-note pictures as managed inline attachments, sanitizes saved bodies, and carries pictures through portable backups', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
    const pngUrl = `data:image/png;base64,${png.toString('base64')}`
    mocks.fs.writeFileSync.mockClear()
    const picture = invoke('productivity:note-image-save', { name: 'Diagram', dataUrl: pngUrl })
    expect(picture).toMatchObject({ name: 'Diagram.png', size: 12, mime: 'image/png', inline: true })
    expect(dirname(picture.path)).toBe(resolve(mocks.app.getPath(), 'note-attachments'))
    expect(basename(picture.path)).toMatch(/^.+\.png$/)
    expect(mocks.fs.writeFileSync).toHaveBeenCalledWith(picture.path, png, { mode: 0o600 })
    expect(() => invoke('productivity:note-image-save', { name: 'Remote', dataUrl: 'https://remote.test/x.png' })).toThrow(/PNG, JPEG/)

    mocks.setExistsResult(true)
    mocks.setStatResult({ size: 12, isFile: () => true })
    mocks.setReadResult(png)
    expect(invoke('productivity:note-image-read', picture.path)).toBe(pngUrl)
    expect(() => invoke('productivity:note-image-read', 'C:/outside/picture.png')).toThrow(/no longer available/)

    // Saving re-sanitizes the body and recomputes the searchable plain text.
    const rich = {
      id: 'rich', folder: 'Ideas', title: 'Rich', content: 'stale', tags: ['plan'], pinned: true, archived: false, color: '#fff0aa', updatedAt: '2026-10-01T09:00:00Z',
      html: `<h1 onclick="steal()">Plan</h1><p>See <a href="javascript:steal()">this</a></p><img data-aerio-note-image="${picture.id}" src="https://tracker.test/x.png" onerror="steal()"><script>steal()</script>`,
      attachments: [picture]
    }
    const plain = { id: 'plain', folder: 'Personal', title: 'Plain', content: 'Old\n  text', tags: [], pinned: false, archived: true, updatedAt: '2026-09-01T09:00:00Z' }
    mocks.store.saveLocal.mockClear()
    invoke('productivity:local-save', { tasks: [], notes: [rich, plain] })
    const savedRich = { ...rich, content: 'Plan\nSee this', html: `<h1>Plan</h1><p>See <a>this</a></p><img data-aerio-note-image="${picture.id}" />` }
    const saved = { tasks: [], notes: [savedRich, plain] }
    expect(mocks.store.saveLocal).toHaveBeenCalledWith(saved)

    // Portable export embeds the picture bytes; restore writes a new managed file under the same id.
    mocks.store.localSnapshot.mockReturnValueOnce(saved as any)
    mocks.setSaveResult({ canceled: false, filePath: 'C:/rich-backup.json' })
    await invoke('productivity:local-export')
    const exported = JSON.parse(mocks.fs.writeFileSync.mock.calls.find(([path]) => path === 'C:/rich-backup.json')![1])
    expect(exported).toMatchObject({ schemaVersion: 3, attachments: [{ id: picture.id, name: 'Diagram.png', mime: 'image/png', size: 12, dataBase64: png.toString('base64') }] })
    expect(exported.data.notes[0].html).toBe(savedRich.html)

    mocks.fs.writeFileSync.mockClear()
    mocks.setOpenResult({ canceled: false, filePaths: ['C:/rich-backup.json'] })
    mocks.setStatResult({ size: 4096, isFile: () => true })
    mocks.setReadResult(JSON.stringify(exported))
    const restored = await invoke('productivity:local-import')
    expect(restored.notes[0]).toMatchObject({ id: 'rich', folder: 'Ideas', tags: ['plan'], pinned: true, color: '#fff0aa', html: savedRich.html, content: 'Plan\nSee this' })
    expect(restored.notes[0].attachments[0]).toMatchObject({ id: picture.id, inline: true, mime: 'image/png' })
    expect(restored.notes[0].attachments[0].path).not.toBe(picture.path)
    expect(mocks.fs.writeFileSync).toHaveBeenCalledWith(restored.notes[0].attachments[0].path, png, { mode: 0o600 })
    expect(restored.notes[1]).toEqual(plain)

    // Backups from before rich notes (plain content only) restore unchanged.
    const legacy = { format: 'aerio-local-data', schemaVersion: 1, exportedAt: '2026-01-01T09:00:00Z', data: { tasks: [], notes: [plain] } }
    mocks.setReadResult(JSON.stringify(legacy))
    await expect(invoke('productivity:local-import')).resolves.toEqual({ tasks: [], notes: [plain] })

    // A backup whose body references a picture it does not carry loses only that picture.
    const missing = { ...exported, attachments: [], data: { ...exported.data, notes: [{ ...exported.data.notes[0], attachments: [] }] } }
    mocks.setReadResult(JSON.stringify(missing))
    expect((await invoke('productivity:local-import')).notes[0]).toMatchObject({ html: '<h1>Plan</h1><p>See <a>this</a></p>', content: 'Plan\nSee this' })

    // Pictures are unavailable while the app is locked.
    invoke('app-lock:enable', 'notes lock fixture passphrase')
    invoke('app-lock:lock')
    expect(() => invoke('productivity:note-image-read', picture.path)).toThrow(/Unlock Aerio/)
    expect(() => invoke('productivity:note-image-save', { name: 'Diagram', dataUrl: pngUrl })).toThrow(/Unlock Aerio/)
    invoke('app-lock:unlock', 'notes lock fixture passphrase')
    invoke('app-lock:disable', 'notes lock fixture passphrase')
  })

  it('embeds local task fields and attachments in schema 3 backups and migrates older backups', async () => {
    const attachment = { id: 'task-file', name: 'invoice.txt', size: 5, mime: 'txt', path: join(mocks.app.getPath(), 'task-attachments', 'stored.txt') }
    const task = { id: 'task', listId: 'Today', title: 'Pay invoice', priority: 'normal', completed: false, subtasks: [], start: '2026-10-20T09:00:00', startTimeZone: 'Europe/London', reminder: '2026-10-20T07:45:00.000Z', percentComplete: 25, categories: ['Bills'], attachments: [attachment] }
    mocks.store.localSnapshot.mockReturnValueOnce({ tasks: [task], notes: [], contacts: [] } as any)
    mocks.setExistsResult(true)
    mocks.setReadResult(Buffer.from('hello'))
    mocks.setSaveResult({ canceled: false, filePath: 'C:/tasks-backup.json' })
    await invoke('productivity:local-export')
    const exported = JSON.parse(mocks.fs.writeFileSync.mock.calls.find(([path]) => path === 'C:/tasks-backup.json')![1])
    expect(exported).toMatchObject({ schemaVersion: 3, attachments: [], taskAttachments: [{ id: 'task-file', name: 'invoice.txt', dataBase64: 'aGVsbG8=' }], data: { tasks: [{ reminder: task.reminder, categories: ['Bills'] }] } })

    mocks.fs.writeFileSync.mockClear(); mocks.store.saveLocal.mockClear()
    mocks.setOpenResult({ canceled: false, filePaths: ['C:/tasks-backup.json'] })
    mocks.setStatResult({ size: 2048, isFile: () => true })
    mocks.setReadResult(JSON.stringify(exported))
    const restored = await invoke('productivity:local-import')
    expect(restored.tasks[0]).toMatchObject({ start: task.start, startTimeZone: 'Europe/London', percentComplete: 25 })
    expect(dirname(restored.tasks[0].attachments[0].path)).toBe(resolve(mocks.app.getPath(), 'task-attachments'))
    expect(mocks.fs.writeFileSync).toHaveBeenCalledWith(restored.tasks[0].attachments[0].path, Buffer.from('hello'), { mode: 0o600 })
    expect(mocks.store.saveLocal).toHaveBeenCalledWith(restored)

    // Older schemas have no task attachment archive: plain tasks restore, task attachments are rejected.
    const legacyTask = { id: 'old', listId: 'Today', title: 'Old task', priority: 'high', completed: false, subtasks: [], recurrence: 'weekly' }
    mocks.setReadResult(JSON.stringify({ format: 'aerio-local-data', schemaVersion: 2, exportedAt: '2026-09-01T00:00:00Z', data: { tasks: [legacyTask], notes: [], contacts: [] }, attachments: [] }))
    await expect(invoke('productivity:local-import')).resolves.toMatchObject({ tasks: [legacyTask] })
    for (const invalid of [
      { ...exported, schemaVersion: 2, taskAttachments: undefined },
      { ...exported, taskAttachments: [] },
      { ...exported, data: { ...exported.data, tasks: [{ ...exported.data.tasks[0], percentComplete: 150 }] } },
      { ...exported, data: { ...exported.data, tasks: [{ ...exported.data.tasks[0], reminder: 'tomorrow' }] } }
    ]) {
      mocks.setReadResult(JSON.stringify(invalid))
      await expect(invoke('productivity:local-import')).rejects.toThrow(/invalid|unsupported/)
    }
    expect(() => invoke('productivity:local-save', { tasks: [{ ...legacyTask, categories: ['a', 'A'] }], notes: [] })).toThrow('invalid')
    mocks.setExistsResult(false)
    mocks.setOpenResult({ canceled: true, filePaths: [] })
  })

  it('creates and reuses message windows and enforces navigation rules', () => {
    const request = { source: 'connected', accountId: 'a1b2', threadId: 'thread', title: 'A message' }
    invoke('window:open-message', request)
    expect(mocks.windows).toHaveLength(2)
    invoke('window:open-message', request)
    expect(mocks.windows).toHaveLength(2)
    const messageWindow = mocks.windows[1]
    messageWindow.minimized = true
    invoke('window:open-message', request)
    expect(messageWindow.restore).toHaveBeenCalled()
    messageWindow.onceHandlers.get('ready-to-show')?.()
    messageWindow.onceHandlers.get('closed')?.()
    invoke('window:open-message', request)
    expect(mocks.windows).toHaveLength(3)
    const window = mocks.windows[0]
    invoke('window:minimize'); expect(window.minimize).toHaveBeenCalled()
    invoke('window:maximize'); expect(window.maximize).toHaveBeenCalled()
    invoke('window:maximize'); expect(window.unmaximize).toHaveBeenCalled()
    expect(invoke('window:is-maximized')).toBe(false)
    invoke('window:close'); expect(window.close).toHaveBeenCalled()

    const openHandler = window.webContents.handlers.get('window-open')!
    expect(openHandler({ url: 'about:blank', frameName: 'aerio-modal-settings' })).toMatchObject({ action: 'allow' })
    expect(openHandler({ url: 'https://example.test', frameName: '' })).toEqual({ action: 'deny' })
    expect(mocks.shell.openExternal).toHaveBeenCalledWith('https://example.test')
  })

  it('responds to renderer-window lifecycle and navigation events', async () => {
    const window = mocks.windows[0]
    window.handlers.get('maximize')?.()
    window.handlers.get('unmaximize')?.()
    expect(window.webContents.send).toHaveBeenCalledWith('window:maximized-state', true)
    const child = new mocks.FakeBrowserWindow({})
    window.webContents.handlers.get('did-create-window')?.(child, { frameName: 'aerio-modal-child' })
    expect(child.webContents.setWindowOpenHandler).toHaveBeenCalled()
    const preventDefault = vi.fn()
    window.webContents.handlers.get('will-navigate')?.({ preventDefault }, 'https://outside.example')
    expect(preventDefault).toHaveBeenCalled()
    window.webContents.handlers.get('will-navigate')?.({ preventDefault }, window.webContents.getURL())
    window.handlers.get('resize')?.(); window.handlers.get('move')?.()
    window.handlers.get('show')?.(); window.handlers.get('restore')?.(); window.handlers.get('hide')?.(); window.handlers.get('blur')?.(); window.handlers.get('minimize')?.()
    await vi.waitFor(() => expect(mocks.worker.request).toHaveBeenCalledWith(expect.objectContaining({ type: 'polling' })))
    window.handlers.get('close')?.({ preventDefault })
    window.handlers.get('closed')?.()
    mocks.appHandlers.get('activate')?.()
    expect(mocks.windows.length).toBeGreaterThan(3)
  })

  it('proxies only safe remote images and validates sender favicon domains', async () => {
    const handle = mocks.protocolHandlers.get('aerio-image')!
    expect((await handle({ url: 'aerio-image://unknown/path' })).status).toBe(404)
    expect((await handle({ url: 'aerio-image://favicon/not%20a%20domain' })).status).toBe(403)
    expect((await handle({ url: 'aerio-image://favicon/example.com' })).status).toBe(200)
    const encoded = Buffer.from('https://example.com/image.png').toString('base64url')
    expect((await handle({ url: `aerio-image://fetch/${encoded}` })).status).toBe(200)
    const local = Buffer.from('http://localhost/private').toString('base64url')
    expect((await handle({ url: `aerio-image://fetch/${local}` })).status).toBe(403)
    expect((await handle({ url: 'aerio-image://fetch/not-valid-url' })).status).toBe(400)
  })

  it('blocks private DNS results, non-web schemes, empty images, and failed favicon requests', async () => {
    const handle = mocks.protocolHandlers.get('aerio-image')!
    const ftp = Buffer.from('ftp://example.com/image').toString('base64url')
    expect((await handle({ url: `aerio-image://fetch/${ftp}` })).status).toBe(403)
    const encoded = Buffer.from('https://private.example/image').toString('base64url')
    mocks.lookup.mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }] as never)
    expect((await handle({ url: `aerio-image://fetch/${encoded}` })).status).toBe(403)
    mocks.net.fetch.mockResolvedValueOnce(new Response('', { status: 404 }))
    expect((await handle({ url: 'aerio-image://favicon/missing.example' })).status).toBe(404)
    mocks.net.fetch.mockResolvedValueOnce(new Response(Uint8Array.from([1]), { status: 200, headers: { 'content-length': String(600 * 1024) } }))
    expect((await handle({ url: 'aerio-image://favicon/large.example' })).status).toBe(404)
    mocks.net.fetch.mockResolvedValueOnce(new Response(Uint8Array.from([1]), { status: 200 }))
    mocks.image.isEmpty.mockReturnValueOnce(true)
    expect((await handle({ url: 'aerio-image://favicon/empty.example' })).status).toBe(404)
    mocks.net.fetch.mockRejectedValueOnce(new Error('network unavailable'))
    expect((await handle({ url: 'aerio-image://favicon/error.example' })).status).toBe(404)
    expect((await handle({ url: 'aerio-image://favicon/example.com' })).status).toBe(200)
  })

  it('covers Microsoft productivity sync and records connector failures', async () => {
    await invoke('mail:accounts:connect-microsoft')
    await expect(invoke('productivity:sync', '123456')).resolves.toMatchObject({ calendars: expect.any(Array) })
    expect(mocks.microsoft.sync).toHaveBeenCalled()
    await invoke('mail:accounts:connect')
    mocks.google.sync.mockRejectedValueOnce(new Error('Google productivity failed'))
    await expect(invoke('productivity:sync', 'abcdef')).rejects.toThrow('Google productivity failed')
    expect(mocks.store.setError).toHaveBeenCalledWith('abcdef', 'Google productivity failed')
  })

  it('runs valid mail snooze and filtering requests and validates event input', async () => {
    const future = new Date(Date.now() + 60_000).toISOString()
    await invoke('mail:snooze', 'a1b2', ['thread'], future)
    await invoke('mail:unsnooze', 'a1b2', ['thread'])
    const rule = {
      accountId: 'a1b2', name: '  Newsletters ', enabled: true, match: 'all',
      conditions: [{ field: 'from', operator: 'contains', value: ' news@example.test ' }], actions: [{ action: 'archive' }]
    }
    await invoke('mail:rules:save', rule)
    expect(mocks.worker.request).toHaveBeenCalledWith(expect.objectContaining({
      type: 'rules:save', payload: expect.objectContaining({ name: 'Newsletters', conditions: [expect.objectContaining({ value: 'news@example.test' })] })
    }))
    expect(() => invoke('mail:rules:save', { ...rule, conditions: [] })).toThrow(/conditions/)
    expect(() => invoke('productivity:event-create', { title: '' })).toThrow(/valid event/)
  })

  it('validates and routes saved mail searches', async () => {
    await invoke('mail:saved-searches:list')
    await invoke('mail:saved-searches:save', { name: ' Invoices ', query: ' invoice -paid ', folder: 'all', accountId: 'a1b2', filters: { unread: true, from: ' ' } })
    expect(mocks.worker.request).toHaveBeenCalledWith({ type: 'saved-searches:list' })
    expect(mocks.worker.request).toHaveBeenCalledWith({
      type: 'saved-searches:save', payload: { name: 'Invoices', query: 'invoice -paid', folder: 'all', accountId: 'a1b2', filters: { unread: true } }
    })
    expect(() => invoke('mail:saved-searches:save', { name: 'Broken', query: 'invoice AND', folder: 'all', filters: {} })).toThrow(/after AND/)
    expect(() => invoke('mail:saved-searches:save', { name: '', query: 'invoice', folder: 'all', filters: {} })).toThrow(/name/)
    expect(() => invoke('mail:saved-searches:save', { name: 'Bad folder', query: 'invoice', folder: 'nope', filters: {} })).toThrow(/mailbox/)
    expect(() => invoke('mail:saved-searches:save', { name: 'Bad filter', query: 'invoice', folder: 'all', filters: { sql: '1=1' } })).toThrow(/filters/)
    expect(() => invoke('mail:saved-searches:delete', '')).toThrow(/saved search id/)
    await invoke('mail:saved-searches:delete', 'search-1')
    expect(mocks.worker.request).toHaveBeenCalledWith({ type: 'saved-searches:delete', payload: { id: 'search-1' } })
  })

  it('validates and routes quick actions', async () => {
    await invoke('mail:quick-actions:list')
    expect(mocks.worker.request).toHaveBeenCalledWith({ type: 'quick-actions:list' })
    await invoke('mail:quick-actions:save', { name: ' Triage ', accountId: 'a1', steps: [{ action: 'read', labelId: 'ignored' }, { action: 'move', labelId: 'folder:Done' }], shortcut: 2, showInToolbar: true })
    expect(mocks.worker.request).toHaveBeenCalledWith({
      type: 'quick-actions:save', payload: { name: 'Triage', accountId: 'a1', steps: [{ action: 'read' }, { action: 'move', labelId: 'folder:Done' }], shortcut: 2, showInToolbar: true }
    })
    expect(() => invoke('mail:quick-actions:save', { name: 'Bad', steps: [{ action: 'drop table' }] })).toThrow(/unknown action/)
    expect(() => invoke('mail:quick-actions:save', { name: 'No account', steps: [{ action: 'label', labelId: 'x' }] })).toThrow(/choose an account/)
    expect(() => invoke('mail:quick-actions:save', { name: 'Shortcut', steps: [{ action: 'read' }], shortcut: 12 })).toThrow(/shortcut/)
    await invoke('mail:quick-actions:run', 'quick-1', [{ accountId: 'a1', threadIds: ['t1', 't1', 't2'] }])
    expect(mocks.worker.request).toHaveBeenCalledWith({ type: 'quick-actions:run', payload: { id: 'quick-1', targets: [{ accountId: 'a1', threadIds: ['t1', 't2'] }] } })
    expect(() => invoke('mail:quick-actions:run', 'quick-1', [])).toThrow(/at least one/)
    expect(() => invoke('mail:quick-actions:run', '', [{ accountId: 'a1', threadIds: ['t1'] }])).toThrow(/quick action id/)
    await invoke('mail:quick-actions:delete', 'quick-1')
    expect(mocks.worker.request).toHaveBeenCalledWith({ type: 'quick-actions:delete', payload: { id: 'quick-1' } })
  })

  it('creates, updates, and deletes writable Google calendar events', async () => {
    const calendar = { id: 'calendar', accountId: 'abcdef', provider: 'gmail', remoteId: 'remote-calendar', name: 'Work', canWrite: true }
    const input = {
      id: 'event', calendarId: 'calendar', title: 'Planning', start: '2026-08-10T09:00:00Z', end: '2026-08-10T10:00:00Z',
      color: '#6558e8', attendees: ['ada@example.test'], reminderMinutes: 15, recurrence: 'weekly'
    }
    mocks.setStoreSnapshot({ calendars: [calendar], events: [], contacts: [], sync: [] })
    await expect(invoke('productivity:event-create', input)).resolves.toBeDefined()
    expect(mocks.google.createEvent).toHaveBeenCalled()
    const current = { ...input, accountId: 'abcdef', provider: 'gmail', remoteId: 'remote-event', readOnly: false }
    mocks.setStoreSnapshot({ calendars: [calendar], events: [current], contacts: [], sync: [] })
    await expect(invoke('productivity:event-update', { ...input, title: 'Updated' })).resolves.toBeDefined()
    await expect(invoke('productivity:event-delete', 'event')).resolves.toBeDefined()
    expect(mocks.google.deleteEvent).toHaveBeenCalled()
    // Zoom and Webex coordination wraps every single-event write (meeting-coordinator.ts).
    expect(meetingMocks.coordinator.prepare).toHaveBeenCalledWith(calendar, expect.objectContaining({ title: 'Planning' }))
    expect(meetingMocks.coordinator.prepare).toHaveBeenCalledWith(calendar, expect.objectContaining({ title: 'Updated' }), current)
    expect(meetingMocks.coordinator.settle).toHaveBeenCalled()
    expect(meetingMocks.coordinator.eventDeleted).toHaveBeenCalledWith(current)
    expect(() => invoke('productivity:event-delete', '')).toThrow(/valid event/)
  })

  it('routes series-wide and this-and-following calendar writes to the series master', async () => {
    const calendar = { id: 'calendar', accountId: 'abcdef', provider: 'gmail', remoteId: 'remote-calendar', name: 'Work', canWrite: true }
    const input = {
      id: 'instance', calendarId: 'calendar', title: 'Standup', start: '2026-08-10T09:00:00Z', end: '2026-08-10T09:30:00Z',
      color: '#6558e8', attendees: [], reminderMinutes: 15, recurrence: 'none', seriesId: 'series', originalStart: '2026-08-10T09:00:00Z', timeZone: 'Europe/London'
    }
    const current = { ...input, accountId: 'abcdef', provider: 'gmail', remoteId: 'series_20260810', readOnly: false }
    mocks.setStoreSnapshot({ calendars: [calendar], events: [current], contacts: [], sync: [] })
    await expect(invoke('productivity:event-update', { ...input, title: 'Renamed' }, 'series')).resolves.toBeDefined()
    expect(mocks.google.updateEventSeries).toHaveBeenCalledWith(calendar, current, expect.objectContaining({ title: 'Renamed' }), 'series')
    // The write is followed by a refresh, which replaces the stored events.
    mocks.setStoreSnapshot({ calendars: [calendar], events: [current], contacts: [], sync: [] })
    await expect(invoke('productivity:event-delete', 'instance', 'following')).resolves.toBeDefined()
    expect(mocks.google.deleteEventSeries).toHaveBeenCalledWith(calendar, current, 'following')
    mocks.setStoreSnapshot({ calendars: [calendar], events: [current], contacts: [], sync: [] })
    await expect(invoke('productivity:event-update', input, 'occurrence')).resolves.toBeDefined()
    expect(mocks.google.updateEvent).toHaveBeenCalledWith(calendar, current, expect.objectContaining({ id: 'instance' }))
    expect(() => invoke('productivity:event-update', input, 'everything')).toThrow(/which events/)
    expect(() => invoke('productivity:event-delete', 'instance', 'everything')).toThrow(/which events/)
    expect(() => invoke('productivity:event-update', { ...input, occurrenceOf: 'master' })).toThrow(/valid event/)
  })

  it('rejects unavailable, read-only, moved, and unsupported calendar writes', async () => {
    const eventInput = { id: 'event', calendarId: 'calendar', title: 'Event', start: '2026-08-10T09:00:00Z', end: '2026-08-10T10:00:00Z', color: '#fff', attendees: [], reminderMinutes: 0 }
    mocks.setStoreSnapshot({ calendars: [], events: [], contacts: [], sync: [] })
    await expect(invoke('productivity:event-create', eventInput)).rejects.toThrow(/calendar is no longer/)
    await expect(invoke('productivity:event-update', eventInput)).rejects.toThrow(/event is no longer/)
    await expect(invoke('productivity:event-delete', 'event')).rejects.toThrow(/event is no longer/)
    const microsoftCalendar = { id: 'calendar', accountId: '123456', provider: 'microsoft' }
    const readOnly = { ...eventInput, accountId: '123456', provider: 'microsoft', remoteId: 'remote', readOnly: true }
    mocks.setStoreSnapshot({ calendars: [microsoftCalendar], events: [readOnly], contacts: [], sync: [] })
    await expect(invoke('productivity:event-create', eventInput)).rejects.toThrow(/cannot be edited/)
    await expect(invoke('productivity:event-update', eventInput)).rejects.toThrow(/cannot be edited/)
    await expect(invoke('productivity:event-delete', 'event')).rejects.toThrow(/cannot be deleted/)
  })

  it('creates, updates, and deletes writable provider contacts', async () => {
    const input = { id: 'contact', name: 'Ada Lovelace', email: 'ada@example.test', phone: '+44', company: 'Analytical', title: 'Programmer', group: 'Google', notes: 'Notes', favorite: false, color: '#4d8f78' }
    await invoke('mail:accounts:connect')
    mocks.setStoreSnapshot({ calendars: [], events: [], contacts: [], sync: [] })
    await expect(invoke('productivity:contact-create', 'abcdef', input)).resolves.toMatchObject({ contact: expect.objectContaining({ remoteId: 'people/new' }) })
    expect(mocks.google.createContact).toHaveBeenCalledWith(input)

    const current = { ...input, id: 'abcdef:google-contact:people/existing', remoteId: 'people/existing', accountId: 'abcdef', provider: 'gmail', readOnly: false }
    mocks.setStoreSnapshot({ calendars: [], events: [], contacts: [current], sync: [] })
    await expect(invoke('productivity:contact-update', { ...input, id: current.id, name: 'Ada King' })).resolves.toBeDefined()
    await expect(invoke('productivity:contact-delete', current.id)).resolves.toBeDefined()
    expect(mocks.google.updateContact).toHaveBeenCalled()
    expect(mocks.google.deleteContact).toHaveBeenCalledWith(current)
  })

  it('routes contact history through the mail worker and registers the contact merge handlers', async () => {
    await invoke('mail:contact-history:messages', { addresses: ['Ada@Example.test', 'nope'], accountIds: ['a1b2'], pageSize: 999 })
    expect(mocks.worker.request).toHaveBeenCalledWith({ type: 'contacts:history', payload: { addresses: ['ada@example.test'], accountIds: ['a1b2'], includeArchivedAccounts: true, cursor: undefined, pageSize: 100 } })
    for (const channel of ['contacts:merges', 'contacts:merge-provider', 'contacts:merge-local-record', 'contacts:merge-undo', 'contacts:associations', 'contacts:associate', 'contacts:association-remove']) {
      expect(mocks.ipcHandlers.has(channel), channel).toBe(true)
    }
    expect(() => invoke('contacts:merge-provider', { survivorId: 'a', loserId: 'a', merged: {} })).toThrow(/review the merged details/)
  })

  it('rejects provider contact edits made against an older revision', async () => {
    await invoke('mail:accounts:connect')
    const current = { id: 'abcdef:google-contact:people/existing', remoteId: 'people/existing', accountId: 'abcdef', provider: 'gmail', readOnly: false, revision: 'etag-2', name: 'Ada', email: '', group: 'Google', favorite: false, color: '#4d8f78' }
    mocks.setStoreSnapshot({ calendars: [], events: [], contacts: [current], sync: [] })
    mocks.google.updateContact.mockClear()
    await expect(invoke('productivity:contact-update', { ...current, revision: 'etag-1', name: 'Ada King' })).rejects.toThrow(/changed since you opened it/)
    expect(mocks.google.updateContact).not.toHaveBeenCalled()
    expect(() => invoke('productivity:contact-update', { ...current, name: 'Ada King', photo: 'https://example.test/x.png' })).toThrow(/valid contact details/)
    await expect(invoke('productivity:contact-update', { ...current, name: 'Ada King', emails: [{ value: 'ada@example.test', type: 'work' }], groups: ['Team'] })).resolves.toBeDefined()
  })

  it('manages Google contact groups and their membership through IPC', async () => {
    await invoke('mail:accounts:connect')
    const group = { id: 'abcdef:google-group:contactGroups/team', remoteId: 'contactGroups/team', accountId: 'abcdef', provider: 'gmail', name: 'Team', system: false, readOnly: false }
    const member = { id: 'abcdef:google-contact:people/1', remoteId: 'people/1', accountId: 'abcdef', provider: 'gmail', readOnly: false, name: 'Ada', email: 'ada@example.test', group: 'Team', groups: ['Team'], groupIds: ['contactGroups/team'], favorite: false, color: '#4d8f78' }
    mocks.setStoreSnapshot({ calendars: [], events: [], contacts: [member], contactGroups: [group], sync: [] })
    mocks.store.accountData.mockReturnValue({ calendars: [], events: [], contacts: [member], contactGroups: [{ ...group, name: 'Crew' }] } as any)
    await expect(invoke('productivity:contact-group-create', 'abcdef', 'Book club')).resolves.toBeDefined()
    expect(mocks.store.upsertContactGroup).toHaveBeenCalledWith(expect.objectContaining({ name: 'Book club' }))
    await invoke('productivity:contact-group-rename', group.id, 'Crew')
    expect(mocks.store.upsertContact).toHaveBeenCalledWith(expect.objectContaining({ id: member.id, groups: ['Crew'], group: 'Crew' }))
    await invoke('productivity:contact-group-members', group.id, [member.id], [])
    expect(mocks.google.modifyContactGroupMembers).toHaveBeenCalledWith(group, [member], [])
    await invoke('productivity:contact-group-delete', group.id)
    expect(mocks.store.deleteContactGroup).toHaveBeenCalledWith(group.id)
    expect(mocks.store.upsertContact).toHaveBeenLastCalledWith(expect.objectContaining({ groupIds: [], groups: [], group: 'Google' }))
    expect(() => invoke('productivity:contact-group-create', 'abcdef', ' ')).toThrow(/group name/)
    expect(() => invoke('productivity:contact-group-members', group.id, [], [])).toThrow(/Choose contacts/)
    await expect(invoke('productivity:contact-group-members', group.id, ['missing'], [])).rejects.toThrow(/no longer available/)
    await expect(invoke('productivity:contact-group-delete', 'missing')).rejects.toThrow(/no longer available/)
    await expect(invoke('productivity:contact-group-create', '123456', 'Outlook list')).rejects.toThrow(/Google accounts/)
    mocks.store.accountData.mockReturnValue({ calendars: [], events: [], contacts: [] } as any)
  })

  it('validates provider contact writes and protects unavailable or read-only records', async () => {
    const valid = { id: 'contact', name: 'Ada', email: '', group: 'Google', favorite: false, color: '#4d8f78' }
    for (const [accountId, input] of [[3, valid], ['', valid], ['a1b2', { ...valid, name: '' }], ['a1b2', { ...valid, favorite: 'yes' }]]) {
      expect(() => invoke('productivity:contact-create', accountId as any, input)).toThrow()
    }
    expect(() => invoke('productivity:contact-delete', '')).toThrow(/valid contact/)
    mocks.setStoreSnapshot({ calendars: [], events: [], contacts: [], sync: [] })
    await expect(invoke('productivity:contact-update', valid)).rejects.toThrow(/no longer available/)
    await expect(invoke('productivity:contact-delete', 'missing')).rejects.toThrow(/no longer available/)
    const readOnly = { ...valid, remoteId: 'remote', accountId: 'a1b2', provider: 'gmail', readOnly: true }
    mocks.setStoreSnapshot({ calendars: [], events: [], contacts: [readOnly], sync: [] })
    await expect(invoke('productivity:contact-update', readOnly)).rejects.toThrow(/enable Contacts editing/)
    await expect(invoke('productivity:contact-delete', readOnly.id)).rejects.toThrow(/enable Contacts editing/)
  })

  it('exposes update controls and validates valid rule actions', async () => {
    expect(invoke('app:update:status')).toEqual({ phase: 'idle', currentVersion: '0.4.0' })
    await expect(invoke('app:update:check')).resolves.toEqual({ phase: 'current' })
    await expect(invoke('app:update:download')).resolves.toEqual({ phase: 'ready' })
    invoke('app:update:install'); expect(mocks.updateManager.install).toHaveBeenCalled()
    const base = { accountId: 'a1b2', name: 'Rule', enabled: true, match: 'any', conditions: [{ field: 'subject', operator: 'contains', value: 'hello' }] }
    await invoke('mail:rules:save', { ...base, actions: [{ action: 'label', labelId: 'label' }] })
    for (const rule of [
      null, { ...base, actions: [] }, { ...base, actions: [{ action: 'unknown' }] },
      { ...base, actions: [{ action: 'move' }] }, { ...base, conditions: [{ field: 'unknown', operator: 'contains', value: 'x' }], actions: [{ action: 'archive' }] }
    ]) expect(() => invoke('mail:rules:save', rule)).toThrow()
    await invoke('mail:rules:delete', 'rule')
    await invoke('mail:rules:run', 'rule')
  })

  it('exhaustively validates draft, rule, preference, and local-module boundaries', async () => {
    const draft = { id: 'draft', accountId: 'a1b2', to: ['reader@example.test'], cc: [], bcc: [], subject: 'Subject', text: 'Body', attachmentPaths: [] }
    for (const change of [
      { accountId: 3 }, { accountId: 'x'.repeat(201) }, { id: 3 }, { id: 'x'.repeat(201) },
      { cc: 'bad' }, { bcc: 'bad' }, { attachmentPaths: 'bad' }, { to: [3] },
      { subject: 3 }, { html: 3 }, { html: 'x'.repeat(20_000_001) }, { text: 3 },
      { attachmentPaths: [3] }
    ] as Array<Record<string, unknown>>) expect(() => invoke('mail:drafts:save', { ...draft, ...change })).toThrow()
    expect(() => invoke('mail:drafts:schedule', draft, 3)).toThrow(/valid scheduled send time/)
    expect(() => invoke('mail:drafts:schedule', draft, '')).toThrow(/valid scheduled send time/)
    expect(() => invoke('mail:drafts:schedule', draft, 'x'.repeat(101))).toThrow(/valid scheduled send time/)
    mocks.setStatResult(new Error('gone'))
    expect(() => invoke('mail:drafts:save', { ...draft, attachmentPaths: ['C:\\approved.txt'] })).toThrow(/no longer available/)
    mocks.setStatResult({ size: 12, isFile: () => true })

    const base = { accountId: 'a1b2', name: 'Rule', enabled: true, match: 'all', conditions: [{ field: 'from', operator: 'contains', value: 'x' }], actions: [{ action: 'archive' }] }
    const invalidRules = [
      { ...base, id: 3 }, { ...base, id: '' }, { ...base, id: 'x'.repeat(201) },
      { ...base, accountId: 3 }, { ...base, accountId: '' }, { ...base, accountId: 'x'.repeat(201) },
      { ...base, name: 3 }, { ...base, name: ' ' }, { ...base, name: 'x'.repeat(201) },
      { ...base, enabled: 'yes' }, { ...base, match: 'none' }, { ...base, conditions: 'bad' },
      { ...base, conditions: Array.from({ length: 11 }, () => base.conditions[0]) }, { ...base, actions: 'bad' },
      { ...base, actions: Array.from({ length: 11 }, () => base.actions[0]) },
      { ...base, conditions: [null] }, { ...base, conditions: [{ field: 'from', operator: 'bad', value: 'x' }] },
      { ...base, conditions: [{ field: 'from', operator: 'contains', value: 3 }] },
      { ...base, conditions: [{ field: 'from', operator: 'contains', value: ' ' }] },
      { ...base, conditions: [{ field: 'from', operator: 'contains', value: 'x'.repeat(501) }] },
      { ...base, actions: [null] }, { ...base, actions: [{ action: 'label', labelId: 3 }] },
      { ...base, actions: [{ action: 'label', labelId: '' }] }, { ...base, actions: [{ action: 'move', labelId: 'x'.repeat(501) }] }
    ]
    for (const rule of invalidRules) expect(() => invoke('mail:rules:save', rule)).toThrow()
    await invoke('mail:rules:save', { ...base, id: 'rule', actions: [{ action: 'move', labelId: 'folder' }] })

    for (const snapshot of [
      3, {}, { tasks: 'bad', notes: [] }, { tasks: [], notes: 'bad' },
      { tasks: Array.from({ length: 100_001 }, () => ({})), notes: [] },
      { tasks: [], notes: Array.from({ length: 100_001 }, () => ({ id: 'n', title: 'n', content: '' })) },
      { tasks: [null], notes: [] }, { tasks: [{ id: 3, title: 'x' }], notes: [] },
      { tasks: [{ id: 'x', title: 3 }], notes: [] }, { tasks: [{ id: 'x'.repeat(301), title: 'x' }], notes: [] },
      { tasks: [{ id: 'x', title: 'x'.repeat(10_001) }], notes: [] }, { tasks: [], notes: [null] },
      { tasks: [], notes: [{ id: 3, title: 'x', content: '' }] }, { tasks: [], notes: [{ id: 'n', title: 3, content: '' }] },
      { tasks: [], notes: [{ id: 'n', title: 'x', content: 3 }] }, { tasks: [], notes: [{ id: 'x'.repeat(301), title: 'x', content: '' }] },
      { tasks: [], notes: [{ id: 'n', title: 'x'.repeat(10_001), content: '' }] }, { tasks: [], notes: [{ id: 'n', title: 'x', content: 'x'.repeat(10_000_001) }] },
      { tasks: [], notes: [], contactLists: 'bad' }, { tasks: [], notes: [], contactLists: [{ id: 'l', name: 'Team', source: 'local', members: [{ email: 'nope' }] }] },
      { tasks: [], notes: [], contacts: [{ id: 'c', name: 'Ada', email: '', group: 'P', favorite: false, color: '#000', source: 'local', photo: 'data:text/html;base64,AAAA' }] }
    ]) expect(() => invoke('productivity:local-save', snapshot)).toThrow(/invalid/)
    expect(() => invoke('productivity:local-save', { tasks: [], notes: [], contactLists: [{ id: 'l', name: 'Team', source: 'local', members: [{ email: 'ada@example.test', contactId: 'c' }] }] })).not.toThrow()

    const settings = { theme: 'system', density: 'comfortable', closeToTray: true, notifications: true, startModule: 'mail' }
    expect(invoke('preferences:save', { settings: { ...settings, profile: { displayName: 'Alex Avery', email: 'alex@aerio.app' } } })).toHaveProperty('savedAt')
    expect((invoke('preferences:load') as any).settings.profile).toBeUndefined()
    expect(invoke('preferences:save', { settings: { ...settings, profile: { displayName: 'Name only' } } })).toHaveProperty('savedAt')
  })

  it('checks every calendar-event boundary and provider write constraint', async () => {
    const valid = {
      id: 'event', calendarId: 'calendar', title: 'Event', start: '2026-08-10T09:00:00Z', end: '2026-08-10T10:00:00Z',
      location: 'Room', description: 'Notes', color: '#fff', attendees: ['a@example.test'], reminderMinutes: 0, recurrence: 'none'
    }
    const invalid = [
      null, 3, { ...valid, id: 3 }, { ...valid, id: '' }, { ...valid, id: 'x'.repeat(501) },
      { ...valid, calendarId: 3 }, { ...valid, calendarId: '' }, { ...valid, title: 3 }, { ...valid, title: ' ' },
      { ...valid, start: 3 }, { ...valid, start: 'x'.repeat(101) }, { ...valid, end: 3 }, { ...valid, end: 'x'.repeat(101) },
      { ...valid, start: 'bad' }, { ...valid, end: 'bad' }, { ...valid, end: valid.start },
      { ...valid, location: 3 }, { ...valid, location: 'x'.repeat(2_001) }, { ...valid, description: 3 }, { ...valid, description: 'x'.repeat(100_001) },
      { ...valid, color: 3 }, { ...valid, color: 'x'.repeat(101) }, { ...valid, attendees: 'bad' },
      { ...valid, attendees: Array.from({ length: 1_001 }, () => 'a@example.test') }, { ...valid, attendees: [3] }, { ...valid, attendees: ['x'.repeat(501)] },
      { ...valid, reminderMinutes: 1.5 }, { ...valid, reminderMinutes: -1 }, { ...valid, reminderMinutes: 40_321 }, { ...valid, recurrence: 'yearly' }
    ]
    for (const input of invalid) expect(() => invoke('productivity:event-create', input)).toThrow(/valid event/)

    const calendar = { id: 'calendar', accountId: 'abcdef', provider: 'gmail', remoteId: 'remote-calendar', name: 'Work', canWrite: true }
    mocks.setStoreSnapshot({ calendars: [calendar], events: [], contacts: [], sync: [] })
    for (const recurrence of [undefined, 'none', 'daily', 'weekly', 'monthly']) {
      await invoke('productivity:event-create', { ...valid, recurrence })
    }
    const current = { ...valid, accountId: 'abcdef', provider: 'gmail', remoteId: 'remote-event', readOnly: false }
    mocks.setStoreSnapshot({ calendars: [], events: [current], contacts: [], sync: [] })
    await expect(invoke('productivity:event-update', valid)).rejects.toThrow(/calendar is no longer/)
    await expect(invoke('productivity:event-delete', 'event')).rejects.toThrow(/calendar is no longer/)
    mocks.setStoreSnapshot({ calendars: [calendar], events: [current], contacts: [], sync: [] })
    await expect(invoke('productivity:event-update', { ...valid, calendarId: 'moved' })).rejects.toThrow(/Moving an existing event/)
    const unsupported = { ...calendar, provider: 'microsoft' }
    mocks.setStoreSnapshot({ calendars: [unsupported], events: [current], contacts: [], sync: [] })
    await expect(invoke('productivity:event-update', valid)).rejects.toThrow(/connection changed/)
    await expect(invoke('productivity:event-delete', 'event')).rejects.toThrow(/connection changed/)
    for (const eventId of [3, '', 'x'.repeat(501)]) expect(() => invoke('productivity:event-delete', eventId)).toThrow(/valid event/)
  })

  it('blocks every private-address family and permits public IPv4 and IPv6 image hosts', async () => {
    const handle = mocks.protocolHandlers.get('aerio-image')!
    const fetchFor = async (host: string, address: string) => {
      mocks.lookup.mockResolvedValueOnce([{ address, family: address.includes(':') ? 6 : 4 }] as never)
      const encoded = Buffer.from(`https://${host}/image.png`).toString('base64url')
      return handle({ url: `aerio-image://fetch/${encoded}` })
    }
    for (const [index, address] of [
      '0.1.2.3', '10.1.2.3', '127.1.2.3', '100.64.0.1', '169.254.1.1', '172.16.1.1', '172.31.1.1', '192.168.1.1', '224.0.0.1',
      '::1', '::', 'fc00::1', 'fd00::1', 'fe80::1', 'fe90::1', 'fea0::1', 'feb0::1', 'not-an-ip'
    ].entries()) expect((await fetchFor(`private-${index}.example`, address)).status).toBe(403)
    expect((await fetchFor('public-v4.example', '100.128.0.1')).status).toBe(200)
    expect((await fetchFor('public-v6.example', '2001:4860:4860::8888')).status).toBe(200)
    mocks.lookup.mockResolvedValueOnce([] as never)
    const none = Buffer.from('https://no-address.example/image.png').toString('base64url')
    expect((await handle({ url: `aerio-image://fetch/${none}` })).status).toBe(403)
    for (const host of ['localhost', 'sub.localhost', 'printer.local']) {
      const encoded = Buffer.from(`https://${host}/image.png`).toString('base64url')
      expect((await handle({ url: `aerio-image://fetch/${encoded}` })).status).toBe(403)
    }
  })

  it('covers favicon normalization, in-flight de-duplication, and image/profile edge cases', async () => {
    const handle = mocks.protocolHandlers.get('aerio-image')!
    mocks.net.fetch.mockResolvedValueOnce(new Response(new Uint8Array(), { status: 200 }))
    expect((await handle({ url: 'aerio-image://favicon/zero.example' })).status).toBe(404)
    mocks.net.fetch.mockResolvedValueOnce(new Response(Uint8Array.from([1]), { status: 200 }))
    mocks.image.toPNG.mockReturnValueOnce(Buffer.alloc(0))
    expect((await handle({ url: 'aerio-image://favicon/no-normalized.example' })).status).toBe(404)

    let release!: (value: Response) => void
    const pending = new Promise<Response>((resolve) => { release = resolve })
    mocks.net.fetch.mockReturnValueOnce(pending as never)
    const first = handle({ url: 'aerio-image://favicon/concurrent.example' })
    const second = handle({ url: 'aerio-image://favicon/concurrent.example' })
    release(new Response(Uint8Array.from([1]), { status: 200 }))
    expect((await first).status).toBe(200)
    expect((await second).status).toBe(200)

    mocks.setOpenResult({ canceled: false, filePaths: ['C:\\portrait.png'] })
    mocks.image.isEmpty.mockReturnValueOnce(true)
    await expect(invoke('profile:image:choose')).rejects.toThrow(/could not be opened/)
    mocks.image.getSize.mockReturnValueOnce({ width: 64, height: 64 })
    await expect(invoke('profile:image:choose')).resolves.toBe('data:image/png;base64,AA==')
    mocks.setOpenResult({ canceled: false, filePaths: ['C:\\creds.json'] })
    await expect(invoke('gmail:credentials:import')).resolves.toEqual({ configured: true })
    expect(mocks.vault.importConfig).toHaveBeenCalledWith('C:\\creds.json')
  })

  it('covers reconnect variants, account-setting limits, worker-event diagnostics, and app lifecycle hooks', async () => {
    mocks.accounts = [{ id: '123456', provider: 'microsoft', email: 'ms@example.test' }]
    await invoke('mail:accounts:reconnect', '123456')
    expect(mocks.vault.authorizeMicrosoft).toHaveBeenCalledWith({ accountId: '123456', email: 'ms@example.test' })
    expect(() => invoke('mail:accounts:imap-settings', '123456')).toThrow(/does not use IMAP/)
    mocks.accounts = [{ id: 'abcdef', provider: 'gmail', email: 'person@example.test' }]
    expect(() => invoke('mail:accounts:imap-settings', 'abcdef')).toThrow(/does not use IMAP/)
    for (const input of [
      null, { accountId: 3, displayName: 'Name', color: '#123456', signature: '' },
      { accountId: 'id', displayName: ' ', color: '#123456', signature: '' },
      { accountId: 'id', displayName: 'x'.repeat(201), color: '#123456', signature: '' },
      { accountId: 'id', displayName: 'Name', color: 'red', signature: '' },
      { accountId: 'id', displayName: 'Name', color: '#123456', signature: 3 },
      { accountId: 'id', displayName: 'Name', color: '#123456', signature: 'x'.repeat(20_001) }
    ]) expect(() => invoke('mail:accounts:update', input)).toThrow()

    mocks.emitWorker({ type: 'sync-progress', payload: { accountId: 'a1b2', phase: 'error', error: 'failed' } })
    mocks.emitWorker({ type: 'connectivity', payload: { online: false } })
    mocks.emitWorker({ type: 'new-mail', payload: { accountId: 'a1b2', count: 1, sender: '', subject: '' } })
    const secondInstance = mocks.appHandlers.get('second-instance')
    secondInstance?.()
    mocks.appHandlers.get('window-all-closed')?.()
    const rejectionHandler = process.listeners('unhandledRejection').at(-1) as ((reason: unknown) => void) | undefined
    rejectionHandler?.('plain failure')
    const exceptionHandler = process.listeners('uncaughtExceptionMonitor').at(-1) as ((error: Error) => void) | undefined
    exceptionHandler?.(new Error('monitored'))
    expect(mocks.diagnosticLogger.log).toHaveBeenCalled()
  })

  it('registers native sign-in startup only for packaged applications', () => {
    const previous = invoke('preferences:load')
    const save = (launchAtLogin: boolean) => invoke('preferences:save', { ...previous, settings: { ...previous.settings, launchAtLogin } })
    mocks.app.setLoginItemSettings.mockClear()
    mocks.setLinuxLoginItem.mockClear()
    save(true)
    expect(mocks.app.setLoginItemSettings).not.toHaveBeenCalled()
    expect(mocks.setLinuxLoginItem).not.toHaveBeenCalled()
    try {
      mocks.app.isPackaged = true
      save(true)
      save(false)
      if (process.platform === 'win32') {
        expect(mocks.app.setLoginItemSettings.mock.calls).toEqual([
          [{ openAtLogin: true, args: ['--aerio-login'] }],
          [{ openAtLogin: false, args: ['--aerio-login'] }]
        ])
      } else if (process.platform === 'darwin') expect(mocks.app.setLoginItemSettings.mock.calls).toEqual([[{ openAtLogin: true }], [{ openAtLogin: false }]])
      else expect(mocks.app.setLoginItemSettings).not.toHaveBeenCalled()
      if (process.platform === 'linux') {
        expect(mocks.setLinuxLoginItem.mock.calls.map(([enabled]) => enabled)).toEqual([true, false])
        mocks.setLinuxLoginItem.mockImplementationOnce(() => { throw new Error('Startup registration failed') })
        expect(() => save(true)).toThrow('Startup registration failed')
        expect(invoke('preferences:load').settings.launchAtLogin).toBe(false)
      } else expect(mocks.setLinuxLoginItem).not.toHaveBeenCalled()
    } finally {
      mocks.app.isPackaged = false
      invoke('preferences:save', previous)
    }
  })

  it('routes notifications to the correct conversation and respects preferences, platform support, and app lock', () => {
    const previous = invoke('preferences:load')
    const setEnabled = (notifications: boolean) => invoke('preferences:save', { ...previous, settings: { ...previous.settings, notifications } })
    const emit = (payload: any) => mocks.emitWorker({ type: 'new-mail', payload })
    const payload = { accountId: 'a1b2', threadId: 'notification-thread', count: 1, sender: 'Ada', subject: 'Notification fixture' }
    try {
      setEnabled(false)
      const before = mocks.notifications.length
      emit(payload)
      expect(mocks.notifications).toHaveLength(before)
      setEnabled(true)
      mocks.Notification.isSupported.mockReturnValue(false)
      emit(payload)
      expect(mocks.notifications).toHaveLength(before)
      mocks.Notification.isSupported.mockReturnValue(true)
      emit(payload)
      const notification = mocks.notifications.at(-1)
      expect(notification.options).toMatchObject({ title: 'Ada', body: 'Notification fixture' })
      expect(notification.show).toHaveBeenCalledOnce()
      const main = mocks.windows.filter((window) => window.options.title === 'Aerio').at(-1)
      main.minimized = true
      notification.handlers.get('click')()
      expect(main.restore).toHaveBeenCalled()
      expect(main.show).toHaveBeenCalled()
      expect(main.focus).toHaveBeenCalled()
      expect(mocks.windows.at(-1).loadFile).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ query: expect.objectContaining({ accountId: 'a1b2', threadId: 'notification-thread' }) }))
      const windows = mocks.windows.length
      notification.handlers.get('click')()
      expect(mocks.windows).toHaveLength(windows)
      emit({ accountId: 'a1b2', count: 3 })
      expect(mocks.notifications.at(-1).options).toMatchObject({ title: '3 new messages', body: 'Open Aerio to view your inbox' })
      mocks.notifications.at(-1).handlers.get('click')()
      expect(mocks.windows).toHaveLength(windows)
      invoke('app-lock:enable', 'notification lock fixture')
      invoke('app-lock:lock')
      notification.handlers.get('click')()
      expect(invoke('app-lock:status')).toEqual({ enabled: true, locked: true })
      expect(mocks.windows).toHaveLength(windows)
      invoke('app-lock:disable', 'notification lock fixture')
    } finally {
      mocks.Notification.isSupported.mockReturnValue(true)
      invoke('preferences:save', previous)
    }
  })

  it('persists safe notification controls and routes native buttons once through the mail worker', async () => {
    const previous = invoke('preferences:load')
    try {
      invoke('preferences:save', { ...previous, settings: { ...previous.settings, notifications: true, mailNotifications: { actions: ['archive', 'untrusted command'], preview: 'hidden', silent: true, accounts: {}, categories: ['primary'] } } })
      expect(invoke('preferences:load').settings.mailNotifications).toMatchObject({ actions: ['archive'], preview: 'hidden', silent: true })
      mocks.emitWorker({ type: 'new-mail', payload: { accountId: 'a1b2', threadId: 'action-fixture', count: 1, sender: 'Private sender', subject: 'Private subject', category: 'primary' } })
      const notice = mocks.notifications.at(-1)
      expect(notice.options).toMatchObject({ title: 'New message', body: 'Open Aerio to view your inbox', silent: true })
      if (process.platform === 'win32' || process.platform === 'darwin') {
        expect(notice.options.actions).toEqual([{ type: 'button', text: 'Archive' }])
        notice.handlers.get('action')({ actionIndex: 0 })
        notice.handlers.get('action')({ actionIndex: 0 })
        await vi.waitFor(() => expect(mocks.worker.request).toHaveBeenCalledWith({ type: 'mail:action', payload: { accountId: 'a1b2', threadIds: ['action-fixture'], action: 'archive' } }))
        expect(mocks.worker.request.mock.calls.filter(([command]: any[]) => command.type === 'mail:action' && command.payload.threadIds.includes('action-fixture'))).toHaveLength(1)
      }
      const count = mocks.notifications.length
      mocks.emitWorker({ type: 'new-mail', payload: { accountId: 'a1b2', count: 1, category: 'promotions' } })
      expect(mocks.notifications).toHaveLength(count)
    } finally { invoke('preferences:save', previous) }
  })

  it('validates reply watch requests and notifies replies and expired deadlines while hidden in the tray', async () => {
    const future = new Date(Date.now() + 60 * 60_000).toISOString()
    expect(() => invoke('mail:reply-watches:create', { accountId: 'a1b2' })).toThrow(/sent or outgoing message/)
    expect(() => invoke('mail:reply-watches:create', { accountId: 'a1b2', draftId: 'd', messageId: 'm' })).toThrow(/sent or outgoing message/)
    expect(() => invoke('mail:reply-watches:create', { accountId: 'a1b2', draftId: 'd', deadlineAt: '2020-01-01T00:00:00Z' })).toThrow(/Reply deadline must be in the future/)
    expect(() => invoke('mail:reply-watches:cancel', '')).toThrow(/reply watch/)
    await invoke('mail:reply-watches:create', { accountId: 'a1b2', draftId: 'draft', deadlineAt: future })
    expect(mocks.worker.request).toHaveBeenCalledWith({ type: 'reply-watches:create', payload: { accountId: 'a1b2', draftId: 'draft', deadlineAt: future } })
    await invoke('mail:reply-watches:create', { accountId: 'a1b2', messageId: 'sent' })
    expect(mocks.worker.request).toHaveBeenCalledWith({ type: 'reply-watches:create', payload: { accountId: 'a1b2', messageId: 'sent', deadlineAt: undefined } })
    await invoke('mail:reply-watches:list', ['a1b2', 7])
    expect(mocks.worker.request).toHaveBeenCalledWith({ type: 'reply-watches:list', payload: { accountIds: ['a1b2'] } })
    await invoke('mail:reply-watches:cancel', 'watch')
    expect(mocks.worker.request).toHaveBeenCalledWith({ type: 'reply-watches:cancel', payload: { id: 'watch' } })

    const main = mocks.windows.filter((window) => window.options.title === 'Aerio').at(-1)
    const visible = main.visible
    main.visible = false
    try {
      const watch = { id: 'w', accountId: 'a1b2', subject: 'Proposal', recipients: ['ada@example.test'], status: 'replied', createdAt: future, threadId: 'sent-thread', replyThreadId: 'reply-thread', replyFrom: 'Ada <ada@example.test>' }
      mocks.emitWorker({ type: 'reply-watch', payload: { watch, reason: 'replied' } })
      const replied = mocks.notifications.at(-1)
      expect(replied.options).toMatchObject({ title: 'Reply from Ada <ada@example.test>', body: 'Proposal' })
      expect(replied.show).toHaveBeenCalledOnce()
      replied.handlers.get('click')()
      expect(mocks.windows.at(-1).loadFile).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ query: expect.objectContaining({ accountId: 'a1b2', threadId: 'reply-thread' }) }))
      mocks.emitWorker({ type: 'reply-watch', payload: { watch: { ...watch, status: 'expired', subject: '', replyThreadId: undefined, replyFrom: undefined }, reason: 'expired' } })
      expect(mocks.notifications.at(-1).options).toMatchObject({ title: 'No reply yet', body: '(No subject) — the reply deadline has passed' })
    } finally {
      main.visible = visible
    }
  })

  it('opens and composes from the tray without bypassing the app lock', () => {
    const main = mocks.windows.filter((window) => window.options.title === 'Aerio').at(-1)
    const tray = mocks.trays[0]
    const menu = tray.setContextMenu.mock.calls[0][0]
    main.visible = false
    main.minimized = true
    tray.handlers.get('double-click')()
    expect(main.visible).toBe(true)
    expect(main.minimized).toBe(false)
    main.webContents.send.mockClear()
    menu.find((item: any) => item.label === 'Compose message').click()
    expect(main.webContents.send).toHaveBeenCalledWith('command:compose')
    invoke('app-lock:enable', 'tray lock fixture')
    invoke('app-lock:lock')
    main.webContents.send.mockClear()
    menu.find((item: any) => item.label === 'Compose message').click()
    expect(main.webContents.send).not.toHaveBeenCalledWith('command:compose')
    expect(invoke('app-lock:status').locked).toBe(true)
    invoke('app-lock:disable', 'tray lock fixture')
    main.handlers.get('ready-to-show')?.()
    expect(main.minimize).not.toHaveBeenCalled()
  })

  it('uses background polling when hidden/minimized/unfocused and resumes promptly on focus', () => {
    const main = mocks.windows.filter((window) => window.options.title === 'Aerio').at(-1)
    for (const state of [
      { visible: true, focused: true, minimized: false, event: 'focus', intervalMs: 15_000, immediate: true },
      { visible: false, focused: true, minimized: false, event: 'hide', intervalMs: 60_000, immediate: false },
      { visible: true, focused: false, minimized: false, event: 'blur', intervalMs: 60_000, immediate: false },
      { visible: true, focused: true, minimized: true, event: 'minimize', intervalMs: 60_000, immediate: false },
      { visible: true, focused: true, minimized: false, event: 'restore', intervalMs: 15_000, immediate: true }
    ]) {
      Object.assign(main, { visible: state.visible, focused: state.focused, minimized: state.minimized })
      main.handlers.get(state.event)()
      expect(mocks.worker.request).toHaveBeenLastCalledWith({ type: 'polling', payload: { intervalMs: state.intervalMs, immediate: state.immediate } })
    }
  })

  it('covers renderer fallbacks, optional IPC results, and ownerless dialogs', async () => {
    const activeMain = mocks.windows.filter((window) => window.options.title === 'Aerio').at(-1)
    const openHandler = activeMain.webContents.handlers.get('window-open')!
    expect(openHandler({ url: 'file:///blocked', frameName: '' })).toEqual({ action: 'deny' })
    const plainChild = new mocks.FakeBrowserWindow({ title: 'Plain child' })
    activeMain.webContents.handlers.get('did-create-window')?.(plainChild, { frameName: 'ordinary-window' })
    expect(plainChild.webContents.setWindowOpenHandler).not.toHaveBeenCalled()
    const preventDefault = vi.fn()
    activeMain.webContents.handlers.get('will-navigate')?.({ preventDefault }, 'file:///blocked')
    expect(preventDefault).toHaveBeenCalled()

    for (const input of [null, {}, { title: 3 }, { title: 'Message', source: 'local', accountId: 'a', threadId: 't' }, { title: 'Message', source: 'connected', accountId: '', threadId: 't' }, { title: 'Message', source: 'connected', accountId: 'a', threadId: 't', messageId: '' }]) {
      expect(() => invoke('window:open-message', input)).toThrow(/Invalid message/)
    }
    invoke('window:open-message', { title: 'Message with id', source: 'connected', accountId: 'a', threadId: 't', messageId: 'm' })
    expect(mocks.windows.at(-1).loadFile).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ query: expect.objectContaining({ messageId: 'm' }) }))
    expect(invokeOwnerless('window:is-maximized')).toBe(false)
    expect(() => invokeOwnerless('window:maximize')).not.toThrow()

    expect(() => invoke('productivity:event-update', { title: '' })).toThrow(/valid event/)
    await invoke('mail:recipients:suggest', 42 as any)
    expect(mocks.worker.request).toHaveBeenCalledWith(expect.objectContaining({ type: 'recipients:suggest', payload: expect.objectContaining({ query: '' }) }))
    await invoke('mail:accounts:imap-update', 'imap-id', {})
    expect(mocks.validateImap).toHaveBeenCalledWith(expect.objectContaining({ password: 'old' }))
    mocks.worker.request.mockResolvedValueOnce(undefined)
    await expect(invoke('mail:drafts:get', 'missing')).resolves.toBeUndefined()

    activeMain.handlers.get('closed')?.()
    mocks.setOpenResult({ canceled: false, filePaths: [] })
    await expect(invoke('files:choose')).resolves.toEqual([])
    await expect(invoke('gmail:credentials:import')).resolves.toEqual({ configured: true })
    mocks.setOpenResult({ canceled: false, filePaths: ['C:\\large-profile.png'] })
    mocks.image.getSize.mockReturnValueOnce({ width: 512, height: 256 })
    await expect(invokeOwnerless('profile:image:choose')).resolves.toBe('data:image/png;base64,AA==')
    expect(mocks.image.resize).toHaveBeenCalledWith({ width: 256, height: 128, quality: 'best' })
    mocks.setSaveResult({ canceled: false })
    await expect(invoke('mail:attachment:save', 'a', 'm', 'x', '...')).resolves.toEqual({})
    await expect(invokeOwnerless('mail:diagnostics:export')).resolves.toEqual({})

    process.env.ELECTRON_RENDERER_URL = 'http://localhost:5173/'
    mocks.appHandlers.get('activate')?.()
    expect(mocks.windows.filter((window) => window.options.title === 'Aerio').at(-1).loadURL).toHaveBeenCalledWith('http://localhost:5173/')
    // An installed build ignores the development server and the screenshot-and-quit hook.
    const developmentMain = mocks.windows.filter((window) => window.options.title === 'Aerio').at(-1)
    developmentMain.handlers.get('closed')?.()
    process.env.AERIO_CAPTURE_PATH = 'C:\\capture\\shot.png'
    mocks.app.isPackaged = true
    const resourcesPath = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
    Object.defineProperty(process, 'resourcesPath', { value: join(mocks.app.getAppPath(), 'resources'), configurable: true })
    try {
      mocks.appHandlers.get('activate')?.()
      const packagedMain = mocks.windows.filter((window) => window.options.title === 'Aerio').at(-1)
      expect(packagedMain).not.toBe(developmentMain)
      expect(packagedMain.loadURL).not.toHaveBeenCalled()
      expect(packagedMain.loadFile).toHaveBeenCalledWith(expect.stringMatching(/index\.html$/), undefined)
      vi.useFakeTimers()
      try {
        packagedMain.handlers.get('ready-to-show')?.()
        vi.advanceTimersByTime(5_000)
      } finally { vi.useRealTimers() }
      expect(packagedMain.webContents.capturePage).not.toHaveBeenCalled()
      // The same variables still work for an unpackaged development run.
      packagedMain.handlers.get('closed')?.()
      mocks.app.isPackaged = false
      mocks.appHandlers.get('activate')?.()
      const captureMain = mocks.windows.filter((window) => window.options.title === 'Aerio').at(-1)
      expect(captureMain.loadURL).toHaveBeenCalledWith('http://localhost:5173/?workspace=connected')
      // A development window is trusted only on the development origin.
      const frame = (url: string) => ({ sender: captureMain.webContents, senderFrame: { ...captureMain.webContents.mainFrame, url } })
      captureMain.webContents.mainFrame = { url: 'http://localhost:5173/?workspace=connected', parent: null, frameTreeNodeId: 1 }
      expect(mocks.ipcHandlers.get('app-lock:status')!({ sender: captureMain.webContents, senderFrame: captureMain.webContents.mainFrame })).toEqual({ enabled: false, locked: false })
      expect(() => mocks.ipcHandlers.get('app-lock:status')!(frame('http://localhost:9999/'))).toThrow(/untrusted window/)
      expect(() => mocks.ipcHandlers.get('app-lock:status')!(frame('file:///C:/elsewhere/index.html'))).toThrow(/untrusted window/)
      captureMain.handlers.get('closed')?.()
    } finally {
      mocks.app.isPackaged = false
      if (resourcesPath) Object.defineProperty(process, 'resourcesPath', resourcesPath)
      else delete (process as { resourcesPath?: string }).resourcesPath
      delete process.env.AERIO_CAPTURE_PATH
      delete process.env.ELECTRON_RENDERER_URL
    }
    mocks.appHandlers.get('activate')?.()
    invoke('preferences:save', { schemaVersion: 1, settings: { theme: 'system', density: 'comfortable', closeToTray: false, notifications: true, startModule: 'mail' } })
    mocks.app.quit.mockClear()
    mocks.appHandlers.get('window-all-closed')?.()
    if (process.platform === 'darwin') expect(mocks.app.quit).not.toHaveBeenCalled()
    else expect(mocks.app.quit).toHaveBeenCalledOnce()
  })

  it('keeps a taskbar window and locks when the tray cannot be used', async () => {
    const previous = invoke('preferences:load')
    const main = mocks.windows.filter((window) => window.options.title === 'Aerio').at(-1)
    const tray = mocks.trays[0]
    tray.isDestroyed.mockReturnValue(true)
    main.hide.mockClear()
    main.minimize.mockClear()
    invoke('preferences:save', { ...previous, settings: { ...previous.settings, closeToTray: true } })
    invoke('app-lock:enable', 'background fallback fixture')
    try {
      const close = { preventDefault: vi.fn() }
      main.handlers.get('close')(close)
      await vi.waitFor(() => expect(main.minimize).toHaveBeenCalledOnce())
      expect(close.preventDefault).toHaveBeenCalledOnce()
      expect(main.show).toHaveBeenCalled()
      expect(main.hide).not.toHaveBeenCalled()
      expect(invoke('app-lock:status').locked).toBe(true)
      invoke('app-lock:unlock', 'background fallback fixture')
    } finally {
      tray.isDestroyed.mockReturnValue(false)
      invoke('app-lock:disable', 'background fallback fixture')
      invoke('preferences:save', previous)
      main.restore()
    }
  })

  it('routes CalDAV/CardDAV calendars and contacts to the DAV service instead of Google or Microsoft', async () => {
    const calendar = { id: 'dav-1:cal', remoteId: 'https://dav.example.com/cal/', accountId: 'dav-1', provider: 'dav', name: 'Work', color: '#000000', primary: true, canWrite: true }
    const readOnly = { ...calendar, id: 'dav-1:shared', canWrite: false }
    const davEvent = { id: 'dav-1:cal:e', calendarId: calendar.id, title: 'Standup', start: '2026-10-20T09:00:00.000Z', end: '2026-10-20T10:00:00.000Z', color: '#000000', attendees: [], reminderMinutes: 0, remoteId: 'https://dav.example.com/cal/e.ics', accountId: 'dav-1', provider: 'dav', readOnly: false }
    const contact = { id: 'dav-1:book:c', name: 'Ada', email: '', group: 'Contacts', favorite: false, color: '#000000', remoteId: 'https://dav.example.com/book/c.vcf', accountId: 'dav-1', provider: 'dav', readOnly: false, folderId: 'dav-1:book' }
    const service = Object.assign(davMocks.service, {
      hasAccount: vi.fn((id: string): boolean => id === 'dav-1'), sync: vi.fn(async () => undefined),
      createEvent: vi.fn(async () => undefined), updateEvent: vi.fn(async () => undefined), deleteEvent: vi.fn(async () => undefined),
      createContact: vi.fn(async () => contact), updateContact: vi.fn(async () => contact), deleteContact: vi.fn(async () => undefined)
    })
    const originalSnapshot = mocks.store.snapshot.getMockImplementation()!
    mocks.store.snapshot.mockReturnValue({ calendars: [calendar, readOnly], events: [davEvent], contacts: [contact], sync: [] } as any)
    try {
      await invoke('productivity:sync', 'dav-1')
      expect(service.sync).toHaveBeenCalledWith('dav-1')
      expect(davMocks.ipc.broadcast).toHaveBeenCalled()
      await invoke('productivity:event-create', { ...davEvent, id: 'event-new' })
      expect(service.createEvent).toHaveBeenCalledWith(calendar, expect.objectContaining({ id: 'event-new' }))
      await expect(invoke('productivity:event-create', { ...davEvent, id: 'event-new', calendarId: readOnly.id })).rejects.toThrow(/read-only/)
      await invoke('productivity:event-update', { ...davEvent, title: 'Moved' })
      expect(service.updateEvent).toHaveBeenCalledWith(davEvent, expect.objectContaining({ title: 'Moved' }))
      await invoke('productivity:event-delete', davEvent.id)
      expect(service.deleteEvent).toHaveBeenCalledWith(davEvent)
      await expect(invoke('productivity:contact-create', 'dav-1', { ...contact, id: 'contact-new' })).resolves.toMatchObject({ contact })
      await invoke('productivity:contact-update', { ...contact, title: 'Analyst' })
      expect(service.updateContact).toHaveBeenCalledWith(contact, expect.objectContaining({ title: 'Analyst' }))
      await invoke('productivity:contact-delete', contact.id)
      expect(service.deleteContact).toHaveBeenCalledWith(contact)
      expect(mocks.google.sync).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ dav: expect.anything() }))
    } finally {
      mocks.store.snapshot.mockReset()
      mocks.store.snapshot.mockImplementation(originalSnapshot)
      service.hasAccount.mockImplementation(() => false)
    }
  })

  it('routes on-premises Exchange calendars, occurrences, and contacts to the EWS service', async () => {
    const calendar = { id: 'ex-1:exchange-folder:cal', remoteId: 'AAMkCal', accountId: 'ex-1', provider: 'exchange', name: 'Calendar', color: '#000000', primary: true, canWrite: true }
    const event = { id: 'ex-1:exchange-event:e', calendarId: calendar.id, title: 'Standup', start: '2026-10-20T09:00:00.000Z', end: '2026-10-20T10:00:00.000Z', color: '#000000', attendees: [], reminderMinutes: 0, remoteId: 'AAMkE', accountId: 'ex-1', provider: 'exchange', readOnly: false, recurrenceRule: 'FREQ=DAILY' }
    const contact = { id: 'ex-1:exchange-contact:c', name: 'Ada', email: '', group: 'Contacts', favorite: false, color: '#000000', remoteId: 'AAMkP', accountId: 'ex-1', provider: 'exchange', readOnly: false, folderId: 'ex-1:exchange-folder:book' }
    const service = Object.assign(exchangeMocks.service, {
      hasAccount: vi.fn((id: string): boolean => id === 'ex-1'), sync: vi.fn(async () => undefined),
      createEvent: vi.fn(async () => undefined), updateEvent: vi.fn(async () => undefined), deleteEvent: vi.fn(async () => undefined),
      changeOccurrence: vi.fn(async () => undefined), writeSeries: vi.fn(async () => undefined),
      occurrenceTarget: vi.fn((id: string): unknown => id === `${event.id}::1760950800000` ? { master: event, originalStart: '2025-10-20T09:00:00.000Z' } : undefined),
      createContact: vi.fn(async () => contact), updateContact: vi.fn(async () => contact), deleteContact: vi.fn(async () => undefined)
    })
    const originalSnapshot = mocks.store.snapshot.getMockImplementation()!
    mocks.store.snapshot.mockReturnValue({ calendars: [calendar], events: [event], contacts: [contact], sync: [] } as any)
    try {
      await invoke('productivity:sync', 'ex-1')
      expect(service.sync).toHaveBeenCalledWith('ex-1')
      expect(exchangeMocks.ipc.broadcast).toHaveBeenCalled()
      await invoke('productivity:event-create', { ...event, id: 'event-new' })
      expect(service.createEvent).toHaveBeenCalledWith(calendar, expect.objectContaining({ id: 'event-new' }))
      await invoke('productivity:event-update', { ...event, title: 'Moved' })
      expect(service.updateEvent).toHaveBeenCalledWith(event, expect.objectContaining({ title: 'Moved' }))
      await invoke('productivity:event-delete', `${event.id}::1760950800000`, 'occurrence')
      expect(service.changeOccurrence).toHaveBeenCalledWith(event, '2025-10-20T09:00:00.000Z')
      await invoke('productivity:event-delete', event.id)
      expect(service.deleteEvent).toHaveBeenCalledWith(event)
      await expect(invoke('productivity:contact-create', 'ex-1', { ...contact, id: 'contact-new' })).resolves.toMatchObject({ contact })
      await invoke('productivity:contact-update', { ...contact, title: 'Analyst' })
      expect(service.updateContact).toHaveBeenCalledWith(contact, expect.objectContaining({ title: 'Analyst' }))
      await invoke('productivity:contact-delete', contact.id)
      expect(service.deleteContact).toHaveBeenCalledWith(contact)
      mocks.emitWorker({ type: 'accounts-changed', payload: [{ id: 'ex-1', provider: 'exchange', status: 'needs-auth' }] })
      expect(service.markNeedsAuth).toHaveBeenCalledWith('ex-1')
    } finally {
      mocks.store.snapshot.mockReset()
      mocks.store.snapshot.mockImplementation(originalSnapshot)
      service.hasAccount.mockImplementation(() => false)
      service.occurrenceTarget.mockImplementation(() => undefined)
    }
  })

  it('logs mail worker lifecycle events, resumes accounts after a restart, and offers a restart when the worker gives up', async () => {
    expect(mocks.MailWorkerClient.mock.calls[0][4]).toEqual({ onLifecycle: expect.any(Function) })
    const logged = (event: string) => mocks.diagnosticLogger.log.mock.calls.map(([record]: any[]) => record).filter((record: any) => record.component === 'mail-worker' && record.event === event)
    mocks.diagnosticLogger.log.mockClear()
    mocks.emitWorkerLifecycle({ type: 'crashed', message: 'boom', exitCode: 1, consecutiveCrashes: 1, rejectedRequests: 2, restartInMs: 1_000 })
    mocks.emitWorkerLifecycle({ type: 'restarting', attempt: 1 })
    mocks.emitWorkerLifecycle({ type: 'restart-failed', attempt: 1, message: 'no database' })
    expect(logged('worker-crashed')).toEqual([expect.objectContaining({ level: 'error', message: 'boom', details: { exitCode: 1, consecutiveCrashes: 1, rejectedRequests: 2, restartInMs: 1_000, message: 'boom' } })])
    expect(logged('worker-restarting')).toEqual([expect.objectContaining({ level: 'info', details: { attempt: 1 } })])
    expect(logged('worker-restart-failed')).toEqual([expect.objectContaining({ level: 'error', message: 'no database' })])

    // After a restart main repeats its start-up step: accounts whose sign-in lapsed are verified and synchronized.
    const previous = mocks.accounts
    mocks.accounts = [
      { id: 'a1b2', provider: 'gmail', email: 'person@example.test', status: 'ready', archived: false, syncEnabled: true },
      { id: 'c3d4', provider: 'microsoft', email: 'ms@example.test', status: 'needs-auth', archived: false, syncEnabled: true },
      { id: 'e5f6', provider: 'gmail', email: 'paused@example.test', status: 'needs-auth', archived: false, syncEnabled: false }
    ]
    mocks.worker.request.mockClear()
    for (const window of mocks.windows) window.webContents.send.mockClear()
    mocks.emitWorkerLifecycle({ type: 'restarted', attempt: 1 })
    expect(logged('worker-restarted')).toEqual([expect.objectContaining({ level: 'info' })])
    await vi.waitFor(() => expect(mocks.worker.request).toHaveBeenCalledWith({ type: 'sync:start', payload: { accountId: 'c3d4' } }))
    expect(mocks.worker.request).toHaveBeenCalledWith({ type: 'accounts:verify', payload: { accountId: 'c3d4' } })
    expect(mocks.worker.request).not.toHaveBeenCalledWith({ type: 'accounts:verify', payload: { accountId: 'a1b2' } })
    expect(mocks.worker.request).not.toHaveBeenCalledWith({ type: 'accounts:verify', payload: { accountId: 'e5f6' } })
    for (const window of mocks.FakeBrowserWindow.getAllWindows()) expect(window.webContents.send).toHaveBeenCalledWith('mail:event', { type: 'accounts-changed', payload: mocks.accounts })
    // The restarted account's provider is known to the credential lookup again.
    expect(await invoke('mail:accounts:imap-settings', 'unknown')).toEqual({ imapHost: 'imap.example.test' })
    expect(() => invoke('mail:accounts:imap-settings', 'c3d4')).toThrow(/does not use IMAP/)
    // A failed resume is recorded and never thrown.
    mocks.failWorker(new Error('worker is gone'))
    mocks.emitWorkerLifecycle({ type: 'restarted', attempt: 2 })
    await vi.waitFor(() => expect(logged('worker-resume-failed')).toEqual([expect.objectContaining({ level: 'error', message: 'worker is gone' })]))
    mocks.accounts = previous

    // Giving up is surfaced with a restart offer; "Later" leaves Aerio running.
    mocks.app.relaunch.mockClear()
    mocks.app.quit.mockClear()
    mocks.setMessageResult({ response: 1 })
    mocks.emitWorkerLifecycle({ type: 'gave-up', consecutiveCrashes: 5, message: 'The mail engine stopped 5 times in a row' })
    expect(logged('worker-gave-up')).toEqual([expect.objectContaining({ level: 'error', message: 'The mail engine stopped 5 times in a row' })])
    await vi.waitFor(() => expect(mocks.dialog.showMessageBox).toHaveBeenCalledOnce())
    const main = mocks.windows.filter((window) => window.options.title === 'Aerio').at(-1)
    expect(mocks.dialog.showMessageBox).toHaveBeenCalledWith(main, expect.objectContaining({ type: 'error', buttons: ['Restart Aerio', 'Later'], cancelId: 1 }))
    await Promise.resolve()
    expect(mocks.app.relaunch).not.toHaveBeenCalled()
    mocks.setMessageResult({ response: 0 })
    mocks.emitWorkerLifecycle({ type: 'gave-up', consecutiveCrashes: 5, message: 'again' })
    await vi.waitFor(() => expect(mocks.app.relaunch).toHaveBeenCalledOnce())
    expect(mocks.app.quit).toHaveBeenCalledOnce()
    mocks.setMessageResult({ response: 1 })
    mocks.dialog.showMessageBox.mockClear()
  })

  it('reports an unreadable credential vault and resets it only after a native confirmation, never while locked', async () => {
    expect(await invoke('mail:credentials:vault-status')).toEqual({ unreadable: false })
    // A readable vault is never reset and nothing is asked.
    expect(await invoke('mail:credentials:vault-reset')).toEqual({ reset: false })
    expect(mocks.dialog.showMessageBox).not.toHaveBeenCalled()
    mocks.vault.unreadable = true
    try {
      expect(await invoke('mail:credentials:vault-status')).toEqual({ unreadable: true })
      mocks.setMessageResult({ response: 1 })
      expect(await invoke('mail:credentials:vault-reset')).toEqual({ reset: false })
      expect(mocks.dialog.showMessageBox).toHaveBeenCalledWith(mocks.windows[0], expect.objectContaining({
        type: 'warning', buttons: ['Reset saved credentials', 'Cancel'], defaultId: 1, cancelId: 1,
        detail: expect.stringMatching(/every mail, calendar and contacts account will need to sign in again.*copy of the old credential file is kept/s)
      }))
      expect(mocks.vault.discardUnreadable).not.toHaveBeenCalled()
      mocks.setMessageResult({ response: 0 })
      mocks.vault.discardUnreadable.mockReturnValueOnce('C:\\aerio-test\\oauth-vault.dat.unreadable-1')
      expect(await invoke('mail:credentials:vault-reset')).toEqual({ reset: true, preservedPath: 'C:\\aerio-test\\oauth-vault.dat.unreadable-1' })
      // The file had already gone: the reset still succeeds, with nothing to point at.
      expect(await invoke('mail:credentials:vault-reset')).toEqual({ reset: true })
      expect(mocks.vault.discardUnreadable).toHaveBeenCalledTimes(2)
      // An ownerless window still gets the confirmation.
      mocks.dialog.showMessageBox.mockClear()
      mocks.setMessageResult({ response: 1 })
      expect(await invokeOwnerless('mail:credentials:vault-reset')).toEqual({ reset: false })
      expect(mocks.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ title: 'Reset saved credentials' }))
      // Neither channel answers while the app lock is engaged.
      invoke('app-lock:enable', 'vault lock fixture')
      invoke('app-lock:lock')
      mocks.dialog.showMessageBox.mockClear()
      mocks.vault.discardUnreadable.mockClear()
      expect(() => invoke('mail:credentials:vault-status')).toThrow(/Unlock Aerio/)
      expect(() => invoke('mail:credentials:vault-reset')).toThrow(/Unlock Aerio/)
      expect(mocks.dialog.showMessageBox).not.toHaveBeenCalled()
      expect(mocks.vault.discardUnreadable).not.toHaveBeenCalled()
      invoke('app-lock:disable', 'vault lock fixture')
    } finally {
      mocks.vault.unreadable = false
      mocks.setMessageResult({ response: 1 })
      mocks.dialog.showMessageBox.mockClear()
    }
  })

  it('forwards worker events, updates polling, and releases services during shutdown', async () => {
    mocks.emitWorker({ type: 'sync-progress', payload: { accountId: 'a1b2', phase: 'ready' } })
    expect(mocks.windows.some((window) => window.webContents.send.mock.calls.some(([channel, value]: any[]) => channel === 'mail:event' && value.type === 'sync-progress'))).toBe(true)
    mocks.windows.at(-1).handlers.get('focus')?.()
    await vi.waitFor(() => expect(mocks.worker.request).toHaveBeenCalledWith(expect.objectContaining({ type: 'polling' })))
    invoke('preferences:save', { schemaVersion: 1, settings: { theme: 'system', density: 'comfortable', closeToTray: true, notifications: true, startModule: 'mail' } })
    const main = mocks.windows.filter((window) => window.options.title === 'Aerio').at(-1)
    const close = { preventDefault: vi.fn() }
    main.handlers.get('close')(close)
    expect(close.preventDefault).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(main.hide).toHaveBeenCalled())
    mocks.trays[0].setContextMenu.mock.calls[0][0].find((item: any) => item.label === 'Quit Aerio').click()
    expect(mocks.app.quit).toHaveBeenCalled()
    close.preventDefault.mockClear()
    main.handlers.get('close')(close)
    expect(close.preventDefault).not.toHaveBeenCalled()
    // The first quit request is held until the mail worker has shut down; services are released at once.
    let finishClose: () => void = () => {}
    mocks.worker.close.mockImplementationOnce(() => new Promise<undefined>((resolve) => { finishClose = () => resolve(undefined) }))
    mocks.app.quit.mockClear()
    const quit = { preventDefault: vi.fn() }
    mocks.appHandlers.get('before-quit')?.(quit)
    expect(quit.preventDefault).toHaveBeenCalledOnce()
    expect(mocks.worker.close).toHaveBeenCalledOnce()
    expect(mocks.store.close).toHaveBeenCalledOnce()
    // A second request while the worker is still closing is held too and does not release anything twice.
    const repeated = { preventDefault: vi.fn() }
    mocks.appHandlers.get('before-quit')?.(repeated)
    expect(repeated.preventDefault).toHaveBeenCalledOnce()
    expect(mocks.worker.close).toHaveBeenCalledOnce()
    expect(mocks.store.close).toHaveBeenCalledOnce()
    await Promise.resolve()
    expect(mocks.app.quit).not.toHaveBeenCalled()
    // The preferences database stays open until will-quit: closing windows still read the tray preference.
    expect(await invoke('preferences:load')).toMatchObject({ schemaVersion: 1 })
    finishClose()
    await vi.waitFor(() => expect(mocks.app.quit).toHaveBeenCalledOnce())
    // The quit that follows passes straight through, so the wait cannot loop.
    const final = { preventDefault: vi.fn() }
    mocks.appHandlers.get('before-quit')?.(final)
    expect(final.preventDefault).not.toHaveBeenCalled()
    expect(mocks.worker.close).toHaveBeenCalledOnce()
    expect(mocks.app.quit).toHaveBeenCalledOnce()
    // A worker that gives up during shutdown does not raise a dialog over a quitting app.
    mocks.dialog.showMessageBox.mockClear()
    mocks.emitWorkerLifecycle({ type: 'gave-up', consecutiveCrashes: 5, message: 'stopped' })
    await Promise.resolve()
    expect(mocks.dialog.showMessageBox).not.toHaveBeenCalled()
    // Opened attachments do not outlive the session; a file that cannot be removed never blocks quitting.
    mocks.fs.readdirSync.mockImplementation((path: string) => path.endsWith('aerio-attachments') ? ['id-report.pdf', 'id-locked.pdf'] : ['download'])
    mocks.fs.rmSync.mockImplementation((path: string) => { if (path.endsWith('id-locked.pdf')) throw new Error('EBUSY') })
    expect(() => mocks.appHandlers.get('will-quit')?.()).not.toThrow()
    expect(mocks.fs.rmSync).toHaveBeenCalledWith(join(tmpdir(), 'aerio-attachments', 'id-report.pdf'), { recursive: true, force: true })
    expect(mocks.fs.rmSync).toHaveBeenCalledWith(join(tmpdir(), 'aerio-attachments', 'id-locked.pdf'), { recursive: true, force: true })
    expect(mocks.fs.rmSync).toHaveBeenCalledWith(join(mocks.app.getPath(), 'aerio-task-attachments', 'download'), { recursive: true, force: true })
    expect(mocks.updateManager.stop).toHaveBeenCalled()
    // The automation channel closes so bridges report that Aerio is not running.
    expect(mcpMocks.runtime.stop).toHaveBeenCalled()
    expect(mocks.store.close).toHaveBeenCalled()
    expect(mocks.worker.close).toHaveBeenCalled()
    expect(() => invoke('preferences:load')).toThrow(/database is not ready/)
    // electron-updater's install announcement is wired to the same coordinator.
    expect(mocks.autoUpdaterHandlers.has('before-quit-for-update')).toBe(true)
  })
})
