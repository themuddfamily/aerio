import type { AppPreferences, Settings } from '../types/types'

export const defaultSettings: Settings = {
  theme: 'system',
  density: 'comfortable',
  closeToTray: true,
  launchAtLogin: false,
  notifications: true,
  startModule: 'mail',
  readReceiptPolicy: 'ask'
}

export function createDefaultPreferences(): AppPreferences {
  return { schemaVersion: 1, settings: { ...defaultSettings } }
}
