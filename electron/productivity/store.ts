import { DatabaseSync } from 'node:sqlite'
import type {
  ProductivityModule, ProductivityProvider, ProductivitySnapshot, ProviderProductivityData,
  SyncedCalendar, SyncedCalendarEvent, SyncedContact, SyncedContactGroup
} from '@shared/types/productivity-types'
import type { LocalModuleSnapshot } from '@shared/types/productivity-types'
import type { ContactList } from '@shared/types/types'
import type { ContactAssociation, ContactMergeEntry } from '@shared/types/contact-merge-types'

interface PayloadRow { payload_json: string }

export const CONTACT_MERGE_JOURNAL_LIMIT = 100
interface SyncRow { account_id: string; module: ProductivityModule; phase: 'idle' | 'syncing' | 'ready' | 'error'; last_synced_at: string | null; error: string | null }

export class ProductivityStore {
  private readonly db: DatabaseSync

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS productivity_calendars (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_productivity_calendars_account ON productivity_calendars(account_id);
      CREATE TABLE IF NOT EXISTS productivity_events (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_productivity_events_account ON productivity_events(account_id);
      CREATE TABLE IF NOT EXISTS productivity_contacts (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_productivity_contacts_account ON productivity_contacts(account_id);
      CREATE TABLE IF NOT EXISTS productivity_sync_state (
        account_id TEXT NOT NULL,
        module TEXT NOT NULL CHECK(module IN ('calendar','contacts')),
        phase TEXT NOT NULL CHECK(phase IN ('idle','syncing','ready','error')),
        last_synced_at TEXT,
        error TEXT,
        PRIMARY KEY(account_id, module)
      );
      CREATE TABLE IF NOT EXISTS productivity_sync_checkpoints (
        account_id TEXT NOT NULL,
        checkpoint_key TEXT NOT NULL,
        checkpoint_value TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(account_id, checkpoint_key)
      );
      CREATE TABLE IF NOT EXISTS local_module_state (
        module TEXT PRIMARY KEY CHECK(module IN ('tasks','notes')),
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS local_contacts (
        id TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS local_contact_lists (
        id TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS productivity_contact_groups (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_productivity_contact_groups_account ON productivity_contact_groups(account_id);
      CREATE TABLE IF NOT EXISTS contact_merge_journal (
        id TEXT PRIMARY KEY,
        account_id TEXT,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_contact_merge_journal_created ON contact_merge_journal(created_at DESC);
      CREATE TABLE IF NOT EXISTS contact_associations (
        id TEXT PRIMARY KEY,
        first_owner TEXT NOT NULL,
        second_owner TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `)
  }

  close() {
    this.db.close()
  }

  setSyncing(accountId: string) {
    for (const module of ['calendar', 'contacts'] satisfies ProductivityModule[]) this.setState(accountId, module, 'syncing')
  }

  setError(accountId: string, error: string) {
    for (const module of ['calendar', 'contacts'] satisfies ProductivityModule[]) this.setState(accountId, module, 'error', error)
  }

  removeAccount(accountId: string) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const table of ['productivity_calendars', 'productivity_events', 'productivity_contacts', 'productivity_contact_groups', 'productivity_sync_state', 'productivity_sync_checkpoints', 'contact_merge_journal']) {
        this.db.prepare(`DELETE FROM ${table} WHERE account_id=?`).run(accountId)
      }
      // Links and dismissals that involve the removed account's contacts go with it.
      this.db.prepare('DELETE FROM contact_associations WHERE first_owner=? OR second_owner=?').run(accountId, accountId)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  replaceAccount(accountId: string, provider: ProductivityProvider, data: ProviderProductivityData, checkpoints: Record<string, string> = {}) {
    const timestamp = new Date().toISOString()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const table of ['productivity_calendars', 'productivity_events', 'productivity_contacts']) {
        this.db.prepare(`DELETE FROM ${table} WHERE account_id=?`).run(accountId)
      }
      this.db.prepare('DELETE FROM productivity_sync_checkpoints WHERE account_id=?').run(accountId)
      const insertCalendar = this.db.prepare('INSERT INTO productivity_calendars(id,account_id,provider,payload_json,updated_at) VALUES(?,?,?,?,?)')
      const insertEvent = this.db.prepare('INSERT INTO productivity_events(id,account_id,provider,payload_json,updated_at) VALUES(?,?,?,?,?)')
      const insertContact = this.db.prepare('INSERT INTO productivity_contacts(id,account_id,provider,payload_json,updated_at) VALUES(?,?,?,?,?)')
      for (const calendar of data.calendars) insertCalendar.run(calendar.id, accountId, provider, JSON.stringify(calendar), timestamp)
      for (const event of data.events) insertEvent.run(event.id, accountId, provider, JSON.stringify(event), timestamp)
      for (const contact of data.contacts) insertContact.run(contact.id, accountId, provider, JSON.stringify(contact), timestamp)
      this.replaceContactGroups(accountId, provider, data.contactGroups ?? [], timestamp)
      const insertCheckpoint = this.db.prepare('INSERT INTO productivity_sync_checkpoints(account_id,checkpoint_key,checkpoint_value,updated_at) VALUES(?,?,?,?)')
      for (const [key, value] of Object.entries(checkpoints)) insertCheckpoint.run(accountId, key, value, timestamp)
      for (const module of ['calendar', 'contacts'] satisfies ProductivityModule[]) this.setState(accountId, module, 'ready', undefined, timestamp)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  upsertEvent(event: SyncedCalendarEvent) {
    this.db.prepare(`
      INSERT INTO productivity_events(id,account_id,provider,payload_json,updated_at) VALUES(?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET account_id=excluded.account_id,provider=excluded.provider,payload_json=excluded.payload_json,updated_at=excluded.updated_at
    `).run(event.id, event.accountId, event.provider, JSON.stringify(event), new Date().toISOString())
  }

  deleteEvent(eventId: string) {
    this.db.prepare('DELETE FROM productivity_events WHERE id=?').run(eventId)
  }

  upsertContact(contact: SyncedContact) {
    this.db.prepare(`
      INSERT INTO productivity_contacts(id,account_id,provider,payload_json,updated_at) VALUES(?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET account_id=excluded.account_id,provider=excluded.provider,payload_json=excluded.payload_json,updated_at=excluded.updated_at
    `).run(contact.id, contact.accountId, contact.provider, JSON.stringify(contact), new Date().toISOString())
  }

  deleteContact(contactId: string) {
    this.db.prepare('DELETE FROM productivity_contacts WHERE id=?').run(contactId)
  }

  upsertContactGroup(group: SyncedContactGroup) {
    this.db.prepare(`
      INSERT INTO productivity_contact_groups(id,account_id,provider,payload_json,updated_at) VALUES(?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET account_id=excluded.account_id,provider=excluded.provider,payload_json=excluded.payload_json,updated_at=excluded.updated_at
    `).run(group.id, group.accountId, group.provider, JSON.stringify(group), new Date().toISOString())
  }

  deleteContactGroup(groupId: string) {
    this.db.prepare('DELETE FROM productivity_contact_groups WHERE id=?').run(groupId)
  }

  private replaceContactGroups(accountId: string, provider: ProductivityProvider, groups: SyncedContactGroup[], timestamp: string) {
    this.db.prepare('DELETE FROM productivity_contact_groups WHERE account_id=?').run(accountId)
    const insert = this.db.prepare('INSERT INTO productivity_contact_groups(id,account_id,provider,payload_json,updated_at) VALUES(?,?,?,?,?)')
    for (const group of groups) insert.run(group.id, accountId, provider, JSON.stringify(group), timestamp)
  }

  private contactGroups(accountId?: string) {
    const rows = (accountId
      ? this.db.prepare('SELECT payload_json FROM productivity_contact_groups WHERE account_id=? ORDER BY id').all(accountId)
      : this.db.prepare('SELECT payload_json FROM productivity_contact_groups ORDER BY id').all()) as unknown as PayloadRow[]
    return rows.map((row) => JSON.parse(row.payload_json) as SyncedContactGroup)
  }

  accountData(accountId: string): ProviderProductivityData {
    const read = <T>(table: string) => (this.db.prepare(`SELECT payload_json FROM ${table} WHERE account_id=? ORDER BY updated_at DESC`).all(accountId) as unknown as PayloadRow[])
      .map((row) => JSON.parse(row.payload_json) as T)
    const contactGroups = this.contactGroups(accountId)
    return {
      calendars: read<SyncedCalendar>('productivity_calendars'),
      events: read<SyncedCalendarEvent>('productivity_events'),
      contacts: read<SyncedContact>('productivity_contacts'),
      ...(contactGroups.length ? { contactGroups } : {})
    }
  }

  checkpoints(accountId: string) {
    const rows = this.db.prepare('SELECT checkpoint_key,checkpoint_value FROM productivity_sync_checkpoints WHERE account_id=?').all(accountId) as unknown as { checkpoint_key: string; checkpoint_value: string }[]
    return Object.fromEntries(rows.map((row) => [row.checkpoint_key, row.checkpoint_value]))
  }

  snapshot(): ProductivitySnapshot {
    const read = <T>(table: string) => (this.db.prepare(`SELECT payload_json FROM ${table} ORDER BY updated_at DESC`).all() as unknown as PayloadRow[])
      .map((row) => JSON.parse(row.payload_json) as T)
    const sync = (this.db.prepare('SELECT account_id,module,phase,last_synced_at,error FROM productivity_sync_state ORDER BY account_id,module').all() as unknown as SyncRow[])
      .map((row) => ({
        accountId: row.account_id,
        module: row.module,
        phase: row.phase,
        lastSyncedAt: row.last_synced_at ?? undefined,
        error: row.error ?? undefined
      }))
    const contactGroups = this.contactGroups()
    return {
      calendars: read<SyncedCalendar>('productivity_calendars'),
      events: read<SyncedCalendarEvent>('productivity_events'),
      contacts: read<SyncedContact>('productivity_contacts'),
      ...(contactGroups.length ? { contactGroups } : {}),
      sync
    }
  }

  localSnapshot(): LocalModuleSnapshot {
    const rows = this.db.prepare('SELECT module,payload_json FROM local_module_state').all() as unknown as { module: 'tasks' | 'notes'; payload_json: string }[]
    const values = new Map(rows.map((row) => [row.module, JSON.parse(row.payload_json) as unknown[]]))
    const contactLists = (this.db.prepare('SELECT payload_json FROM local_contact_lists ORDER BY id').all() as unknown as PayloadRow[])
      .map((row) => JSON.parse(row.payload_json) as ContactList)
    return {
      tasks: (values.get('tasks') ?? []) as LocalModuleSnapshot['tasks'],
      notes: (values.get('notes') ?? []) as LocalModuleSnapshot['notes'],
      contacts: (this.db.prepare('SELECT payload_json FROM local_contacts ORDER BY updated_at DESC').all() as unknown as PayloadRow[])
        .map((row) => JSON.parse(row.payload_json)) as NonNullable<LocalModuleSnapshot['contacts']>,
      ...(contactLists.length ? { contactLists } : {})
    }
  }

  saveLocal(snapshot: LocalModuleSnapshot) {
    const timestamp = new Date().toISOString()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const save = this.db.prepare(`
        INSERT INTO local_module_state(module,payload_json,updated_at) VALUES(?,?,?)
        ON CONFLICT(module) DO UPDATE SET payload_json=excluded.payload_json,updated_at=excluded.updated_at
      `)
      save.run('tasks', JSON.stringify(snapshot.tasks), timestamp)
      save.run('notes', JSON.stringify(snapshot.notes), timestamp)
      this.db.prepare('DELETE FROM local_contacts').run()
      const saveContact = this.db.prepare('INSERT INTO local_contacts(id,payload_json,updated_at) VALUES(?,?,?)')
      for (const contact of snapshot.contacts ?? []) saveContact.run(contact.id, JSON.stringify(contact), timestamp)
      // Snapshots and backups from before distribution lists leave saved lists untouched.
      if (snapshot.contactLists) {
        this.db.prepare('DELETE FROM local_contact_lists').run()
        const saveList = this.db.prepare('INSERT INTO local_contact_lists(id,payload_json,updated_at) VALUES(?,?,?)')
        for (const list of snapshot.contactLists) saveList.run(list.id, JSON.stringify(list), timestamp)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  // The contact merge undo journal keeps the most recent entries only.
  saveContactMerge(entry: ContactMergeEntry, keep = CONTACT_MERGE_JOURNAL_LIMIT) {
    this.db.prepare(`
      INSERT INTO contact_merge_journal(id,account_id,payload_json,created_at) VALUES(?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET account_id=excluded.account_id,payload_json=excluded.payload_json
    `).run(entry.id, entry.accountId ?? null, JSON.stringify(entry), entry.createdAt)
    this.db.prepare('DELETE FROM contact_merge_journal WHERE id NOT IN (SELECT id FROM contact_merge_journal ORDER BY created_at DESC, id DESC LIMIT ?)').run(keep)
  }

  contactMerge(id: string) {
    const row = this.db.prepare('SELECT payload_json FROM contact_merge_journal WHERE id=?').get(id) as unknown as PayloadRow | undefined
    return row ? JSON.parse(row.payload_json) as ContactMergeEntry : undefined
  }

  contactMerges(): ContactMergeEntry[] {
    return (this.db.prepare('SELECT payload_json FROM contact_merge_journal ORDER BY created_at DESC, id DESC').all() as unknown as PayloadRow[])
      .map((row) => JSON.parse(row.payload_json) as ContactMergeEntry)
  }

  contactAssociations(): ContactAssociation[] {
    return (this.db.prepare('SELECT payload_json FROM contact_associations ORDER BY created_at, id').all() as unknown as PayloadRow[])
      .map((row) => JSON.parse(row.payload_json) as ContactAssociation)
  }

  saveContactAssociation(association: ContactAssociation) {
    this.db.prepare(`
      INSERT INTO contact_associations(id,first_owner,second_owner,payload_json,created_at) VALUES(?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET first_owner=excluded.first_owner,second_owner=excluded.second_owner,payload_json=excluded.payload_json
    `).run(association.id, association.owners[0], association.owners[1], JSON.stringify(association), association.createdAt)
  }

  deleteContactAssociation(id: string) {
    this.db.prepare('DELETE FROM contact_associations WHERE id=?').run(id)
  }

  private setState(accountId: string, module: ProductivityModule, phase: 'syncing' | 'ready' | 'error', error?: string, lastSyncedAt?: string) {
    this.db.prepare(`
      INSERT INTO productivity_sync_state(account_id,module,phase,last_synced_at,error) VALUES(?,?,?,?,?)
      ON CONFLICT(account_id,module) DO UPDATE SET phase=excluded.phase,last_synced_at=COALESCE(excluded.last_synced_at,productivity_sync_state.last_synced_at),error=excluded.error
    `).run(accountId, module, phase, lastSyncedAt ?? null, error ?? null)
  }
}
