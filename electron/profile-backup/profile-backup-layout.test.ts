import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { MailDatabase } from '../mail/store/database'
import { MailTemplateStore } from '../mail/compose/template-store'
import { ProductivityStore } from '../productivity/store'
import { DavStore, RESTORED_DAV_MESSAGE, RESTORED_DAV_WRITE_MESSAGE } from '../productivity/dav/dav-store'
import { DuplicateCleanupStore } from '../productivity/duplicate-cleanup-store'
import { TaskStore } from '../productivity/tasks/task-store'
import { MeetingLinkStore } from '../productivity/meetings/meeting-link-store'
import { hashMcpToken, McpAutomationStore } from '../mcp/store'
import { TaskReminderService } from '../productivity/tasks/task-reminders'
import { applyPendingProfileRestore, createProfileBackup, previewProfileBackup, stageProfileRestore } from './profile-backup'
import { PROFILE_BACKUP_LAYOUT, RESTORED_ACCOUNT_MESSAGE, RESTORED_MERGE_HOLD_MESSAGE, RESTORED_SEND_HOLD_MESSAGE } from './profile-backup-layout'

const directories: string[] = []
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) })
const temporary = (name: string) => { const directory = mkdtempSync(join(tmpdir(), `aerio-profile-layout-${name}-`)); directories.push(directory); return directory }

const account = { id: 'account-1', provider: 'gmail' as const, email: 'person@example.com', displayName: 'Person', color: '#6558e8', status: 'ready' as const, archived: false, signature: '', notifications: true, syncEnabled: true }
const draft = (id: string) => ({ id, accountId: 'account-1', to: ['ada@example.com'], cc: [], bcc: [], subject: id, text: `Body ${id}`, attachmentPaths: [] })
const future = () => new Date(Date.now() + 86_400_000).toISOString()

function preferences(profile: string, withLock = true) {
  const db = new DatabaseSync(join(profile, 'aerio-state.sqlite'))
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS app_preferences (id INTEGER PRIMARY KEY CHECK (id = 1), schema_version INTEGER NOT NULL, payload TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS app_lock (id INTEGER PRIMARY KEY CHECK (id = 1), salt TEXT NOT NULL, verifier TEXT NOT NULL, updated_at TEXT NOT NULL)`)
  db.prepare('INSERT OR REPLACE INTO app_preferences VALUES(1,1,?,?)').run(JSON.stringify({ settings: { theme: 'dark' } }), '2026-10-01T00:00:00Z')
  if (withLock) db.prepare('INSERT OR REPLACE INTO app_lock VALUES(1,?,?,?)').run('old-salt', 'old-verifier-value', '2026-10-01T00:00:00Z')
  db.close()
}

function makeProfile() {
  const profile = temporary('live')
  preferences(profile)
  const mail = new MailDatabase(join(profile, 'aerio.sqlite'), join(profile, 'mail'))
  mail.upsertAccount(account)
  const rawPath = join(profile, 'mail', 'account-1', 'me', 'message-1.eml')
  mkdirSync(join(profile, 'mail', 'account-1', 'me'), { recursive: true })
  writeFileSync(rawPath, 'From: ada@example.com\r\n\r\nHello')
  mail.upsertMessage({
    accountId: 'account-1', id: 'message-1', threadId: 'thread-1', historyId: '1', internalDate: '2026-09-01T10:00:00.000Z', fromName: 'Ada', fromEmail: 'ada@example.com',
    to: ['person@example.com'], cc: [], subject: 'Hello', messageIdHeader: '<m1@example.com>', references: [], snippet: 'Hello', text: 'Hello', html: '<p>Hello</p>',
    labelIds: ['INBOX'], sizeEstimate: 10, rawPath, attachments: []
  })
  mail.saveDraft(draft('local-draft'))
  mail.saveDraft(draft('scheduled'), { status: 'scheduled', deliveryAt: future() })
  mail.saveDraft(draft('undo-window'), { status: 'send-pending', deliveryAt: new Date(Date.now() - 1_000).toISOString() })
  mail.saveDraft(draft('outbox'), { status: 'queued' })
  mail.applyLocalAction({ accountId: 'account-1', threadIds: ['thread-1'], action: 'star' })
  mail.saveRule({ accountId: 'account-1', name: 'Star Ada', enabled: true, match: 'all', conditions: [{ field: 'from', operator: 'contains', value: 'ada' }], actions: [{ action: 'star' }] })
  mail.close()
  const templates = new MailTemplateStore(join(profile, 'mail-templates.sqlite'), join(profile, 'template-attachments'))
  templates.save({ kind: 'template', name: 'Greeting', subject: 'Hi', html: '<p>Hi</p>', attachments: [] })
  templates.close()
  const productivity = new ProductivityStore(join(profile, 'productivity.sqlite'))
  productivity.saveLocal({ tasks: [{ id: 'task', listId: 'Work', title: 'Task', priority: 'normal', completed: false, subtasks: [] }], notes: [], contacts: [] })
  productivity.close()
  const duplicates = new DuplicateCleanupStore(join(profile, 'productivity.sqlite'))
  duplicates.saveDismissal({ id: 'group-1', kind: 'task', itemIds: ['local-task:a', 'local-task:b'], titles: ['Task', 'Task'], createdAt: '2026-10-01T00:00:00.000Z' })
  duplicates.close()
  const tasks = new TaskStore(join(profile, 'provider-tasks.sqlite'))
  const list = { id: 'account-1:list', accountId: 'account-1', provider: 'gmail' as const, remoteId: 'list', title: 'Work', readOnly: false }
  tasks.replaceProviderSnapshot('account-1', 'gmail', { lists: [list], tasks: [{ id: 'account-1:list:t', accountId: 'account-1', provider: 'gmail', remoteId: 't', listId: list.id, remoteListId: 'list', title: 'Remote', completed: false, revision: 'v1', readOnly: false }], checkpoints: { [list.id]: '2026-10-01T00:00:00Z' } })
  tasks.update(tasks.entities('account-1', 'gmail')[0].id, { title: 'Changed offline' })
  tasks.close()
  writeFileSync(join(profile, 'oauth-vault.dat'), 'encrypted-refresh-token')
  writeFileSync(join(profile, 'openpgp-keyring.dat'), 'wrapped-openpgp-keys')
  writeFileSync(join(profile, 'smime-certificates.dat'), 'wrapped-smime-keys')
  writeFileSync(join(profile, 'meeting-host-vault.dat'), 'encrypted-zoom-token')
  const links = new MeetingLinkStore(join(profile, 'productivity.sqlite'))
  links.begin('0123456789abcdef', 'zoom', { requestId: '0123456789abcdef', title: 'Planning', start: '2026-03-02T14:00:00Z', end: '2026-03-02T15:00:00Z' })
  links.created('0123456789abcdef', { provider: 'zoom', meetingId: '1', joinUrl: 'https://zoom.us/j/1' }, { requestId: '0123456789abcdef', title: 'Planning', start: '2026-03-02T14:00:00Z', end: '2026-03-02T15:00:00Z' })
  links.close()
  return profile
}

const backupOf = (profile: string) => createProfileBackup({ userData: profile, directory: temporary('target'), layout: PROFILE_BACKUP_LAYOUT, appVersion: '0.6.0', trigger: 'scheduled' })

describe('full profile layout', () => {
  it('backs up mail, drafts, queued work, rules, templates, local modules, and preferences without credentials', async () => {
    const profile = makeProfile()
    const { path } = await backupOf(profile)
    expect(readFileSync(join(path, 'data', 'aerio-state.sqlite')).includes('old-verifier-value')).toBe(false)
    expect(existsSync(join(path, 'data', 'oauth-vault.dat'))).toBe(false)
    expect(existsSync(join(path, 'data', 'openpgp-keyring.dat'))).toBe(false)
    expect(existsSync(join(path, 'data', 'smime-certificates.dat'))).toBe(false)
    expect(existsSync(join(path, 'data', 'meeting-host-vault.dat'))).toBe(false)
    const preview = await previewProfileBackup(path, profile, PROFILE_BACKUP_LAYOUT)
    const counts = Object.fromEntries(preview.counts.map((item) => [item.label, item.count]))
    expect(counts).toMatchObject({
      Preferences: 1, 'Mail accounts': 1, 'Cached messages': 1, Drafts: 4, 'Outgoing or scheduled sends': 3, 'Queued mail changes': 1, 'Mail rules': 1,
      'Mail templates and snippets': 1, 'Local tasks': 1, 'Connected tasks': 1, 'Pending connected task changes': 1,
      'Duplicate cleanup history and "Not duplicates" decisions': 1
    })
    expect(preview).toMatchObject({ heldSends: 3, heldTaskWrites: 1, accountsToReauthorize: 1, trigger: 'scheduled' })
    expect(preview.warnings.join('\n')).toContain('3 outgoing or scheduled messages will be held for review')
  })

  it('restores with sends held, accounts reauthorizing, task writes under review, and this device’s app lock kept', async () => {
    const profile = makeProfile()
    const { path } = await backupOf(profile)
    // Change the device after the backup: new app lock, sent draft, new vault.
    preferences(profile)
    const live = new DatabaseSync(join(profile, 'aerio-state.sqlite'))
    live.prepare('UPDATE app_lock SET salt=?,verifier=? WHERE id=1').run('new-salt', 'new-verifier')
    live.close()

    const report = await stageProfileRestore({ backupPath: path, userData: profile, layout: PROFILE_BACKUP_LAYOUT })
    expect(report).toMatchObject({ heldSends: 3, heldTaskWrites: 1, accountsToReauthorize: 1, rebasedPaths: false })
    expect(applyPendingProfileRestore(profile)).toMatchObject({ status: 'applied' })

    const mail = new MailDatabase(join(profile, 'aerio.sqlite'), join(profile, 'mail'))
    try {
      // Nothing restored is eligible to send by itself, even after the worker reopens the store.
      expect(mail.queuedDrafts()).toEqual([])
      const drafts = Object.fromEntries(mail.listDrafts().map((item) => [item.id, item]))
      for (const id of ['scheduled', 'undo-window', 'outbox']) expect(drafts[id]).toMatchObject({ status: 'failed', error: RESTORED_SEND_HOLD_MESSAGE, deliveryAt: undefined })
      expect(drafts['local-draft'].status).toBe('local')
      expect(mail.listAccounts()[0]).toMatchObject({ status: 'needs-auth', error: RESTORED_ACCOUNT_MESSAGE })
      expect(mail.listRules()).toHaveLength(1)
      expect(mail.rawExists(join(profile, 'mail', 'account-1', 'me', 'message-1.eml'))).toBe(true)
    } finally { mail.close() }
    const state = new DatabaseSync(join(profile, 'aerio-state.sqlite'), { readOnly: true })
    expect(state.prepare('SELECT salt,verifier FROM app_lock').get()).toMatchObject({ salt: 'new-salt', verifier: 'new-verifier' })
    expect(JSON.parse(String((state.prepare('SELECT payload FROM app_preferences').get() as { payload: string }).payload))).toEqual({ settings: { theme: 'dark' } })
    state.close()
    const tasks = new TaskStore(join(profile, 'provider-tasks.sqlite'))
    expect(tasks.operations().map((operation) => [operation.status, operation.error])).toEqual([['review', 'restored-write']])
    tasks.close()
    expect(readFileSync(join(profile, 'oauth-vault.dat'), 'utf8')).toBe('encrypted-refresh-token')
    expect(readFileSync(join(profile, 'openpgp-keyring.dat'), 'utf8')).toBe('wrapped-openpgp-keys')
    expect(readFileSync(join(profile, 'smime-certificates.dat'), 'utf8')).toBe('wrapped-smime-keys')
    expect(readFileSync(join(profile, 'meeting-host-vault.dat'), 'utf8')).toBe('encrypted-zoom-token')
    // Zoom/Webex meeting links travel with the calendar cache, so restored events keep their meetings.
    const links = new MeetingLinkStore(join(profile, 'productivity.sqlite'))
    expect(links.get('0123456789abcdef')).toMatchObject({ state: 'created', meeting: { joinUrl: 'https://zoom.us/j/1' } })
    links.close()
  })

  it('holds every unsent recipient of an unfinished mail merge for review after a restore', async () => {
    const profile = makeProfile()
    const mail = new MailDatabase(join(profile, 'aerio.sqlite'), join(profile, 'mail'))
    const merge = (id: string) => mail.mailMerge.create(id, { accountId: 'account-1', subject: 'Hi', text: 'Hi', attachmentPaths: [], recipients: [{ email: 'a@example.com' }, { email: 'b@example.com' }, { email: 'c@example.com' }], limits: { perMinute: 60, dailyCap: 100 } })
    merge('running')
    mail.mailMerge.claim('running', 0)
    mail.mailMerge.markSent('running', 0, undefined)
    merge('finished')
    mail.mailMerge.cancel('finished')
    mail.close()
    const { path } = await backupOf(profile)
    expect(Object.fromEntries((await previewProfileBackup(path, profile, PROFILE_BACKUP_LAYOUT)).counts.map((item) => [item.label, item.count]))).toMatchObject({ 'Unfinished mail merges': 1 })

    const report = await stageProfileRestore({ backupPath: path, userData: profile, layout: PROFILE_BACKUP_LAYOUT })
    expect(report.heldSends).toBe(3 + 2)
    applyPendingProfileRestore(profile)
    const restored = new MailDatabase(join(profile, 'aerio.sqlite'), join(profile, 'mail'))
    try {
      expect(restored.mailMerge.get('running')).toMatchObject({ status: 'needs-review', lastError: RESTORED_MERGE_HOLD_MESSAGE, counts: { sent: 1, ambiguous: 2, pending: 0 } })
      expect(restored.mailMerge.get('finished')).toMatchObject({ status: 'cancelled', counts: { cancelled: 3 } })
      expect(restored.mailMerge.dueJobs(new Date(Date.now() + 86_400_000).toISOString())).toEqual([])
    } finally { restored.close() }
  })

  it('backs up external automation choices without client tokens and restores them with the bridge off', async () => {
    const profile = makeProfile()
    const mcp = new McpAutomationStore(join(profile, 'mcp-automation.sqlite'))
    mcp.saveSettings({ enabled: true, capabilities: { write: true, send: true, delete: false }, accountScope: ['account-1'] })
    const { client, token } = mcp.createClient('Claude Desktop')
    mcp.reserveSend(client.id, 'send-key-0001', 'local-draft')
    mcp.close()
    const { path } = await backupOf(profile)
    const copy = readFileSync(join(path, 'data', 'mcp-automation.sqlite'))
    expect(copy.includes(hashMcpToken(token))).toBe(false)
    expect(copy.includes(token)).toBe(false)
    expect(Object.fromEntries((await previewProfileBackup(path, profile, PROFILE_BACKUP_LAYOUT)).counts.map((item) => [item.label, item.count]))).toMatchObject({ 'External automation settings': 1 })

    await stageProfileRestore({ backupPath: path, userData: profile, layout: PROFILE_BACKUP_LAYOUT })
    applyPendingProfileRestore(profile)
    const restored = new McpAutomationStore(join(profile, 'mcp-automation.sqlite'))
    try {
      expect(restored.settings()).toEqual({ enabled: false, capabilities: { write: true, send: true, delete: false }, accountScope: ['account-1'] })
      expect(restored.listClients()).toEqual([])
      expect(restored.authenticate(token)).toBeUndefined()
    } finally { restored.close() }
  })

  it('carries POP3 settings and UIDL checkpoints, so a restored account asks for its password but never downloads twice', async () => {
    const profile = makeProfile()
    const mail = new MailDatabase(join(profile, 'aerio.sqlite'), join(profile, 'mail'))
    mail.upsertAccount({ ...account, id: 'pop3-1', provider: 'pop3', email: 'pop@example.com' })
    const server = { username: 'pop', pop3Host: 'pop.example.com', pop3Port: 995, pop3Security: 'tls' as const, smtpHost: 'smtp.example.com', smtpPort: 465, smtpSecurity: 'tls' as const }
    mail.pop3.saveSettings('pop3-1', { server, retention: { leaveOnServer: true, deleteAfterDays: 7, removeWhenDeleted: false }, destination: { kind: 'account' } })
    mail.pop3.recordStored('pop3-1', 'uidl-1', { messageAccountId: 'pop3-1', messageId: 'm1', size: 10 })
    mail.close()
    const { path } = await backupOf(profile)
    expect(Object.fromEntries((await previewProfileBackup(path, profile, PROFILE_BACKUP_LAYOUT)).counts.map((item) => [item.label, item.count]))).toMatchObject({ 'POP3 download checkpoints': 1 })
    await stageProfileRestore({ backupPath: path, userData: profile, layout: PROFILE_BACKUP_LAYOUT })
    applyPendingProfileRestore(profile)
    const restored = new MailDatabase(join(profile, 'aerio.sqlite'), join(profile, 'mail'))
    try {
      expect(restored.getAccount('pop3-1')).toMatchObject({ status: 'needs-auth' })
      expect(restored.pop3.settings('pop3-1')).toMatchObject({ server, retention: { deleteAfterDays: 7 } })
      expect(JSON.stringify(restored.pop3.settings('pop3-1'))).not.toContain('password')
      expect(restored.pop3.row('pop3-1', 'uidl-1')).toMatchObject({ state: 'stored', messageId: 'm1' })
    } finally { restored.close() }
  })

  it('does not restore an app lock from the backup onto a device without one', async () => {
    const profile = makeProfile()
    const { path } = await backupOf(profile)
    const live = new DatabaseSync(join(profile, 'aerio-state.sqlite'))
    live.exec('DELETE FROM app_lock')
    live.close()
    await stageProfileRestore({ backupPath: path, userData: profile, layout: PROFILE_BACKUP_LAYOUT })
    applyPendingProfileRestore(profile)
    const state = new DatabaseSync(join(profile, 'aerio-state.sqlite'), { readOnly: true })
    expect(state.prepare('SELECT COUNT(*) count FROM app_lock').get()).toMatchObject({ count: 0 })
    state.close()
  })

  it('migrates an older-format mail database in staging and still holds its queued sends', async () => {
    const profile = temporary('legacy')
    // A pre-delivery-time schema: no delivery_at/send options, folder journal, receipts, or reply watches.
    const legacy = new DatabaseSync(join(profile, 'aerio.sqlite'))
    legacy.exec(`
      CREATE TABLE gmail_accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL, avatar_url TEXT, color TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'connecting', archived INTEGER NOT NULL DEFAULT 0, history_id TEXT, last_sync_at TEXT, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE gmail_drafts (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, gmail_draft_id TEXT, thread_id TEXT, in_reply_to TEXT, references_json TEXT NOT NULL DEFAULT '[]', to_json TEXT NOT NULL DEFAULT '[]', cc_json TEXT NOT NULL DEFAULT '[]', bcc_json TEXT NOT NULL DEFAULT '[]', subject TEXT NOT NULL DEFAULT '', body_text TEXT NOT NULL DEFAULT '', body_html TEXT, attachment_paths_json TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'local', error TEXT, updated_at TEXT NOT NULL);
      INSERT INTO gmail_accounts VALUES('legacy','old@example.com','Old','', '#123456','ready',0,NULL,NULL,NULL,'2025-01-01','2025-01-01');
      INSERT INTO gmail_drafts(id,account_id,subject,status,updated_at) VALUES('old-outbox','legacy','Queued long ago','queued','2025-01-01T00:00:00Z');
    `)
    legacy.close()
    const { path } = await backupOf(profile)
    const preview = await previewProfileBackup(path, profile, PROFILE_BACKUP_LAYOUT)
    expect(preview.heldSends).toBe(1)
    const restoreTarget = temporary('restore-target')
    const report = await stageProfileRestore({ backupPath: path, userData: restoreTarget, layout: PROFILE_BACKUP_LAYOUT })
    expect(report).toMatchObject({ heldSends: 1, accountsToReauthorize: 1, rebasedPaths: true })
    applyPendingProfileRestore(restoreTarget)
    const mail = new MailDatabase(join(restoreTarget, 'aerio.sqlite'), join(restoreTarget, 'mail'))
    try {
      expect(mail.queuedDrafts()).toEqual([])
      expect(mail.listDrafts()[0]).toMatchObject({ id: 'old-outbox', status: 'failed', error: RESTORED_SEND_HOLD_MESSAGE })
      expect(mail.listAccounts()[0]).toMatchObject({ provider: 'gmail', status: 'needs-auth', syncEnabled: true })
    } finally { mail.close() }
    // Databases that did not exist in the old profile are created empty and remain openable.
    const productivity = new ProductivityStore(join(restoreTarget, 'productivity.sqlite'))
    expect(productivity.localSnapshot().tasks).toEqual([])
    productivity.close()
  })

  it('backs up CalDAV/CardDAV state without the app-password vault and holds restored writes', async () => {
    const profile = makeProfile()
    const dav = new DavStore(join(profile, 'dav.sqlite'))
    dav.saveAccount({ id: 'dav-1', preset: 'fastmail', name: 'Fastmail', username: 'ada@example.com', serverUrl: 'https://caldav.fastmail.com/', calendarRoots: [], contactsRoots: [], status: 'ready' })
    dav.saveOperation({ id: 'op-1', accountId: 'dav-1', collectionId: 'c', href: 'https://caldav.fastmail.com/x.ics', kind: 'event', action: 'create', data: 'BEGIN:VCALENDAR', status: 'queued', attempts: 0, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z' })
    // CalDAV tasks (E45): the VTODO cache lives in dav.sqlite and the task queue in provider-tasks.sqlite.
    const todo = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VTODO', 'UID:t', 'SUMMARY:Cached todo', 'X-KEEP:1', 'END:VTODO', 'END:VCALENDAR', ''].join('\r\n')
    const taskCalendar = { id: 'dav-1:tasks', accountId: 'dav-1', url: 'https://caldav.fastmail.com/tasks/', kind: 'calendar' as const, name: 'Tasks', color: '#000000', components: ['VTODO'], readOnly: false, shared: false, enabled: true, supportsSyncCollection: true, syncMode: 'sync-collection' as const, syncToken: 'token-1' }
    dav.saveCollection(taskCalendar)
    dav.applyChanges(taskCalendar, [{ href: 'https://caldav.fastmail.com/tasks/t.ics', etag: '"e1"', data: todo }], [])
    dav.close()
    const tasks = new TaskStore(join(profile, 'provider-tasks.sqlite'))
    tasks.replaceProviderSnapshot('dav-1', 'dav', {
      lists: [{ id: taskCalendar.id, accountId: 'dav-1', provider: 'dav', remoteId: taskCalendar.url, title: 'Tasks', revision: 'token-1', readOnly: false }],
      tasks: [{ id: 'dav-1:tasks:todo:1', accountId: 'dav-1', provider: 'dav', remoteId: 'https://caldav.fastmail.com/tasks/t.ics', listId: taskCalendar.id, remoteListId: taskCalendar.url, title: 'Cached todo', completed: false, revision: '"e1"', readOnly: false, native: { priority: 'normal', status: 'notStarted', categories: [], caldav: { uid: 't', preserved: ['X-KEEP'] } } }],
      checkpoints: {}
    })
    tasks.update(tasks.entities('dav-1', 'dav')[0].id, { title: 'Offline CalDAV edit', native: { percentComplete: 30 } })
    tasks.close()
    writeFileSync(join(profile, 'dav-credentials.dat'), 'sealed-app-password')
    const { path } = await backupOf(profile)
    expect(existsSync(join(path, 'data', 'dav-credentials.dat'))).toBe(false)
    const counts = Object.fromEntries((await previewProfileBackup(path, profile, PROFILE_BACKUP_LAYOUT)).counts.map((item) => [item.label, item.count]))
    expect(counts).toMatchObject({ 'Calendar and contacts accounts (CalDAV/CardDAV)': 1, 'Pending calendar and contact changes': 1 })
    const report = await stageProfileRestore({ backupPath: path, userData: profile, layout: PROFILE_BACKUP_LAYOUT })
    expect(report.accountsToReauthorize).toBe(2)
    applyPendingProfileRestore(profile)
    const restored = new DavStore(join(profile, 'dav.sqlite'))
    try {
      expect(restored.account('dav-1')).toMatchObject({ status: 'needs-auth', error: RESTORED_DAV_MESSAGE })
      expect(restored.operations().map((operation) => [operation.status, operation.error])).toEqual([['held', RESTORED_DAV_WRITE_MESSAGE]])
      expect(restored.resources('dav-1:tasks')[0].data).toContain('X-KEEP:1')
    } finally { restored.close() }
    const restoredTasks = new TaskStore(join(profile, 'provider-tasks.sqlite'))
    try {
      expect(restoredTasks.operations().filter((operation) => operation.provider === 'dav').map((operation) => [operation.status, operation.error, operation.patch.title])).toEqual([['review', 'restored-write', 'Offline CalDAV edit']])
    } finally { restoredTasks.close() }
    expect(readFileSync(join(profile, 'dav-credentials.dat'), 'utf8')).toBe('sealed-app-password')
  })

  it('leaves connected cloud storage accounts, their secrets and upload sessions out of backups', async () => {
    const profile = makeProfile()
    for (const name of ['cloud-storage-accounts.json', 'cloud-storage-credentials.dat', 'cloud-uploads.dat']) writeFileSync(join(profile, name), 'device-only')
    const { path } = await backupOf(profile)
    for (const name of ['cloud-storage-accounts.json', 'cloud-storage-credentials.dat', 'cloud-uploads.dat']) expect(existsSync(join(path, 'data', name))).toBe(false)
  })

  it('backs up task attachments and reminder delivery state so restored reminders do not refire', async () => {
    const profile = makeProfile()
    mkdirSync(join(profile, 'task-attachments'))
    writeFileSync(join(profile, 'task-attachments', 'brief.txt'), 'brief')
    const candidate = { source: 'local' as const, taskId: 'task', title: 'Task', reminder: '2026-10-01T09:00:00.000Z', completed: false }
    const notified: unknown[] = []
    const reminders = (path = profile) => new TaskReminderService({ path: join(path, 'task-reminders.sqlite'), candidates: () => [candidate], notify: (items) => notified.push(...items), changed: () => {}, schedule: () => () => {} })
    const live = reminders()
    live.tick()
    live.dismiss(live.list()[0]?.key ?? '')
    live.close()
    const { path } = await backupOf(profile)
    const preview = await previewProfileBackup(path, profile, PROFILE_BACKUP_LAYOUT)
    expect(preview.counts.find((item) => item.label === 'Task reminders awaiting dismissal')?.count).toBe(0)
    rmSync(join(profile, 'task-attachments'), { recursive: true, force: true })
    rmSync(join(profile, 'task-reminders.sqlite'), { force: true })
    await stageProfileRestore({ backupPath: path, userData: profile, layout: PROFILE_BACKUP_LAYOUT })
    expect(applyPendingProfileRestore(profile)).toMatchObject({ status: 'applied' })
    expect(readFileSync(join(profile, 'task-attachments', 'brief.txt'), 'utf8')).toBe('brief')
    const restored = reminders()
    try {
      restored.tick()
      expect(notified).toHaveLength(1)
      expect(restored.list()).toEqual([])
    } finally { restored.close() }
  })
})
