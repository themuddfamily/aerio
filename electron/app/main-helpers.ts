import { BrowserWindow, dialog } from 'electron'

/** Helpers shared by the main-process modules: one filename sanitizer, one broadcast, one owner-aware dialog call. */

export function safeFilename(value: string) {
  const cleaned = value.replaceAll(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').slice(0, 180)
  return cleaned || 'attachment'
}

/** Sends one message to every open window. */
export function broadcast(channel: string, ...args: unknown[]) {
  BrowserWindow.getAllWindows().forEach((window) => window.webContents.send(channel, ...args))
}

type Owner = BrowserWindow | null | undefined

/** Native dialogs are attached to their window when there is one, and shown on their own otherwise. */
export function showOpenDialog(owner: Owner, options: Electron.OpenDialogOptions) {
  return owner ? dialog.showOpenDialog(owner, options) : dialog.showOpenDialog(options)
}

export function showSaveDialog(owner: Owner, options: Electron.SaveDialogOptions) {
  return owner ? dialog.showSaveDialog(owner, options) : dialog.showSaveDialog(options)
}

export function showMessageBox(owner: Owner, options: Electron.MessageBoxOptions) {
  return owner ? dialog.showMessageBox(owner, options) : dialog.showMessageBox(options)
}
