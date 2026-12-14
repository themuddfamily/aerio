import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { AppLockStatus } from '@shared/types/types'

/**
 * The local app lock: a privacy screen, not file encryption. The passphrase verifier (scrypt) lives in the
 * preferences database; the locked flag, the failed-attempt count and the retry delay live in memory.
 * While locked, the IPC guard (ipc-guard.ts) refuses every channel the lock screen does not need.
 */

interface AppLockRecord {
  salt: string
  verifier: string
}

export interface AppLockOptions {
  /** The preferences database, or null before it is opened and after it is closed. */
  database(): DatabaseSync | null
  /** Runs as the lock engages, before the new status is published: drop unlocked keys, close message windows. */
  locking(): void
  /** Tells windows and services about a status change. */
  published(status: AppLockStatus): void
}

export type AppLock = ReturnType<typeof createAppLock>

export function createAppLock(options: AppLockOptions) {
  let applicationLocked = false
  let failedUnlockAttempts = 0
  let unlockBlockedUntil = 0

  function loadAppLockRecord(): AppLockRecord | undefined {
    const database = options.database()
    if (!database) throw new Error('Aerio database is not ready')
    const result = database.prepare('SELECT salt, verifier FROM app_lock WHERE id = 1').get() as Partial<AppLockRecord> | undefined
    if (!result) return
    if (typeof result.salt !== 'string' || typeof result.verifier !== 'string' ||
        !/^[A-Za-z0-9+/]{22}==$/.test(result.salt) || !/^[A-Za-z0-9+/]{43}=$/.test(result.verifier)) {
      throw new Error('Stored Aerio app-lock data is invalid')
    }
    return { salt: result.salt, verifier: result.verifier }
  }

  function appLockStatus() {
    const enabled = Boolean(loadAppLockRecord())
    return { enabled, locked: enabled && applicationLocked }
  }

  function validAppLockPassphrase(value: unknown): value is string {
    return typeof value === 'string' && value.length >= 8 && value.length <= 256 && value.trim().length >= 8
  }

  function appLockVerifier(passphrase: string, salt: Buffer) {
    return scryptSync(passphrase, salt, 32)
  }

  function verifyAppLockPassphrase(passphrase: unknown, record = loadAppLockRecord()) {
    if (!record) throw new Error('Aerio app lock is not enabled')
    if (typeof passphrase !== 'string' || passphrase.length > 256) throw new Error('Enter the app-lock passphrase')
    const wait = unlockBlockedUntil - Date.now()
    if (wait > 0) throw new Error(`Too many attempts. Try again in ${Math.ceil(wait / 1_000)} seconds`)
    const actual = appLockVerifier(passphrase, Buffer.from(record.salt, 'base64'))
    const expected = Buffer.from(record.verifier, 'base64')
    if (!timingSafeEqual(actual, expected)) {
      failedUnlockAttempts += 1
      if (failedUnlockAttempts >= 5) {
        unlockBlockedUntil = Date.now() + 30_000
        failedUnlockAttempts = 0
      }
      throw new Error('The app-lock passphrase is incorrect')
    }
    failedUnlockAttempts = 0
    unlockBlockedUntil = 0
  }

  function publishAppLockStatus() {
    const status = appLockStatus()
    options.published(status)
    return status
  }

  function enableAppLock(passphrase: unknown) {
    if (loadAppLockRecord()) throw new Error('Aerio app lock is already enabled')
    if (!validAppLockPassphrase(passphrase)) throw new Error('Use a passphrase of 8 to 256 characters')
    const salt = randomBytes(16)
    const verifier = appLockVerifier(passphrase, salt)
    const updatedAt = new Date().toISOString()
    options.database()!.prepare(
      `INSERT INTO app_lock (id, salt, verifier, updated_at) VALUES (1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET salt = excluded.salt, verifier = excluded.verifier, updated_at = excluded.updated_at`
    ).run(salt.toString('base64'), verifier.toString('base64'), updatedAt)
    applicationLocked = false
    return publishAppLockStatus()
  }

  function disableAppLock(passphrase: unknown) {
    verifyAppLockPassphrase(passphrase)
    options.database()!.prepare('DELETE FROM app_lock WHERE id = 1').run()
    applicationLocked = false
    return publishAppLockStatus()
  }

  function lockApplication() {
    if (!loadAppLockRecord()) return appLockStatus()
    applicationLocked = true
    options.locking()
    return publishAppLockStatus()
  }

  function unlockApplication(passphrase: unknown) {
    const record = loadAppLockRecord()
    if (!record) {
      applicationLocked = false
      return appLockStatus()
    }
    verifyAppLockPassphrase(passphrase, record)
    applicationLocked = false
    return publishAppLockStatus()
  }

  return {
    /** The raw flag: true from startup when a lock is configured, until the passphrase is entered. */
    get locked() { return applicationLocked },
    /** Call once the preferences database is open: a configured lock starts engaged. */
    initialize() { applicationLocked = Boolean(loadAppLockRecord()) },
    status: appLockStatus,
    enable: enableAppLock,
    disable: disableAppLock,
    lock: lockApplication,
    unlock: unlockApplication
  }
}

export function registerAppLockIpc(ipcMain: { handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): unknown }, lock: AppLock) {
  ipcMain.handle('app-lock:status', () => lock.status())
  ipcMain.handle('app-lock:enable', (_event, passphrase: unknown) => lock.enable(passphrase))
  ipcMain.handle('app-lock:disable', (_event, passphrase: unknown) => lock.disable(passphrase))
  ipcMain.handle('app-lock:lock', () => lock.lock())
  ipcMain.handle('app-lock:unlock', (_event, passphrase: unknown) => lock.unlock(passphrase))
}
