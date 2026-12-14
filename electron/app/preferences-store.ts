import { app } from 'electron'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createDefaultPreferences } from '@shared/settings/preferences'
import type { AppPreferences } from '@shared/types/types'
import { setLinuxLoginItem } from '../platform/linux-login'
import { registerMacLoginItem } from '../platform/mac-integration'
import { preferencesFromUnknown, readLegacyPreferences } from './preferences-validation'

/**
 * The preferences database (aerio-state.sqlite): one validated preferences record, and the table the app lock
 * keeps its passphrase verifier in. Saving also registers or removes the launch-at-login entry.
 */

export type PreferencesStore = ReturnType<typeof createPreferencesStore>

export function createPreferencesStore() {
  let database: DatabaseSync | null = null

  /** Opens (creating if needed) the database in `userData`; a first run saves migrated or default preferences. */
  function open(userData: string) {
    const databasePath = join(userData, 'aerio-state.sqlite')
    database = new DatabaseSync(databasePath)
    database.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=NORMAL;
      CREATE TABLE IF NOT EXISTS app_preferences (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        schema_version INTEGER NOT NULL,
        payload TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS app_lock (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        salt TEXT NOT NULL,
        verifier TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `)
    const result = database.prepare('SELECT payload FROM app_preferences WHERE id = 1').get()
    if (!result) savePreferences(readLegacyPreferences(userData) ?? createDefaultPreferences())
  }

  function loadPreferences(): AppPreferences {
    if (!database) throw new Error('Aerio database is not ready')
    const result = database.prepare('SELECT payload FROM app_preferences WHERE id = 1').get() as { payload?: unknown } | undefined
    if (!result) return createDefaultPreferences()
    const parsed: unknown = JSON.parse(String(result.payload))
    const preferences = preferencesFromUnknown(parsed)
    if (!preferences) throw new Error('Stored Aerio preferences are invalid')
    return preferences
  }

  function savePreferences(preferences: AppPreferences) {
    if (!database) throw new Error('Aerio database is not ready')
    const normalized = preferencesFromUnknown(preferences)
    if (!normalized) throw new Error('Refusing to save invalid Aerio preferences')
    // Register before acknowledging a preference save, so an unavailable or
    // unowned startup entry cannot leave a falsely successful checkbox behind.
    if (app.isPackaged) {
      if (process.platform === 'win32') app.setLoginItemSettings({ openAtLogin: Boolean(normalized.settings.launchAtLogin), args: ['--aerio-login'] })
      else if (process.platform === 'darwin' && (normalized.settings.launchAtLogin ||
        Boolean(normalized.settings.launchAtLogin) !== Boolean(loadPreferences().settings.launchAtLogin))) registerMacLoginItem(app, Boolean(normalized.settings.launchAtLogin))
      else if (process.platform === 'linux' && (normalized.settings.launchAtLogin ||
        Boolean(normalized.settings.launchAtLogin) !== Boolean(loadPreferences().settings.launchAtLogin))) setLinuxLoginItem(Boolean(normalized.settings.launchAtLogin), {
        home: homedir(), configHome: process.env.XDG_CONFIG_HOME, executable: process.execPath, appImage: process.env.APPIMAGE
      })
    }
    const updatedAt = new Date().toISOString()
    database.prepare(
      `INSERT INTO app_preferences (id, schema_version, payload, updated_at)
       VALUES (1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         schema_version = excluded.schema_version,
         payload = excluded.payload,
          updated_at = excluded.updated_at`
    ).run(normalized.schemaVersion, JSON.stringify(normalized), updatedAt)
    return { savedAt: updatedAt }
  }

  return {
    /** The open database, or null before `open` and after `close`. */
    get database() { return database },
    open,
    loadPreferences,
    savePreferences,
    close() {
      database?.close()
      database = null
    }
  }
}
