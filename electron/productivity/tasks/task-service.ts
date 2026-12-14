import type { MailAccountSummary } from '@shared/types/mail-types'
import type { ProviderTaskInput, TaskAccountState, TaskEntity, TaskFieldPatch, TaskLocalMetadata, TaskProvider, TaskProviderConnector, TaskResolution, TaskSnapshot } from '@shared/types/task-provider-types'
import { emitComponents, parseVTodos, replaceUid } from '@shared/formats/vtodo'

/** The UID a connected task exports with when the provider stores none: stable per provider task. */
export const connectedTaskUid = (entity: Pick<TaskEntity, 'id' | 'provider' | 'remote'>) => `${entity.remote?.remoteId ?? entity.id}@${entity.provider}.tasks.aerio`
const replaceSourceUid = (source: string, uid: string) => {
  const calendar = parseVTodos(source).calendars[0]
  replaceUid(calendar, uid)
  return emitComponents([calendar])
}
import { TaskStore } from './task-store'
import { TaskSyncEngine } from './task-sync-engine'
import type { TaskBackup } from './task-backup'
import type { TaskReminderCandidate } from './task-reminders'

/** A mail account, or a CalDAV account presented with provider `dav` (E45). */
export type TaskServiceAccount = Omit<MailAccountSummary, 'provider'> & { provider: MailAccountSummary['provider'] | 'dav' }

interface TaskServiceOptions {
  accounts: () => Promise<TaskServiceAccount[]>
  access: (accountId: string, provider: TaskProvider) => { read: boolean; write: boolean }
  connector: (accountId: string, provider: TaskProvider) => TaskProviderConnector
  online: () => boolean
  changed: (snapshot: TaskSnapshot) => void
}

export class TaskService {
  private accounts: TaskServiceAccount[] = []
  private states = new Map<string, Pick<TaskAccountState, 'phase' | 'error'>>()
  private disabled = new Set<string>()
  private writeRefreshBlocked = new Set<string>()
  private pending: Promise<unknown> = Promise.resolve()
  private closing = false
  private engine: TaskSyncEngine

  constructor(private readonly store: TaskStore, private readonly options: TaskServiceOptions) {
    this.engine = new TaskSyncEngine(store, {
      online: () => !this.closing && options.online(),
      connector: (id, provider) => this.provider(id) === provider && this.available(id) && !this.writeRefreshBlocked.has(id) && options.access(id, provider).write ? options.connector(id, provider) : undefined,
      changed: () => this.emit()
    })
  }

  private available(id: string) {
    const account = this.accounts.find((item) => item.id === id)
    return !this.closing && Boolean(this.provider(id)) && account && !account.archived && account.syncEnabled && !this.disabled.has(id) && account.status !== 'needs-auth' && account.status !== 'error'
  }

  private provider(id: string): TaskProvider | undefined {
    const provider = this.accounts.find((account) => account.id === id)?.provider
    return provider === 'gmail' || provider === 'microsoft' || provider === 'dav' ? provider : undefined
  }
  private access(id: string) { const provider = this.provider(id); return provider ? this.options.access(id, provider) : { read: false, write: false } }

  private async reload() { this.accounts = await this.options.accounts() }
  private serial<T>(callback: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new Error('Task service is closed'))
    const request = this.pending.then(callback)
    this.pending = request.catch(() => {})
    return request
  }

  private view(): TaskSnapshot {
    const result: TaskSnapshot = { lists: [], tasks: [], remoteTasks: [], operations: [], accounts: [], listOperations: [] }
    const visible = this.accounts.filter((item) => item.provider === 'gmail' || item.provider === 'microsoft' || item.provider === 'dav').map((account) => ({ ...account, recovered: false }))
    for (const account of this.store.cachedAccounts()) if (!visible.some((item) => item.id === account.accountId && item.provider === account.provider)) visible.push({ id: account.accountId, provider: account.provider, email: '', displayName: account.provider === 'gmail' ? 'Recovered Google tasks' : account.provider === 'dav' ? 'Recovered CalDAV tasks' : 'Recovered Microsoft tasks', color: '#6558e8', signature: '', notifications: false, status: 'ready', archived: true, syncEnabled: false, recovered: true })
    for (const account of visible) {
      const provider = account.provider as TaskProvider
      const connected = !account.archived && !this.disabled.has(account.id) && account.syncEnabled
      const access = connected ? this.options.access(account.id, provider) : { read: false, write: false }
      const canRead = connected && access.read
      const canWrite = connected && access.write
      result.accounts.push({ accountId: account.id, provider, canRead, canWrite, archived: account.archived, recovered: account.recovered, syncEnabled: account.syncEnabled, ...(provider === 'dav' && account.displayName ? { name: account.displayName } : {}), ...this.states.get(account.id) ?? (account.status === 'needs-auth' ? { phase: 'error', error: 'needs-consent' } : account.status === 'error' ? { phase: 'error', error: 'sync-failed' } : { phase: 'idle' }) })
      const snapshot = this.store.providerSnapshot(account.id, provider)
      result.lists.push(...snapshot.lists.map((list) => ({ ...list, readOnly: list.readOnly || !canWrite || this.store.listQueue.blocked(list.id) })))
      result.tasks.push(...this.store.entities(account.id, provider))
      result.remoteTasks.push(...snapshot.tasks)
      result.operations.push(...this.store.operations().filter((item) => item.accountId === account.id && item.provider === provider))
      result.listOperations!.push(...this.store.listQueue.operations().filter((item) => item.accountId === account.id && item.provider === provider))
    }
    return result
  }

  private emit() { this.options.changed(this.view()) }
  private async dispatch() {
    if (this.options.online()) {
      const queuedAccounts = new Set([...this.store.operations(), ...this.store.listQueue.operations()].filter((operation) => operation.status === 'queued').map((operation) => operation.accountId))
      for (const id of queuedAccounts) {
        if (!this.available(id) || !this.access(id).write) continue
        const snapshot = this.store.providerSnapshot(id, this.provider(id)!)
        // CalDAV read-only lists come from server privileges, not an app grant, so they never imply a stale cache.
        const stalePermissions = this.provider(id) !== 'dav' && (snapshot.lists.some((list) => list.readOnly) || snapshot.tasks.some((task) => task.readOnly && !task.assigned))
        if (!stalePermissions) { this.writeRefreshBlocked.delete(id); continue }
        // A new write grant does not rewrite cached permission flags. Refresh
        // first, while retaining every queued operation's original revision.
        // A failed read holds the queue rather than manufacturing write failures.
        try { await this.refresh(id, true) }
        catch { this.writeRefreshBlocked.add(id) }
      }
    }
    await this.engine.flush()
  }
  async snapshot() { await this.reload(); return this.view() }
  exportBackup(): Promise<TaskBackup> { return this.serial(async () => this.store.exportBackup()) }
  restoreBackup(value: unknown): Promise<TaskSnapshot> {
    return this.serial(async () => { await this.reload(); this.store.restoreBackup(value); this.states.clear(); this.emit(); return this.view() })
  }

  sync(accountId: string): Promise<TaskSnapshot> {
    return this.serial(async () => {
      await this.reload()
      await this.refresh(accountId, false)
      await this.dispatch()
      return this.view()
    })
  }

  private async refresh(id: string, full: boolean) {
    const provider = this.provider(id)
    if (!provider || !this.available(id) || !this.access(id).read) {
      this.states.set(id, { phase: 'error', error: 'needs-consent' }); this.emit()
      throw new Error('Reconnect this account to enable Tasks')
    }
    if (!this.options.online()) {
      this.states.set(id, { phase: 'error', error: 'offline' }); this.emit()
      throw new Error('Tasks will synchronize when Aerio is online')
    }
    this.states.set(id, { phase: 'syncing' }); this.emit()
    try {
      const connector = this.options.connector(id, provider)
      if (connector.provider !== provider) throw new Error('Task connector belongs to another provider')
      const snapshot = await connector.sync(full ? undefined : this.store.providerSnapshot(id, provider))
      if (!this.available(id)) return
      this.store.replaceProviderSnapshot(id, provider, snapshot)
      this.writeRefreshBlocked.delete(id)
      this.states.set(id, { phase: 'ready' }); this.emit()
    } catch {
      this.states.set(id, { phase: 'error', error: 'sync-failed' }); this.emit()
      throw new Error('Tasks synchronization failed; cached tasks are preserved')
    }
  }

  private writable(accountId: string) {
    const account = this.accounts.find((item) => item.id === accountId)
    // Cached consent permits saving offline intent even when mail reports an
    // authentication/network failure. available() separately gates dispatch.
    if (this.closing || !account || !this.provider(accountId) || account.archived || !account.syncEnabled || this.disabled.has(accountId) || !this.access(accountId).write) throw new Error('Reconnect an active account with Tasks write access')
    return this.provider(accountId)!
  }

  private edit(callback: () => void): Promise<TaskSnapshot> {
    return this.serial(async () => {
      await this.reload()
      callback(); this.emit()
      // Local intent is durable before any network request. Queue processing
      // shares the same serial lane as refresh and explicit reconciliation.
      void this.serial(async () => { await this.reload(); await this.dispatch() }).catch(() => {})
      return this.view()
    })
  }

  create(accountId: string, listId: string, input: ProviderTaskInput, parentId?: string, local?: TaskLocalMetadata) {
    return this.edit(() => { const provider = this.writable(accountId); this.store.create(accountId, provider, listId, input, parentId, local) })
  }
  createList(accountId: string, title: string) { return this.edit(() => { const provider = this.writable(accountId); this.store.listQueue.enqueue(accountId, provider, 'create', title) }) }
  private writableList(listId: string) {
    for (const account of this.accounts) {
      const provider = this.provider(account.id)
      if (!provider) continue
      const list = this.store.providerSnapshot(account.id, provider).lists.find((item) => item.id === listId)
      if (list) { this.writable(account.id); return list }
    }
    throw new Error('Task list not found')
  }
  renameList(listId: string, title: string) { return this.edit(() => { const list = this.writableList(listId); this.store.listQueue.enqueue(list.accountId, list.provider, 'update', title, listId) }) }
  deleteList(listId: string) { return this.edit(() => { const list = this.writableList(listId); this.store.listQueue.enqueue(list.accountId, list.provider, 'delete', undefined, listId) }) }
  resolveList(id: string, resolution: TaskResolution): Promise<TaskSnapshot> {
    return this.serial(async () => {
      await this.reload()
      const operation = this.store.listQueue.operations().find((item) => item.id === id)
      if (!operation) throw new Error('Task list change not found')
      if (this.writable(operation.accountId) !== operation.provider) throw new Error('This list change belongs to another provider')
      if (resolution?.action !== 'discard') await this.refresh(operation.accountId, true)
      this.writable(operation.accountId)
      this.store.listQueue.resolve(id, resolution); this.emit()
      await this.dispatch()
      return this.view()
    })
  }
  update(id: string, patch: TaskFieldPatch, local?: TaskLocalMetadata) { return this.edit(() => { this.writableEntity(id); this.store.update(id, patch, Date.now(), local) }) }
  delete(id: string) { return this.edit(() => { this.writableEntity(id); this.store.delete(id) }) }
  move(id: string, parentId?: string) { return this.edit(() => { this.writableEntity(id); this.store.move(id, parentId) }) }
  setLocal(id: string, local: TaskLocalMetadata) { return this.edit(() => { this.writableEntity(id); this.store.setLocal(id, local) }) }
  undo(id: string) { return this.edit(() => { this.writableOperation(id); this.store.undo(id) }) }
  private writableEntity(id: string) {
    const task = this.store.entity(id)
    if (!task) throw new Error('Task not found')
    if (this.writable(task.accountId) !== task.provider) throw new Error('This task belongs to another provider')
  }
  private writableOperation(id: string) {
    const operation = this.store.operations().find((item) => item.id === id)
    if (!operation) throw new Error('Task operation not found')
    if (this.writable(operation.accountId) !== operation.provider) throw new Error('This task change belongs to another provider')
    return operation
  }

  resolve(id: string, resolution: TaskResolution): Promise<TaskSnapshot> {
    return this.serial(async () => {
      if (!resolution || !['discard', 'retry', 'accept'].includes(resolution.action)) throw new Error('Invalid task resolution')
      await this.reload()
      const operation = this.writableOperation(id)
      // Full refresh, rather than an incremental result, establishes absence
      // for deletion reconciliation and provides candidates for lost creates.
      if (resolution.action !== 'discard') await this.refresh(operation.accountId, true)
      this.writable(operation.accountId)
      this.store.resolve(id, resolution); this.emit()
      await this.dispatch()
      return this.view()
    })
  }

  /**
   * Immediate native attachment changes (Microsoft To Do, E44). They are not queued: the account
   * must be online and the task must have no unsent or unresolved edits, because the provider
   * revision changes and is stored from the re-read task.
   */
  nativeAttachment(id: string, change: { kind: 'add'; file: { name: string; contentType?: string; bytes: Uint8Array } } | { kind: 'remove'; attachmentId: string }): Promise<TaskSnapshot> {
    return this.serial(async () => {
      await this.reload()
      const { task, connector } = this.nativeAttachmentTarget(id, true)
      if (this.store.hasPendingChanges(id)) throw new Error('Wait for this task\'s pending changes to synchronize first')
      const result = change.kind === 'add' ? await connector.addAttachment!(task.remote!, change.file) : await connector.deleteAttachment!(task.remote!, change.attachmentId)
      this.store.replaceRemoteTask(result)
      this.emit()
      return this.view()
    })
  }

  readNativeAttachment(id: string, attachmentId: string): Promise<{ name: string; bytes: Uint8Array }> {
    return this.serial(async () => {
      await this.reload()
      const { task, connector } = this.nativeAttachmentTarget(id, false)
      const attachment = task.remote!.native?.attachments?.find((item) => item.id === attachmentId)
      if (!attachment) throw new Error('That attachment is no longer on this task')
      return { name: attachment.name, bytes: await connector.readAttachment!(task.remote!, attachmentId) }
    })
  }

  private nativeAttachmentTarget(id: string, write: boolean) {
    const task = this.store.entity(id)
    if (!task?.remote) throw new Error('Save and synchronize this task before changing its attachments')
    if (task.provider !== 'microsoft' || task.remote.kind === 'checklist') throw new Error('This task does not support provider attachments')
    if (write) this.writable(task.accountId)
    if (!this.available(task.accountId) || !this.access(task.accountId)[write ? 'write' : 'read']) throw new Error('Reconnect this account to use task attachments')
    if (!this.options.online()) throw new Error('Task attachments need a network connection')
    if (write && (task.remote.readOnly || task.remote.assigned)) throw new Error('This task is read-only')
    const connector = this.options.connector(task.accountId, task.provider)
    if (connector.provider !== task.provider || !connector.addAttachment || !connector.deleteAttachment || !connector.readAttachment) throw new Error('This task does not support provider attachments')
    return { task, connector }
  }

  /** Local-overlay attachment paths in the connected-task store, for managed-file cleanup. */
  referencedAttachmentPaths() { return this.store.localAttachmentPaths() }

  /**
   * Reminders for connected tasks in active accounts: Microsoft's native reminder, otherwise the
   * local overlay. Archived and recovered caches do not remind.
   */
  reminderCandidates(): TaskReminderCandidate[] {
    const candidates: TaskReminderCandidate[] = []
    for (const account of this.store.cachedAccounts()) {
      const known = this.accounts.find((item) => item.id === account.accountId && item.provider === account.provider)
      if (!known || known.archived || this.disabled.has(account.accountId)) continue
      for (const task of this.store.entities(account.accountId, account.provider)) {
        const reminder = task.provider === 'gmail' ? task.local.extended?.reminder : task.fields.native?.reminder ?? undefined
        if (reminder) candidates.push({ source: 'connected', taskId: task.id, title: task.fields.title, reminder, completed: task.fields.completed })
      }
    }
    return candidates
  }

  /**
   * Imports .ics tasks into a connected list through the offline queue (E45). Duplicates are matched by
   * UID: CalDAV stores it; for Google and Microsoft Aerio remembers the UID each import used.
   */
  importTasks(listId: string, items: { uid: string; parentUid?: string; build(provider: TaskProvider): { input: ProviderTaskInput; local: TaskLocalMetadata } }[], mode: 'skip' | 'replace' | 'copy', newUid: () => string): Promise<{ created: number; replaced: number; skipped: number; failures: string[]; snapshot: TaskSnapshot }> {
    return this.serial(async () => {
      await this.reload()
      const list = this.writableList(listId)
      const provider = list.provider
      const existing = this.listUids(list.accountId, provider, listId)
      const created = new Map<string, string>()
      let replaced = 0, skipped = 0, count = 0
      // Parents first, so subtasks can refer to them.
      const pending = [...items]
      const ordered: typeof items = []
      while (pending.length) {
        const index = pending.findIndex((item) => !item.parentUid || !pending.some((other) => other !== item && other.uid === item.parentUid))
        ordered.push(...pending.splice(index < 0 ? 0 : index, 1))
      }
      const failures: string[] = []
      for (const item of ordered) try {
        const duplicate = existing.get(item.uid)
        if (duplicate && mode === 'skip') { skipped++; continue }
        const { input, local } = item.build(provider)
        if (duplicate && mode === 'replace') {
          const { native, ...fields } = input
          const patch: TaskFieldPatch = { ...fields, notes: fields.notes ?? null, due: fields.due ?? null }
          if (native && provider !== 'gmail') { const { caldav: _source, ...rest } = native; patch.native = rest }
          this.store.update(duplicate, patch, Date.now(), local)
          replaced++
          continue
        }
        let uid = item.uid
        if (duplicate || created.has(uid)) {
          uid = newUid()
          if (input.native?.caldav) input.native = { ...input.native, caldav: { uid, source: input.native.caldav.source && replaceSourceUid(input.native.caldav.source, uid) } }
        }
        const parentId = item.parentUid ? created.get(item.parentUid) ?? existing.get(item.parentUid) : undefined
        const parent = parentId ? this.store.entity(parentId) : undefined
        const usableParent = parent && parent.listId === listId && (provider !== 'microsoft') ? parentId : undefined
        const { entity } = this.store.create(list.accountId, provider, listId, input, usableParent, local)
        if (provider !== 'dav') this.store.linkImportedUid(entity.id, list.accountId, uid)
        created.set(item.uid, entity.id)
        count++
      } catch (error) {
        // One unusable task (read-only duplicate, invalid field) does not stop the rest of the import.
        failures.push(error instanceof Error ? error.message : 'A task could not be imported')
      }
      this.emit()
      void this.serial(async () => { await this.reload(); await this.dispatch() }).catch(() => {})
      return { created: count, replaced, skipped, failures, snapshot: this.view() }
    })
  }

  /** Task UIDs in a connected list, mapped to entity ids (E45). */
  private listUids(accountId: string, provider: TaskProvider, listId: string) {
    const imported = this.store.importedUids(accountId)
    const uids = new Map<string, string>()
    for (const entity of this.store.entities(accountId, provider).filter((item) => item.listId === listId)) {
      const uid = provider === 'dav' ? entity.remote?.native?.caldav?.uid ?? entity.fields.native?.caldav?.uid : imported.get(entity.id)
      uids.set(uid ?? connectedTaskUid(entity), entity.id)
    }
    return uids
  }

  /** UIDs from `uids` already present in a connected list. */
  async duplicateUids(listId: string, uids: string[]) {
    await this.reload()
    const list = this.store.cachedAccounts().flatMap((account) => this.store.providerSnapshot(account.accountId, account.provider).lists).find((item) => item.id === listId)
    if (!list) throw new Error('Task list not found')
    const known = this.listUids(list.accountId, list.provider, listId)
    return uids.filter((uid) => known.has(uid))
  }

  /** A connected list and its visible tasks with their iCalendar UIDs, for .ics export (E45). */
  async exportList(listId: string) {
    await this.reload()
    const list = this.store.cachedAccounts().flatMap((account) => this.store.providerSnapshot(account.accountId, account.provider).lists).find((item) => item.id === listId)
    if (!list) throw new Error('Task list not found')
    const imported = this.store.importedUids(list.accountId)
    const entities = this.store.entities(list.accountId, list.provider).filter((entity) => entity.listId === listId)
    return { list, entities, uid: (entity: TaskEntity) => (list.provider === 'dav' ? entity.remote?.native?.caldav?.uid ?? entity.fields.native?.caldav?.uid : imported.get(entity.id)) ?? connectedTaskUid(entity) }
  }

  async flush() { return this.serial(async () => { await this.reload(); await this.dispatch() }) }
  async poll() {
    return this.serial(async () => {
      await this.reload()
      if (!this.options.online()) return
      for (const account of this.accounts) {
        if (!this.available(account.id) || !this.access(account.id).read) continue
        try { await this.refresh(account.id, false) } catch { /* Keep other account refreshes independent. */ }
      }
      await this.dispatch()
    })
  }
  async stopAccount(id: string) { this.disabled.add(id); await this.pending; this.emit() }
  async removeAccount(id: string) { await this.stopAccount(id); this.store.removeAccount(id); await this.reload(); this.emit() }
  accountChanged() { return this.serial(async () => { await this.reload(); this.emit() }) }
  resumeAccount(id: string) {
    this.disabled.delete(id)
    void this.accountChanged().catch(() => {})
  }
  async close() { this.closing = true; await this.pending; this.store.close() }
}
