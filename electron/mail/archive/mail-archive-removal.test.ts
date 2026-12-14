import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import PostalMime from 'postal-mime'
import { generate } from '../../../scripts/fixtures/self-signed-certificate'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { MailProviderId } from '@shared/types/mail-types'
import type { MailArchivePolicyInput } from '@shared/types/mail-archive-types'
import type { Pop3ConnectionConfig, Pop3RetentionPolicy } from '@shared/types/pop3-types'
import { defaultMailArchivePolicy, validateMailArchivePolicy } from '@shared/mail/mail-archive'
import { LOCAL_FOLDERS_ACCOUNT_ID } from '@shared/mail/local-folders'
import { MailDatabase, type ParsedMailMessage } from '../store/database'
import { mime, storeRawForTest } from '../import/mail-import.fixtures'
import type { ImportedMessageInput } from '../import/mail-import'
import { EwsClient, EwsError } from '../../exchange/ews-client'
import { EwsFixtureServer } from '../../exchange/ews-fixture-server'
import { pop3MessageId, Pop3Service, type Pop3StoreInput } from '../pop3/pop3-sync'
import { FakePop3Server } from '../pop3/pop3-test-server'
import { MailArchiveService } from './mail-archive'
import { removeArchivedMessages, type ArchiveRemovalClients } from './mail-archive-removal'

// Server removal of archived messages against the disposable Exchange (EWS)
// and POP3 servers: what the provider operation queue does for those accounts.

const ACCOUNT = 'acct'
const DAY = 24 * 60 * 60_000
const T0 = new Date('2026-10-17T12:00:00.000Z')
const daysAgo = (days: number) => new Date(T0.getTime() - days * DAY).toISOString()

const cleanup: (() => Promise<void> | void)[] = []
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step() })

const unused = () => { throw new Error('unused') }
const clientsFor = (provider: MailProviderId, extra: Partial<ArchiveRemovalClients> = {}): ArchiveRemovalClients => ({ provider, gmail: unused, microsoft: unused, imap: async () => unused(), ...extra })

function openProfile(provider: MailProviderId) {
  const directory = mkdtempSync(join(tmpdir(), 'aerio-archive-removal-test-'))
  const database = new MailDatabase(join(directory, 'aerio.sqlite'), join(directory, 'mail'))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }), () => { try { database.close() } catch { /* Already closed. */ } })
  database.localMail.ensureAccount()
  const destination = database.localMail.createFolder({ accountId: LOCAL_FOLDERS_ACCOUNT_ID, name: 'Archive' }).label!.id
  database.upsertAccount({ id: ACCOUNT, provider, email: 'person@example.test', displayName: 'Person', color: '#123456', status: 'ready', archived: false, signature: '', notifications: true, syncEnabled: true })
  database.replaceLabels(ACCOUNT, [{ accountId: ACCOUNT, id: 'INBOX', name: 'INBOX', type: 'system' }])
  const archive = new MailArchiveService({
    database,
    store: (accountId: string, message: ImportedMessageInput) => storeRawForTest(database, accountId, message),
    freeBytes: () => 10 * 1024 ** 3,
    now: () => T0
  })
  return { database, destination, archive }
}

function policy(provider: MailProviderId, destination: string, removal: MailArchivePolicyInput['removal']): MailArchivePolicyInput {
  const base = defaultMailArchivePolicy(ACCOUNT, provider)
  return { ...base, enabled: true, olderThan: 30, unit: 'days', frequency: 'daily', destinationLabelId: destination, subfolders: { perAccount: false, perYear: false, mirrorSourcePath: false }, removal, exclude: { ...base.exclude, unread: false } }
}

async function runJob(archive: MailArchiveService) {
  const job = archive.runNow(ACCOUNT)
  await archive.pump(job.id)
  await archive.pump(job.id)
  return job.id
}

/** Mirrors the worker's operation queue: an operation succeeds only when the removal function returns. */
async function runQueue(database: MailDatabase, archive: MailArchiveService, clients: ArchiveRemovalClients) {
  const errors: string[] = []
  for (const row of database.dueOperations()) {
    const request = database.archive.removalFor(row)
    if (!request) throw new Error('Expected only message-level archive removals')
    try {
      await removeArchivedMessages(clients, request)
      database.updateOperation(String(row.id), 'succeeded')
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error))
    }
  }
  archive.reconcile()
  return errors
}

const localMessages = (database: MailDatabase) => database.storageStats(0).accounts.find((account) => account.accountId === LOCAL_FOLDERS_ACCOUNT_ID)?.messages ?? 0

describe('removal for providers without a server call', () => {
  it('fails loudly instead of reporting a removal that did not happen', async () => {
    const imap = { applyAction: vi.fn(async () => undefined), deleteMessages: vi.fn(async () => undefined) }
    const request = { accountId: 'a', mode: 'trash' as const, messages: [{ id: 'm1', remoteFolderId: 'INBOX', remoteUid: '7' }] }
    await expect(removeArchivedMessages(clientsFor('local', { imap: async () => imap }), request)).rejects.toThrow(/cannot remove messages from the server of a “local” account/)
    await expect(removeArchivedMessages(clientsFor('future-provider' as MailProviderId, { imap: async () => imap }), request)).rejects.toThrow(/cannot remove messages from the server/)
    // Exchange and POP3 accounts without their client are refused too, never sent down the IMAP path.
    await expect(removeArchivedMessages(clientsFor('exchange', { imap: async () => imap }), request)).rejects.toThrow(/No Exchange connection/)
    await expect(removeArchivedMessages(clientsFor('pop3', { imap: async () => imap }), { ...request, mode: 'delete' })).rejects.toThrow(/No POP3 connection/)
    expect(imap.applyAction).not.toHaveBeenCalled()
    expect(imap.deleteMessages).not.toHaveBeenCalled()
    // Every IMAP-based provider still uses the IMAP branch.
    for (const provider of ['imap', 'icloud', 'yahoo', 'fastmail', 'proton-bridge'] as const) await removeArchivedMessages(clientsFor(provider, { imap: async () => imap }), request)
    expect(imap.applyAction).toHaveBeenCalledTimes(5)
  })
})

describe('Exchange removal of archived messages', () => {
  async function setup(removal: MailArchivePolicyInput['removal']) {
    const server = await new EwsFixtureServer({ auth: 'ntlm' }).start()
    const client = new EwsClient({ url: server.url, credentials: { auth: 'ntlm', username: 'CONTOSO\\ada', password: 'Pa55w0rd!' }, sleep: async () => undefined })
    cleanup.push(() => server.stop(), () => client.close())
    const { database, destination, archive } = openProfile('exchange')
    const inbox = server.folder('inbox')
    // One conversation: an old message and a recent reply.
    const old = server.addMessage(inbox.id, { subject: 'Old', conversationId: 'CONV-1' })
    const recent = server.addMessage(inbox.id, { subject: 'Recent reply', conversationId: 'CONV-1' })
    for (const [id, item, received] of [['m-old', old, daysAgo(90)], ['m-new', recent, daysAgo(5)]] as const) {
      const raw = Buffer.from(mime({ subject: `Message ${id}`, messageId: id }))
      await storeRawForTest(database, ACCOUNT, { id, threadId: 't1', historyId: '1', raw, labelIds: ['INBOX'], internalDate: received, sizeEstimate: raw.length })
      database.updateMessageLabels(ACCOUNT, id, ['INBOX'], '1', { remoteFolderId: inbox.id, remoteUid: item.id })
    }
    archive.savePolicy(policy('exchange', destination, removal))
    return { server, client, database, archive, inbox, old, recent, clients: clientsFor('exchange', { exchange: async () => client }) }
  }

  it('moves exactly the archived message to Deleted Items and keeps the newer reply of the conversation', async () => {
    const { server, database, archive, inbox, old, recent, clients } = await setup('trash')
    const jobId = await runJob(archive)
    expect(database.archive.job(jobId)).toMatchObject({ removalQueued: 1, done: 0 })
    expect(await runQueue(database, archive, clients)).toEqual([])
    // Exchange gives a moved item a new id, so it is found by content.
    expect(server.items.has(old.id)).toBe(false)
    expect([...server.items.values()].filter((item) => item.folderId === server.folder('deleteditems').id).map((item) => item.mime?.toString().match(/^Subject: (.*)$/m)?.[1])).toEqual(['Old'])
    expect(server.items.get(recent.id)?.folderId).toBe(inbox.id)
    expect(database.archive.job(jobId)).toMatchObject({ status: 'completed', done: 1 })
    // Trash mode keeps the cached copy (hidden in Trash) until synchronization follows the move.
    expect(database.hasMessage(ACCOUNT, 'm-old')).toBe(true)
    expect(localMessages(database)).toBe(1)
  })

  it('permanently deletes exactly the archived message and drops its cached copy', async () => {
    const { server, database, archive, inbox, old, recent, clients } = await setup('delete')
    const jobId = await runJob(archive)
    expect(await runQueue(database, archive, clients)).toEqual([])
    expect(server.items.has(old.id)).toBe(false)
    expect(server.items.get(recent.id)?.folderId).toBe(inbox.id)
    expect(database.hasMessage(ACCOUNT, 'm-old')).toBe(false)
    expect(database.hasMessage(ACCOUNT, 'm-new')).toBe(true)
    expect(database.archive.job(jobId)).toMatchObject({ status: 'completed', done: 1 })
  })

  it('accepts an item already gone from the server and reports every other refusal', async () => {
    const { server, client, old, clients } = await setup('trash')
    server.items.delete(old.id)
    await expect(removeArchivedMessages(clients, { accountId: ACCOUNT, mode: 'delete', messages: [{ id: 'm-old', remoteUid: old.id }] })).resolves.toBeUndefined()
    const deleteItems = vi.spyOn(client, 'deleteItems')
    await expect(removeArchivedMessages(clients, { accountId: ACCOUNT, mode: 'trash', messages: [{ id: 'm-old' }] })).rejects.toThrow(/did not report an item id/)
    expect(deleteItems).not.toHaveBeenCalled()
    const refusing = clientsFor('exchange', { exchange: async () => ({ deleteItems: async () => [new EwsError('Access is denied.', 'ErrorAccessDenied')] }) })
    await expect(removeArchivedMessages(refusing, { accountId: ACCOUNT, mode: 'trash', messages: [{ id: 'm-old', remoteUid: 'X' }] })).rejects.toThrow(/Access is denied/)
    const silent = clientsFor('exchange', { exchange: async () => ({ deleteItems: async () => [] }) })
    await expect(removeArchivedMessages(silent, { accountId: ACCOUNT, mode: 'trash', messages: [{ id: 'm-old', remoteUid: 'X' }] })).rejects.toThrow(/did not confirm/)
  })

  it('keeps the item queued and the server copy when Exchange refuses', async () => {
    const { server, database, archive, inbox, old } = await setup('trash')
    const jobId = await runJob(archive)
    const refusing = clientsFor('exchange', { exchange: async () => ({ deleteItems: async () => [new EwsError('Access is denied.', 'ErrorAccessDenied')] }) })
    expect(await runQueue(database, archive, refusing)).toEqual(['Access is denied.'])
    expect(server.items.get(old.id)?.folderId).toBe(inbox.id)
    expect(database.archive.job(jobId)).toMatchObject({ status: 'running', removalQueued: 1, done: 0 })
  })
})

describe('POP3 removal of archived messages', () => {
  let certificate: { key: string; cert: string }
  beforeAll(async () => {
    const pems = await generate([{ name: 'commonName', value: 'localhost' }], { keySize: 2048, algorithm: 'sha256', extensions: [{ name: 'subjectAltName', altNames: [{ type: 7, ip: '127.0.0.1' }] }] })
    certificate = { key: pems.private, cert: pems.cert }
  }, 60_000)

  const raw = (id: string, date: Date) => `From: Ada <ada@example.test>\r\nTo: me@example.test\r\nSubject: ${id}\r\nMessage-ID: <${id}@example.test>\r\nDate: ${date.toUTCString()}\r\n\r\nBody of ${id}\r\n`

  /** Mirrors the worker's parse-and-store path, including the commit hook inside the message transaction. */
  async function store(database: MailDatabase, accountId: string, message: Pop3StoreInput, commit: (record: ParsedMailMessage) => void) {
    const isNew = !database.hasMessage(accountId, message.id)
    const parsed = await PostalMime.parse(message.raw)
    const rawPath = database.rawPath(accountId, message.id)
    writeFileSync(rawPath, message.raw)
    const record: ParsedMailMessage = {
      accountId, id: message.id, threadId: message.threadId, historyId: message.historyId,
      internalDate: message.internalDate ?? new Date().toISOString(),
      fromName: parsed.from?.name ?? '', fromEmail: parsed.from?.address ?? '', to: [], cc: [],
      subject: parsed.subject ?? '(No subject)', messageIdHeader: parsed.messageId, references: [],
      snippet: '', text: parsed.text ?? '', html: '', labelIds: message.labelIds,
      sizeEstimate: message.raw.length, rawPath, attachments: []
    }
    database.transaction(() => {
      database.upsertMessage(record)
      commit(record)
    })
    return { record, isNew }
  }

  /** A maildrop with two old messages (u1, u2) and a recent one (u3), downloaded into the account. */
  async function setup(retention: Pop3RetentionPolicy = { leaveOnServer: true, removeWhenDeleted: false }) {
    const server = new FakePop3Server({ mode: 'tls', certificate, messages: [
      { uidl: 'u1', raw: raw('one', new Date(daysAgo(90))) },
      { uidl: 'u2', raw: raw('two', new Date(daysAgo(60))) },
      { uidl: 'u3', raw: raw('three', new Date(daysAgo(5))) }
    ] })
    await server.start()
    cleanup.push(() => server.close())
    const { database, destination, archive } = openProfile('pop3')
    const config: Pop3ConnectionConfig = { email: 'me@example.test', username: 'ada', password: 'secret', pop3Host: '127.0.0.1', pop3Port: server.port, pop3Security: 'tls', auth: 'auto', smtpHost: '127.0.0.1', smtpPort: 465, smtpSecurity: 'tls' }
    database.pop3.saveSettings(ACCOUNT, { server: config, retention, destination: { kind: 'account' } })
    const pop3 = new Pop3Service({
      database,
      credential: async () => config,
      store: (accountId, message, commit) => store(database, accountId, message, commit),
      assertCanSync: async () => undefined,
      emitProgress: () => undefined,
      changed: () => undefined,
      clientOptions: { tls: { ca: certificate.cert }, timeoutMs: 3_000 }
    })
    await pop3.sync(ACCOUNT)
    const clients = clientsFor('pop3', { pop3: () => ({ removeFromServer: (ids) => pop3.removeFromServer(ACCOUNT, ids) }) })
    const deles = () => server.commands.filter((command) => command.startsWith('DELE')).length
    return { server, database, destination, archive, pop3, clients, deles }
  }
  const id = (uidl: string) => pop3MessageId(ACCOUNT, uidl)

  it('deletes exactly the archived messages from the server once QUIT is confirmed', async () => {
    const { server, database, destination, archive, clients } = await setup()
    archive.savePolicy(policy('pop3', destination, 'delete'))
    const jobId = await runJob(archive)
    expect(database.archive.job(jobId)).toMatchObject({ total: 2, removalQueued: 2, done: 0 })
    // Nothing is removed from the server until the queued operation runs.
    expect(server.uidls()).toEqual(['u1', 'u2', 'u3'])
    expect(await runQueue(database, archive, clients)).toEqual([])
    expect(server.uidls()).toEqual(['u3'])
    expect(database.pop3.row(ACCOUNT, 'u1')).toMatchObject({ state: 'deleted', onServer: false, removalReason: 'archived' })
    expect(database.pop3.row(ACCOUNT, 'u2')).toMatchObject({ state: 'deleted', onServer: false, removalReason: 'archived' })
    expect(database.pop3.row(ACCOUNT, 'u3')).toMatchObject({ state: 'stored', onServer: true })
    expect(database.archive.job(jobId)).toMatchObject({ status: 'completed', done: 2 })
    expect(database.hasMessage(ACCOUNT, id('u1'))).toBe(false)
    expect(database.hasMessage(ACCOUNT, id('u3'))).toBe(true)
    expect(localMessages(database)).toBe(2)
    // The checkpoint rows remain, so the archived messages are never downloaded again.
    const before = server.commands.filter((command) => command.startsWith('RETR')).length
    await clients.pop3!().removeFromServer([])
    expect(server.commands.filter((command) => command.startsWith('RETR')).length).toBe(before)
  })

  it('offers only permanent deletion: POP3 has no Trash', async () => {
    const { server, destination, archive, clients, deles } = await setup()
    expect(defaultMailArchivePolicy(ACCOUNT, 'pop3').removal).toBe('delete')
    expect(defaultMailArchivePolicy(ACCOUNT, 'imap').removal).toBe('trash')
    expect(() => validateMailArchivePolicy(policy('pop3', destination, 'trash'), 'pop3')).toThrow(/POP3 servers have no Trash/)
    expect(() => archive.savePolicy(policy('pop3', destination, 'trash'))).toThrow(/POP3 servers have no Trash/)
    expect(archive.status(ACCOUNT).trashUnavailable).toMatch(/POP3 servers have no Trash/)
    const sessions = server.sessions
    await expect(removeArchivedMessages(clients, { accountId: ACCOUNT, mode: 'trash', messages: [{ id: id('u1') }] })).rejects.toThrow(/POP3 servers have no Trash/)
    expect(server.sessions).toBe(sessions)
    expect(deles()).toBe(0)
    expect(server.uidls()).toEqual(['u1', 'u2', 'u3'])
  })

  it('does not run a policy saved with Trash before POP3 was limited to deletion', async () => {
    const { server, database, destination, archive } = await setup()
    database.archive.savePolicy(policy('pop3', destination, 'trash'), T0)
    expect(() => archive.runNow(ACCOUNT)).toThrow(/POP3 servers have no Trash/)
    archive.tick()
    expect(database.archive.policy(ACCOUNT)).toMatchObject({ lastRunStatus: 'failed', lastError: expect.stringMatching(/POP3 servers have no Trash/) })
    expect(database.dueOperations()).toHaveLength(0)
    expect(server.uidls()).toEqual(['u1', 'u2', 'u3'])
  })

  it('treats a message the retention policy already removed from the server as a deliberate no-op without connecting', async () => {
    // "Leave messages on the server" is off: the download itself removed every message.
    const { server, database, destination, archive, pop3, clients, deles } = await setup({ leaveOnServer: false, removeWhenDeleted: false })
    expect(server.uidls()).toEqual([])
    expect(deles()).toBe(3)
    const sessions = server.sessions
    archive.savePolicy(policy('pop3', destination, 'delete'))
    const jobId = await runJob(archive)
    expect(await runQueue(database, archive, clients)).toEqual([])
    expect(server.sessions).toBe(sessions)
    expect(deles()).toBe(3)
    expect(database.archive.job(jobId)).toMatchObject({ status: 'completed', done: 2 })
    expect(database.pop3.row(ACCOUNT, 'u1')).toMatchObject({ state: 'deleted', removalReason: 'downloaded' })
    // A message that never had a server copy (for example a sent copy) is the same no-op.
    await expect(pop3.removeFromServer(ACCOUNT, ['sent-copy'])).resolves.toEqual({ removed: 0, absent: 1 })
    expect(server.sessions).toBe(sessions)
  })

  it('removes only what the server still lists when another client deleted a message', async () => {
    const { server, pop3, deles } = await setup()
    server.maildrop.splice(0, 1)
    await expect(pop3.removeFromServer(ACCOUNT, [id('u1'), id('u2')])).resolves.toEqual({ removed: 1, absent: 1 })
    expect(deles()).toBe(1)
    expect(server.uidls()).toEqual(['u3'])
    // Nothing listed any more: the session ends without a DELE.
    await expect(pop3.removeFromServer(ACCOUNT, [id('u1')])).resolves.toEqual({ removed: 0, absent: 1 })
    expect(deles()).toBe(1)
  })

  it('reports a failure when the server does not confirm QUIT, and succeeds on the retry', async () => {
    const { server, database, destination, archive, clients } = await setup()
    archive.savePolicy(policy('pop3', destination, 'delete'))
    const jobId = await runJob(archive)
    server.failures.dropOnQuit = true
    expect(await runQueue(database, archive, clients)).toHaveLength(1)
    // The server rolled the deletions back: nothing is reported as removed and the cached copies stay.
    expect(server.uidls()).toEqual(['u1', 'u2', 'u3'])
    expect(database.pop3.row(ACCOUNT, 'u1')).toMatchObject({ state: 'delete-pending', onServer: true, removalReason: 'archived' })
    expect(database.archive.job(jobId)).toMatchObject({ status: 'running', removalQueued: 2, done: 0 })
    expect(database.hasMessage(ACCOUNT, id('u1'))).toBe(true)
    server.failures.dropOnQuit = false
    expect(await runQueue(database, archive, clients)).toEqual([])
    expect(server.uidls()).toEqual(['u3'])
    expect(database.archive.job(jobId)).toMatchObject({ status: 'completed', done: 2 })
  })

  it('never overlaps a mail check on the same maildrop', async () => {
    const { server, pop3 } = await setup()
    server.commands.length = 0
    const check = pop3.sync(ACCOUNT)
    expect(pop3.busy(ACCOUNT)).toBe(true)
    const removal = pop3.removeFromServer(ACCOUNT, [id('u1')])
    await expect(check).resolves.toMatchObject({ downloaded: 0 })
    await expect(removal).resolves.toEqual({ removed: 1, absent: 0 })
    expect(pop3.busy(ACCOUNT)).toBe(false)
    // The mail check's session ended before the removal session issued its DELE.
    expect(server.commands.indexOf('QUIT')).toBeLessThan(server.commands.findIndex((command) => command.startsWith('DELE')))
    expect(server.commands.filter((command) => command === 'QUIT')).toHaveLength(2)
    expect(server.uidls()).toEqual(['u2', 'u3'])
  })
})
