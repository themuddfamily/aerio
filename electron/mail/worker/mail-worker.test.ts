import { beforeAll, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'

const mocks = vi.hoisted(() => {
  const posted: any[] = []
  let messageHandler: ((message: any) => void) | undefined
  let credential: any = { type: 'oauth', accessToken: 'token' }
  let credentialError: string | undefined
  let openPgpReply: (message: any) => { message?: string; error?: string } = () => ({ message: 'PROTECTED' })
  const port = {
    on: vi.fn((_event: string, handler: (message: any) => void) => { messageHandler = handler }),
    postMessage: vi.fn((message: any) => {
      posted.push(message)
      if (message.kind === 'credential-request') queueMicrotask(() => messageHandler?.({
        kind: 'credential-response', id: message.id, credential, error: credentialError
      }))
      if (message.kind === 'openpgp-request') queueMicrotask(() => messageHandler?.({ kind: 'openpgp-response', id: message.id, ...openPgpReply(message) }))
    })
  }

  const operation = { id: 'operation-1', accountId: 'account-1', kind: 'archive', status: 'queued' }
  const account = {
    id: 'account-1', provider: 'gmail', email: 'person@example.test', displayName: 'Personal', color: '#123456',
    status: 'ready', archived: false, signature: '', notifications: true, syncEnabled: true
  }
  const db: Record<string, any> = { taskDelegations: { calendar: vi.fn(() => undefined), list: vi.fn(() => []), observe: vi.fn(), assign: vi.fn(), update: vi.fn(), respond: vi.fn(), retry: vi.fn() } }
  const method = (name: string, value?: any) => { db[name] = vi.fn(typeof value === 'function' ? value : () => value) }
  method('close')
  method('listAccounts', () => [account])
  method('upsertAccount')
  method('getAccount', () => account)
  method('disconnectAccount')
  method('listLabels', () => [{ id: 'INBOX' }])
  method('suggestRecipients', () => [{ email: 'ada@example.test' }])
  method('listThreads', () => ({ items: [], total: 0 }))
  method('folderUnreadCounts', () => ({ inbox: 2 }))
  method('accountUnreadCounts', () => ({ 'account-1': 2 }))
  method('folderUnreadCounts', () => ({ inbox: 2, all: 3 }))
  method('accountUnreadCounts', () => ({ 'account-1': 2 }))
  method('getThread', () => ({ accountId: 'account-1', id: 'thread-1', subject: 'Subject', messages: [{ id: 'message-1', html: '<p>raw</p>', sanitizedHtml: '', text: 'text' }] }))
  method('getMessageRaw', () => undefined)
  method('applyLocalAction', () => operation)
  method('undoOperation', () => true)
  method('listDrafts', () => [{ id: 'draft-1' }])
  method('getDraftRecord', () => ({ id: 'draft-1' }))
  method('snoozeThreads', () => [{ accountId: 'account-1', threadId: 'thread-1' }])
  method('unsnoozeThreads', () => true)
  method('updateAccountSettings', () => ({ ...account }))
  method('setAccountStatus')
  method('getSyncProgress', () => [])
  method('saveDraft', (input: any, state: any) => ({ id: input.id, ...state, updatedAt: '2026-08-08T10:00:00Z' }))
  method('getDraft', () => undefined)
  method('updateDraftResult')
  method('cancelDraftDelivery', () => ({ id: 'draft-1', status: 'cancelled' }))
  method('requestDraftDiscard', () => ({ id: 'draft-1', status: 'discarding' }))
  method('deleteDraftRecord')
  method('listRules', () => [])
  method('saveRule', (input: any) => ({ ...input, id: input.id ?? 'rule-1' }))
  method('deleteRule', () => true)
  method('getRule', () => undefined)
  method('matchingThreadIdsForRule', () => [])
  method('recordRuleMatch')
  method('listQuickActions', () => [])
  method('saveQuickAction', (input: any) => ({ ...input, id: input.id ?? 'quick-1' }))
  method('deleteQuickAction')
  method('getQuickAction', () => undefined)
  method('storageStats', (free: number) => ({ totalBytes: 100, freeBytes: free, accounts: [] }))
  method('resetForFullSync')
  method('diagnosticHealth', () => ({ integrity: 'ok' }))
  method('releaseDueSnoozes', () => [])
  method('dueOperations', () => [])
  method('reconcileImapPins')
  db.pinSync = { recordFolder: vi.fn(), activeThreadIds: vi.fn((_account: string, _operation: string, ids: string[]) => ids), targets: vi.fn(() => [{ folder: 'INBOX', uid: 7, uidValidity: '1' }]), acknowledge: vi.fn() }
  method('draftsToDiscard', () => [])
  method('draftsToSync', () => [])
  method('queuedDrafts', () => [])
  method('getDueDraft')
  method('matchingRulesForMessage', () => [])
  method('matchingArchiveRules', () => [])
  method('dueScheduledRules', () => [])
  method('runScheduledRule', () => false)
  method('hasLocalRules', () => true)
  db.ruleLedger = { claim: vi.fn(() => true), processed: vi.fn(() => false) }
  method('rawPath', () => 'C:\\content\\raw.eml')
  method('hasMessage', () => false)
  method('rawExists', () => true)
  method('listAttachments', () => ({ items: [], total: 0 }))
  method('listContactHistory', () => ({ items: [], total: 0 }))
  method('upsertMessage')
  method('upsertLabels')
  method('replaceLabels')
  method('getSyncCheckpoint', () => undefined)
  method('resetInventory')
  method('addInventory')
  method('reconcileInventory')
  method('completeInventory')
  method('retryFailedSyncItems')
  method('pendingMessageIds', () => [])
  method('markSyncItem')
  method('syncFailureCount', () => 0)
  method('setAccountHistory')
  method('getAccountHistory', () => undefined)
  method('deleteMessage')
  method('reconcileRemoteFolder')
  method('updateMessageLabels')
  method('getProviderState', (_id: string, fallback: any) => fallback)
  method('setProviderState')
  method('updateSyncProgress')
  method('messagesNeedingDownload', () => [])
  method('upsertInventory')
  method('replaceInventory')
  method('remoteMessagesForThreads', () => [])
  method('updateOperation')
  method('operationAttempts', () => 0)
  method('rescheduleOperation')
  method('restoreOperationSnapshot')
  // Shared mailboxes (E40): every conversation in these routing tests belongs to the account's own mailbox.
  db.mailboxOwners = { ownersOfThreads: vi.fn(() => new Set(['primary'])), tagOperation: vi.fn(), list: vi.fn(() => []), folders: vi.fn(() => []), get: vi.fn() }
  db.identities = {
    draftSender: vi.fn(() => ({})), get: vi.fn(() => undefined), list: vi.fn(() => [{ id: 'account-1:primary' }]), save: vi.fn((_account: any, input: any) => ({ ...input, id: input.id ?? 'alias' })),
    delete: vi.fn(), listSignatures: vi.fn(() => []), saveSignature: vi.fn((input: any) => ({ ...input, id: 'signature' })), deleteSignature: vi.fn(),
    replaceProviderIdentities: vi.fn((_account: any, source: string, items: any[]) => items.map((item) => ({ ...item, source }))), markRefreshed: vi.fn(), refreshedAt: vi.fn((): string | undefined => undefined)
  }
  const watch = { id: 'watch-1', accountId: 'account-1', subject: 'Proposal', recipients: ['ada@example.test'], status: 'pending', createdAt: '2026-08-08T10:00:00Z' }
  db.replyWatches = {
    watch,
    list: vi.fn(() => [watch]),
    get: vi.fn(() => watch),
    createForDraft: vi.fn(() => watch),
    createForMessage: vi.fn(() => ({ ...watch, status: 'watching' })),
    cancel: vi.fn(() => true),
    cancelForDraft: vi.fn(() => 1),
    activateForDraft: vi.fn(),
    process: vi.fn((): any[] => [])
  }
  method('recoverInterruptedFolderOperations', () => [])
  // Replaced with a real SQLite-backed store in the mail merge test.
  db.mailMerge = { recoverInterrupted: vi.fn(() => []), pruneSendLog: vi.fn(), dueJobs: vi.fn(() => []) } as any
  db.openPgp = { get: vi.fn((): any => ({})) }
  db.archive = { removalFor: vi.fn((row: any): any => row.message_ids_json ? { accountId: row.account_id, mode: row.archive_removal ?? 'trash', messages: JSON.parse(row.message_ids_json).map((id: string) => ({ id })) } : undefined) }
  db.smime = { get: vi.fn((): any => ({})) }

  const gmail = {
    copyToLabel: vi.fn().mockResolvedValue(undefined),
    getAccessToken: undefined as undefined | ((id: string) => Promise<string>),
    getProfile: vi.fn().mockResolvedValue({ emailAddress: 'person@example.test', historyId: '1' }),
    listSendAs: vi.fn().mockResolvedValue({ sendAs: [{ sendAsEmail: 'person@example.test', isPrimary: true }, { sendAsEmail: 'alias@example.test', verificationStatus: 'accepted' }] }),
    createDraft: vi.fn().mockResolvedValue({ id: 'remote-draft', message: { id: 'gmail-revision-2' } }),
    updateDraft: vi.fn().mockResolvedValue({ id: 'remote-draft', message: { id: 'gmail-revision-2' } }),
    draftRevision: vi.fn().mockResolvedValue('gmail-revision-1'),
    deleteDraft: vi.fn().mockResolvedValue(undefined), sendDraft: vi.fn().mockResolvedValue(undefined), sendMessage: vi.fn().mockResolvedValue(undefined),
    trashThreads: vi.fn().mockResolvedValue(undefined), trashMessages: vi.fn().mockResolvedValue(undefined), untrashThreads: vi.fn().mockResolvedValue(undefined), modifyThreads: vi.fn().mockResolvedValue(undefined),
    listLabels: vi.fn().mockResolvedValue([]), inventory: vi.fn().mockResolvedValue({ messages: [], nextPageToken: undefined }),
    getMessages: vi.fn().mockResolvedValue([]), history: vi.fn().mockResolvedValue({ history: [], historyId: '1' }),
    listMessages: vi.fn().mockResolvedValue({ messages: [], nextPageToken: undefined }),
    getRawMessage: vi.fn().mockResolvedValue({ id: 'message-1', threadId: 'thread-1', historyId: '1', raw: Buffer.from('raw').toString('base64url'), labelIds: ['INBOX'], internalDate: '1786183200000' }),
    listHistory: vi.fn().mockResolvedValue({ history: [], historyId: '1' })
  }
  const microsoft = {
    copyMessage: vi.fn().mockResolvedValue(undefined),
    getAccessToken: undefined as undefined | (() => Promise<string>),
    listFolders: vi.fn().mockResolvedValue([]), applyAction: vi.fn().mockResolvedValue(undefined),
    saveDraft: vi.fn().mockResolvedValue({ id: 'remote-draft', revision: 'microsoft-revision-2' }),
    senderAddresses: vi.fn().mockResolvedValue({ proxyAddresses: ['SMTP:person@example.test', 'smtp:alias@example.test'] }),
    draftRevision: vi.fn().mockResolvedValue('microsoft-revision-1'), deleteDraft: vi.fn().mockResolvedValue(undefined), send: vi.fn().mockResolvedValue(undefined),
    delta: vi.fn().mockResolvedValue({ messages: [], deltaLink: 'delta' }), messageRaw: vi.fn().mockResolvedValue(Buffer.from('raw'))
  }
  const imap = {
    copyMessage: vi.fn().mockResolvedValue(undefined),
    verify: vi.fn().mockResolvedValue(undefined), listFolders: vi.fn().mockResolvedValue([]), applyAction: vi.fn().mockResolvedValue(undefined), setPinned: vi.fn().mockResolvedValue([{ folder: 'INBOX', uid: 7, pinned: true }]),
    saveDraft: vi.fn().mockResolvedValue('remote-draft'), deleteDraft: vi.fn().mockResolvedValue(undefined), send: vi.fn().mockResolvedValue(undefined),
    withConnection: vi.fn(async (callback: (connection: any) => Promise<void>) => callback({})),
    inventoryFolder: vi.fn().mockResolvedValue({ refs: [], uidValidity: '1', uidNext: 1 }),
    fetchRaw: vi.fn().mockResolvedValue({ raw: Buffer.from('raw'), labels: ['INBOX'], internalDate: '2026-08-08T10:00:00Z', size: 3 })
  }

  return {
    port, posted, db, account, operation, gmail, microsoft, imap,
    MailDatabase: vi.fn(function () { return db }),
    GmailClient: vi.fn(function (_id: string, getAccessToken: (id: string) => Promise<string>) { gmail.getAccessToken = getAccessToken; return gmail }),
    MicrosoftGraphClient: vi.fn(function (getAccessToken: () => Promise<string>) { microsoft.getAccessToken = getAccessToken; return microsoft }),
    ImapSmtpClient: vi.fn(function () { return imap }),
    postalParse: vi.fn().mockResolvedValue({ attachments: [] }),
    notification: vi.fn((): { accountId: string; title: string; body: string } | undefined => undefined),
    sanitize: vi.fn((html: string, remote?: boolean) => `safe:${remote}:${html}`),
    source: vi.fn(() => ({ headers: 'headers', source: 'source' })),
    fs: {
      copyFileSync: vi.fn(), existsSync: vi.fn((_path?: unknown) => false), mkdirSync: vi.fn(), readFileSync: vi.fn(() => Buffer.from('raw')),
      readdirSync: vi.fn((): string[] => []), renameSync: vi.fn(), rmSync: vi.fn(),
      statfsSync: vi.fn(() => ({ bavail: 2n, bsize: 4096n })), writeFileSync: vi.fn()
    },
    indexer: {
      schedule: vi.fn(), cancelAccount: vi.fn(), resumeAccount: vi.fn(), stop: vi.fn().mockResolvedValue(undefined),
      options: undefined as any
    },
    extractor: { extract: vi.fn().mockResolvedValue({ status: 'indexed', text: 'x', truncated: false }), close: vi.fn().mockResolvedValue(undefined), options: undefined as any },
    setCredential(value: any) { credential = value; credentialError = undefined },
    setCredentialError(value: string) { credential = undefined; credentialError = value },
    setOpenPgpReply(value: typeof openPgpReply) { openPgpReply = value },
    emit(message: any) { messageHandler?.(message) }
  }
})

vi.mock('node:worker_threads', () => ({ parentPort: mocks.port }))
vi.mock('node:fs', () => mocks.fs)
vi.mock('postal-mime', () => ({ default: { parse: mocks.postalParse } }))
vi.mock('../store/database', () => ({ MailDatabase: mocks.MailDatabase }))
vi.mock('../providers/gmail-client', () => ({
  GmailClient: mocks.GmailClient,
  GmailApiError: class GmailApiError extends Error { constructor(message: string, public status: number) { super(message) } }
}))
vi.mock('../providers/microsoft-client', () => ({
  MicrosoftGraphClient: mocks.MicrosoftGraphClient,
  MicrosoftGraphError: class MicrosoftGraphError extends Error { constructor(message: string, public status: number) { super(message) } },
  microsoftLabels: vi.fn(() => []), microsoftMessageLabels: vi.fn(() => [])
}))
vi.mock('../providers/imap-client', () => ({
  ImapSmtpClient: mocks.ImapSmtpClient,
  labelsForImapFolders: vi.fn(() => [])
}))
vi.mock('../messages/message-security', () => ({ sanitizeMessageHtmlWithReport: (html: string, remote?: boolean) => ({ html: mocks.sanitize(html, remote), remoteContent: { remoteImages: 1, trackers: [] } }) }))
vi.mock('../new-mail', () => ({ buildNewMailNotification: mocks.notification }))
vi.mock('../messages/message-source', () => ({ parseMessageSource: mocks.source }))
vi.mock('../attachments/attachment-text-indexer', () => ({
  AttachmentContentIndexer: vi.fn(function (options: any) { mocks.indexer.options = options; return mocks.indexer })
}))
vi.mock('../attachments/attachment-extract-runner', () => ({
  AttachmentExtractRunner: vi.fn(function (options: any) { mocks.extractor.options = options; return mocks.extractor })
}))
vi.mock('../compose/mime-builder', async () => { const actual = await vi.importActual<typeof import('../compose/mime-builder')>('../compose/mime-builder'); return { createCalendarMimeBuffer: actual.createCalendarMimeBuffer, createMime: vi.fn(() => 'mime'), createMimeBuffer: vi.fn(() => Buffer.from('mime')) } })
const localMocks = vi.hoisted(() => {
  const job = { id: 'job-1', accountId: 'local-folders', status: 'queued' }
  const service = {
    start: vi.fn(() => job), list: vi.fn(() => [job]), pause: vi.fn(() => job), resume: vi.fn(() => job), cancel: vi.fn(() => job),
    dismiss: vi.fn(), items: vi.fn(() => []), resolve: vi.fn(async () => job), pump: vi.fn(async () => undefined), halt: vi.fn()
  }
  return { job, service, deps: [] as any[], transfer: vi.fn(async (): Promise<any> => ({ copied: 1, skipped: 0, missing: 0 })) }
})
const exchangeMocks = vi.hoisted(() => ({
  client: {
    probe: vi.fn().mockResolvedValue({ id: 'inbox' }),
    getFolders: vi.fn().mockResolvedValue([]),
    syncFolderHierarchy: vi.fn().mockResolvedValue({ syncState: 'H1', changes: [] }),
    syncFolderItems: vi.fn().mockResolvedValue({ syncState: 'I1', includesLastItemInRange: true, changes: [] }),
    getItems: vi.fn().mockResolvedValue([]), getMime: vi.fn().mockResolvedValue([]),
    updateItems: vi.fn().mockResolvedValue([{ id: 'item-1' }]), moveItems: vi.fn().mockResolvedValue([{ id: 'item-2' }]),
    copyItems: vi.fn().mockResolvedValue(undefined), deleteItems: vi.fn().mockResolvedValue([undefined]),
    sendMime: vi.fn().mockResolvedValue(undefined), saveDraftMime: vi.fn().mockResolvedValue({ id: 'ews-draft', changeKey: 'ck-2' }),
    changeKey: vi.fn().mockResolvedValue('ck-1'), close: vi.fn()
  },
  configs: [] as any[]
}))
vi.mock('../../exchange/exchange-config', () => ({ ewsClientFor: vi.fn((config: any) => { exchangeMocks.configs.push(config); return exchangeMocks.client }) }))
vi.mock('../import/mail-import', () => ({ MailImportService: vi.fn(function (deps: any) { localMocks.deps.push(deps); return localMocks.service }) }))
vi.mock('../folders/local-folders', () => ({ transferToLocalFolders: localMocks.transfer }))
const archiveMocks = vi.hoisted(() => {
  const job = { id: 'archive-1', accountId: 'account-1', status: 'running' }
  return {
    job,
    deps: [] as any[],
    service: {
      status: vi.fn(() => ({ accountId: 'account-1', jobs: [job] })), savePolicy: vi.fn(() => ({ accountId: 'account-1', jobs: [] })), preview: vi.fn(() => ({ count: 0 })),
      runNow: vi.fn(() => job), resume: vi.fn(() => job), cancel: vi.fn(() => job), items: vi.fn(() => []), tick: vi.fn(), reconcile: vi.fn(), halt: vi.fn()
    }
  }
})
vi.mock('../archive/mail-archive', () => ({ MailArchiveService: vi.fn(function (deps: any) { archiveMocks.deps.push(deps); return archiveMocks.service }) }))

import './mail-worker'

let nextId = 0
let periodicTick: (() => void) | undefined
function queueDeliveries(rows: any[]) {
  mocks.db.queuedDrafts.mockReturnValueOnce(rows).mockReturnValue([])
  mocks.db.getDueDraft.mockImplementation((id: string) => rows.find((row) => row.id === id))
}

async function request(command: any) {
  const id = `request-${++nextId}`
  mocks.emit({ kind: 'request', id, command })
  await vi.waitFor(() => expect(mocks.posted.some((message) => message.kind === 'response' && message.id === id)).toBe(true))
  return [...mocks.posted].reverse().find((message: any) => message.kind === 'response' && message.id === id)
}

describe('mail worker protocol routing', { concurrent: false }, () => {
  beforeAll(() => { mocks.posted.length = 0 })

  it('rejects commands before initialization, then starts the database and timers', async () => {
    await expect(request({ type: 'accounts:list' })).resolves.toMatchObject({
      error: { code: 'worker-error', message: 'Database is not initialized' }
    })
    const intervalSpy = vi.spyOn(globalThis, 'setInterval')
    const response = await request({ type: 'initialize', payload: { databasePath: 'mail.db', contentPath: 'C:\\content' } })
    periodicTick = intervalSpy.mock.calls.find(([callback]) => typeof callback === 'function' && callback.name === 'processScheduledRules')?.[0] as (() => void) | undefined
    intervalSpy.mockRestore()
    expect(response).toMatchObject({ kind: 'response', result: undefined })
    expect(mocks.MailDatabase).toHaveBeenCalledWith('mail.db', 'C:\\content')
  })

  it('evaluates periodic rules on its timer and emits operation events after the durable run', () => {
    const rule = { id: 'periodic', accountId: 'account-1', actions: [{ action: 'star' }] }
    mocks.db.dueScheduledRules.mockReturnValueOnce([rule])
    mocks.db.runScheduledRule.mockImplementationOnce((_id: string, apply: (rule: unknown, threadIds: string[]) => void) => {
      apply(rule, ['thread-1'])
      return true
    })
    mocks.db.applyLocalAction.mockClear()
    expect(periodicTick).toBeTypeOf('function')
    periodicTick!()
    expect(mocks.db.runScheduledRule).toHaveBeenCalledWith('periodic', expect.any(Function))
    expect(mocks.db.applyLocalAction).toHaveBeenCalledWith({ accountId: 'account-1', action: 'star', threadIds: ['thread-1'], labelId: undefined }, expect.any(String), 0)
    expect(mocks.db.runScheduledRule.mock.invocationCallOrder.at(-1)).toBeLessThan(mocks.port.postMessage.mock.invocationCallOrder.at(-1)!)
    // A failure after one action has produced buffered events publishes none.
    mocks.db.dueScheduledRules.mockReturnValueOnce([rule])
    mocks.db.runScheduledRule.mockImplementationOnce((_id: string, apply: (rule: unknown, threadIds: string[]) => void) => {
      apply(rule, ['thread-1'])
      throw new Error('transaction rolled back')
    })
    const eventCount = mocks.posted.filter((message) => message.kind === 'event').length
    periodicTick!()
    expect(mocks.posted.filter((message) => message.kind === 'event')).toHaveLength(eventCount)
  })

  it('exports original bytes and copies only the selected message without moving it for every provider', async () => {
    const payload = { accountId: 'copy-account', threadId: 'thread-1', messageId: 'message-1', destination: 'folder:work' }
    await request({ type: 'sync:pause', payload: { accountId: 'copy-account' } })
    mocks.db.getMessageRaw.mockReturnValueOnce('original.eml')
    await expect(request({ type: 'mail:export', payload: { accountId: 'account-1', messageId: 'message-1', targetPath: 'saved.eml' } })).resolves.toMatchObject({ result: undefined })
    expect(mocks.fs.copyFileSync).toHaveBeenCalledWith('original.eml', 'saved.eml')
    mocks.db.remoteMessagesForThreads.mockReturnValue([{ id: 'message-1', remoteFolderId: 'INBOX', remoteUid: '12' }, { id: 'other-message', remoteFolderId: 'INBOX', remoteUid: '13' }])
    mocks.db.listLabels.mockReturnValue([{ id: 'work', type: 'user' }, { id: 'folder:work', type: 'user' }])
    try {
      mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'gmail' })
      await expect(request({ type: 'mail:copy', payload: { ...payload, destination: 'work' } })).resolves.toMatchObject({ result: undefined })
      expect(mocks.gmail.copyToLabel).toHaveBeenCalledWith('message-1', 'work')
      mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'microsoft' })
      await expect(request({ type: 'mail:copy', payload })).resolves.toMatchObject({ result: undefined })
      expect(mocks.microsoft.copyMessage).toHaveBeenCalledWith('message-1', 'work')
      mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'imap' })
      mocks.setCredential({ type: 'imap', config: { email: 'imap@example.test' } })
      await expect(request({ type: 'mail:copy', payload })).resolves.toMatchObject({ result: undefined })
      expect(mocks.imap.copyMessage).toHaveBeenCalledWith('INBOX', 12, 'work')
      await expect(request({ type: 'mail:copy', payload: { ...payload, messageId: 'missing' } })).resolves.toMatchObject({ error: { message: 'Message not found in this conversation' } })
      mocks.db.getAccount.mockReturnValue({ ...mocks.account, archived: true })
      await expect(request({ type: 'mail:copy', payload })).resolves.toMatchObject({ error: { message: 'Connect this account before copying messages' } })
    } finally {
      mocks.db.getAccount.mockReturnValue(mocks.account)
      mocks.db.listLabels.mockReturnValue([{ id: 'INBOX' }])
      mocks.db.remoteMessagesForThreads.mockReturnValue([])
      mocks.setCredential({ type: 'oauth', accessToken: 'token' })
    }
  })

  it('routes account, label, recipient, list, thread, source, action, and undo commands', async () => {
    await expect(request({ type: 'accounts:list' })).resolves.toMatchObject({ result: [mocks.account] })
    await expect(request({ type: 'accounts:upsert', payload: mocks.account })).resolves.toMatchObject({ result: mocks.account })
    expect(mocks.db.upsertAccount).toHaveBeenCalledWith(mocks.account)

    mocks.db.getAccount.mockReturnValueOnce(undefined)
    await expect(request({ type: 'accounts:verify', payload: { accountId: 'missing' } })).resolves.toMatchObject({ error: { message: 'Account not found' } })
    mocks.db.getAccount.mockReturnValueOnce({ ...mocks.account, provider: 'gmail' })
    await request({ type: 'accounts:verify', payload: { accountId: 'account-1' } })
    expect(mocks.gmail.getProfile).toHaveBeenCalled()
    mocks.db.getAccount.mockReturnValueOnce({ ...mocks.account, provider: 'microsoft' })
    await request({ type: 'accounts:verify', payload: { accountId: 'account-1' } })
    expect(mocks.microsoft.listFolders).toHaveBeenCalled()
    mocks.db.getAccount.mockReturnValueOnce({ ...mocks.account, provider: 'imap' })
    mocks.setCredential({ type: 'imap', config: { email: 'imap@example.test' } })
    await request({ type: 'accounts:verify', payload: { accountId: 'account-1' } })
    expect(mocks.imap.verify).toHaveBeenCalled()
    mocks.setCredential({ type: 'oauth', accessToken: 'token' })

    await request({ type: 'accounts:disconnect', payload: { accountId: 'account-1', mode: 'archive' } })
    expect(mocks.db.disconnectAccount).toHaveBeenCalledWith('account-1', 'archive')
    await expect(request({ type: 'labels:list', payload: { accountIds: ['account-1'] } })).resolves.toMatchObject({ result: [{ id: 'INBOX' }] })
    await expect(request({ type: 'recipients:suggest', payload: { query: 'ada' } })).resolves.toMatchObject({ result: [{ email: 'ada@example.test' }] })
    await expect(request({ type: 'mail:list', payload: { folder: 'inbox' } })).resolves.toMatchObject({ result: { total: 0 } })
    await expect(request({ type: 'mail:unread-counts', payload: {} })).resolves.toMatchObject({ result: { inbox: 2 } })
    await expect(request({ type: 'mail:account-unread-counts' })).resolves.toMatchObject({ result: { 'account-1': 2 } })
    await expect(request({ type: 'mail:unread-counts', payload: { accountIds: ['account-1'] } })).resolves.toMatchObject({ result: { inbox: 2, all: 3 } })
    expect(mocks.db.folderUnreadCounts).toHaveBeenCalledWith(['account-1'])
    await expect(request({ type: 'mail:account-unread-counts' })).resolves.toMatchObject({ result: { 'account-1': 2 } })
    expect(mocks.db.accountUnreadCounts).toHaveBeenCalled()
    const thread = await request({ type: 'mail:thread', payload: { accountId: 'account-1', threadId: 'thread-1', allowRemoteImages: true } })
    expect(thread.result.messages[0].sanitizedHtml).toBe('safe:true:<p>raw</p>')
    expect(thread.result.messages[0].remoteContent).toEqual({ remoteImages: 1, trackers: [] })

    mocks.db.getMessageRaw.mockReturnValueOnce(undefined)
    await expect(request({ type: 'mail:source', payload: { accountId: 'account-1', messageId: 'missing' } })).resolves.toMatchObject({ error: { message: 'The original message is not available offline' } })
    mocks.db.getMessageRaw.mockReturnValueOnce('raw.eml')
    await expect(request({ type: 'mail:source', payload: { accountId: 'account-1', messageId: 'message-1' } })).resolves.toMatchObject({ result: { headers: 'headers' } })
    expect(mocks.source).toHaveBeenCalledWith(Buffer.from('raw'))

    await expect(request({ type: 'mail:action', payload: { accountId: 'account-1', threadIds: ['thread-1'], action: 'archive' } })).resolves.toMatchObject({ result: mocks.operation })
    mocks.db.undoOperation.mockReturnValueOnce(true).mockReturnValueOnce(false)
    await expect(request({ type: 'mail:undo', payload: { operationId: 'operation-1' } })).resolves.toMatchObject({ result: true })
    await expect(request({ type: 'mail:undo', payload: { operationId: 'operation-2' } })).resolves.toMatchObject({ result: false })
  })

  it('runs archive rules after a successful explicit archive, without recursion or snooze triggers', async () => {
    mocks.db.applyLocalAction.mockClear()
    mocks.db.recordRuleMatch.mockClear()
    mocks.db.matchingArchiveRules.mockClear()
    const rule = { id: 'archive-rule', accountId: 'account-1', name: 'File archived', enabled: true, trigger: 'archive', actions: [{ action: 'star' }, { action: 'archive' }] }
    mocks.db.matchingArchiveRules.mockReturnValueOnce([{ rule, threadIds: ['thread-1'] }])
    await request({ type: 'mail:action', payload: { accountId: 'account-1', threadIds: ['thread-1', 'thread-2'], action: 'archive' } })
    expect(mocks.db.matchingArchiveRules).toHaveBeenCalledExactlyOnceWith('account-1', ['thread-1', 'thread-2'])
    expect(mocks.db.matchingArchiveRules.mock.invocationCallOrder[0]).toBeLessThan(mocks.db.applyLocalAction.mock.invocationCallOrder[0])
    expect(mocks.db.applyLocalAction).toHaveBeenCalledWith(expect.objectContaining({ action: 'star', threadIds: ['thread-1'] }), expect.any(String), 0)
    expect(mocks.db.recordRuleMatch).toHaveBeenCalledWith('archive-rule', 1)
    expect(mocks.db.applyLocalAction).toHaveBeenCalledTimes(3)
    await request({ type: 'mail:action', payload: { accountId: 'account-1', threadIds: ['thread-1'], action: 'read' } })
    await request({ type: 'mail:snooze', payload: { accountId: 'account-1', threadIds: ['thread-1'], until: '2026-10-21T12:00:00Z' } })
    expect(mocks.db.matchingArchiveRules).toHaveBeenCalledTimes(1)
    mocks.db.matchingArchiveRules.mockReturnValueOnce([{ rule, threadIds: ['thread-1'] }])
    mocks.db.applyLocalAction.mockImplementationOnce(() => { throw new Error('Archive refused') })
    mocks.db.recordRuleMatch.mockClear()
    await expect(request({ type: 'mail:action', payload: { accountId: 'account-1', threadIds: ['thread-1'], action: 'archive' } })).resolves.toMatchObject({ error: { message: 'Archive refused' } })
    expect(mocks.db.recordRuleMatch).not.toHaveBeenCalled()
  })

  it('routes snooze, account settings, drafts, and attachment staging', async () => {
    await expect(request({ type: 'mail:snooze', payload: { accountId: 'account-1', threadIds: ['thread-1'], until: '2026-08-09T10:00:00Z' } })).resolves.toMatchObject({ result: expect.any(Array) })
    mocks.db.unsnoozeThreads.mockReturnValueOnce(true).mockReturnValueOnce(false)
    await expect(request({ type: 'mail:unsnooze', payload: { accountId: 'account-1', threadIds: ['thread-1'] } })).resolves.toMatchObject({ result: true })
    await expect(request({ type: 'mail:unsnooze', payload: { accountId: 'account-1', threadIds: ['thread-1'] } })).resolves.toMatchObject({ result: false })

    mocks.db.updateAccountSettings.mockReturnValueOnce({ ...mocks.account, syncEnabled: false })
    await request({ type: 'accounts:update', payload: { accountId: 'account-1', syncEnabled: false } })
    expect(mocks.db.setAccountStatus).toHaveBeenCalledWith('account-1', 'paused')

    await expect(request({ type: 'drafts:list', payload: {} })).resolves.toMatchObject({ result: [{ id: 'draft-1' }] })
    await expect(request({ type: 'drafts:get', payload: { id: 'draft-1' } })).resolves.toMatchObject({ result: { id: 'draft-1' } })
    const input = { id: 'draft-local', accountId: 'account-1', to: [], cc: [], bcc: [], subject: 'Draft', text: 'Body', references: [], attachmentPaths: [] }
    await expect(request({ type: 'drafts:save', payload: input })).resolves.toMatchObject({ result: { id: 'draft-local', status: 'synced' } })
    await expect(request({ type: 'drafts:send', payload: input })).resolves.toMatchObject({ result: { id: 'draft-local', status: 'send-pending' } })
    await expect(request({ type: 'drafts:schedule', payload: { input, deliveryAt: '2026-08-09T10:00:00Z' } })).resolves.toMatchObject({ result: { status: 'scheduled' } })
    await expect(request({ type: 'drafts:cancel-send', payload: { id: 'draft-local' } })).resolves.toMatchObject({ result: { status: 'cancelled' } })
    mocks.db.getDraft.mockReturnValueOnce(undefined)
    await expect(request({ type: 'drafts:delete', payload: { id: 'gone' } })).resolves.toMatchObject({ result: { status: 'discarded' } })

    mocks.db.getMessageRaw.mockReturnValueOnce(undefined)
    await expect(request({ type: 'drafts:stage-message-attachments', payload: { draftId: 'draft', accountId: 'account-1', messageId: 'missing' } })).resolves.toMatchObject({ error: { message: 'The original message is not available offline' } })
    mocks.db.getMessageRaw.mockReturnValueOnce('raw.eml')
    mocks.postalParse.mockResolvedValueOnce({ attachments: [{ filename: 'file.txt', mimeType: 'text/plain', content: 'hello', encoding: 'utf8' }] })
    const staged = await request({ type: 'drafts:stage-message-attachments', payload: { draftId: 'draft', accountId: 'account-1', messageId: 'message-1' } })
    expect(staged.result[0]).toMatchObject({ name: 'file.txt', size: 5 })
  })

  it('routes rules, sync controls, storage, diagnostics, attachment extraction, network, and polling', async () => {
    await expect(request({ type: 'rules:list', payload: {} })).resolves.toMatchObject({ result: [] })
    await expect(request({ type: 'rules:save', payload: { accountId: 'account-1', name: 'Rule' } })).resolves.toMatchObject({ result: { id: 'rule-1' } })
    await expect(request({ type: 'rules:delete', payload: { id: 'rule-1' } })).resolves.toMatchObject({ result: true })
    mocks.db.getRule.mockReturnValueOnce(undefined)
    await expect(request({ type: 'rules:run', payload: { id: 'missing' } })).resolves.toMatchObject({ error: { message: 'Rule not found' } })
    mocks.db.getRule.mockReturnValueOnce({ id: 'rule-1', accountId: 'account-1', actions: [{ action: 'archive' }] })
    mocks.db.matchingThreadIdsForRule.mockReturnValueOnce(['thread-1'])
    await expect(request({ type: 'rules:run', payload: { id: 'rule-1' } })).resolves.toMatchObject({ result: { matched: 1, operations: 1 } })
    await expect(request({ type: 'quick-actions:list' })).resolves.toMatchObject({ result: [] })
    await expect(request({ type: 'quick-actions:save', payload: { name: 'Done', steps: [{ action: 'archive' }], showInToolbar: false } })).resolves.toMatchObject({ result: { id: 'quick-1' } })
    await request({ type: 'quick-actions:delete', payload: { id: 'quick-1' } })
    expect(mocks.db.deleteQuickAction).toHaveBeenCalledWith('quick-1')
    await expect(request({ type: 'quick-actions:run', payload: { id: 'missing', targets: [] } })).resolves.toMatchObject({ error: { message: 'Quick action not found' } })
    mocks.db.getQuickAction.mockReturnValueOnce({ id: 'quick-1', name: 'Done', steps: [{ action: 'read' }, { action: 'archive' }], showInToolbar: false })
    mocks.posted.length = 0
    await expect(request({ type: 'quick-actions:run', payload: { id: 'quick-1', targets: [{ accountId: 'account-1', threadIds: ['thread-1'] }] } }))
      .resolves.toMatchObject({ result: { updatedThreads: 1, failures: [], operations: [mocks.operation, mocks.operation] } })
    expect(mocks.db.applyLocalAction).toHaveBeenNthCalledWith(mocks.db.applyLocalAction.mock.calls.length - 1, { accountId: 'account-1', threadIds: ['thread-1'], action: 'read', labelId: undefined })
    expect(mocks.posted.filter((message) => message.kind === 'event' && message.event.type === 'operation')).toHaveLength(2)
    expect(mocks.posted).toContainEqual(expect.objectContaining({ kind: 'event', event: { type: 'mail-changed', payload: { accountId: 'account-1', threadIds: ['thread-1'] } } }))

    mocks.db.listAccounts.mockReturnValueOnce([]).mockReturnValueOnce([])
    await request({ type: 'sync:start', payload: {} })
    await request({ type: 'sync:start', payload: { accountId: 'account-1' } })
    await request({ type: 'sync:pause', payload: { accountId: 'account-1' } })
    await expect(request({ type: 'sync:progress' })).resolves.toMatchObject({ result: [] })
    await expect(request({ type: 'storage:stats' })).resolves.toMatchObject({ result: { freeBytes: 8192 } })

    mocks.db.getAccount.mockReturnValueOnce(undefined)
    await expect(request({ type: 'sync:rebuild', payload: { accountId: 'missing' } })).resolves.toMatchObject({ error: { message: 'Account not found' } })
    mocks.db.getAccount.mockReturnValueOnce({ ...mocks.account, syncEnabled: false })
    await expect(request({ type: 'sync:rebuild', payload: { accountId: 'account-1' } })).resolves.toMatchObject({ error: { message: 'Enable synchronization for this account before rebuilding it' } })
    await expect(request({ type: 'diagnostics:health' })).resolves.toMatchObject({ result: { integrity: 'ok' } })

    mocks.db.getMessageRaw.mockReturnValueOnce(undefined)
    await expect(request({ type: 'attachment:extract', payload: { accountId: 'account-1', messageId: 'missing', attachmentId: 'a', targetPath: 'out' } })).resolves.toMatchObject({ error: { message: 'The original message is not available offline' } })
    mocks.db.getMessageRaw.mockReturnValueOnce('pruned.eml')
    mocks.db.rawExists.mockReturnValueOnce(false)
    await expect(request({ type: 'attachment:extract', payload: { accountId: 'account-1', messageId: 'pruned', attachmentId: 'a', targetPath: 'out' } })).resolves.toMatchObject({ error: { message: 'The original message is not available offline' } })
    await expect(request({ type: 'attachments:list', payload: { fileTypes: ['pdf'] } })).resolves.toMatchObject({ result: { items: [], total: 0 } })
    expect(mocks.db.listAttachments).toHaveBeenCalledWith({ fileTypes: ['pdf'] })
    await expect(request({ type: 'contacts:history', payload: { addresses: ['ada@example.test'] } })).resolves.toMatchObject({ result: { items: [], total: 0 } })
    expect(mocks.db.listContactHistory).toHaveBeenCalledWith({ addresses: ['ada@example.test'] })
    await request({ type: 'network', payload: { online: false } })
    await request({ type: 'network', payload: { online: true } })
    await request({ type: 'polling', payload: { intervalMs: 50, immediate: true } })
  })

  it('handles credential errors and ignores unknown credential responses', async () => {
    mocks.emit({ kind: 'credential-response', id: 'unknown', credential: { type: 'oauth', accessToken: 'x' } })
    // A non-Error rejection is serialized into a worker-error response.
    mocks.db.listAccounts.mockImplementationOnce(() => { throw 'database exploded' })
    await expect(request({ type: 'accounts:list' })).resolves.toMatchObject({ error: { code: 'worker-error', message: 'database exploded' } })
  })

  it('runs a full Gmail inventory, downloads messages, and applies history changes', async () => {
    mocks.fs.statfsSync.mockReturnValue({ bavail: 2_000_000n, bsize: 4096n })
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.getAccountHistory.mockReturnValue(undefined)
    mocks.db.getSyncCheckpoint.mockReturnValue(undefined)
    mocks.db.getSyncProgress.mockReturnValue([])
    mocks.db.pendingMessageIds.mockReturnValueOnce([{ id: 'gmail-message', threadId: 'gmail-thread' }]).mockReturnValue([])
    mocks.db.hasMessage.mockReturnValue(false)
    mocks.db.matchingRulesForMessage.mockReturnValue([{ id: 'incoming-rule', accountId: 'account-1', enabled: true, name: 'Archive notices', conditions: {}, actions: [{ action: 'archive' }] }])
    mocks.notification.mockReturnValue({ accountId: 'account-1', title: 'New mail', body: 'A new message arrived' })
    mocks.notification.mockClear()
    mocks.gmail.listMessages.mockResolvedValueOnce({ messages: [{ id: 'gmail-message', threadId: 'gmail-thread' }], nextPageToken: undefined })
    mocks.gmail.getRawMessage.mockImplementation(async (id: string) => ({
      id, threadId: id === 'gmail-message' ? 'gmail-thread' : 'new-thread', historyId: '2',
      raw: Buffer.from(`raw:${id}`).toString('base64url'), labelIds: ['INBOX', 'UNREAD'], internalDate: '1786183200000', snippet: 'Preview'
    }))
    mocks.gmail.listHistory.mockResolvedValueOnce({
      historyId: '2',
      history: [{ id: '2', messagesAdded: [{ message: { id: 'new-message', threadId: 'new-thread' } }], labelsAdded: [{ message: { id: 'gmail-message', threadId: 'gmail-thread' } }], messagesDeleted: [{ message: { id: 'deleted-message', threadId: 'old-thread' } }] }]
    })
    mocks.postalParse.mockResolvedValue({
      from: { name: 'Ada', address: 'ada@example.test' },
      to: [{ group: [{ name: 'Grace', address: 'grace@example.test' }] }], cc: [{ address: 'team@example.test' }],
      date: '2026-08-08T10:00:00Z', subject: 'Worker message', messageId: '<worker@example.test>', references: '<root@example.test> <prior@example.test>',
      text: 'Worker body', html: '<p>Worker body</p>',
      attachments: [{ filename: 'report.pdf', contentId: 'report', mimeType: 'application/pdf', content: Buffer.from('pdf') }]
    })

    await request({ type: 'sync:resume', payload: { accountId: 'account-1' } })
    await vi.waitFor(() => expect(mocks.db.setAccountHistory).toHaveBeenCalledWith('account-1', '2', true))
    expect(mocks.db.replaceLabels).toHaveBeenCalled()
    expect(mocks.db.resetInventory).toHaveBeenCalledWith('account-1')
    expect(mocks.db.upsertMessage).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Worker message', fromEmail: 'ada@example.test', to: ['Grace <grace@example.test>'] }))
    expect(mocks.db.deleteMessage).toHaveBeenCalledWith('account-1', 'deleted-message')
    expect(mocks.db.recordRuleMatch).toHaveBeenCalledWith('incoming-rule', 1)
    expect(mocks.db.ruleLedger.claim).toHaveBeenCalledWith('account-1', expect.objectContaining({ id: 'new-message' }), 'incoming')
    expect(mocks.db.matchingRulesForMessage).toHaveBeenCalledWith(expect.objectContaining({ id: 'new-message' }), 'incoming')
    expect(mocks.notification).not.toHaveBeenCalled() // The archive rule silenced every new message.
    expect(mocks.posted).toContainEqual(expect.objectContaining({ kind: 'event', event: expect.objectContaining({ type: 'sync-progress', payload: expect.objectContaining({ phase: 'complete' }) }) }))
    mocks.db.matchingRulesForMessage.mockReturnValue([])
    mocks.notification.mockReturnValue(undefined)
  })

  it('groups new mail by its effective inbox category before notifying', async () => {
    const previousCategories = mocks.db.inboxCategories
    mocks.db.inboxCategories = { tabFor: vi.fn((_accountId: string, threadId: string) => threadId.startsWith('promotion') ? 'promotions' : 'primary') }
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.getAccountHistory.mockReturnValue('categories-1')
    mocks.db.hasMessage.mockReturnValue(false)
    mocks.db.matchingRulesForMessage.mockReturnValue([])
    mocks.notification.mockClear()
    mocks.notification.mockImplementation(((accountId: string, records: any[]) => ({ accountId, count: records.length, threadId: records[0]?.threadId })) as any)
    mocks.gmail.listHistory.mockResolvedValueOnce({ historyId: 'categories-2', history: [{ id: 'categories-2', messagesAdded: ['promotion-copy', 'primary-message', 'promotion-message'].map((id) => ({ message: { id, threadId: id.replace('message', 'thread') } })) }] })
    mocks.gmail.getRawMessage.mockImplementation(async (id: string) => ({ id, threadId: id.replace('message', 'thread'), historyId: 'categories-2', raw: Buffer.from(id).toString('base64url'), labelIds: ['INBOX'], internalDate: '1786183200000' }))
    mocks.postalParse.mockImplementation(async (raw: unknown) => ({ messageId: String(raw).includes('promotion-message') ? '<promotion@test>' : '<primary@test>', from: { address: 'sender@test' }, subject: 'Category message', attachments: [] }))
    await request({ type: 'sync:start', payload: { accountId: 'account-1' } })
    await vi.waitFor(() => expect(mocks.db.setAccountHistory).toHaveBeenCalledWith('account-1', 'categories-2', true))
    expect(mocks.notification).toHaveBeenCalledWith('account-1', [expect.objectContaining({ threadId: 'primary-thread' })])
    expect(mocks.notification).toHaveBeenCalledWith('account-1', [expect.objectContaining({ threadId: 'promotion-thread' })])
    expect(mocks.notification).toHaveBeenCalledTimes(2) // A physical copy in another category adds no third notification.
    for (const category of ['primary', 'promotions']) expect(mocks.posted).toContainEqual(expect.objectContaining({ kind: 'event', event: expect.objectContaining({ type: 'new-mail', payload: expect.objectContaining({ category }) }) }))
    mocks.db.inboxCategories = previousCategories
    mocks.db.getAccountHistory.mockReturnValue(undefined)
    mocks.notification.mockImplementation(() => undefined)
  })

  it('runs outgoing rules on new Sent copies and never reprocesses a message the rule ledger already claimed', async () => {
    mocks.fs.statfsSync.mockReturnValue({ bavail: 2_000_000n, bsize: 4096n })
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.getAccountHistory.mockReturnValue('5')
    mocks.db.hasMessage.mockReturnValue(false)
    mocks.db.recordRuleMatch.mockClear()
    mocks.db.matchingRulesForMessage.mockClear()
    mocks.db.ruleLedger.claim.mockImplementation(((_accountId: string, message: { id: string }) => message.id !== 'repeat-message') as any)
    mocks.db.matchingRulesForMessage.mockImplementation(((_message: unknown, trigger: string) => trigger === 'outgoing'
      ? [{ id: 'outgoing-rule', accountId: 'account-1', enabled: true, name: 'File sent', trigger: 'outgoing', conditions: [], actions: [{ action: 'star' }] }]
      : []) as any)
    mocks.gmail.listHistory.mockResolvedValueOnce({
      historyId: '6',
      history: [{ id: '6', messagesAdded: [
        { message: { id: 'sent-message', threadId: 'sent-thread' } },
        { message: { id: 'repeat-message', threadId: 'repeat-thread' } },
        { message: { id: 'draft-message', threadId: 'draft-thread' } }
      ] }]
    })
    mocks.gmail.getRawMessage.mockImplementation(async (id: string) => ({
      id, threadId: id.replace('message', 'thread'), historyId: '6', raw: Buffer.from(`raw:${id}`).toString('base64url'),
      labelIds: id === 'sent-message' ? ['SENT'] : id === 'draft-message' ? ['DRAFT'] : ['INBOX'], internalDate: '1786183200000'
    }))
    mocks.postalParse.mockResolvedValue({ from: { address: 'person@example.test' }, subject: 'Sent', attachments: [] })

    await request({ type: 'sync:start', payload: { accountId: 'account-1' } })
    await vi.waitFor(() => expect(mocks.db.setAccountHistory).toHaveBeenCalledWith('account-1', '6', true))
    await vi.waitFor(() => expect(mocks.db.recordRuleMatch).toHaveBeenCalledWith('outgoing-rule', 1))
    expect(mocks.db.matchingRulesForMessage).toHaveBeenCalledWith(expect.objectContaining({ id: 'sent-message' }), 'outgoing')
    expect(mocks.db.matchingRulesForMessage).not.toHaveBeenCalledWith(expect.objectContaining({ id: 'sent-message' }), 'incoming')
    expect(mocks.db.matchingRulesForMessage).not.toHaveBeenCalledWith(expect.objectContaining({ id: 'repeat-message' }), expect.anything())
    expect(mocks.db.ruleLedger.claim).not.toHaveBeenCalledWith('account-1', expect.objectContaining({ id: 'draft-message' }), expect.anything())
    mocks.db.ruleLedger.claim.mockImplementation(() => true)
    mocks.db.matchingRulesForMessage.mockImplementation(() => [])
    mocks.db.getAccountHistory.mockReturnValue(undefined)
  })

  it('runs Microsoft delta synchronization including removed folders and messages', async () => {
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'microsoft' })
    mocks.db.getAccountHistory.mockReturnValue(undefined)
    mocks.db.getProviderState.mockImplementation((_id: string, fallback: any) => ({ ...fallback, deltaLinks: { removed: 'old-delta' } }))
    mocks.db.hasMessage.mockReturnValue(false)
    mocks.microsoft.listFolders.mockResolvedValueOnce([{ id: 'inbox', displayName: 'Inbox', specialUse: 'inbox' }])
    mocks.microsoft.delta.mockResolvedValueOnce({
      deltaLink: 'new-delta',
      messages: [
        { id: 'graph-message', conversationId: 'graph-thread', receivedDateTime: '2026-08-08T10:00:00Z' },
        { id: 'graph-removed', '@removed': { reason: 'deleted' } }
      ]
    })
    mocks.postalParse.mockResolvedValue({ from: { address: 'graph@example.test' }, subject: 'Graph message', text: 'Graph body', attachments: [] })

    await request({ type: 'sync:resume', payload: { accountId: 'account-1' } })
    await vi.waitFor(() => expect(mocks.microsoft.messageRaw).toHaveBeenCalledWith('graph-message'))
    await vi.waitFor(() => expect(mocks.db.setProviderState).toHaveBeenCalledWith('account-1', expect.objectContaining({ deltaLinks: { inbox: 'new-delta' } })))
    expect(mocks.db.reconcileRemoteFolder).toHaveBeenCalledWith('account-1', 'removed', expect.any(Set))
    expect(mocks.db.deleteMessage).toHaveBeenCalledWith('account-1', 'graph-removed')
    expect(mocks.db.reconcileInventory).toHaveBeenCalledWith('account-1')
  })

  it.each(['imap', 'microsoft'] as const)('initializes empty persisted provider state for first %s sync', async (provider) => {
    mocks.setCredential(provider === 'imap' ? { type: 'imap', config: { email: 'imap@example.test' } } : { type: 'oauth', accessToken: 'token' })
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider })
    mocks.db.getAccountHistory.mockReturnValue(undefined)
    mocks.db.getProviderState.mockReturnValue({})
    mocks.db.pendingMessageIds.mockReturnValue([])
    mocks.db.setProviderState.mockClear()
    if (provider === 'imap') {
      mocks.imap.listFolders.mockResolvedValueOnce([{ path: 'INBOX', name: 'Inbox' }])
      mocks.imap.inventoryFolder.mockResolvedValueOnce({ refs: [], uidValidity: '1', uidNext: 1 })
    } else {
      mocks.microsoft.listFolders.mockResolvedValueOnce([{ id: 'inbox', displayName: 'Inbox', specialUse: 'inbox' }])
      mocks.microsoft.delta.mockResolvedValueOnce({ messages: [], deltaLink: 'first-delta' })
    }
    await request({ type: 'sync:resume', payload: { accountId: 'account-1' } })
    await vi.waitFor(() => expect(mocks.db.setProviderState).toHaveBeenCalledWith('account-1', expect.objectContaining(provider === 'imap' ? { folders: { INBOX: expect.objectContaining({ uidValidity: '1' }) } } : { deltaLinks: { inbox: 'first-delta' } })))
    mocks.setCredential({ type: 'oauth', accessToken: 'token' })
  })

  it('runs IMAP inventory and message download with UID validity reconciliation', async () => {
    mocks.setCredential({ type: 'imap', config: { email: 'imap@example.test' } })
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'imap' })
    mocks.db.getAccountHistory.mockReturnValue('previous-sync')
    mocks.db.getProviderState.mockImplementation((_id: string, fallback: any) => ({ ...fallback, folders: { INBOX: { uidValidity: 'old' } } }))
    mocks.db.pendingMessageIds.mockReturnValueOnce([{ id: 'imap-message', threadId: 'temporary-thread', remoteFolderId: 'INBOX', remoteUid: '7' }]).mockReturnValue([])
    mocks.db.hasMessage.mockReturnValueOnce(true).mockReturnValueOnce(false).mockReturnValue(false)
    mocks.imap.listFolders.mockResolvedValueOnce([{ path: 'INBOX', name: 'Inbox', specialUse: 'inbox' }])
    mocks.imap.inventoryFolder.mockResolvedValueOnce({ refs: [{ id: 'imap-message', threadId: 'temporary-thread', folder: 'INBOX', uid: 7, labels: ['INBOX'] }], uidValidity: 'new', uidNext: 8, highestModseq: '4' })
    mocks.postalParse.mockResolvedValue({ from: { group: [{ name: 'IMAP Sender', address: 'imap-sender@example.test' }] }, subject: 'IMAP message', messageId: '<imap@example.test>', references: '<thread@example.test>', text: 'IMAP body', attachments: [] })

    await request({ type: 'sync:resume', payload: { accountId: 'account-1' } })
    await vi.waitFor(() => expect(mocks.imap.fetchRaw).toHaveBeenCalled())
    await vi.waitFor(() => expect(mocks.db.setAccountHistory).toHaveBeenCalledWith('account-1', expect.stringMatching(/^imap:/), true))
    expect(mocks.db.updateMessageLabels).toHaveBeenCalledWith('account-1', 'imap-message', ['INBOX'], 'new:7')
    expect(mocks.db.reconcileRemoteFolder).toHaveBeenCalledWith('account-1', 'INBOX', expect.any(Set))
    mocks.setCredential({ type: 'oauth', accessToken: 'token' })
  })

  it('processes queued provider operations and retries or restores failures', async () => {
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.dueOperations.mockReturnValueOnce([
      { id: 'trash', account_id: 'account-1', kind: 'trash', thread_ids_json: '["thread-1"]', label_id: null },
      { id: 'untrash', account_id: 'account-1', kind: 'untrash', thread_ids_json: '["thread-2"]', label_id: null },
      { id: 'move', account_id: 'account-1', kind: 'move', thread_ids_json: '["thread-3"]', label_id: 'Project' },
      { id: 'read', account_id: 'account-1', kind: 'read', thread_ids_json: '["thread-4"]', label_id: null }
    ]).mockReturnValue([])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.db.updateOperation).toHaveBeenCalledWith('read', 'succeeded'))
    expect(mocks.gmail.trashThreads).toHaveBeenCalledWith(['thread-1'])
    expect(mocks.gmail.untrashThreads).toHaveBeenCalledWith(['thread-2'])
    expect(mocks.gmail.modifyThreads).toHaveBeenCalledWith(['thread-3'], ['Project'], ['INBOX', 'TRASH', 'SPAM'])
    expect(mocks.gmail.modifyThreads).toHaveBeenCalledWith(['thread-4'], [], ['UNREAD'])

    mocks.gmail.modifyThreads.mockRejectedValueOnce(new Error('temporary provider failure'))
    mocks.db.operationAttempts.mockReturnValueOnce(2)
    mocks.db.dueOperations.mockReturnValueOnce([{ id: 'retry', account_id: 'account-1', kind: 'star', thread_ids_json: '["thread-1"]', label_id: null }]).mockReturnValue([])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.db.rescheduleOperation).toHaveBeenCalledWith('retry', 'temporary provider failure', 8_000))

    mocks.gmail.modifyThreads.mockRejectedValueOnce(new Error('permanent provider failure'))
    mocks.db.operationAttempts.mockReturnValueOnce(5)
    mocks.db.dueOperations.mockReturnValueOnce([{ id: 'failed', account_id: 'account-1', kind: 'unread', thread_ids_json: '["thread-1"]', label_id: null }]).mockReturnValue([])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.db.restoreOperationSnapshot).toHaveBeenCalledWith('failed', 'failed', 'permanent provider failure'))
  })

  it('routes automatic archiving and removes archived messages one by one instead of whole threads', async () => {
    expect(archiveMocks.service.tick).toHaveBeenCalled()
    const policy = { accountId: 'account-1', enabled: true }
    expect((await request({ type: 'archive:get', payload: { accountId: 'account-1' } })).result).toEqual({ accountId: 'account-1', jobs: [archiveMocks.job] })
    await request({ type: 'archive:save', payload: policy })
    await request({ type: 'archive:preview', payload: policy })
    await request({ type: 'archive:run', payload: { accountId: 'account-1' } })
    for (const type of ['archive:resume', 'archive:cancel', 'archive:items']) await request({ type, payload: { jobId: 'archive-1' } })
    expect(archiveMocks.service.savePolicy).toHaveBeenCalledWith(policy)
    expect(archiveMocks.service.preview).toHaveBeenCalledWith(policy)
    expect(archiveMocks.service.runNow).toHaveBeenCalledWith('account-1')
    for (const method of ['resume', 'cancel', 'items'] as const) expect(archiveMocks.service[method]).toHaveBeenCalledWith('archive-1')
    archiveMocks.deps.at(-1).emit(archiveMocks.job)
    expect(mocks.posted).toContainEqual({ kind: 'event', event: { type: 'archive-progress', payload: archiveMocks.job } })

    mocks.gmail.trashThreads.mockClear()
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.dueOperations.mockReturnValueOnce([
      { id: 'archive-op', account_id: 'account-1', kind: 'trash', thread_ids_json: '["thread-1"]', label_id: null, message_ids_json: '["old-1","old-2"]', archive_removal: 'trash' }
    ]).mockReturnValue([])
    archiveMocks.service.reconcile.mockClear()
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.db.updateOperation).toHaveBeenCalledWith('archive-op', 'succeeded'))
    expect(mocks.gmail.trashMessages).toHaveBeenCalledWith(['old-1', 'old-2'])
    expect(mocks.gmail.trashThreads).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(archiveMocks.service.reconcile).toHaveBeenCalled())
  })

  it('synchronizes, delivers, and discards queued Gmail drafts', async () => {
    const row = (id: string) => ({
      id, account_id: 'account-1', thread_id: null, in_reply_to: null, references_json: '[]', to_json: '["ada@example.test"]', cc_json: '[]', bcc_json: '[]',
      subject: `Draft ${id}`, body_text: 'Body', body_html: null, attachment_paths_json: '[]', gmail_draft_id: id === 'discard' ? 'remote-discard' : null
    })
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.getDraft.mockImplementation((id: string) => id === 'discard' ? row(id) : undefined)
    mocks.db.draftsToDiscard.mockReturnValueOnce([row('discard')]).mockReturnValue([])
    mocks.db.draftsToSync.mockReturnValueOnce([row('sync')]).mockReturnValue([])
    queueDeliveries([row('deliver')])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.gmail.deleteDraft).toHaveBeenCalledWith('remote-discard'))
    await vi.waitFor(() => expect(mocks.gmail.createDraft).toHaveBeenCalled())
    await vi.waitFor(() => expect(mocks.gmail.sendMessage).toHaveBeenCalled())
    expect(mocks.db.deleteDraftRecord).toHaveBeenCalledWith('discard')
    expect(mocks.db.updateDraftResult).toHaveBeenCalledWith('deliver', expect.objectContaining({ status: 'sent' }))
  })

  it('does not start overlapping queue passes while a scheduled delivery is still sending', async () => {
    const row = { id: 'slow-delivery', account_id: 'account-1', thread_id: null, in_reply_to: null, references_json: '[]', to_json: '["ada@example.test"]', cc_json: '[]', bcc_json: '[]', subject: 'One delivery', body_text: 'Body', body_html: null, attachment_paths_json: '[]', gmail_draft_id: null }
    let finishSend!: () => void
    const send = new Promise<void>((resolve) => { finishSend = resolve })
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.getDraft.mockReturnValue(undefined)
    queueDeliveries([row])
    mocks.gmail.sendMessage.mockClear()
    mocks.gmail.sendMessage.mockReturnValueOnce(send)
    try {
      await request({ type: 'network', payload: { online: true } })
      await vi.waitFor(() => expect(mocks.gmail.sendMessage).toHaveBeenCalledTimes(1))
      const passes = mocks.db.queuedDrafts.mock.calls.length
      await request({ type: 'network', payload: { online: true } })
      expect(mocks.db.queuedDrafts.mock.calls.length).toBe(passes)
      mocks.db.queuedDrafts.mockReturnValue([])
      finishSend()
      await vi.waitFor(() => expect(mocks.db.updateDraftResult).toHaveBeenCalledWith('slow-delivery', expect.objectContaining({ status: 'sent' })))
      expect(mocks.gmail.sendMessage).toHaveBeenCalledTimes(1)
    } finally {
      mocks.db.queuedDrafts.mockReturnValue([])
      finishSend()
      await send
    }
  })

  it.each(['cancel', 'reschedule', 'offline'] as const)('rechecks the second queued delivery after %s while the first send is blocked', async (change) => {
    const row = (id: string) => ({ id, account_id: 'account-1', thread_id: null, in_reply_to: null, references_json: '[]', to_json: '["ada@example.test"]', cc_json: '[]', bcc_json: '[]', subject: id, body_text: 'Body', body_html: null, attachment_paths_json: '[]', gmail_draft_id: null })
    const first = row('blocked-first'), second = row('changed-second')
    const due = new Map([[first.id, first], [second.id, second]])
    let finishSend!: () => void
    const send = new Promise<void>((resolve) => { finishSend = resolve })
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.getDraft.mockReturnValue(undefined)
    queueDeliveries([first, second])
    mocks.db.getDueDraft.mockImplementation((id: string) => due.get(id))
    mocks.gmail.sendMessage.mockClear()
    mocks.gmail.sendMessage.mockReturnValueOnce(send)
    try {
      await request({ type: 'network', payload: { online: true } })
      await vi.waitFor(() => expect(mocks.gmail.sendMessage).toHaveBeenCalledTimes(1))
      if (change === 'cancel') {
        mocks.db.cancelDraftDelivery.mockImplementationOnce((id: string) => { due.delete(id); return { id, status: 'local' } })
        await request({ type: 'drafts:cancel-send', payload: { id: second.id } })
      } else if (change === 'reschedule') {
        mocks.db.saveDraft.mockImplementationOnce((input: any, state: any) => { due.delete(input.id); return { ...input, ...state } })
        await request({ type: 'drafts:schedule', payload: { input: { id: second.id, accountId: 'account-1', to: ['ada@example.test'], cc: [], bcc: [], subject: 'Later', text: 'Body', attachmentPaths: [] }, deliveryAt: new Date(Date.now() + 60_000).toISOString() } })
      } else await request({ type: 'network', payload: { online: false } })
      finishSend()
      await vi.waitFor(() => expect(mocks.db.updateDraftResult).toHaveBeenCalledWith(first.id, expect.objectContaining({ status: 'sent' })))
      // Drain the current promise chain before reconnecting: a due draft is allowed
      // to send on a later reconnect, but must stay queued while offline.
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(mocks.gmail.sendMessage).toHaveBeenCalledTimes(1)
    } finally {
      finishSend(); await send
      mocks.db.queuedDrafts.mockReturnValue([])
      await request({ type: 'network', payload: { online: true } })
    }
  })

  it('extracts string and binary attachments and rejects unknown attachment ids', async () => {
    const filename = 'photo.png', contentId = 'photo', mimeType = 'image/png'
    const id = `part-0-${Buffer.from(`${filename}:${contentId}:${mimeType}`).toString('base64url').slice(0, 16)}`
    mocks.db.getMessageRaw.mockReturnValue('raw.eml')
    mocks.postalParse.mockResolvedValue({ attachments: [{ filename, contentId, mimeType, content: 'aGVsbG8=', encoding: 'base64' }] })
    await expect(request({ type: 'attachment:extract', payload: { accountId: 'account-1', messageId: 'message-1', attachmentId: id, targetPath: 'photo.png' } })).resolves.toMatchObject({ result: undefined })
    expect(mocks.fs.writeFileSync).toHaveBeenCalledWith('photo.png', Buffer.from('hello'))

    mocks.postalParse.mockResolvedValueOnce({ attachments: [{ filename: 'binary.bin', mimeType: 'application/octet-stream', content: new Uint8Array([1, 2, 3]).buffer }] })
    await expect(request({ type: 'attachment:extract', payload: { accountId: 'account-1', messageId: 'message-1', attachmentId: 'unknown', targetPath: 'binary.bin' } })).resolves.toMatchObject({ error: { message: 'Attachment not found' } })
  })

  it('validates provider credential callbacks and missing credential responses', async () => {
    mocks.setCredential({ type: 'oauth', accessToken: 'oauth-token' })
    mocks.db.getAccount.mockReturnValue(mocks.account)
    await request({ type: 'accounts:verify', payload: { accountId: 'account-1' } })
    await expect(mocks.gmail.getAccessToken?.('account-1')).resolves.toBe('oauth-token')
    await expect(mocks.gmail.getAccessToken?.('account-1')).resolves.toBe('oauth-token')

    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'microsoft' })
    await request({ type: 'accounts:verify', payload: { accountId: 'account-1' } })
    await expect(mocks.microsoft.getAccessToken?.()).resolves.toBe('oauth-token')

    mocks.setCredential({ type: 'imap', config: { email: 'imap@example.test' } })
    await expect(mocks.gmail.getAccessToken?.('account-1')).rejects.toThrow('does not have OAuth credentials')
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'imap' })
    mocks.setCredential(undefined)
    await expect(request({ type: 'accounts:verify', payload: { accountId: 'account-1' } })).resolves.toMatchObject({ error: { message: 'Unable to access the account credentials' } })
    mocks.setCredential({ type: 'oauth', accessToken: 'token' })
  })

  it('pauses low-disk synchronization and marks authentication failures for reconnection', async () => {
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.getAccountHistory.mockReturnValue(undefined)
    mocks.db.getSyncProgress.mockReturnValue([{ accountId: 'account-1', phase: 'paused', completed: 0, total: 0, transferredBytes: 0, pausedReason: 'disk', updatedAt: new Date().toISOString() }])
    mocks.fs.statfsSync.mockReturnValue({ bavail: 1n, bsize: 4096n })
    await request({ type: 'sync:resume', payload: { accountId: 'account-1' } })
    await vi.waitFor(() => expect(mocks.db.setAccountStatus).toHaveBeenCalledWith('account-1', 'paused', 'Sync paused because disk space is low'))

    mocks.fs.statfsSync.mockReturnValue({ bavail: 2_000_000n, bsize: 4096n })
    mocks.db.getSyncProgress.mockReturnValue([])
    mocks.gmail.getProfile.mockRejectedValueOnce(new Error('authentication failed'))
    await request({ type: 'sync:resume', payload: { accountId: 'account-1' } })
    await vi.waitFor(() => expect(mocks.db.setAccountStatus).toHaveBeenCalledWith('account-1', 'needs-auth', 'authentication failed'))
  })

  it('applies Microsoft and IMAP operations including released snoozes', async () => {
    mocks.db.releaseDueSnoozes.mockReturnValueOnce([{ accountId: 'account-1', threadId: 'snoozed-thread', operation: { ...mocks.operation, kind: 'unarchive' } }]).mockReturnValue([])
    mocks.db.remoteMessagesForThreads.mockReturnValue([{ id: 'remote-message', remoteFolderId: 'INBOX', remoteUid: '7' }])
    mocks.db.getProviderState.mockReturnValue({ deltaLinks: {}, specialFolders: { archive: 'archive-folder', inbox: 'inbox-folder', deleteditems: 'trash-folder' } })
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'microsoft' })
    mocks.db.dueOperations.mockReturnValueOnce([{ id: 'ms-archive', account_id: 'account-1', kind: 'archive', thread_ids_json: '["thread-1"]', label_id: null }]).mockReturnValue([])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.microsoft.applyAction).toHaveBeenCalledWith(['remote-message'], 'archive', 'archive-folder'))
    expect(mocks.posted).toContainEqual(expect.objectContaining({ kind: 'event', event: expect.objectContaining({ type: 'operation', payload: expect.objectContaining({ kind: 'unarchive' }) }) }))

    mocks.setCredential({ type: 'imap', config: { email: 'imap@example.test' } })
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'imap' })
    mocks.db.dueOperations.mockReturnValueOnce([{ id: 'imap-label', account_id: 'account-1', kind: 'label', thread_ids_json: '["thread-2"]', label_id: 'Work' }]).mockReturnValue([])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.imap.applyAction).toHaveBeenCalledWith([{ folder: 'INBOX', uid: 7 }], 'label', 'Work'))
    mocks.setCredential({ type: 'oauth', accessToken: 'token' })
  })

  it('sends inbox tab reassignments to Outlook as Focused/Other and keeps rule-set categories local', async () => {
    const microsoft = mocks.microsoft as any
    microsoft.setInferenceClassification = vi.fn().mockResolvedValue(undefined)
    microsoft.applyAction.mockClear()
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'microsoft' })
    mocks.db.remoteMessagesForThreads.mockReturnValue([{ id: 'inbox-message', labelIds: ['INBOX', 'INFERENCE_FOCUSED'] }, { id: 'sent-copy', labelIds: ['SENT'] }])
    mocks.db.dueOperations.mockReturnValueOnce([
      { id: 'tab-label', account_id: 'account-1', kind: 'label', thread_ids_json: '["thread-1"]', label_id: 'INFERENCE_OTHER' },
      { id: 'tab-unlabel', account_id: 'account-1', kind: 'unlabel', thread_ids_json: '["thread-1"]', label_id: 'INFERENCE_FOCUSED' }
    ]).mockReturnValue([])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.db.updateOperation).toHaveBeenCalledWith('tab-unlabel', 'succeeded'))
    expect(microsoft.setInferenceClassification).toHaveBeenCalledTimes(1)
    expect(microsoft.setInferenceClassification).toHaveBeenCalledWith(['inbox-message'], 'INFERENCE_OTHER')
    expect(microsoft.applyAction).not.toHaveBeenCalled()
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.remoteMessagesForThreads.mockReturnValue([])

    const inboxCategories = { setOverride: vi.fn(() => 1), tabs: vi.fn(() => ({ tabs: [] })), counts: vi.fn(() => ({ primary: { unread: 1, total: 2 } })) }
    mocks.db.inboxCategories = inboxCategories
    mocks.db.getRule.mockReturnValueOnce({ id: 'rule-tab', accountId: 'account-1', actions: [{ action: 'set-category', category: 'social' }] })
    mocks.db.matchingThreadIdsForRule.mockReturnValueOnce(['thread-1', 'thread-2'])
    mocks.db.applyLocalAction.mockClear()
    await expect(request({ type: 'rules:run', payload: { id: 'rule-tab' } })).resolves.toMatchObject({ result: { matched: 2, operations: 1 } })
    expect(inboxCategories.setOverride).toHaveBeenCalledWith('account-1', ['thread-1', 'thread-2'], 'social', 'mail-rule')
    expect(mocks.db.applyLocalAction).not.toHaveBeenCalled()
    await expect(request({ type: 'categories:tabs' })).resolves.toMatchObject({ result: { tabs: [] } })
    await expect(request({ type: 'categories:counts', payload: { accountIds: ['account-1'] } })).resolves.toMatchObject({ result: { primary: { unread: 1, total: 2 } } })
    expect(inboxCategories.counts).toHaveBeenCalledWith(['account-1'])
  })

  it('saves and delivers Microsoft and IMAP drafts and records provider failures', async () => {
    const input = { id: 'provider-draft', accountId: 'account-1', to: ['ada@example.test'], cc: [], bcc: [], subject: 'Provider draft', text: 'Body', references: [], attachmentPaths: [] }
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'microsoft' })
    mocks.db.getDraft.mockReturnValue({ gmail_draft_id: 'existing-remote' })
    await expect(request({ type: 'drafts:save', payload: input })).resolves.toMatchObject({ result: { status: 'synced', remoteDraftId: 'remote-draft' } })
    expect(mocks.microsoft.saveDraft).toHaveBeenCalledWith(expect.any(Buffer), 'existing-remote', undefined)

    mocks.microsoft.saveDraft.mockRejectedValueOnce(new Error('draft provider failed'))
    await expect(request({ type: 'drafts:save', payload: { ...input, id: 'failed-draft' } })).resolves.toMatchObject({ result: { status: 'failed', error: 'draft provider failed' } })

    const row = { id: 'imap-delivery', account_id: 'account-1', thread_id: null, in_reply_to: null, references_json: '[]', to_json: '["ada@example.test"]', cc_json: '["team@example.test"]', bcc_json: '[]', subject: 'IMAP delivery', body_text: 'Body', body_html: '<p>Body</p>', attachment_paths_json: '[]', gmail_draft_id: 'imap-remote' }
    mocks.setCredential({ type: 'imap', config: { email: 'imap@example.test' } })
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'imap' })
    mocks.db.getDraft.mockReturnValue(row)
    queueDeliveries([row])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.imap.send).toHaveBeenCalledWith(expect.any(Buffer), ['ada@example.test', 'team@example.test'], undefined))
    expect(mocks.imap.deleteDraft).toHaveBeenCalledWith('imap-remote')

    mocks.imap.deleteDraft.mockRejectedValueOnce(new Error('discard provider failed'))
    mocks.db.getDraft.mockReturnValue({ ...row, id: 'discard-imap' })
    await expect(request({ type: 'drafts:delete', payload: { id: 'discard-imap' } })).resolves.toMatchObject({ result: { status: 'failed', error: 'discard provider failed' } })
    mocks.setCredential({ type: 'oauth', accessToken: 'token' })
  })

  it('refuses to replace Gmail and Microsoft drafts changed by another client', async () => {
    const input = { id: 'remote-conflict', accountId: 'account-1', to: ['ada@example.test'], cc: [], bcc: [], subject: 'Shared draft', text: 'Body', references: [], attachmentPaths: [] }
    const storedDraft = { gmail_draft_id: 'provider-draft', remote_revision: 'provider-revision-1' }
    mocks.db.updateDraftResult.mockClear()
    mocks.gmail.updateDraft.mockClear()
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.getDraft.mockReturnValue(storedDraft)
    mocks.gmail.draftRevision.mockResolvedValueOnce('provider-revision-from-another-client')

    await expect(request({ type: 'drafts:save', payload: input })).resolves.toMatchObject({
      error: { message: expect.stringMatching(/changed after it was opened in another mail client/) }
    })
    expect(mocks.gmail.updateDraft).not.toHaveBeenCalled()
    expect(mocks.db.updateDraftResult).toHaveBeenCalledWith(input.id, expect.objectContaining({
      status: 'failed', error: expect.stringMatching(/another mail client/)
    }))

    mocks.db.updateDraftResult.mockClear()
    mocks.microsoft.saveDraft.mockClear()
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'microsoft' })
    mocks.db.getDraft.mockReturnValue(storedDraft)
    mocks.microsoft.draftRevision.mockResolvedValueOnce('provider-revision-from-another-client')
    await expect(request({ type: 'drafts:save', payload: { ...input, id: 'microsoft-conflict' } })).resolves.toMatchObject({
      error: { message: expect.stringMatching(/changed after it was opened in another mail client/) }
    })
    expect(mocks.microsoft.saveDraft).not.toHaveBeenCalled()
    expect(mocks.db.updateDraftResult).toHaveBeenCalledWith('microsoft-conflict', expect.objectContaining({ status: 'failed' }))

    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.getDraft.mockReturnValue(undefined)
  })

  it('stores sparse Gmail messages with parser, address, attachment, and metadata defaults', async () => {
    mocks.fs.statfsSync.mockReturnValue({ bavail: 2_000_000n, bsize: 4096n })
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.getAccountHistory.mockReturnValue(undefined)
    mocks.db.getSyncCheckpoint.mockReturnValue({ total: 1, inventory_complete: 1, initial_history_id: '7' })
    mocks.db.getSyncProgress.mockReturnValue([])
    mocks.db.pendingMessageIds.mockReturnValueOnce([{ id: 'sparse', threadId: 'sparse-thread' }]).mockReturnValue([])
    mocks.db.hasMessage.mockReturnValue(false)
    mocks.db.syncFailureCount.mockReturnValue(0)
    mocks.gmail.getRawMessage.mockResolvedValueOnce({ id: 'sparse', threadId: 'sparse-thread', raw: Buffer.from('sparse').toString('base64url') })
    mocks.postalParse.mockResolvedValueOnce({
      from: { group: [] },
      to: [{ group: [{ address: 'member@example.test' }] }, { name: 'Named', address: 'named@example.test' }, { address: 'plain@example.test' }],
      attachments: [
        { mimeType: '', content: 'hello' },
        { filename: 'binary.bin', mimeType: 'application/octet-stream', content: new Uint8Array([1, 2]).buffer }
      ]
    })
    mocks.db.upsertMessage.mockClear()
    await request({ type: 'sync:resume', payload: { accountId: 'account-1' } })
    await vi.waitFor(() => expect(mocks.db.upsertMessage).toHaveBeenCalledWith(expect.objectContaining({
      id: 'sparse', historyId: '0', fromName: '', fromEmail: '', subject: '(No subject)', text: '', html: '', labelIds: [],
      to: ['member@example.test', 'Named <named@example.test>', 'plain@example.test'], snippet: '', sizeEstimate: 6
    })))
    expect(mocks.db.upsertMessage).toHaveBeenCalledWith(expect.objectContaining({
      attachments: [expect.objectContaining({ filename: 'attachment-1', mimeType: 'application/octet-stream', size: 5 }), expect.objectContaining({ size: 2 })]
    }))
  })

  it('records download failures, singular and plural retry errors, and Gmail authentication API failures', async () => {
    const { GmailApiError } = await import('../providers/gmail-client')
    const { MicrosoftGraphError } = await import('../providers/microsoft-client')
    mocks.fs.statfsSync.mockReturnValue({ bavail: 2_000_000n, bsize: 4096n })
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.getAccountHistory.mockReturnValue(undefined)
    mocks.db.getSyncCheckpoint.mockReturnValue({ total: 2, inventory_complete: 1, initial_history_id: '8' })
    mocks.db.getSyncProgress.mockReturnValue([])
    mocks.db.pendingMessageIds.mockReturnValueOnce([{ id: 'plain-failure', threadId: 't1' }, { id: 'error-failure', threadId: 't2' }]).mockReturnValue([])
    mocks.gmail.getRawMessage.mockRejectedValueOnce('plain failure').mockRejectedValueOnce(new Error('ordinary failure'))
    mocks.db.syncFailureCount.mockReturnValueOnce(1)
    mocks.db.setAccountStatus.mockClear()
    await request({ type: 'sync:resume', payload: { accountId: 'account-1' } })
    await vi.waitFor(() => expect(mocks.db.setAccountStatus).toHaveBeenCalledWith('account-1', 'error', '1 message could not be downloaded after repeated attempts'))
    expect(mocks.db.markSyncItem).toHaveBeenCalledWith('account-1', 'plain-failure', 'failed', 'plain failure')

    mocks.db.pendingMessageIds.mockReturnValueOnce([{ id: 'auth-failure', threadId: 't3' }]).mockReturnValue([])
    mocks.db.syncFailureCount.mockReturnValue(0)
    mocks.gmail.getRawMessage.mockRejectedValueOnce(new GmailApiError('token rejected', 401))
    await request({ type: 'sync:resume', payload: { accountId: 'account-1' } })
    await vi.waitFor(() => expect(mocks.db.setAccountStatus).toHaveBeenCalledWith('account-1', 'needs-auth', 'token rejected'))

    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'microsoft' })
    mocks.microsoft.listFolders.mockRejectedValueOnce(new MicrosoftGraphError('Microsoft token rejected', 401))
    await request({ type: 'sync:resume', payload: { accountId: 'account-1' } })
    await vi.waitFor(() => expect(mocks.db.setAccountStatus).toHaveBeenCalledWith('account-1', 'needs-auth', 'Microsoft token rejected'))

    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.pendingMessageIds.mockReturnValueOnce([])
    mocks.db.syncFailureCount.mockReturnValueOnce(2)
    await request({ type: 'sync:resume', payload: { accountId: 'account-1' } })
    await vi.waitFor(() => expect(mocks.db.setAccountStatus).toHaveBeenCalledWith('account-1', 'error', '2 messages could not be downloaded after repeated attempts'))
  })

  it('recovers expired Microsoft deltas and updates existing and failed incremental messages', async () => {
    const { MicrosoftGraphError } = await import('../providers/microsoft-client')
    mocks.setCredential({ type: 'oauth', accessToken: 'token' })
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'microsoft' })
    mocks.db.getAccountHistory.mockReturnValue('existing-history')
    mocks.db.getSyncProgress.mockReturnValue([])
    mocks.db.getProviderState.mockImplementation((_id: string, fallback: any) => ({ ...fallback, deltaLinks: { inbox: 'expired' } }))
    mocks.microsoft.listFolders.mockResolvedValueOnce([{ id: 'inbox', displayName: 'Inbox' }, { id: 'archive', displayName: 'Archive', specialUse: 'archive' }])
    mocks.microsoft.delta
      .mockRejectedValueOnce(new MicrosoftGraphError('expired', 410))
      .mockResolvedValueOnce({ messages: [
        { id: 'existing', receivedDateTime: '2026-08-08T10:00:00Z' },
        { id: 'parse-failure', conversationId: 'failure-thread', sentDateTime: '2026-08-08T11:00:00Z' }
      ], deltaLink: undefined })
      .mockResolvedValueOnce({ messages: [{ id: 'existing', conversationId: 'archive-thread', receivedDateTime: '2026-08-08T10:00:00Z' }], deltaLink: 'archive-delta' })
    mocks.db.hasMessage.mockImplementation((_account: string, id: string) => id === 'existing')
    mocks.microsoft.messageRaw.mockResolvedValueOnce(Buffer.from('bad'))
    mocks.postalParse.mockRejectedValueOnce('parse failed')
    mocks.notification.mockReturnValue({ accountId: 'account-1', title: 'Incremental mail', body: 'New' })
    mocks.db.setProviderState.mockClear()
    await request({ type: 'sync:resume', payload: { accountId: 'account-1' } })
    await vi.waitFor(() => expect(mocks.db.setProviderState).toHaveBeenCalledWith('account-1', expect.objectContaining({ deltaLinks: { archive: 'archive-delta' } })))
    expect(mocks.microsoft.delta).toHaveBeenCalledWith('inbox', undefined)
    expect(mocks.db.updateMessageLabels).toHaveBeenCalledWith('account-1', 'existing', expect.any(Array), expect.stringMatching(/^graph:/), expect.any(Object))
    expect(mocks.db.markSyncItem).toHaveBeenCalledWith('account-1', 'parse-failure', 'failed', 'parse failed')
    mocks.notification.mockReturnValue(undefined)
  })

  it('handles invalid and fallback IMAP references during an incremental synchronization', async () => {
    mocks.setCredential({ type: 'imap', config: { email: 'imap@example.test' } })
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'imap' })
    mocks.db.getAccountHistory.mockReturnValue('existing-history')
    mocks.db.getSyncProgress.mockReturnValue([])
    mocks.db.getProviderState.mockImplementation((_id: string, fallback: any) => ({ ...fallback, folders: { INBOX: { uidValidity: 'same' } } }))
    mocks.imap.listFolders.mockResolvedValueOnce([{ path: 'INBOX', name: 'Inbox' }])
    mocks.imap.inventoryFolder.mockResolvedValueOnce({ refs: [], uidValidity: 'same' })
    mocks.db.pendingMessageIds.mockReturnValueOnce([
      { id: 'missing-folder', threadId: 't1', remoteFolderId: 'Gone', remoteUid: '1' },
      { id: 'bad-uid', threadId: 't2', remoteFolderId: 'INBOX', remoteUid: 'not-a-number' },
      { id: 'fallback-thread', threadId: 'original-thread', remoteFolderId: 'INBOX', remoteUid: '3' },
      { id: 'fetch-error', threadId: 'error-thread', remoteFolderId: 'INBOX', remoteUid: '4' }
    ]).mockReturnValue([])
    mocks.db.hasMessage.mockReturnValue(false)
    mocks.imap.fetchRaw
      .mockResolvedValueOnce({ raw: Buffer.from('fallback'), labels: [], internalDate: undefined, size: undefined })
      .mockRejectedValueOnce('fetch failed')
    mocks.postalParse
      .mockResolvedValueOnce({ inReplyTo: '<reply-root@example.test>', attachments: [] })
      .mockResolvedValueOnce({ inReplyTo: '<reply-root@example.test>', attachments: [] })
    mocks.notification.mockReturnValue({ accountId: 'account-1', title: 'IMAP mail', body: 'New' })
    await request({ type: 'sync:resume', payload: { accountId: 'account-1' } })
    await vi.waitFor(() => expect(mocks.db.setAccountHistory).toHaveBeenCalledWith('account-1', expect.stringMatching(/^imap:/), true))
    expect(mocks.db.markSyncItem).toHaveBeenCalledWith('account-1', 'missing-folder', 'failed', 'The IMAP message reference is invalid')
    expect(mocks.db.markSyncItem).toHaveBeenCalledWith('account-1', 'bad-uid', 'failed', 'The IMAP message reference is invalid')
    expect(mocks.db.markSyncItem).toHaveBeenCalledWith('account-1', 'fetch-error', 'failed', 'fetch failed')
    mocks.notification.mockReturnValue(undefined)
    mocks.setCredential({ type: 'oauth', accessToken: 'token' })
  })

  it('maps every Gmail label action and covers operation fallbacks and snooze failures', async () => {
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.releaseDueSnoozes.mockReturnValue([])
    mocks.db.applyLocalAction.mockImplementation(() => mocks.operation)
    const kinds = [
      ['archive', null], ['unarchive', null], ['unread', null], ['star', null], ['unstar', null],
      ['important', null], ['unimportant', null], ['label', 'Label'], ['label', null], ['unlabel', 'Label'],
      ['unlabel', null], ['move', 'INBOX'], ['move', 'TRASH'], ['unknown', null]
    ]
    mocks.db.dueOperations.mockReturnValueOnce(kinds.map(([kind, label], index) => ({
      id: `all-${index}`, account_id: 'account-1', kind, thread_ids_json: '["thread"]', label_id: label
    }))).mockReturnValue([])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.db.updateOperation).toHaveBeenCalledWith(`all-${kinds.length - 1}`, 'succeeded'))
    expect(mocks.gmail.trashThreads).toHaveBeenCalledWith(['thread'])
    expect(mocks.gmail.modifyThreads).toHaveBeenCalledWith(['thread'], [], [])

    mocks.gmail.modifyThreads.mockRejectedValueOnce('plain provider failure')
    mocks.db.operationAttempts.mockReturnValueOnce(0)
    mocks.db.dueOperations.mockReturnValueOnce([{ id: 'plain-op', account_id: 'account-1', kind: 'read', thread_ids_json: '["thread"]', label_id: null }]).mockReturnValue([])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.db.rescheduleOperation).toHaveBeenCalledWith('plain-op', 'plain provider failure', 2_000))
  })

  it('delivers queued VTODO calendar MIME through the normal provider draft queue', async () => {
    const id = 'task-calendar-fixture'
    mocks.db.taskDelegations.calendar.mockImplementation((draftId: string) => draftId === id ? { method: 'REQUEST', ics: 'BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nBEGIN:VTODO\r\nUID:fixture\r\nEND:VTODO\r\nEND:VCALENDAR\r\n' } : undefined)
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.getDraft.mockReturnValue(undefined)
    const row = { id, account_id: 'account-1', thread_id: null, in_reply_to: null, references_json: '[]', to_json: '["recipient@example.test"]', cc_json: '[]', bcc_json: '[]', subject: 'Task fixture', body_text: 'Task', body_html: null, attachment_paths_json: '[]', gmail_draft_id: null }
    const previous = mocks.gmail.sendMessage.mock.calls.length
    queueDeliveries([row])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.gmail.sendMessage.mock.calls.length).toBeGreaterThan(previous))
    const mime = Buffer.from(mocks.gmail.sendMessage.mock.calls.at(-1)![0], 'base64url').toString()
    expect(mime).toContain('Content-Type: text/calendar; charset=utf-8; method=REQUEST')
    expect(mime).toContain(Buffer.from('BEGIN:VCALENDAR').toString('base64').slice(0, 16))
    await expect(request({ type: 'drafts:send', payload: { id } })).resolves.toMatchObject({ error: { message: 'Use Tasks to update or cancel this task request.' } })
    mocks.db.taskDelegations.calendar.mockImplementation(() => undefined)
  })

  it('covers offline, remote-id, missing-account, staged-file, and provider draft branches', async () => {
    const input = { id: 'matrix', accountId: 'account-1', to: ['ada@example.test'], cc: [], bcc: [], subject: 'Matrix', text: 'Body', references: [], attachmentPaths: [] }
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.getDraft.mockReturnValue(undefined)
    await request({ type: 'network', payload: { online: false } })
    await expect(request({ type: 'drafts:save', payload: { ...input, id: 'offline-save' } })).resolves.toMatchObject({ result: { status: 'local' } })
    await request({ type: 'drafts:send', payload: { ...input, id: 'offline-send' } })
    const offlineRow = { id: 'offline-delivery', account_id: 'account-1', thread_id: null, in_reply_to: null, references_json: '[]', to_json: '["ada@example.test"]', cc_json: '[]', bcc_json: '[]', subject: 'Offline', body_text: 'Body', body_html: null, attachment_paths_json: '[]', gmail_draft_id: null }
    queueDeliveries([offlineRow])
    await request({ type: 'network', payload: { online: true } })

    mocks.db.getDraft.mockReturnValue({ gmail_draft_id: 'remote-gmail' })
    await request({ type: 'drafts:save', payload: { ...input, id: 'gmail-update' } })
    expect(mocks.gmail.updateDraft).toHaveBeenCalledWith('remote-gmail', expect.any(String), undefined)
    const deliveryRow = (id: string, remoteId: string | null) => ({
      id, account_id: 'account-1', thread_id: null, in_reply_to: null, references_json: '[]', to_json: '["ada@example.test"]',
      cc_json: '[]', bcc_json: '[]', subject: 'Delivery', body_text: 'Body', body_html: null, attachment_paths_json: '[]', gmail_draft_id: remoteId
    })
    queueDeliveries([deliveryRow('gmail-send-existing', 'remote-gmail')])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.gmail.sendDraft).toHaveBeenCalledWith('remote-gmail', expect.any(String)))

    mocks.db.getAccount.mockReturnValue(undefined)
    mocks.db.getDraft.mockReturnValue(undefined)
    await request({ type: 'drafts:save', payload: { ...input, id: 'default-provider' } })
    mocks.gmail.createDraft.mockRejectedValueOnce('plain draft failure')
    await expect(request({ type: 'drafts:save', payload: { ...input, id: 'plain-failed' } })).resolves.toMatchObject({ result: { status: 'failed', error: 'plain draft failure' } })

    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'microsoft' })
    mocks.db.getDraft.mockReturnValue({ gmail_draft_id: null })
    queueDeliveries([deliveryRow('microsoft-send', null)])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.microsoft.send).toHaveBeenCalledWith(expect.any(Buffer), undefined, undefined))
    mocks.db.getDraft.mockReturnValue({ id: 'discard-ms', account_id: 'account-1', gmail_draft_id: 'remote-ms' })
    await expect(request({ type: 'drafts:delete', payload: { id: 'discard-ms' } })).resolves.toMatchObject({ result: { status: 'discarded' } })
    expect(mocks.microsoft.deleteDraft).toHaveBeenCalledWith('remote-ms')

    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.getDraft.mockReturnValue({ id: 'discard-gmail', account_id: 'account-1', gmail_draft_id: 'remote-gmail' })
    await request({ type: 'drafts:delete', payload: { id: 'discard-gmail' } })
    expect(mocks.gmail.deleteDraft).toHaveBeenCalledWith('remote-gmail')

    const stagedPath = `C:\\content\\drafts\\staged-id\\already.txt`
    mocks.fs.existsSync.mockReturnValue(true)
    mocks.fs.readdirSync.mockReturnValue(['stale.txt'])
    mocks.db.getDraft.mockReturnValue(undefined)
    await request({ type: 'drafts:save', payload: { ...input, id: 'staged-id', attachmentPaths: [stagedPath] } })
    expect(mocks.fs.copyFileSync).not.toHaveBeenCalledWith(stagedPath, expect.any(String))
    expect(mocks.fs.rmSync).toHaveBeenCalledWith(expect.stringContaining('stale.txt'), { force: true })
    mocks.fs.existsSync.mockReturnValue(false)
    mocks.fs.readdirSync.mockReturnValue([])
  })

  it('checks credential-type failures and the remaining account-update and rebuild paths', async () => {
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'imap' })
    mocks.setCredential({ type: 'oauth', accessToken: 'token' })
    await expect(request({ type: 'accounts:verify', payload: { accountId: 'account-1' } })).resolves.toMatchObject({ error: { message: 'The IMAP account does not have server credentials' } })
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'microsoft' })
    mocks.setCredential({ type: 'imap', config: {} })
    await request({ type: 'accounts:verify', payload: { accountId: 'account-1' } })
    await expect(mocks.microsoft.getAccessToken?.()).rejects.toThrow('does not have OAuth credentials')

    mocks.setCredential({ type: 'oauth', accessToken: 'token' })
    mocks.db.updateAccountSettings.mockReturnValueOnce({ ...mocks.account, syncEnabled: true, status: 'paused' })
    mocks.db.getAccount.mockReturnValue(mocks.account)
    await request({ type: 'accounts:update', payload: { accountId: 'account-1', syncEnabled: true } })
    expect(mocks.db.setAccountStatus).toHaveBeenCalledWith('account-1', 'syncing')
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, syncEnabled: true })
    await request({ type: 'sync:rebuild', payload: { accountId: 'account-1' } })
    expect(mocks.db.resetForFullSync).toHaveBeenCalledWith('account-1')
  })

  it('applies paginated Gmail history additions, label changes, deletions, and expired checkpoints', async () => {
    const { GmailApiError } = await import('../providers/gmail-client')
    mocks.fs.statfsSync.mockReturnValue({ bavail: 2_000_000n, bsize: 4096n })
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.getAccountHistory.mockReturnValue('history-1')
    mocks.db.getSyncProgress.mockReturnValue([])
    mocks.db.hasMessage.mockReturnValue(false)
    mocks.postalParse.mockResolvedValue({ attachments: [], text: 'body', subject: 'History message' })
    mocks.gmail.listHistory.mockClear()
    mocks.gmail.listHistory
      .mockResolvedValueOnce({
        historyId: 'history-2', nextPageToken: 'next', history: [{
          id: 'history-2',
          messagesDeleted: [{ message: { id: 'deleted', threadId: 'deleted-thread' } }],
          messagesAdded: [{ message: { id: 'new', threadId: 'new-thread' } }],
          labelsAdded: [{ message: { id: 'labelled', threadId: 'label-thread' } }],
          labelsRemoved: [{ message: { id: 'missing', threadId: 'missing-thread' } }]
        }]
      })
      .mockResolvedValueOnce({ history: [{ id: '', labelsAdded: [] }] })
    mocks.gmail.getRawMessage.mockImplementation(async (id: string) => {
      if (id === 'missing') throw new GmailApiError('gone', 404)
      return { id, threadId: `${id}-thread`, historyId: 'history-2', raw: Buffer.from('raw').toString('base64url'), labelIds: ['INBOX'] }
    })
    mocks.notification.mockReturnValue({ accountId: 'account-1', title: 'New history mail', body: 'New' })
    mocks.db.setAccountHistory.mockClear()
    await request({ type: 'sync:resume', payload: { accountId: 'account-1' } })
    await vi.waitFor(() => expect(mocks.db.setAccountHistory).toHaveBeenCalledWith('account-1', 'history-2', true))
    expect(mocks.gmail.listHistory).toHaveBeenNthCalledWith(2, 'history-1', 'next')
    expect(mocks.db.deleteMessage).toHaveBeenCalledWith('account-1', 'missing')
    expect(mocks.posted).toContainEqual(expect.objectContaining({ kind: 'event', event: expect.objectContaining({ type: 'new-mail' }) }))

    mocks.gmail.listHistory.mockRejectedValueOnce(new GmailApiError('expired history', 404))
    mocks.db.getSyncCheckpoint.mockReturnValue({ total: 1, inventory_complete: 1, initial_history_id: 'fresh' })
    mocks.db.pendingMessageIds.mockReturnValue([])
    mocks.gmail.listHistory.mockResolvedValue({ history: [], historyId: 'fresh' })
    await request({ type: 'sync:resume', payload: { accountId: 'account-1' } })
    await vi.waitFor(() => expect(mocks.db.resetInventory).toHaveBeenCalled())
    mocks.notification.mockReturnValue(undefined)
  })

  it('reconciles removed Microsoft folders/messages and changed IMAP UID validity', async () => {
    mocks.setCredential({ type: 'oauth', accessToken: 'token' })
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'microsoft' })
    mocks.db.getAccountHistory.mockReturnValue(undefined)
    mocks.db.getSyncProgress.mockReturnValue([])
    mocks.db.getProviderState.mockImplementation((_id: string, fallback: any) => ({ ...fallback, deltaLinks: { removedFolder: 'old-delta' } }))
    mocks.microsoft.listFolders.mockResolvedValueOnce([{ id: 'inbox', displayName: 'Inbox', specialUse: 'inbox' }])
    mocks.microsoft.delta.mockResolvedValueOnce({ messages: [{ id: 'removed-message', '@removed': { reason: 'deleted' } }], deltaLink: undefined })
    mocks.db.reconcileInventory.mockClear()
    mocks.db.deleteMessage.mockClear()
    await request({ type: 'sync:resume', payload: { accountId: 'account-1' } })
    await vi.waitFor(() => expect(mocks.db.setAccountHistory).toHaveBeenCalledWith('account-1', expect.stringMatching(/^graph:/), true))
    expect(mocks.db.reconcileRemoteFolder).toHaveBeenCalledWith('account-1', 'removedFolder', expect.any(Set))
    expect(mocks.db.deleteMessage).toHaveBeenCalledWith('account-1', 'removed-message')
    expect(mocks.db.reconcileInventory).toHaveBeenCalledWith('account-1')

    mocks.setCredential({ type: 'imap', config: { email: 'imap@example.test' } })
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'imap' })
    mocks.db.getAccountHistory.mockReturnValue('imap-history')
    mocks.db.getProviderState.mockImplementation((_id: string, fallback: any) => ({ ...fallback, folders: { INBOX: { uidValidity: 'old' } } }))
    mocks.imap.listFolders.mockResolvedValueOnce([{ path: 'INBOX', name: 'Inbox' }])
    mocks.imap.inventoryFolder.mockResolvedValueOnce({ refs: [{ id: 'existing', threadId: 'thread', folder: 'INBOX', uid: 9, labels: ['INBOX'] }], uidValidity: 'new', uidNext: 10, highestModseq: '5' })
    mocks.db.hasMessage.mockReturnValue(true)
    mocks.db.pendingMessageIds.mockReturnValue([])
    await request({ type: 'sync:resume', payload: { accountId: 'account-1' } })
    await vi.waitFor(() => expect(mocks.db.updateMessageLabels).toHaveBeenCalledWith('account-1', 'existing', ['INBOX'], 'new:9'))
    expect(mocks.db.reconcileRemoteFolder).toHaveBeenCalledWith('account-1', 'INBOX', expect.any(Set))
    mocks.setCredential({ type: 'oauth', accessToken: 'token' })
  })

  it('covers final operation failures, provider destinations, IMAP drafts, and binary attachment staging', async () => {
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.operationAttempts.mockReturnValueOnce(5)
    mocks.gmail.modifyThreads.mockRejectedValueOnce('permanent failure')
    mocks.db.dueOperations.mockReturnValueOnce([{ id: 'final-failure', account_id: 'account-1', kind: 'read', thread_ids_json: '["thread"]', label_id: null }]).mockReturnValue([])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.db.restoreOperationSnapshot).toHaveBeenCalledWith('final-failure', 'failed', 'permanent failure'))
    mocks.gmail.modifyThreads.mockResolvedValue(undefined)

    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'microsoft' })
    mocks.db.getProviderState.mockImplementation((_id: string, fallback: any) => ({ ...fallback, specialFolders: { deleteditems: 'trash', archive: 'archive', inbox: 'inbox' } }))
    mocks.db.remoteMessagesForThreads.mockReturnValue([{ id: 'remote-message' }])
    mocks.db.dueOperations.mockReturnValueOnce([
      { id: 'ms-trash', account_id: 'account-1', kind: 'trash', thread_ids_json: '["thread"]', label_id: null },
      { id: 'ms-untrash', account_id: 'account-1', kind: 'untrash', thread_ids_json: '["thread"]', label_id: null },
      { id: 'ms-folder', account_id: 'account-1', kind: 'move', thread_ids_json: '["thread"]', label_id: 'folder:custom' }
    ]).mockReturnValue([])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.db.updateOperation).toHaveBeenCalledWith('ms-folder', 'succeeded'))
    expect(mocks.microsoft.applyAction).toHaveBeenCalledWith(['remote-message'], 'trash', 'trash')
    expect(mocks.microsoft.applyAction).toHaveBeenCalledWith(['remote-message'], 'untrash', 'inbox')
    expect(mocks.microsoft.applyAction).toHaveBeenCalledWith(['remote-message'], 'move', 'custom')

    const input = { id: 'imap-save', accountId: 'account-1', to: ['ada@example.test'], cc: [], bcc: [], subject: 'IMAP', text: 'Body', references: [], attachmentPaths: [] }
    mocks.setCredential({ type: 'imap', config: { email: 'imap@example.test' } })
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'imap' })
    mocks.db.getDraft.mockReturnValue({ gmail_draft_id: null })
    await expect(request({ type: 'drafts:save', payload: input })).resolves.toMatchObject({ result: { status: 'synced', remoteDraftId: 'remote-draft' } })
    expect(mocks.imap.saveDraft).toHaveBeenCalledWith(expect.any(Buffer), undefined)

    mocks.db.getMessageRaw.mockReturnValueOnce('raw.eml')
    mocks.postalParse.mockResolvedValueOnce({ attachments: [
      { filename: '', content: new Uint8Array([1, 2]).buffer },
      { filename: 'typed.bin', content: new Uint8Array([3, 4]) }
    ] })
    const staged = await request({ type: 'drafts:stage-message-attachments', payload: { draftId: 'binary', accountId: 'account-1', messageId: 'message' } })
    expect(staged.result.map((item: any) => item.name)).toEqual(['attachment-1', 'typed.bin'])
    mocks.setCredential({ type: 'oauth', accessToken: 'token' })
  })

  it('handles empty and stale rules plus local, invalid, and failed queued drafts', async () => {
    const emptyRule = { id: 'empty-rule', accountId: 'account-1', actions: [{ action: 'archive' }] }
    mocks.db.getRule.mockReturnValueOnce(emptyRule)
    mocks.db.matchingThreadIdsForRule.mockReturnValueOnce([])
    await expect(request({ type: 'rules:run', payload: { id: 'empty-rule' } })).resolves.toMatchObject({ result: { matched: 0, operations: 0 } })

    const staleRule = { id: 'stale-rule', accountId: 'account-1', actions: [{ action: 'archive' }] }
    mocks.db.getRule.mockReturnValueOnce(staleRule)
    mocks.db.matchingThreadIdsForRule.mockReturnValueOnce(['gone-thread'])
    mocks.db.applyLocalAction.mockImplementationOnce(() => { throw new Error('stale thread') })
    await expect(request({ type: 'rules:run', payload: { id: 'stale-rule' } })).resolves.toMatchObject({ result: { matched: 1, operations: 0 } })

    const row = (id: string, to = '["ada@example.test"]') => ({
      id, account_id: 'account-1', thread_id: null, in_reply_to: null, references_json: '[]', to_json: to,
      cc_json: '[]', bcc_json: '[]', subject: id, body_text: 'Body', body_html: null, attachment_paths_json: '[]', gmail_draft_id: null
    })
    const discard = row('discard-local')
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.getDraft.mockImplementation((id: string) => id === 'discard-local' ? discard : undefined)
    mocks.db.draftsToDiscard.mockReturnValueOnce([discard]).mockReturnValue([])
    mocks.db.draftsToSync.mockReturnValueOnce([row('invalid-recipient', '["unfinished"]')]).mockReturnValue([])
    queueDeliveries([row('failed-delivery')])
    mocks.gmail.sendMessage.mockRejectedValueOnce('plain send failure')
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.db.updateDraftResult).toHaveBeenCalledWith('failed-delivery', expect.objectContaining({ status: 'failed', error: 'plain send failure' })))
    expect(mocks.db.deleteDraftRecord).toHaveBeenCalledWith('discard-local')
    expect(mocks.db.updateDraftResult).not.toHaveBeenCalledWith('invalid-recipient', expect.anything())
  })

  it('resumes a paginated Gmail inventory with notifications disabled', async () => {
    mocks.fs.statfsSync.mockReturnValue({ bavail: 2_000_000n, bsize: 4096n })
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, notifications: false })
    mocks.db.getAccountHistory.mockReturnValue(undefined)
    mocks.db.getSyncCheckpoint.mockReturnValue({ total: 3, inventory_complete: 0, page_token: 'resume-page', initial_history_id: '42' })
    mocks.db.getSyncProgress.mockReturnValue([{ accountId: 'account-1', phase: 'inventory', completed: 1, total: 3, transferredBytes: 0, updatedAt: new Date().toISOString() }])
    mocks.db.pendingMessageIds.mockReturnValue([])
    mocks.gmail.listMessages
      .mockResolvedValueOnce({ messages: undefined, nextPageToken: 'last-page' })
      .mockResolvedValueOnce({ messages: [], nextPageToken: undefined })
    mocks.gmail.listHistory.mockResolvedValue({ history: [], historyId: '42' })
    mocks.db.setAccountHistory.mockClear()

    await request({ type: 'sync:resume', payload: { accountId: 'account-1' } })
    await vi.waitFor(() => expect(mocks.db.setAccountHistory).toHaveBeenCalledWith('account-1', '42', true))
    expect(mocks.gmail.listMessages).toHaveBeenCalledWith('resume-page')
    expect(mocks.gmail.listMessages).toHaveBeenCalledWith('last-page')
  })

  it('maps Gmail status errors, explicit credential failures, and non-immediate polling', async () => {
    const { GmailApiError } = await import('../providers/gmail-client')
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.gmail.getProfile.mockRejectedValueOnce(new GmailApiError('rate limited', 429))
    await expect(request({ type: 'accounts:verify', payload: { accountId: 'account-1' } })).resolves.toMatchObject({ error: { code: 'gmail-429', message: 'rate limited' } })

    mocks.setCredentialError('Credential vault unavailable')
    await expect(mocks.microsoft.getAccessToken?.()).rejects.toThrow('Credential vault unavailable')
    mocks.setCredential({ type: 'oauth', accessToken: 'token' })
    await expect(request({ type: 'polling', payload: { intervalMs: 60_000, immediate: false } })).resolves.toMatchObject({ result: undefined })
  })

  it('covers sparse provider operations, draft destinations, staging, and binary extraction', async () => {
    mocks.db.getAccount.mockReturnValue(undefined)
    mocks.db.dueOperations.mockReturnValueOnce([{ id: 'default-gmail', account_id: 'missing', kind: 'read', thread_ids_json: '["thread"]', label_id: null }]).mockReturnValue([])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.db.updateOperation).toHaveBeenCalledWith('default-gmail', 'succeeded'))

    mocks.setCredential({ type: 'imap', config: { email: 'imap@example.test' } })
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'imap' })
    mocks.db.remoteMessagesForThreads.mockReturnValue([{ id: 'missing-ref' }, { id: 'valid-ref', remoteFolderId: 'INBOX', remoteUid: '9' }])
    mocks.db.dueOperations.mockReturnValueOnce([{ id: 'imap-sparse', account_id: 'account-1', kind: 'read', thread_ids_json: '["thread"]', label_id: null }]).mockReturnValue([])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.imap.applyAction).toHaveBeenCalledWith([{ folder: 'INBOX', uid: 9 }], 'read', undefined))

    const invalidDraft = { accountId: 'account-1', to: ['unfinished'], cc: [], bcc: [], subject: 'Local only', text: '', references: [], attachmentPaths: [] }
    await expect(request({ type: 'drafts:save', payload: invalidDraft })).resolves.toMatchObject({ result: { status: 'local' } })
    await expect(request({ type: 'drafts:save', payload: { ...invalidDraft, id: '' } })).resolves.toMatchObject({ result: { status: 'local' } })

    const providerInput = { id: 'provider-matrix', accountId: 'account-1', to: ['ada@example.test'], cc: [], bcc: [], subject: 'Provider matrix', text: 'Body', references: [], attachmentPaths: [] }
    mocks.setCredential({ type: 'oauth', accessToken: 'token' })
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'microsoft' })
    mocks.db.getDraft.mockReturnValue({ gmail_draft_id: null })
    await request({ type: 'drafts:save', payload: providerInput })
    expect(mocks.microsoft.saveDraft).toHaveBeenCalledWith(expect.any(Buffer), undefined, undefined)

    const row = (id: string, remoteId: string | null) => ({
      id, account_id: 'account-1', thread_id: 'thread-id', in_reply_to: '<reply@example.test>', references_json: '[]', to_json: '["ada@example.test"]',
      cc_json: '[]', bcc_json: '[]', subject: id, body_text: 'Body', body_html: null, attachment_paths_json: '[]', gmail_draft_id: remoteId
    })
    mocks.db.getDraft.mockReturnValue(row('microsoft-remote-send', 'remote-ms'))
    queueDeliveries([row('microsoft-remote-send', 'remote-ms')])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.microsoft.send).toHaveBeenCalledWith(expect.any(Buffer), 'remote-ms', undefined))

    mocks.setCredential({ type: 'imap', config: { email: 'imap@example.test' } })
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'imap' })
    mocks.db.getDraft.mockReturnValue({ gmail_draft_id: 'remote-imap' })
    await request({ type: 'drafts:save', payload: { ...providerInput, id: 'imap-remote-save' } })
    expect(mocks.imap.saveDraft).toHaveBeenCalledWith(expect.any(Buffer), 'remote-imap')

    mocks.db.getDraft.mockReturnValue(row('imap-no-remote-send', null))
    queueDeliveries([row('imap-no-remote-send', null)])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.imap.send).toHaveBeenCalledWith(expect.any(Buffer), ['ada@example.test'], undefined))

    mocks.setCredential({ type: 'oauth', accessToken: 'token' })
    mocks.db.getAccount.mockReturnValue(undefined)
    mocks.db.getDraft.mockReturnValue({ ...row('discard-plain-failure', 'remote-gmail'), account_id: 'missing' })
    mocks.gmail.deleteDraft.mockRejectedValueOnce('plain discard failure')
    await expect(request({ type: 'drafts:delete', payload: { id: 'discard-plain-failure' } })).resolves.toMatchObject({ result: { status: 'failed', error: 'plain discard failure' } })

    const filename = 'typed.bin', mimeType = 'application/octet-stream'
    const attachmentId = `part-0-${Buffer.from(`${filename}::${mimeType}`).toString('base64url').slice(0, 16)}`
    mocks.db.getMessageRaw.mockReturnValue('raw.eml')
    mocks.postalParse.mockResolvedValueOnce({ attachments: [{ filename, mimeType, content: new Uint8Array([5, 6]) }] })
    await expect(request({ type: 'attachment:extract', payload: { accountId: 'account-1', messageId: 'binary', attachmentId, targetPath: 'typed.bin' } })).resolves.toMatchObject({ result: undefined })
    expect(mocks.fs.writeFileSync).toHaveBeenCalledWith('typed.bin', Buffer.from([5, 6]))

    mocks.postalParse.mockResolvedValueOnce({ attachments: [{ filename: 'base64.txt', mimeType: 'text/plain', content: 'aGVsbG8=', encoding: 'base64' }] })
    const staged = await request({ type: 'drafts:stage-message-attachments', payload: { draftId: 'base64-stage', accountId: 'account-1', messageId: 'message' } })
    expect(staged.result[0]).toMatchObject({ name: 'base64.txt', size: 5 })
    mocks.setCredential({ type: 'oauth', accessToken: 'token' })
  })

  it('routes sender identities and signatures, discovering provider aliases once', async () => {
    const identities = mocks.db.identities
    mocks.db.listAccounts.mockReturnValue([mocks.account, { ...mocks.account, id: 'microsoft-1', provider: 'microsoft', email: 'person@example.test' }, { ...mocks.account, id: 'imap-1', provider: 'imap' }])
    mocks.db.getAccount.mockImplementation((id: string) => id === 'microsoft-1'
      ? { ...mocks.account, id, provider: 'microsoft' }
      : id === 'imap-1' ? { ...mocks.account, id, provider: 'imap' } : id === 'account-1' ? mocks.account : undefined)
    await request({ type: 'network', payload: { online: true } })
    mocks.microsoft.senderAddresses.mockRejectedValueOnce(new Error('Graph offline'))
    await expect(request({ type: 'identities:list', payload: {} })).resolves.toMatchObject({ result: [{ id: 'account-1:primary' }] })
    expect(identities.replaceProviderIdentities).toHaveBeenCalledWith(mocks.account, 'gmail', [
      expect.objectContaining({ email: 'person@example.test', status: 'verified' }), expect.objectContaining({ email: 'alias@example.test', status: 'verified' })
    ])
    expect(mocks.microsoft.senderAddresses).toHaveBeenCalledTimes(1)
    identities.refreshedAt.mockReturnValue('2026-10-01T00:00:00Z')
    mocks.gmail.listSendAs.mockClear()
    await request({ type: 'identities:list', payload: { accountIds: ['account-1'] } })
    expect(mocks.gmail.listSendAs).not.toHaveBeenCalled()
    expect(identities.list).toHaveBeenLastCalledWith(expect.any(Array), ['account-1'])

    await expect(request({ type: 'identities:refresh', payload: { accountId: 'microsoft-1' } })).resolves.toMatchObject({ result: [{ email: 'alias@example.test', source: 'microsoft' }] })
    await request({ type: 'identities:refresh', payload: { accountId: 'imap-1' } })
    expect(identities.markRefreshed).toHaveBeenCalledWith('imap-1')
    await expect(request({ type: 'identities:refresh', payload: { accountId: 'missing' } })).resolves.toMatchObject({ error: { message: 'Account not found' } })
    await expect(request({ type: 'identities:save', payload: { accountId: 'account-1', email: 'x@example.test', name: 'X' } })).resolves.toMatchObject({ result: { id: 'alias' } })
    await expect(request({ type: 'identities:save', payload: { accountId: 'missing', email: 'x@example.test', name: 'X' } })).resolves.toMatchObject({ error: { message: 'Account not found' } })
    await request({ type: 'identities:delete', payload: { id: 'alias' } })
    expect(identities.delete).toHaveBeenCalledWith('alias')
    await expect(request({ type: 'signatures:list' })).resolves.toMatchObject({ result: [] })
    await expect(request({ type: 'signatures:save', payload: { name: 'Work', html: '<b>x</b>' } })).resolves.toMatchObject({ result: { id: 'signature' } })
    await request({ type: 'signatures:delete', payload: { id: 'signature' } })
    expect(identities.deleteSignature).toHaveBeenCalledWith('signature')
    mocks.db.listAccounts.mockReturnValue([mocks.account])
    identities.refreshedAt.mockReturnValue(undefined)
  })

  it('sends from an alias, keeps the draft on send-as rejection, and refuses unauthorized Gmail aliases', async () => {
    const identities = mocks.db.identities
    const alias = { id: 'alias', accountId: 'account-1', email: 'alias@example.test', name: 'Alias', replyTo: [], source: 'manual', status: 'unverified', isDefault: false }
    identities.get.mockImplementation((id: string) => id === 'alias' ? alias : undefined)
    identities.draftSender.mockReturnValue({ fromIdentityId: 'alias' })
    const row = (id: string) => ({ id, account_id: 'account-1', thread_id: null, in_reply_to: null, references_json: '[]', to_json: '["ada@example.test"]', cc_json: '[]', bcc_json: '[]', subject: id, body_text: 'Body', body_html: null, attachment_paths_json: '[]', gmail_draft_id: null })
    const { createMimeBuffer, createMime } = await import('../compose/mime-builder')

    mocks.setCredential({ type: 'imap', config: { email: 'imap@example.test' } })
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'imap' })
    mocks.db.getDraft.mockReturnValue(undefined)
    mocks.imap.send.mockClear()
    queueDeliveries([row('alias-imap')])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.imap.send).toHaveBeenCalledWith(expect.any(Buffer), ['ada@example.test'], undefined, 'alias@example.test'))
    expect(createMimeBuffer).toHaveBeenCalledWith(expect.objectContaining({ id: 'alias-imap', fromIdentityId: 'alias' }), 'Alias <alias@example.test>', true)

    mocks.imap.send.mockRejectedValueOnce(Object.assign(new Error('553 5.7.1 Sender address rejected: not owned by user'), { responseCode: 553 }))
    queueDeliveries([row('alias-rejected')])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.db.updateDraftResult).toHaveBeenCalledWith('alias-rejected', expect.objectContaining({ status: 'failed', error: expect.stringMatching(/refused to send as alias@example.test.*kept as a draft/) })))
    expect(mocks.db.deleteDraftRecord).not.toHaveBeenCalledWith('alias-rejected')

    mocks.setCredential({ type: 'oauth', accessToken: 'token' })
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.gmail.sendMessage.mockClear()
    queueDeliveries([row('gmail-unauthorized')])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.db.updateDraftResult).toHaveBeenCalledWith('gmail-unauthorized', expect.objectContaining({ status: 'failed', error: expect.stringMatching(/Gmail has not authorized alias@example.test/) })))
    expect(mocks.gmail.sendMessage).not.toHaveBeenCalled()

    // Draft saves still sync with the alias as From even before Gmail authorizes it.
    await request({ type: 'drafts:save', payload: { id: 'alias-save', accountId: 'account-1', to: ['ada@example.test'], cc: [], bcc: [], subject: 'S', text: 'B', attachmentPaths: [], fromIdentityId: 'alias' } })
    expect(createMime).toHaveBeenLastCalledWith(expect.objectContaining({ fromIdentityId: 'alias' }), 'Alias <alias@example.test>')
    identities.get.mockImplementation(() => undefined)
    identities.draftSender.mockReturnValue({})
  })

  it('delivers stored importance and receipt choices only where the provider supports them', async () => {
    const row = (id: string) => ({
      id, account_id: 'account-1', thread_id: null, in_reply_to: null, references_json: '[]', to_json: '["ada@example.test"]', cc_json: '[]', bcc_json: '[]',
      subject: id, body_text: 'Body', body_html: null, attachment_paths_json: '[]', gmail_draft_id: null,
      send_options_json: '{"importance":"high","requestReadReceipt":true,"requestDeliveryReceipt":true}'
    })
    mocks.setCredential({ type: 'imap', config: { email: 'imap@example.test' } })
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'imap' })
    mocks.db.getDraft.mockReturnValue(row('imap-options'))
    queueDeliveries([row('imap-options')])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.imap.send).toHaveBeenCalledWith(expect.any(Buffer), ['ada@example.test'], { importance: 'high', requestReadReceipt: true, requestDeliveryReceipt: true }))

    mocks.setCredential({ type: 'oauth', accessToken: 'token' })
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'gmail' })
    mocks.db.getDraft.mockReturnValue(row('gmail-options'))
    mocks.gmail.sendMessage.mockClear()
    queueDeliveries([row('gmail-options')])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.gmail.sendMessage).toHaveBeenCalled())
    const { createMime } = await import('../compose/mime-builder')
    // Gmail cannot request delivery receipts, so that choice is not sent.
    expect(vi.mocked(createMime).mock.calls.at(-1)?.[0].sendOptions).toEqual({ importance: 'high', requestReadReceipt: true })
  })

  it('routes reply watches and activates them with the delivered Message-ID and Gmail thread', async () => {
    const watches = mocks.db.replyWatches
    const event = { watch: { ...watches.watch, status: 'replied' }, reason: 'replied' }
    watches.process.mockReturnValueOnce([event])
    await expect(request({ type: 'reply-watches:list', payload: { accountIds: ['account-1'] } })).resolves.toMatchObject({ result: [watches.watch] })
    await request({ type: 'reply-watches:create', payload: { accountId: 'account-1', draftId: 'draft-w', deadlineAt: '2026-09-01T00:00:00.000Z' } })
    expect(watches.createForDraft).toHaveBeenCalledWith('account-1', 'draft-w', '2026-09-01T00:00:00.000Z')
    // Creating a watch runs an immediate pass so existing replies notify without waiting for the timer.
    expect(mocks.posted).toContainEqual({ kind: 'event', event: { type: 'reply-watch', payload: event } })
    await request({ type: 'reply-watches:create', payload: { accountId: 'account-1', messageId: 'sent-1' } })
    expect(watches.createForMessage).toHaveBeenCalledWith('account-1', 'sent-1', undefined)
    await expect(request({ type: 'reply-watches:cancel', payload: { id: 'watch-1' } })).resolves.toMatchObject({ result: true })
    await request({ type: 'drafts:cancel-send', payload: { id: 'draft-w' } })
    expect(watches.cancelForDraft).toHaveBeenCalledWith('draft-w')

    const row = { id: 'watched-delivery', account_id: 'account-1', thread_id: null, in_reply_to: null, references_json: '[]', to_json: '["ada@example.test"]', cc_json: '[]', bcc_json: '[]', subject: 'Proposal', body_text: 'Body', body_html: null, attachment_paths_json: '[]', gmail_draft_id: null }
    const mime = await import('../compose/mime-builder')
    vi.mocked(mime.createMime).mockReturnValueOnce(Buffer.from('Message-ID: <sent-id@aerio.local>\r\nSubject: Proposal\r\n\r\nBody').toString('base64url'))
    mocks.gmail.sendMessage.mockResolvedValueOnce({ id: 'gmail-sent', threadId: 'gmail-thread' })
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.getDraft.mockReturnValue(undefined)
    queueDeliveries([row])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(watches.activateForDraft).toHaveBeenCalledWith('watched-delivery', expect.objectContaining({ messageIdHeader: '<sent-id@aerio.local>', threadId: 'gmail-thread' })))
  })

  it('protects OpenPGP deliveries in the main process and never falls back to plaintext', async () => {
    const row = (id: string, remote: string | null = null) => ({ id, account_id: 'account-1', thread_id: null, in_reply_to: null, references_json: '[]', to_json: '["ada@example.test"]', cc_json: '[]', bcc_json: '["hidden@example.test"]', subject: 'Secret', body_text: 'Body', body_html: null, attachment_paths_json: '[]', gmail_draft_id: remote })
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.getDraft.mockReturnValue(undefined)
    mocks.db.openPgp.get.mockImplementation((id: string) => id.startsWith('pgp') ? { openPgp: { sign: true, encrypt: true } } : {})
    try {
      mocks.gmail.sendMessage.mockClear()
      queueDeliveries([row('pgp-ok')])
      await request({ type: 'network', payload: { online: true } })
      await vi.waitFor(() => expect(mocks.gmail.sendMessage).toHaveBeenCalledWith(Buffer.from('PROTECTED').toString('base64url'), undefined))
      expect(mocks.posted.find((message) => message.kind === 'openpgp-request')).toMatchObject({ message: 'mime', recipients: ['ada@example.test', 'hidden@example.test'], options: { sign: true, encrypt: true }, from: expect.stringContaining('person@example.test') })

      mocks.setOpenPgpReply(() => ({ error: 'No OpenPGP public key for: ada@example.test. The message was not sent; your draft is kept.' }))
      mocks.gmail.sendMessage.mockClear()
      queueDeliveries([row('pgp-missing-key')])
      await request({ type: 'network', payload: { online: true } })
      await vi.waitFor(() => expect(mocks.db.updateDraftResult).toHaveBeenCalledWith('pgp-missing-key', expect.objectContaining({ status: 'failed', error: expect.stringMatching(/No OpenPGP public key.*draft is kept/) })))
      expect(mocks.gmail.sendMessage).not.toHaveBeenCalled()
      expect(mocks.posted).toContainEqual({ kind: 'event', event: { type: 'draft-delivery', payload: expect.objectContaining({ id: 'pgp-missing-key', status: 'failed' }) } })

      // Microsoft never sends the stored provider draft, which holds plaintext.
      mocks.setOpenPgpReply(() => ({ message: 'PROTECTED' }))
      mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'microsoft' })
      mocks.db.getDraft.mockReturnValue({ gmail_draft_id: 'remote-plain' })
      mocks.microsoft.send.mockClear()
      queueDeliveries([row('pgp-ms', 'remote-plain')])
      await request({ type: 'network', payload: { online: true } })
      await vi.waitFor(() => expect(mocks.microsoft.send).toHaveBeenCalledWith(Buffer.from('PROTECTED'), undefined, undefined))
      await vi.waitFor(() => expect(mocks.microsoft.deleteDraft).toHaveBeenCalledWith('remote-plain'))

      // Encrypted drafts are never uploaded to the provider.
      mocks.db.getAccount.mockReturnValue(mocks.account)
      mocks.db.getDraft.mockReturnValue(undefined)
      mocks.gmail.createDraft.mockClear()
      await expect(request({ type: 'drafts:save', payload: { id: 'pgp-draft', accountId: 'account-1', to: ['ada@example.test'], cc: [], bcc: [], subject: 'S', text: 'B', references: [], attachmentPaths: [], openPgp: { encrypt: true } } })).resolves.toMatchObject({ result: { status: 'local' } })
      expect(mocks.gmail.createDraft).not.toHaveBeenCalled()
    } finally {
      mocks.setOpenPgpReply(() => ({ message: 'PROTECTED' }))
      mocks.db.openPgp.get.mockImplementation(() => ({}))
      mocks.db.getAccount.mockReturnValue(mocks.account)
    }
  })

  it('hands S/MIME deliveries to the main process and keeps encrypted S/MIME drafts local', async () => {
    const row = (id: string) => ({ id, account_id: 'account-1', thread_id: null, in_reply_to: null, references_json: '[]', to_json: '["ada@example.test"]', cc_json: '[]', bcc_json: '[]', subject: 'Secret', body_text: 'Body', body_html: null, attachment_paths_json: '[]', gmail_draft_id: null })
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.getDraft.mockReturnValue(undefined)
    mocks.db.smime.get.mockImplementation((id: string) => id.startsWith('smime') ? { smime: { sign: true, encrypt: true } } : {})
    try {
      mocks.gmail.sendMessage.mockClear()
      queueDeliveries([row('smime-ok')])
      await request({ type: 'network', payload: { online: true } })
      await vi.waitFor(() => expect(mocks.gmail.sendMessage).toHaveBeenCalledWith(Buffer.from('PROTECTED').toString('base64url'), undefined))
      expect([...mocks.posted].reverse().find((message) => message.kind === 'openpgp-request')).toMatchObject({ options: {}, smime: { sign: true, encrypt: true }, recipients: ['ada@example.test'] })

      mocks.setOpenPgpReply(() => ({ error: 'No S/MIME certificate for: ada@example.test. The message was not sent; your draft is kept.' }))
      mocks.gmail.sendMessage.mockClear()
      queueDeliveries([row('smime-missing')])
      await request({ type: 'network', payload: { online: true } })
      await vi.waitFor(() => expect(mocks.db.updateDraftResult).toHaveBeenCalledWith('smime-missing', expect.objectContaining({ status: 'failed', error: expect.stringMatching(/No S\/MIME certificate.*draft is kept/) })))
      expect(mocks.gmail.sendMessage).not.toHaveBeenCalled()

      mocks.gmail.createDraft.mockClear()
      await expect(request({ type: 'drafts:save', payload: { id: 'smime-draft', accountId: 'account-1', to: ['ada@example.test'], cc: [], bcc: [], subject: 'S', text: 'B', references: [], attachmentPaths: [], smime: { encrypt: true } } })).resolves.toMatchObject({ result: { status: 'local' } })
      expect(mocks.gmail.createDraft).not.toHaveBeenCalled()
    } finally {
      mocks.setOpenPgpReply(() => ({ message: 'PROTECTED' }))
      mocks.db.smime.get.mockImplementation(() => ({}))
      mocks.db.getAccount.mockReturnValue(mocks.account)
    }
  })

  it('routes Local Folders and import commands without any provider calls', async () => {
    const local = { ...mocks.account, id: 'local-folders', provider: 'local', email: 'Local Folders', syncEnabled: false }
    let exists = false
    mocks.db.localMail = {
      account: vi.fn(() => exists ? local : undefined),
      ensureAccount: vi.fn(() => { exists = true; return local }),
      completeDueOperations: vi.fn(() => [{ id: 'local-op', accountId: 'local-folders', kind: 'read' }]),
      nextQueuedJob: vi.fn(() => undefined)
    }
    mocks.posted.length = 0
    await expect(request({ type: 'local:ensure' })).resolves.toMatchObject({ result: local })
    expect(mocks.posted.some((message) => message.event?.type === 'accounts-changed')).toBe(true)

    await expect(request({ type: 'import:start', payload: { paths: ['a.mbox'], duplicates: 'review', mboxVariant: 'mboxrd' } })).resolves.toMatchObject({ result: localMocks.job })
    expect(localMocks.service.start).toHaveBeenCalledWith({ paths: ['a.mbox'], duplicates: 'review', mboxVariant: 'mboxrd' })
    for (const type of ['import:pause', 'import:resume', 'import:cancel', 'import:dismiss'] as const) await request({ type, payload: { id: 'job-1' } })
    expect(localMocks.service.pause).toHaveBeenCalledWith('job-1')
    expect(localMocks.service.dismiss).toHaveBeenCalledWith('job-1')
    await expect(request({ type: 'import:list' })).resolves.toMatchObject({ result: [localMocks.job] })
    await request({ type: 'import:items', payload: { jobId: 'job-1' } })
    await request({ type: 'import:resolve', payload: { jobId: 'job-1', keys: ['0:0'], decision: 'import' } })
    expect(localMocks.service.resolve).toHaveBeenCalledWith('job-1', ['0:0'], 'import')

    // The worker wires imports to its normal store path, progress events and disk checks.
    const deps = localMocks.deps.at(-1)
    deps.emit(localMocks.job)
    expect(mocks.posted).toContainEqual({ kind: 'event', event: { type: 'import-progress', payload: localMocks.job } })
    expect(deps.freeBytes()).toBeGreaterThan(0)
    deps.changed('local-folders', true)
    expect(mocks.posted).toContainEqual({ kind: 'event', event: { type: 'mail-changed', payload: { accountId: 'local-folders' } } })

    const trashOperation = { id: 'trash-op', accountId: 'account-1', kind: 'trash', status: 'queued' }
    localMocks.transfer.mockResolvedValueOnce({ copied: 1, skipped: 0, missing: 0, trashOperation })
    await expect(request({ type: 'local:transfer', payload: { sourceAccountId: 'account-1', threadIds: ['thread-1'], destinationLabelId: 'folder:local-1', mode: 'move' } })).resolves.toMatchObject({ result: { copied: 1 } })
    expect(mocks.posted).toContainEqual({ kind: 'event', event: { type: 'operation', payload: trashOperation } })

    mocks.db.getAccount.mockReturnValue(local)
    mocks.gmail.getProfile.mockClear()
    await expect(request({ type: 'accounts:verify', payload: { accountId: 'local-folders' } })).resolves.toMatchObject({ result: undefined })
    expect(mocks.gmail.getProfile).not.toHaveBeenCalled()
    await expect(request({ type: 'sync:rebuild', payload: { accountId: 'local-folders' } })).resolves.toMatchObject({ error: { message: expect.stringMatching(/nothing to download/) } })
    await expect(request({ type: 'receipts:inspect', payload: { accountId: 'local-folders', messageId: 'm', policy: 'always' } })).resolves.toMatchObject({ result: {} })
    await expect(request({ type: 'receipts:respond', payload: { accountId: 'local-folders', messageId: 'm', decision: 'send', policy: 'ask' } })).resolves.toMatchObject({ error: { message: expect.stringMatching(/do not send read receipts/) } })
    await request({ type: 'mail:copy', payload: { accountId: 'local-folders', threadId: 't', messageId: 'm', destination: 'folder:local-2' } })
    expect(localMocks.transfer).toHaveBeenLastCalledWith(expect.anything(), { sourceAccountId: 'local-folders', threadIds: ['t'], messageIds: ['m'], destinationLabelId: 'folder:local-2', mode: 'copy' })
    mocks.db.setAccountStatus.mockClear()
    await request({ type: 'sync:start', payload: { accountId: 'local-folders' } })
    expect(mocks.db.setAccountStatus).not.toHaveBeenCalled()

    // Queued Local Folders changes complete without a provider request.
    mocks.db.dueOperations.mockReturnValueOnce([{ id: 'late-local', account_id: 'local-folders', kind: 'star', thread_ids_json: '["t"]', label_id: null }]).mockReturnValue([])
    mocks.db.updateOperation.mockClear()
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.db.updateOperation).toHaveBeenCalledWith('late-local', 'succeeded'))
    expect(mocks.posted).toContainEqual({ kind: 'event', event: { type: 'operation', payload: { id: 'local-op', accountId: 'local-folders', kind: 'read', status: 'succeeded' } } })
    mocks.db.getAccount.mockReturnValue(mocks.account)
  })

  it('runs attachment-content indexing in an isolated extractor worker', async () => {
    // Without the built extractor entry (as under Vitest), indexing stays off.
    expect(mocks.indexer.options).toBeUndefined()
    mocks.fs.existsSync.mockImplementation((path: any) => String(path).endsWith('attachment-extract-worker.js'))
    mocks.db.attachmentText = { kind: 'store' }
    await request({ type: 'initialize', payload: { databasePath: 'mail.db', contentPath: 'C:\\content' } })
    expect(String(mocks.extractor.options.workerPath)).toMatch(/attachment-extract-worker\.js$/)
    expect(mocks.indexer.options.store).toBe(mocks.db.attachmentText)
    expect(mocks.indexer.schedule).toHaveBeenCalled()

    await mocks.indexer.options.extract({ filename: 'a.txt', mimeType: 'text/plain', content: Buffer.from('a') }, AbortSignal.timeout(1_000))
    expect(mocks.extractor.extract).toHaveBeenCalledWith(expect.objectContaining({ filename: 'a.txt' }), expect.any(AbortSignal))
    mocks.db.getMessageRaw.mockReturnValueOnce(undefined)
    await expect(mocks.indexer.options.readAttachments('account-1', 'gone')).resolves.toBeUndefined()
    mocks.db.getMessageRaw.mockReturnValueOnce('C:\\content\\raw.eml')
    mocks.fs.existsSync.mockReturnValueOnce(true)
    mocks.postalParse.mockResolvedValueOnce({ attachments: [
      { filename: 'a.txt', mimeType: 'text/plain', content: 'aGVsbG8=', encoding: 'base64' },
      { filename: 'b.bin', mimeType: 'application/octet-stream', content: new Uint8Array([1, 2]).buffer }
    ] })
    const contents: Map<string, Buffer> = await mocks.indexer.options.readAttachments('account-1', 'message-1')
    expect([...contents.values()].map((value) => value.toString('hex'))).toEqual([Buffer.from('hello').toString('hex'), '0102'])
    expect([...contents.keys()][0]).toMatch(/^part-0-/)

    await request({ type: 'accounts:upsert', payload: mocks.account })
    expect(mocks.indexer.resumeAccount).toHaveBeenCalledWith('account-1')
    await request({ type: 'accounts:disconnect', payload: { accountId: 'account-1', mode: 'archive' } })
    expect(mocks.indexer.cancelAccount).not.toHaveBeenCalled()
    await request({ type: 'accounts:disconnect', payload: { accountId: 'account-1', mode: 'delete' } })
    expect(mocks.indexer.cancelAccount).toHaveBeenCalledWith('account-1')
    expect(mocks.indexer.cancelAccount.mock.invocationCallOrder[0]).toBeLessThan(mocks.db.disconnectAccount.mock.invocationCallOrder.at(-1)!)
    mocks.fs.existsSync.mockReset()
    mocks.fs.existsSync.mockReturnValue(false)
  })

  it('runs a mail merge as single-recipient Gmail sends, recovering in-flight rows on initialize', async () => {
    const mergeAttachment = join('C:\\content', 'drafts', 'd', '0-0123456789-report.pdf')
    const { DatabaseSync } = await import('node:sqlite')
    const { MailMergeStore } = await import('../compose/mail-merge-store')
    const sqlite = new DatabaseSync(':memory:')
    sqlite.exec(`PRAGMA foreign_keys=ON; CREATE TABLE gmail_accounts(id TEXT PRIMARY KEY); INSERT INTO gmail_accounts(id) VALUES('account-1')`)
    const store = new MailMergeStore(sqlite)
    const stub = mocks.db.mailMerge
    mocks.db.mailMerge = store
    // A delivery left `sending` by a previous run is held for review on startup.
    store.create('old-job', { accountId: 'account-1', subject: 'Old', text: 'Old', attachmentPaths: [], recipients: [{ email: 'old@example.test' }], limits: { perMinute: 60, dailyCap: 100 } })
    store.claim('old-job', 0)
    mocks.setCredential({ type: 'oauth', accessToken: 'token' })
    mocks.db.getAccount.mockReturnValue(mocks.account)
    await request({ type: 'initialize', payload: { databasePath: 'mail.db', contentPath: 'C:\\content' } })
    expect(store.summary('old-job')).toMatchObject({ status: 'needs-review', counts: { ambiguous: 1 } })

    const { createMime } = await import('../compose/mime-builder')
    vi.mocked(createMime).mockClear()
    mocks.gmail.sendMessage.mockClear()
    mocks.fs.copyFileSync.mockClear()
    // Only the merge's own attachment copies exist on disk.
    mocks.fs.existsSync.mockImplementation((path?: unknown) => String(path).includes('mail-merge'))
    const created = await request({ type: 'merge:create', payload: {
      accountId: 'account-1', subject: 'Hi {{firstName|there}}', text: 'Hello {{firstName|there}}', html: '<p>{{company|}}</p>',
      attachmentPaths: [mergeAttachment],
      recipients: [{ email: 'ada@example.test', firstName: 'Ada', company: '<b>A&B</b>' }, { email: 'grace@example.test' }, { email: 'ADA@example.test' }, { email: 'bad' }],
      limits: { perMinute: 60, dailyCap: 100_000 }
    } })
    expect(created.result).toMatchObject({ status: 'running', total: 2, limits: { perMinute: 60, dailyCap: 2_000 } })
    expect(mocks.fs.copyFileSync).toHaveBeenCalledWith(mergeAttachment, join('C:\\content', 'mail-merge', created.result.id, '0-report.pdf'))
    await vi.waitFor(() => expect(mocks.gmail.sendMessage).toHaveBeenCalledTimes(2), { timeout: 5_000 })
    const deliveries = vi.mocked(createMime).mock.calls.map(([input]) => input)
    expect(deliveries.map((input) => [input.to, input.cc, input.bcc, input.subject])).toEqual([
      [['"Ada" <ada@example.test>'], [], [], 'Hi Ada'],
      [['grace@example.test'], [], [], 'Hi there']
    ])
    expect(deliveries[0].html).toBe('<p>&lt;b&gt;A&amp;B&lt;/b&gt;</p>')
    await vi.waitFor(() => expect(store.summary(created.result.id)).toMatchObject({ status: 'completed', counts: { sent: 2 } }))
    expect(mocks.posted.some((message) => message.kind === 'event' && message.event.type === 'mail-merge' && message.event.payload.status === 'completed')).toBe(true)

    // Review, controls, and deletion route to the store.
    expect((await request({ type: 'merge:resolve', payload: { id: 'old-job', positions: [0], resolution: 'skip' } })).result).toMatchObject({ status: 'completed' })
    expect((await request({ type: 'merge:list' })).result).toHaveLength(2)
    expect((await request({ type: 'merge:get', payload: { id: 'old-job' } })).result.recipients[0].status).toBe('skipped')
    expect((await request({ type: 'merge:cancel', payload: { id: created.result.id } })).result.status).toBe('completed')
    await request({ type: 'merge:delete', payload: { id: 'old-job' } })
    expect(store.get('old-job')).toBeUndefined()
    await expect(request({ type: 'merge:create', payload: { accountId: 'account-1', subject: 'S', text: 'T', attachmentPaths: [], recipients: [{ email: 'bad' }], limits: { perMinute: 1, dailyCap: 1 } } }))
      .resolves.toMatchObject({ error: { message: expect.stringMatching(/at least one recipient/) } })
    mocks.db.mailMerge = stub
    mocks.fs.existsSync.mockImplementation(() => false)
    sqlite.close()
  }, 15_000)

  it('routes Exchange (EWS) sync, queued actions, drafts, sending, and session expiry', async () => {
    const { EwsAuthError } = await import('../../exchange/ews-transport')
    const exchangeAccount = { ...mocks.account, provider: 'exchange' }
    const config = { email: 'ada@contoso.test', username: 'CONTOSO\\ada', password: 'secret', ewsUrl: 'https://mail.contoso.test/EWS/Exchange.asmx', auth: 'ntlm' }
    mocks.setCredential({ type: 'exchange', config })
    mocks.db.getAccount.mockReturnValue(exchangeAccount)
    mocks.db.listAccounts.mockReturnValue([exchangeAccount])
    mocks.db.getProviderState.mockImplementation((_id: string, fallback: any) => fallback)

    await expect(request({ type: 'accounts:verify', payload: { accountId: 'account-1' } })).resolves.toMatchObject({ result: undefined })
    expect(exchangeMocks.client.probe).toHaveBeenCalled()
    expect(exchangeMocks.configs.at(-1)).toEqual(config)

    mocks.fs.statfsSync.mockReturnValue({ bavail: 2_000_000n, bsize: 4096n })
    await request({ type: 'sync:resume', payload: { accountId: 'account-1' } })
    await vi.waitFor(() => expect(mocks.db.setAccountHistory).toHaveBeenCalledWith('account-1', expect.stringMatching(/^ews:/), true))
    expect(exchangeMocks.client.syncFolderHierarchy).toHaveBeenCalled()

    // A queued read action from the durable operation queue becomes UpdateItem.
    mocks.db.remoteMessagesForThreads.mockReturnValue([{ id: 'ews-local', remoteFolderId: 'inbox-id', remoteUid: 'AAMkItem' }])
    mocks.db.dueOperations.mockReturnValueOnce([{ id: 'ews-read', account_id: 'account-1', kind: 'read', thread_ids_json: '["thread-1"]', label_id: null }]).mockReturnValue([])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(exchangeMocks.client.updateItems).toHaveBeenCalledWith([{ item: { id: 'AAMkItem' }, updates: expect.stringContaining('message:IsRead') }], expect.objectContaining({ conflictResolution: 'AutoResolve' })))
    expect(mocks.db.updateOperation).toHaveBeenCalledWith('ews-read', 'succeeded')

    const input = { id: 'ews-draft-local', accountId: 'account-1', to: ['grace@contoso.test'], cc: [], bcc: [], subject: 'EWS draft', text: 'Body', references: [], attachmentPaths: [] }
    mocks.db.getDraft.mockReturnValue({ gmail_draft_id: 'old-draft', remote_revision: 'ck-1' })
    await expect(request({ type: 'drafts:save', payload: input })).resolves.toMatchObject({ result: { status: 'synced', remoteDraftId: 'ews-draft', remoteRevision: 'ck-2' } })
    expect(exchangeMocks.client.changeKey).toHaveBeenCalledWith('old-draft')
    expect(exchangeMocks.client.deleteItems).toHaveBeenCalledWith(['old-draft'], 'HardDelete')

    const row = { id: 'ews-delivery', account_id: 'account-1', thread_id: null, in_reply_to: null, references_json: '[]', to_json: '["grace@contoso.test"]', cc_json: '[]', bcc_json: '[]', subject: 'Send', body_text: 'Body', body_html: null, attachment_paths_json: '[]', gmail_draft_id: null }
    mocks.db.getDraft.mockReturnValue(row)
    queueDeliveries([row])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(exchangeMocks.client.sendMime).toHaveBeenCalledWith(expect.any(Buffer), { readReceipt: false, deliveryReceipt: false }))

    exchangeMocks.client.syncFolderHierarchy.mockRejectedValueOnce(new EwsAuthError('Exchange rejected the user name or password (401 Unauthorized)'))
    mocks.db.setAccountStatus.mockClear()
    await request({ type: 'sync:resume', payload: { accountId: 'account-1' } })
    await vi.waitFor(() => expect(mocks.db.setAccountStatus).toHaveBeenCalledWith('account-1', 'needs-auth', expect.stringMatching(/401/)))
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.listAccounts.mockReturnValue([mocks.account])
    mocks.db.remoteMessagesForThreads.mockReturnValue([])
    mocks.db.getDraft.mockReturnValue(undefined)
    mocks.setCredential({ type: 'oauth', accessToken: 'token' })
  })

  it('dispatches supported IMAP pin keywords with readback and retries provider failures', async () => {
    mocks.setCredential({ type: 'imap', config: { email: 'imap@example.test' } })
    mocks.db.getAccount.mockReturnValue({ ...mocks.account, provider: 'imap' })
    mocks.db.dueOperations.mockReturnValueOnce([{ id: 'native-pin', account_id: 'account-1', kind: 'pin', thread_ids_json: '["thread"]', label_id: null }]).mockReturnValue([])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.db.updateOperation).toHaveBeenCalledWith('native-pin', 'succeeded'))
    expect(mocks.imap.setPinned).toHaveBeenCalledWith([{ folder: 'INBOX', uid: 7, uidValidity: '1' }], true)
    expect(mocks.db.pinSync.acknowledge).toHaveBeenCalledWith('account-1', [{ folder: 'INBOX', uid: 7, pinned: true }])
    expect(mocks.db.reconcileImapPins).toHaveBeenCalledWith('account-1')
    mocks.imap.setPinned.mockRejectedValueOnce(new Error('Pin keyword readback mismatch'))
    mocks.db.operationAttempts.mockReturnValueOnce(2)
    mocks.db.dueOperations.mockReturnValueOnce([{ id: 'native-retry', account_id: 'account-1', kind: 'unpin', thread_ids_json: '["thread"]', label_id: null }]).mockReturnValue([])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.db.rescheduleOperation).toHaveBeenCalledWith('native-retry', 'Pin keyword readback mismatch', 8000))
    mocks.db.getAccount.mockReturnValue(mocks.account); mocks.setCredential({ type: 'oauth', accessToken: 'token' })
  })

  it('keeps transient provider failures queued without reverting, and holds later changes of the account in order', async () => {
    const { GmailApiError } = await import('../providers/gmail-client')
    const op = (id: string, kind = 'star', threads = '["thread-1"]') => ({ id, account_id: 'account-1', kind, thread_ids_json: threads, label_id: null })
    const releaseHolds = async () => { await request({ type: 'network', payload: { online: false } }); await request({ type: 'network', payload: { online: true } }) }
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.listAccounts.mockReturnValue([mocks.account])
    await releaseHolds()
    mocks.db.restoreOperationSnapshot.mockClear()
    const random = vi.spyOn(Math, 'random').mockReturnValue(1)
    try {
      // Far past the five attempts a permanent failure gets: a network failure never restores the snapshot.
      mocks.gmail.modifyThreads.mockRejectedValueOnce(Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }) }))
      mocks.db.operationAttempts.mockReturnValueOnce(40)
      mocks.db.dueOperations.mockReturnValueOnce([op('net'), op('second')]).mockReturnValue([])
      await request({ type: 'network', payload: { online: true } })
      await vi.waitFor(() => expect(mocks.db.rescheduleOperation).toHaveBeenCalledWith('net', 'fetch failed', 5 * 60_000))
      expect(mocks.posted).toContainEqual(expect.objectContaining({ kind: 'event', event: { type: 'operation', payload: { id: 'net', accountId: 'account-1', kind: 'star', status: 'queued', error: 'fetch failed' } } }))
      expect(mocks.db.updateOperation).not.toHaveBeenCalledWith('second', 'running')

      // While the account backs off, its other due changes are parked without using an attempt.
      mocks.db.dueOperations.mockReturnValueOnce([op('second')]).mockReturnValue([])
      await request({ type: 'network', payload: { online: true } })
      await vi.waitFor(() => expect(mocks.db.rescheduleOperation).toHaveBeenCalledWith('second', 'Waiting to retry after a temporary provider failure', expect.any(Number)))
      const parked = mocks.db.rescheduleOperation.mock.calls.find(([id]: unknown[]) => id === 'second')?.[2] as number
      expect(parked).toBeGreaterThan(0)
      expect(parked).toBeLessThanOrEqual(5 * 60_000)
      expect(mocks.db.updateOperation).not.toHaveBeenCalledWith('second', 'running')

      // Connectivity returning releases the hold.
      await releaseHolds()
      mocks.db.dueOperations.mockReturnValueOnce([op('second')]).mockReturnValue([])
      await request({ type: 'network', payload: { online: true } })
      await vi.waitFor(() => expect(mocks.db.updateOperation).toHaveBeenCalledWith('second', 'succeeded'))

      // A provider-requested wait longer than the backoff is honoured; 5xx and 429 are transient.
      mocks.gmail.modifyThreads.mockRejectedValueOnce(Object.assign(new GmailApiError('rate limited', 429), { retryAfterMs: 10 * 60_000 }))
      mocks.db.operationAttempts.mockReturnValueOnce(1)
      mocks.db.dueOperations.mockReturnValueOnce([op('throttled')]).mockReturnValue([])
      await request({ type: 'network', payload: { online: true } })
      await vi.waitFor(() => expect(mocks.db.rescheduleOperation).toHaveBeenCalledWith('throttled', 'rate limited', 10 * 60_000))
      await releaseHolds()

      // Runs that ended in a transient failure do not count against a later permanent failure.
      mocks.gmail.modifyThreads.mockRejectedValueOnce(new GmailApiError('backend error', 503))
      mocks.db.operationAttempts.mockReturnValueOnce(4)
      mocks.db.dueOperations.mockReturnValueOnce([op('mixed')]).mockReturnValue([])
      await request({ type: 'network', payload: { online: true } })
      await vi.waitFor(() => expect(mocks.db.rescheduleOperation).toHaveBeenCalledWith('mixed', 'backend error', 32_000))
      await releaseHolds()
      mocks.gmail.modifyThreads.mockRejectedValueOnce(new GmailApiError('Invalid label', 400))
      mocks.db.operationAttempts.mockReturnValueOnce(5)
      mocks.db.dueOperations.mockReturnValueOnce([op('mixed')]).mockReturnValue([])
      await request({ type: 'network', payload: { online: true } })
      await vi.waitFor(() => expect(mocks.db.rescheduleOperation).toHaveBeenCalledWith('mixed', 'Invalid label', 32_000))
      expect(mocks.db.restoreOperationSnapshot).not.toHaveBeenCalled()

      // A permanent 4xx still restores the local change once its attempts are used up.
      mocks.gmail.modifyThreads.mockRejectedValueOnce(new GmailApiError('Invalid label', 400))
      mocks.db.operationAttempts.mockReturnValueOnce(6)
      mocks.db.dueOperations.mockReturnValueOnce([op('mixed')]).mockReturnValue([])
      await request({ type: 'network', payload: { online: true } })
      await vi.waitFor(() => expect(mocks.db.restoreOperationSnapshot).toHaveBeenCalledWith('mixed', 'failed', 'Invalid label'))
    } finally {
      random.mockRestore()
    }
  })

  it('pauses queued changes on authentication failures until the account is reconnected', async () => {
    const { GmailApiError } = await import('../providers/gmail-client')
    const op = (id: string) => ({ id, account_id: 'account-1', kind: 'archive', thread_ids_json: '["thread-1"]', label_id: null })
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.listAccounts.mockReturnValue([mocks.account])
    mocks.db.restoreOperationSnapshot.mockClear()
    mocks.db.rescheduleOperation.mockClear()
    mocks.db.updateOperation.mockClear()

    mocks.gmail.modifyThreads.mockRejectedValueOnce(new GmailApiError('Invalid Credentials', 401))
    mocks.db.operationAttempts.mockReturnValue(9)
    mocks.db.dueOperations.mockReturnValueOnce([op('auth-op')]).mockReturnValue([])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.db.rescheduleOperation).toHaveBeenCalledWith('auth-op', 'Invalid Credentials', 15_000))
    expect(mocks.db.setAccountStatus).toHaveBeenCalledWith('account-1', 'needs-auth', 'Invalid Credentials')
    expect(mocks.db.restoreOperationSnapshot).not.toHaveBeenCalled()

    // While the account needs reconnecting, the change is parked: no provider request and no attempt used.
    const waiting = { ...mocks.account, status: 'needs-auth', error: 'Invalid Credentials' }
    mocks.db.getAccount.mockReturnValue(waiting)
    mocks.db.updateOperation.mockClear()
    mocks.db.rescheduleOperation.mockClear()
    mocks.gmail.modifyThreads.mockClear()
    mocks.db.dueOperations.mockReturnValueOnce([{ ...op('auth-op'), error: 'Invalid Credentials' }, op('auth-later')]).mockReturnValue([])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.db.rescheduleOperation).toHaveBeenCalledWith('auth-later', 'Invalid Credentials', 15_000))
    expect(mocks.db.rescheduleOperation).toHaveBeenCalledWith('auth-op', 'Invalid Credentials', 15_000)
    expect(mocks.db.updateOperation).not.toHaveBeenCalled()
    expect(mocks.gmail.modifyThreads).not.toHaveBeenCalled()

    // Reconnected: the same change is sent, and the earlier sign-in failure did not use up its attempts.
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.dueOperations.mockReturnValueOnce([op('auth-op')]).mockReturnValue([])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.db.updateOperation).toHaveBeenCalledWith('auth-op', 'succeeded'))
    expect(mocks.db.restoreOperationSnapshot).not.toHaveBeenCalled()
    mocks.db.operationAttempts.mockReturnValue(0)
  })

  it('counts a Gmail removal of an already-missing conversation as done, but only for a single target', async () => {
    const { GmailApiError } = await import('../providers/gmail-client')
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.updateOperation.mockClear()
    mocks.db.rescheduleOperation.mockClear()
    mocks.db.restoreOperationSnapshot.mockClear()
    mocks.db.operationAttempts.mockReturnValue(1)

    mocks.gmail.trashThreads.mockRejectedValueOnce(new GmailApiError('Requested entity was not found.', 404))
    mocks.db.dueOperations.mockReturnValueOnce([{ id: 'gone-trash', account_id: 'account-1', kind: 'trash', thread_ids_json: '["thread-1"]', label_id: null }]).mockReturnValue([])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.db.updateOperation).toHaveBeenCalledWith('gone-trash', 'succeeded'))
    expect(mocks.db.rescheduleOperation).not.toHaveBeenCalled()

    // Several conversations: the rest of the batch is unconfirmed, so this stays an ordinary failure.
    mocks.gmail.trashThreads.mockRejectedValueOnce(new GmailApiError('Requested entity was not found.', 404))
    mocks.db.dueOperations.mockReturnValueOnce([{ id: 'gone-many', account_id: 'account-1', kind: 'trash', thread_ids_json: '["thread-1","thread-2"]', label_id: null }]).mockReturnValue([])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.db.rescheduleOperation).toHaveBeenCalledWith('gone-many', 'Requested entity was not found.', 4_000))

    // A flag change on a missing conversation did not happen.
    mocks.gmail.modifyThreads.mockRejectedValueOnce(new GmailApiError('Requested entity was not found.', 404))
    mocks.db.dueOperations.mockReturnValueOnce([{ id: 'gone-star', account_id: 'account-1', kind: 'star', thread_ids_json: '["thread-1"]', label_id: null }]).mockReturnValue([])
    await request({ type: 'network', payload: { online: true } })
    await vi.waitFor(() => expect(mocks.db.rescheduleOperation).toHaveBeenCalledWith('gone-star', 'Requested entity was not found.', 4_000))
    expect(mocks.db.updateOperation).not.toHaveBeenCalledWith('gone-star', 'succeeded')
    expect(mocks.db.restoreOperationSnapshot).not.toHaveBeenCalled()
    mocks.db.operationAttempts.mockReturnValue(0)
  })

  it('backs off background polling of an account whose synchronization keeps failing, and resets on reconnect', async () => {
    mocks.setCredential({ type: 'oauth', accessToken: 'token' })
    mocks.db.getAccount.mockReturnValue(mocks.account)
    mocks.db.listAccounts.mockReturnValue([mocks.account])
    mocks.db.getAccountHistory.mockReturnValue(undefined)
    mocks.db.getSyncProgress.mockReturnValue([])
    const syncStarts = () => mocks.db.setAccountStatus.mock.calls.filter(([id, status]: unknown[]) => id === 'account-1' && status === 'syncing').length
    const syncErrors = () => mocks.db.setAccountStatus.mock.calls.filter(([id, status, error]: unknown[]) => id === 'account-1' && status === 'error' && error === 'server exploded').length
    const poll = () => request({ type: 'polling', payload: { intervalMs: 15_000, immediate: true } })
    const start = Date.now() + 120_000
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
    const random = vi.spyOn(Math, 'random').mockReturnValue(1)
    try {
      mocks.db.setAccountStatus.mockClear()
      mocks.gmail.getProfile.mockRejectedValueOnce(new Error('server exploded'))
      await request({ type: 'sync:start', payload: { accountId: 'account-1' } })
      await vi.waitFor(() => expect(syncErrors()).toBe(1))
      await vi.waitFor(async () => { await Promise.resolve(); expect(syncStarts()).toBe(1) })

      // First failure: 30 s. The 15 s Gmail cadence alone would have polled again here.
      clock.mockReturnValue(start + 20_000)
      await poll()
      expect(syncStarts()).toBe(1)

      mocks.gmail.getProfile.mockRejectedValueOnce(new Error('server exploded'))
      clock.mockReturnValue(start + 31_000)
      await poll()
      expect(syncStarts()).toBe(2)
      await vi.waitFor(() => expect(syncErrors()).toBe(2))

      // Second consecutive failure: 60 s from the failure.
      clock.mockReturnValue(start + 80_000)
      await poll()
      expect(syncStarts()).toBe(2)

      // Reconnecting verifies the account, which clears the backoff.
      await expect(request({ type: 'accounts:verify', payload: { accountId: 'account-1' } })).resolves.toMatchObject({ result: undefined })
      mocks.gmail.getProfile.mockRejectedValueOnce(new Error('server exploded'))
      await poll()
      expect(syncStarts()).toBe(3)
      await vi.waitFor(() => expect(syncErrors()).toBe(3))

      // A manual "Sync now" always runs and starts the backoff over.
      clock.mockReturnValue(start + 81_000)
      mocks.gmail.getProfile.mockRejectedValueOnce(new Error('server exploded'))
      await request({ type: 'sync:start', payload: { accountId: 'account-1' } })
      expect(syncStarts()).toBe(4)
      await vi.waitFor(() => expect(syncErrors()).toBe(4))
      clock.mockReturnValue(start + 81_000 + 29_000)
      await poll()
      expect(syncStarts()).toBe(4)
      mocks.gmail.getProfile.mockRejectedValueOnce(new Error('server exploded'))
      clock.mockReturnValue(start + 81_000 + 31_000)
      await poll()
      expect(syncStarts()).toBe(5)
      await vi.waitFor(() => expect(syncErrors()).toBe(5))
    } finally {
      clock.mockRestore()
      random.mockRestore()
      await request({ type: 'sync:pause', payload: { accountId: 'account-1' } })
    }
  })

  it('shuts down cleanly', async () => {
    // Touch the import service so shutdown has a running service to halt.
    await request({ type: 'import:list' })
    await expect(request({ type: 'shutdown' })).resolves.toMatchObject({ result: undefined })
    expect(localMocks.service.halt).toHaveBeenCalled()
    expect(mocks.indexer.stop).toHaveBeenCalled()
    expect(mocks.extractor.close).toHaveBeenCalled()
    expect(mocks.db.close).toHaveBeenCalledOnce()
    await expect(request({ type: 'accounts:list' })).resolves.toMatchObject({ error: { message: 'Database is not initialized' } })
  })


})
