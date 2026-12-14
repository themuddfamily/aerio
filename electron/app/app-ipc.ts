import { app, BrowserWindow, nativeImage, Notification, type IpcMain } from 'electron'
import { statSync } from 'node:fs'
import { basename, extname } from 'node:path'
import type { Attachment } from '@shared/types/types'
import { showOpenDialog } from './main-helpers'
import type { UpdateManager } from './update-manager'

/** IPC that belongs to the application shell: choosing files, the profile picture, plain notifications, updates. */

export interface FileAndNotificationIpcDeps {
  readonly mainWindow: BrowserWindow | null
  /** Files the user picked through Aerio; drafts may attach only these. */
  readonly approvedAttachmentPaths: Set<string>
  readonly hideTestWindows: boolean
  iconPath(): string | undefined
}

export function registerFileAndNotificationIpc(ipcMain: Pick<IpcMain, 'handle'>, deps: FileAndNotificationIpcDeps) {
  const { approvedAttachmentPaths, hideTestWindows, iconPath } = deps
  ipcMain.handle('files:choose', async (): Promise<Attachment[]> => {
    const options: Electron.OpenDialogOptions = { properties: ['openFile', 'multiSelections'] }
    const result = await showOpenDialog(deps.mainWindow, options)
    if (result.canceled) return []
    return result.filePaths.map((path) => {
      approvedAttachmentPaths.add(path)
      return {
        id: crypto.randomUUID(),
        name: basename(path),
        size: statSync(path).size,
        path,
        mime: extname(path).slice(1)
      }
    })
  })
  ipcMain.handle('profile:image:choose', async (event): Promise<string | undefined> => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options: Electron.OpenDialogOptions = {
      title: 'Choose a profile picture',
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
      properties: ['openFile']
    }
    const result = await showOpenDialog(owner, options)
    const path = result.filePaths[0]
    if (result.canceled || !path) return
    const image = nativeImage.createFromPath(path)
    if (image.isEmpty()) throw new Error('That image could not be opened')
    const size = image.getSize()
    const scale = Math.min(1, 256 / Math.max(size.width, size.height))
    return image.resize({
      width: Math.max(1, Math.round(size.width * scale)),
      height: Math.max(1, Math.round(size.height * scale)),
      quality: 'best'
    }).toDataURL()
  })
  ipcMain.handle('notification:show', (_event, input: { title: string; body: string }) => {
    if (!hideTestWindows && Notification.isSupported()) new Notification({ title: input.title.slice(0, 80), body: input.body.slice(0, 240), icon: iconPath() }).show()
  })
}

export function registerUpdateIpc(ipcMain: Pick<IpcMain, 'handle'>, deps: { readonly updates: UpdateManager | null }) {
  ipcMain.handle('app:update:status', () => deps.updates?.status() ?? ({
    phase: 'unsupported',
    currentVersion: app.getVersion(),
    message: 'The update service has not started.'
  }))
  ipcMain.handle('app:update:check', () => deps.updates?.check() ?? Promise.reject(new Error('The update service has not started')))
  ipcMain.handle('app:update:download', () => deps.updates?.download() ?? Promise.reject(new Error('The update service has not started')))
  ipcMain.handle('app:update:install', () => {
    if (!deps.updates) throw new Error('The update service has not started')
    deps.updates.install()
  })
}
