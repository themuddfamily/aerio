import { existsSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EwsClient } from '../../exchange/ews-client'
import { EwsFixtureServer, type FixtureItem } from '../../exchange/ews-fixture-server'
import { exchangeMessageId, exchangeThreadId, syncExchangeMail, type ExchangeProviderState } from '../../exchange/ews-mail'
import { commitDownloadedRaw, exchangeSyncScope, type OfflineDownloadDeps } from './offline-download'
import { createOfflineCommands } from './offline-commands'
import { cleanupOfflineFixtures, offlineDatabase, offlineDeps } from './offline-test-fixtures'

/**
 * Offline download and synchronization scope (E36) for on-premises Exchange,
 * against the in-process EWS fixture server: real SOAP requests, a real mail
 * database, and the same sync pass the mail worker runs.
 */

const ACCOUNT = 'account-1'
const DAY = 86_400_000
const daysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString()
const cleanup: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step()
  cleanupOfflineFixtures()
})

async function setup() {
  const { database, contentPath } = offlineDatabase('exchange')
  const server = await new EwsFixtureServer({ auth: 'basic' }).start()
  const client = new EwsClient({ url: server.url, credentials: { auth: 'basic', username: 'CONTOSO\\ada', password: 'Pa55w0rd!' }, sleep: async () => undefined })
  cleanup.push(() => server.stop(), () => client.close())
  const deps: OfflineDownloadDeps = offlineDeps(database)
  const sync = (options: { checkpoint?: () => Promise<void>; deps?: OfflineDownloadDeps } = {}) => {
    const use = options.deps ?? deps
    return syncExchangeMail({
      accountId: ACCOUNT, database, client,
      store: (message) => use.storeRaw(ACCOUNT, message),
      scope: exchangeSyncScope(use, client, ACCOUNT, database.offline.context(ACCOUNT)),
      ...(options.checkpoint ? { checkpoint: options.checkpoint } : {})
    }).then((result) => { database.setAccountHistory(ACCOUNT, `ews:${Date.now()}`, true); return result })
  }
  let online = true
  const changed = vi.fn()
  const commands = createOfflineCommands({ ...deps, clients: { exchange: async () => client } as never, online: () => online, resync: vi.fn(), changed })
  const id = (item: FixtureItem) => exchangeMessageId(item.id)
  const message = (item: FixtureItem) => database.getThread(ACCOUNT, exchangeThreadId(item.conversationId, item.id)).messages.find((entry) => entry.id === id(item))!
  const state = (item: FixtureItem) => database.offline.contentState(ACCOUNT, id(item))
  const requests = (operation: string, since = 0) => server.log.slice(since).filter((entry) => entry.operation === operation)
  const mimeRequests = (since = 0) => requests('GetItem', since).filter((entry) => entry.body.includes('IncludeMimeContent'))
  const providerState = () => database.getProviderState<ExchangeProviderState>(ACCOUNT, { folders: {}, special: {} })
  return { database, contentPath, server, client, deps, sync, commands, changed, id, message, state, requests, mimeRequests, providerState, setOnline: (value: boolean) => { online = value } }
}

const attachment = [{ name: 'notes.txt', contentType: 'text/plain', content: 'attached words' }]

describe('Exchange offline download and synchronization scope (E36)', () => {
  it('downloads headers, bodies without attachments or the MIME original per folder, and skips mail outside the window', async () => {
    const { database, server, sync, id, message, state, requests, mimeRequests, providerState, commands } = await setup()
    const inbox = server.folder('inbox')
    const reading = server.addFolder('Reading')
    const keep = server.addFolder('Keep')
    const recent = server.addMessage(inbox.id, { subject: 'Recent', received: daysAgo(2), body: 'Recent body', attachments: attachment, flagged: true })
    const stale = server.addMessage(inbox.id, { subject: 'Stale', received: daysAgo(200) })
    const readable = server.addMessage(reading.id, { subject: 'Readable', received: daysAgo(3), body: 'Readable body', attachments: attachment, isRead: true })
    const kept = server.addMessage(keep.id, { subject: 'Kept', received: daysAgo(400), body: 'Kept body', attachments: attachment })
    database.offline.setAccountPolicy(ACCOUNT, { downloadMode: 'headers', window: { unit: 'days', amount: 30 } })
    database.offline.setFolderOverride(ACCOUNT, `folder:${reading.id}`, { downloadMode: 'bodies' })
    database.offline.setFolderOverride(ACCOUNT, `folder:${keep.id}`, { downloadMode: 'full', window: { unit: 'all', amount: 0 } })
    const result = await sync()
    expect(result.newRecords).toHaveLength(3)

    // Headers only: sender, subject, labels and the attachment list, without a body or an original.
    expect(state(recent)).toBe('headers')
    expect(message(recent)).toMatchObject({ subject: 'Recent', fromName: 'Grace', fromEmail: 'grace@contoso.test', text: '', html: '', attachments: [expect.objectContaining({ filename: 'notes.txt', id: expect.stringMatching(/^remote-/) })] })
    expect(database.listThreads({ accountIds: [ACCOUNT], folder: 'inbox', pageSize: 10 }).items).toEqual([expect.objectContaining({ subject: 'Recent', unread: true, starred: true })])
    expect(database.rawExists(database.getMessageRaw(ACCOUNT, id(recent))!)).toBe(false)
    // Without attachments: the body is stored, the attachment stays on the server.
    expect(state(readable)).toBe('body')
    expect(message(readable)).toMatchObject({ text: 'Readable body', attachments: [expect.objectContaining({ filename: 'notes.txt', mimeType: 'text/plain', size: 14, id: expect.stringMatching(/^remote-/) })] })
    expect(database.rawExists(database.getMessageRaw(ACCOUNT, id(readable))!)).toBe(false)
    // Full offline content, and that folder's own window keeps old mail.
    expect(state(kept)).toBe('full')
    expect(database.rawExists(database.getMessageRaw(ACCOUNT, id(kept))!)).toBe(true)
    expect(mimeRequests()).toHaveLength(1)
    expect(mimeRequests()[0].body).toContain(kept.id)
    // Outside every window: listed by the server but not inventoried or stored.
    expect(database.hasMessage(ACCOUNT, id(stale))).toBe(false)
    expect(database.pendingMessageIds(ACCOUNT, 10)).toEqual([])
    expect(commands.availability(ACCOUNT)).toMatchObject({ total: 3, full: 1, bodyOnly: 1, headersOnly: 1 })
    expect(Date.parse(providerState().folders[inbox.id].windowStart!)).toBeLessThan(Date.now() - 29 * DAY)
    expect(providerState().folders[keep.id].windowStart).toBe('all')

    // The next pass is incremental: nothing is listed from the start or downloaded again.
    const before = server.log.length
    server.touch(recent.id, (item) => { item.isRead = true }, true)
    const arrived = server.addMessage(inbox.id, { subject: 'Arrived', received: daysAgo(0) })
    expect((await sync()).newRecords).toHaveLength(1)
    expect(state(arrived)).toBe('headers')
    expect(mimeRequests(before)).toHaveLength(0)
    expect(requests('SyncFolderItems', before).every((entry) => entry.body.includes('<m:SyncState>'))).toBe(true)
    expect(database.listThreads({ accountIds: [ACCOUNT], folder: 'inbox', pageSize: 10 }).items.find((thread) => thread.subject === 'Recent')).toMatchObject({ unread: false })
    expect(state(recent)).toBe('headers')
  })

  it('keeps the MIME batch download for the default scope', async () => {
    const { server, sync, state, requests, mimeRequests } = await setup()
    const items = [1, 2, 3].map((index) => server.addMessage(server.folder('inbox').id, { subject: `Message ${index}`, received: daysAgo(index * 300) }))
    await sync()
    expect(items.map(state)).toEqual(['full', 'full', 'full'])
    expect(requests('GetItem')).toHaveLength(1)
    expect(mimeRequests()).toHaveLength(1)
  })

  it('Load more and Load all list the folder again, and policy changes upgrade and reclaim without changing the server', async () => {
    const { database, server, sync, commands, state, requests, mimeRequests } = await setup()
    const inbox = server.folder('inbox')
    const recent = server.addMessage(inbox.id, { subject: 'Recent', received: daysAgo(2), attachments: attachment })
    const older = server.addMessage(inbox.id, { subject: 'Older', received: daysAgo(45) })
    const ancient = server.addMessage(inbox.id, { subject: 'Ancient', received: daysAgo(400) })
    const all = [recent, older, ancient]
    const listings = () => requests('SyncFolderItems').filter((entry) => entry.body.includes(inbox.id) && !entry.body.includes('<m:SyncState>')).length
    commands.setAccountPolicy(ACCOUNT, { downloadMode: 'full', window: { unit: 'days', amount: 30 } })
    await sync()
    expect(all.map(state)).toEqual(['full', undefined, undefined])
    expect(commands.availability(ACCOUNT, 'INBOX')).toMatchObject({ total: 1, outsideWindow: 0, policy: { window: { unit: 'days', amount: 30 } } })
    expect(listings()).toBe(1)

    // Load more: the Inbox window doubles, so the folder is listed again and the 45-day-old message arrives.
    commands.extend({ accountIds: [ACCOUNT], folder: 'inbox', mode: 'more' })
    await sync()
    expect(all.map(state)).toEqual(['full', 'full', undefined])
    expect(listings()).toBe(2)
    // Load all lifts the window.
    commands.extend({ accountIds: [ACCOUNT], folder: 'inbox', mode: 'all' })
    await sync()
    expect(all.map(state)).toEqual(['full', 'full', 'full'])
    expect(listings()).toBe(3)
    // Nothing widened: the next pass continues from the saved state.
    await sync()
    expect(listings()).toBe(3)

    // Narrowing to headers reclaims bodies and originals; rows stay and the server is untouched.
    const paths = all.map((item) => database.getMessageRaw(ACCOUNT, exchangeMessageId(item.id))!)
    commands.setAccountPolicy(ACCOUNT, { downloadMode: 'headers', window: { unit: 'all', amount: 0 } })
    expect(all.map(state)).toEqual(['headers', 'headers', 'headers'])
    expect(paths.map((path) => existsSync(path))).toEqual([false, false, false])
    expect(commands.availability(ACCOUNT)).toMatchObject({ total: 3, headersOnly: 3, full: 0 })
    let before = server.log.length
    await sync()
    expect(requests('GetItem', before)).toHaveLength(0)
    expect(all.map(state)).toEqual(['headers', 'headers', 'headers'])

    // Widening the mode queues upgrades: bodies come from GetItem properties, originals from MIME.
    commands.setAccountPolicy(ACCOUNT, { downloadMode: 'bodies', window: { unit: 'all', amount: 0 } })
    expect(database.pendingMessageIds(ACCOUNT, 10)).toHaveLength(3)
    before = server.log.length
    await sync()
    expect(all.map(state)).toEqual(['body', 'body', 'body'])
    expect(mimeRequests(before)).toHaveLength(0)
    expect(database.getThread(ACCOUNT, exchangeThreadId(recent.conversationId, recent.id)).messages[0]).toMatchObject({ text: 'Body of Recent', attachments: [expect.objectContaining({ filename: 'notes.txt' })] })
    commands.setAccountPolicy(ACCOUNT, { downloadMode: 'full', window: { unit: 'all', amount: 0 } })
    await sync()
    expect(all.map(state)).toEqual(['full', 'full', 'full'])
    expect(paths.map((path) => existsSync(path))).toEqual([true, true, true])

    // No policy change, download or reclaim ever wrote to the mailbox.
    expect(server.items.size).toBe(3)
    expect(server.operations().filter((operation) => /^(Delete|Move|Copy|Update|Create|Send)/.test(operation))).toEqual([])
  })

  it('opening a header-only message downloads it online and shows a notice offline', async () => {
    const { database, server, sync, commands, changed, id, state, setOnline } = await setup()
    const inbox = server.folder('inbox')
    const item = server.addMessage(inbox.id, { subject: 'On demand', received: daysAgo(1), body: 'Body on demand', attachments: attachment })
    const gone = server.addMessage(inbox.id, { subject: 'Gone', received: daysAgo(1) })
    const reading = server.addFolder('Reading')
    const readable = server.addMessage(reading.id, { subject: 'Readable', received: daysAgo(1), attachments: attachment })
    database.offline.setAccountPolicy(ACCOUNT, { downloadMode: 'headers', window: { unit: 'all', amount: 0 } })
    database.offline.setFolderOverride(ACCOUNT, `folder:${reading.id}`, { downloadMode: 'bodies' })
    await sync()
    const thread = () => database.getThread(ACCOUNT, exchangeThreadId(item.conversationId, item.id))
    setOnline(false)
    expect((await commands.annotateThread(ACCOUNT, thread())).messages[0].offline).toEqual({ state: 'headers', notice: 'Not downloaded — connect to load' })
    await expect(commands.ensureRaw(ACCOUNT, id(item))).rejects.toThrow('Not downloaded — connect to load.')
    setOnline(true)
    const opened = await commands.annotateThread(ACCOUNT, thread())
    expect(opened.messages[0].offline).toBeUndefined()
    expect(opened.messages[0].text).toContain('Body on demand')
    expect(opened.messages[0].attachments).toEqual([expect.objectContaining({ filename: 'notes.txt', id: 'part-0' })])
    expect(state(item)).toBe('full')
    // The folder and flags the sync recorded are kept by the on-demand download.
    expect(database.offline.messageRow(ACCOUNT, id(item))).toMatchObject({ remoteFolderId: inbox.id, remoteUid: item.id, labelIds: expect.arrayContaining(['INBOX', 'UNREAD']) })

    // An attachment of a message stored without attachments downloads the original first.
    const stored = await commands.annotateThread(ACCOUNT, database.getThread(ACCOUNT, exchangeThreadId(readable.conversationId, readable.id)))
    expect(stored.messages[0].offline).toEqual({ state: 'body' })
    expect(existsSync(await commands.ensureRaw(ACCOUNT, id(readable)))).toBe(true)
    expect(changed).toHaveBeenCalledWith(ACCOUNT)
    expect(state(readable)).toBe('full')

    // A message deleted on the server since it was listed reports Exchange's error instead of a body.
    server.removeItem(gone.id)
    const failed = await commands.annotateThread(ACCOUNT, database.getThread(ACCOUNT, exchangeThreadId(gone.conversationId, gone.id)))
    expect(failed.messages[0].offline).toMatchObject({ state: 'headers', notice: expect.stringMatching(/^Couldn’t download this message: /) })
  })

  it('reports search coverage and searches the server with FindItem, adding uncached matches as header rows', async () => {
    const { database, server, sync, commands, state, requests } = await setup()
    const projects = server.addFolder('Projects')
    const recent = server.addMessage(server.folder('inbox').id, { subject: 'Budget now', received: daysAgo(2), body: 'The quarterly numbers' })
    const old = server.addMessage(projects.id, { subject: 'Budget archive', received: daysAgo(400), body: 'Last year, quarterly as well', isRead: true })
    server.addMessage(projects.id, { subject: 'Unrelated', received: daysAgo(400), body: 'Nothing to see' })
    expect(commands.searchCoverage([ACCOUNT])).toEqual([{ accountId: ACCOUNT, complete: true, serverSearch: true, reasons: [] }])
    commands.setAccountPolicy(ACCOUNT, { downloadMode: 'full', window: { unit: 'days', amount: 30 } })
    await sync()
    expect(state(old)).toBeUndefined()
    const [coverage] = commands.searchCoverage([ACCOUNT])
    expect(coverage).toMatchObject({ complete: false, serverSearch: true })
    expect(coverage.reasons.join(' ')).toContain('outside the sync window (last 30 days)')

    const result = await commands.serverSearch({ accountIds: [ACCOUNT], query: 'quarterly' })
    expect(result).toMatchObject({ matched: 2, added: 1, errors: [] })
    expect(requests('FindItem').some((entry) => entry.body.includes('<m:QueryString>quarterly</m:QueryString>') && entry.body.includes(projects.id))).toBe(true)
    expect(state(recent)).toBe('full')
    expect(state(old)).toBe('headers')
    expect(database.offline.messageRow(ACCOUNT, exchangeMessageId(old.id))).toMatchObject({ remoteFolderId: projects.id, remoteUid: old.id, labelIds: [`folder:${projects.id}`] })
    expect(database.listThreads({ folder: 'all', serverSearchId: result.searchId }).items.map((thread) => thread.subject).sort()).toEqual(['Budget archive', 'Budget now'])
    // The match opens like any header-only message, and the next sync keeps it although it is outside the window.
    const opened = await commands.annotateThread(ACCOUNT, database.getThread(ACCOUNT, exchangeThreadId(old.conversationId, old.id)))
    expect(opened.messages[0].text).toContain('quarterly as well')
    await sync()
    expect(database.hasMessage(ACCOUNT, exchangeMessageId(old.id))).toBe(true)

    server.failNext('FindItem', 'ErrorInternalServerError')
    expect((await commands.serverSearch({ accountIds: [ACCOUNT], query: 'quarterly' })).errors).toEqual([{ accountId: ACCOUNT, message: expect.any(String) }])
  })

  it('an interrupted pass keeps its checkpoints and queue, leaves no partial original, and resumes', async () => {
    const { database, server, deps, sync, id, state, requests, providerState } = await setup()
    const inbox = server.folder('inbox')
    const item = server.addMessage(inbox.id, { subject: 'Cut off', received: daysAgo(1) })
    database.offline.setAccountPolicy(ACCOUNT, { downloadMode: 'full', window: { unit: 'days', amount: 30 } })
    // Stopped (as if Aerio quit) after the folders were listed, before the first download.
    await expect(sync({ checkpoint: async () => { if (database.pendingMessageIds(ACCOUNT, 1).length && requests('SyncFolderItems').length >= 5) throw new Error('stopped') } })).rejects.toThrow('stopped')
    expect(database.hasMessage(ACCOUNT, id(item))).toBe(false)
    expect(database.pendingMessageIds(ACCOUNT, 5).map((entry) => entry.id)).toEqual([id(item)])
    expect(providerState().folders[inbox.id]).toMatchObject({ syncState: expect.any(String), windowStart: expect.any(String) })

    // The connection drops while the original is being written: nothing half-written is kept.
    const path = database.rawPath(ACCOUNT, id(item))
    let failed = false
    const flaky: OfflineDownloadDeps = {
      database,
      storeRaw: async (accountId, message) => {
        if (failed) return deps.storeRaw(accountId, message)
        failed = true
        return commitDownloadedRaw(path, message.raw.subarray(0, 20), async () => { throw new Error('connection reset') })
      }
    }
    const before = server.log.length
    await expect(sync({ deps: flaky, checkpoint: async () => { if (failed) throw new Error('stopped') } })).rejects.toThrow('stopped')
    expect(existsSync(path)).toBe(false)
    expect(existsSync(`${path}.partial`)).toBe(false)
    expect(database.hasMessage(ACCOUNT, id(item))).toBe(false)
    expect(database.pendingMessageIds(ACCOUNT, 5).map((entry) => entry.id)).toEqual([id(item)])
    // The resumed pass continued from the saved folder state instead of listing the Inbox from the start.
    expect(requests('SyncFolderItems', before).filter((entry) => entry.body.includes(inbox.id)).every((entry) => entry.body.includes('<m:SyncState>'))).toBe(true)

    await sync()
    expect(state(item)).toBe('full')
    expect(existsSync(path)).toBe(true)
    expect(existsSync(`${path}.partial`)).toBe(false)
    expect(database.pendingMessageIds(ACCOUNT, 5)).toEqual([])
  })
})
