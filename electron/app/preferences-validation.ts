import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { normalizeMailNotifications } from '@shared/mail/mail-notifications'
import { normalizeReadReceiptPolicy } from '@shared/mail/mail-send-options'
import { normalizeMessageToolbar } from '@shared/mail/message-toolbar'
import { normalizeKeymapOverrides } from '@shared/settings/keymap'
import { defaultSettings } from '@shared/settings/preferences'
import { normalizeThemeSettings } from '@shared/settings/themes'
import type { AppPreferences, ModuleId, Settings } from '@shared/types/types'

// Validation of stored application preferences, including the one-time read of the legacy demo database.

const themeValues = new Set<Settings['theme']>(['system', 'light', 'dark'])
const densityValues = new Set<Settings['density']>(['comfortable', 'compact'])
const moduleValues = new Set<ModuleId>(['mail', 'calendar', 'contacts', 'tasks', 'notes', 'chat'])

export function preferencesFromUnknown(value: unknown): AppPreferences | undefined {
  if (!value || typeof value !== 'object') return
  const settings = (value as { settings?: unknown }).settings
  if (!settings || typeof settings !== 'object') return
  const candidate = settings as Partial<Settings>
  if (!themeValues.has(candidate.theme as Settings['theme']) ||
      !densityValues.has(candidate.density as Settings['density']) ||
      typeof candidate.closeToTray !== 'boolean' ||
      typeof candidate.notifications !== 'boolean' ||
      !moduleValues.has(candidate.startModule as ModuleId)) return
  const profile = candidate.profile
  if (profile !== undefined && (!profile || typeof profile !== 'object' || typeof profile.displayName !== 'string')) return
  const isUntouchedSampleProfile = profile?.displayName === 'Alex Avery' && profile.email === 'alex@aerio.app' && !profile.avatarDataUrl
  const keyboardShortcuts = normalizeKeymapOverrides(candidate.keyboardShortcuts)
  return {
    schemaVersion: 1,
    settings: {
      ...defaultSettings,
      theme: candidate.theme as Settings['theme'],
      ...normalizeThemeSettings(candidate),
      messageToolbar: normalizeMessageToolbar(candidate.messageToolbar),
      density: candidate.density as Settings['density'],
      closeToTray: candidate.closeToTray,
      launchAtLogin: typeof candidate.launchAtLogin === 'boolean' ? candidate.launchAtLogin : defaultSettings.launchAtLogin,
      notifications: candidate.notifications,
      mailNotifications: normalizeMailNotifications(candidate.mailNotifications),
      startModule: candidate.startModule as ModuleId,
      readReceiptPolicy: normalizeReadReceiptPolicy(candidate.readReceiptPolicy),
      ...(profile && !isUntouchedSampleProfile ? { profile: {
        displayName: profile.displayName,
        ...(typeof profile.email === 'string' ? { email: profile.email } : {}),
        ...(typeof profile.avatarDataUrl === 'string' ? { avatarDataUrl: profile.avatarDataUrl } : {})
      } } : {}),
      ...(keyboardShortcuts ? { keyboardShortcuts } : {})
    }
  }
}

export function readLegacyPreferences(userData: string) {
  const legacyPath = join(userData, 'aerio-demo.sqlite')
  if (!existsSync(legacyPath)) return
  let legacy: DatabaseSync | undefined
  try {
    legacy = new DatabaseSync(legacyPath, { readOnly: true })
    const result = legacy.prepare('SELECT payload FROM app_state WHERE id = 1').get() as { payload?: unknown } | undefined
    return result?.payload === undefined ? undefined : preferencesFromUnknown(JSON.parse(String(result.payload)))
  } catch {
    return undefined
  } finally {
    legacy?.close()
  }
}
