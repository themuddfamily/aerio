import { app, BrowserWindow, Menu, nativeImage, shell, Tray, type IpcMain } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { MessageWindowRequest } from '@shared/types/types'
import { linuxTrayHostAvailable } from '../platform/tray-availability'
import { rendererTarget, type RendererTarget } from './ipc-guard'
import type { DiagnosticRecord } from './diagnostics'

/**
 * Aerio's windows and tray: the main window (bounds, close-to-tray, development capture), separate message
 * windows, the tray icon with its Linux availability monitor, and the record of which page each window was
 * sent to (the IPC guard trusts only those). The tray lives here because closing to the background needs the
 * window and the tray together.
 */

export interface WindowManagerOptions {
  /** The directory of the built main-process bundle; the preload script and the renderer page are found from it. */
  moduleDirectory: string
  /** AERIO_TEST_HIDDEN: windows are created but never shown. */
  hideTestWindows: boolean
  appLockStatus(): { enabled: boolean; locked: boolean }
  lockApplication(): unknown
  loadPreferences(): { settings: { closeToTray?: boolean } }
  /** The main window became more or less visible; mail polling follows it. */
  updateMailPolling(immediate?: boolean): void
  diagnostic(record: Omit<DiagnosticRecord, 'timestamp'>): void
}

export type WindowManager = ReturnType<typeof createWindowManager>

export function createWindowManager(options: WindowManagerOptions) {
  const { moduleDirectory, hideTestWindows, appLockStatus, lockApplication, loadPreferences, updateMailPolling, diagnostic } = options
  let mainWindow: BrowserWindow | null = null
  let initialWindow = true
  const messageWindows = new Map<string, BrowserWindow>()
  let tray: Tray | null = null
  let trayMonitor: NodeJS.Timeout | undefined
  let closeGeneration = 0
  let quitting = false
  let lastBoundsWrite: NodeJS.Timeout | undefined
  // Windows Aerio itself opened on its own page; only their top-level frame may use IPC.
  const trustedRenderers = new WeakMap<object, RendererTarget>()

  function boundsPath() {
    return join(app.getPath('userData'), 'window-bounds.json')
  }

  function loadBounds() {
    try {
      const value = JSON.parse(readFileSync(boundsPath(), 'utf8')) as Electron.Rectangle
      if (value.width >= 980 && value.height >= 640) return value
    } catch {
      // Use the balanced default below.
    }
    return { width: 1480, height: 900 }
  }

  function saveBounds() {
    if (!mainWindow || mainWindow.isMaximized() || mainWindow.isMinimized()) return
    clearTimeout(lastBoundsWrite)
    lastBoundsWrite = setTimeout(() => {
      if (mainWindow) writeFileSync(boundsPath(), JSON.stringify(mainWindow.getBounds()))
    }, 250)
  }

  function iconPath() {
    const candidate = app.isPackaged
      ? join(process.resourcesPath, 'build', 'icon.png')
      : join(app.getAppPath(), 'resources', 'icon.png')
    return existsSync(candidate) ? candidate : undefined
  }

  function configureRendererWindow(window: BrowserWindow) {
    window.on('maximize', () => window.webContents.send('window:maximized-state', true))
    window.on('unmaximize', () => window.webContents.send('window:maximized-state', false))
    window.webContents.setWindowOpenHandler(({ url, frameName }) => {
      if (url === 'about:blank' && frameName.startsWith('aerio-modal-')) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            minWidth: 420,
            minHeight: 420,
            frame: true,
            autoHideMenuBar: true,
            title: 'Aerio',
            backgroundColor: '#f4f5f7',
            show: !hideTestWindows,
            icon: iconPath(),
            webPreferences: {
              sandbox: true,
              contextIsolation: true,
              nodeIntegration: false
            }
          }
        }
      }
      if (/^(https?:|mailto:)/i.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    window.webContents.on('did-create-window', (child, details) => {
      if (details.frameName.startsWith('aerio-modal-')) configureRendererWindow(child)
    })
    window.webContents.on('will-navigate', (event, url) => {
      if (url === window.webContents.getURL()) return
      event.preventDefault()
      if (/^(https?:|mailto:)/i.test(url)) void shell.openExternal(url)
    })
  }

  function loadRenderer(window: BrowserWindow, query?: Record<string, string>) {
    // The development server is never honoured by an installed build.
    const developmentUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
    if (developmentUrl) {
      const url = new URL(developmentUrl)
      for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value)
      trustedRenderers.set(window.webContents, rendererTarget({ url: url.toString() }))
      void window.loadURL(url.toString())
    } else {
      const file = join(moduleDirectory, '../../dist/index.html')
      trustedRenderers.set(window.webContents, rendererTarget({ file }))
      void window.loadFile(file, query ? { query } : undefined)
    }
  }

  function validMessageWindowRequest(value: unknown): value is MessageWindowRequest {
    if (!value || typeof value !== 'object') return false
    const input = value as Partial<MessageWindowRequest> & { accountId?: unknown; threadId?: unknown; messageId?: unknown }
    const validText = (text: unknown) => typeof text === 'string' && text.length > 0 && text.length <= 1_000
    if (!validText(input.title)) return false
    return input.source === 'connected' && validText(input.accountId) && validText(input.threadId) && (input.messageId === undefined || validText(input.messageId))
  }

  function createMessageWindow(input: MessageWindowRequest) {
    if (appLockStatus().locked) throw new Error('Unlock Aerio before opening a message window')
    const key = `mail:${input.accountId}:${input.threadId}:${input.messageId ?? 'thread'}`
    const existing = messageWindows.get(key)
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore()
      if (!hideTestWindows) {
        existing.show()
        existing.focus()
      }
      return
    }

    const messageWindow = new BrowserWindow({
      width: 900,
      height: 760,
      minWidth: 640,
      minHeight: 480,
      show: false,
      frame: false,
      title: input.title.slice(0, 180),
      backgroundColor: '#f4f5f7',
      icon: iconPath(),
      webPreferences: {
        preload: join(moduleDirectory, '../preload/preload.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    messageWindows.set(key, messageWindow)
    configureRendererWindow(messageWindow)
    messageWindow.once('ready-to-show', () => { if (!hideTestWindows) messageWindow.show() })
    messageWindow.once('closed', () => messageWindows.delete(key))
    loadRenderer(messageWindow, { view: 'message', source: 'connected', accountId: input.accountId, threadId: input.threadId, ...(input.messageId ? { messageId: input.messageId } : {}) })
  }

  /** Screenshot-and-quit is a development aid; an installed build ignores it. */
  function developmentCapturePath() {
    return app.isPackaged ? undefined : process.env.AERIO_CAPTURE_PATH
  }

  function createWindow() {
    const startMinimized = initialWindow && (process.argv.includes('--aerio-login') ||
      (process.platform === 'darwin' && app.isPackaged && app.getLoginItemSettings().wasOpenedAtLogin))
    initialWindow = false
    mainWindow = new BrowserWindow({
      ...loadBounds(),
      minWidth: 1020,
      minHeight: 660,
      show: false,
      frame: false,
      title: 'Aerio',
      backgroundColor: '#f4f5f7',
      icon: iconPath(),
      webPreferences: {
        preload: join(moduleDirectory, '../preload/preload.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })

    mainWindow.on('ready-to-show', () => {
      if (!hideTestWindows) {
        mainWindow?.show()
        if (startMinimized) mainWindow?.minimize()
      }
      const capturePath = developmentCapturePath()
      if (capturePath) {
        setTimeout(() => {
          void mainWindow?.webContents.capturePage().then((image) => {
            writeFileSync(capturePath, image.toPNG())
            quitting = true
            app.quit()
          })
        }, 1_500)
      }
    })
    mainWindow.on('resize', saveBounds)
    mainWindow.on('move', saveBounds)
    mainWindow.on('show', () => { stopTrayMonitor(); closeGeneration++; updateMailPolling(true) })
    mainWindow.on('focus', () => updateMailPolling(true))
    mainWindow.on('restore', () => { stopTrayMonitor(); closeGeneration++; updateMailPolling(true) })
    mainWindow.on('hide', () => { updateMailPolling(); lockApplication() })
    mainWindow.on('blur', () => updateMailPolling())
    mainWindow.on('minimize', () => updateMailPolling())
    mainWindow.on('close', (event) => {
      const closeToTray = loadPreferences().settings.closeToTray
      if (!quitting && closeToTray) {
        event.preventDefault()
        void closeToBackground()
      }
    })
    mainWindow.on('closed', () => { mainWindow = null })
    configureRendererWindow(mainWindow)
    loadRenderer(mainWindow, developmentCapturePath() ? { workspace: 'connected' } : undefined)
    return mainWindow
  }

  function openMainWindow(compose = false) {
    if (!mainWindow) {
      const window = createWindow()
      if (compose && !appLockStatus().locked) window.webContents.once('did-finish-load', () => window.webContents.send('command:compose'))
      return
    }
    if (mainWindow.isMinimized()) mainWindow.restore()
      if (!hideTestWindows) {
        mainWindow.show()
        mainWindow.focus()
      }
    if (compose && !appLockStatus().locked) mainWindow.webContents.send('command:compose')
  }

  function stopTrayMonitor() {
    if (trayMonitor) clearInterval(trayMonitor)
    trayMonitor = undefined
  }

  function minimizeForBackground(window: BrowserWindow) {
    // Retain a taskbar entry so a desktop without a tray can reopen Aerio.
    if (!hideTestWindows) window.show()
    window.minimize()
  }

  async function closeToBackground() {
    const window = mainWindow
    const generation = ++closeGeneration
    if (!window) return
    lockApplication()
    const available = tray && !tray.isDestroyed() &&
      (process.platform !== 'linux' || await linuxTrayHostAvailable())
    if (quitting || window.isDestroyed() || mainWindow !== window || generation !== closeGeneration) return
    if (!available) { minimizeForBackground(window); return }
    window.hide()
    if (process.platform === 'linux') {
      stopTrayMonitor()
      let probing = false
      trayMonitor = setInterval(() => {
        if (probing) return
        probing = true
        void linuxTrayHostAvailable().then((reachable) => {
          if (!reachable && !quitting && mainWindow === window && !window.isDestroyed() && !window.isVisible()) {
            minimizeForBackground(window)
          }
        }).finally(() => { probing = false })
      }, 3_000)
      trayMonitor.unref()
    }
  }

  function createTray() {
    try {
      const path = process.platform === 'darwin'
        ? join(app.isPackaged ? join(process.resourcesPath, 'build') : join(app.getAppPath(), 'resources'), 'trayTemplate.png')
        : iconPath()
      let image = path ? nativeImage.createFromPath(path) : nativeImage.createEmpty()
      if (image.isEmpty()) return
      if (process.platform === 'darwin') image.setTemplateImage(true)
      else image = image.resize({ width: 20, height: 20 })
      tray = new Tray(image)
      tray.setToolTip('Aerio')
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Open Aerio', click: () => openMainWindow() },
        { type: 'separator' },
        { label: 'Compose message', click: () => openMainWindow(true) },
        { type: 'separator' },
        { label: 'Quit Aerio', click: () => { quitting = true; app.quit() } }
      ]))
      tray.on('double-click', () => openMainWindow())
      if (process.platform === 'linux') tray.on('click', () => openMainWindow())
    } catch {
      try { tray?.destroy() } catch { /* Preserve the usable window even if native cleanup fails. */ }
      tray = null
      diagnostic({ level: 'warn', component: 'app', event: 'tray-unavailable', message: 'Background close will retain a taskbar window.' })
    }
  }

  return {
    get mainWindow() { return mainWindow },
    messageWindows,
    /** The page a webContents was sent to by Aerio, or undefined for anything Aerio did not open. */
    trustedTarget: (sender: object) => trustedRenderers.get(sender),
    /** From here on closing the main window closes it, whatever the tray preference says. */
    markQuitting() { quitting = true },
    iconPath,
    validMessageWindowRequest,
    createMessageWindow,
    createWindow,
    openMainWindow,
    stopTrayMonitor,
    createTray
  }
}

/** Title-bar controls and separate message windows, for the window that asks. */
export function registerWindowIpc(ipcMain: Pick<IpcMain, 'handle'>, windows: Pick<WindowManager, 'validMessageWindowRequest' | 'createMessageWindow'>) {
  ipcMain.handle('window:minimize', (event) => BrowserWindow.fromWebContents(event.sender)?.minimize())
  ipcMain.handle('window:maximize', (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (window?.isMaximized()) window.unmaximize()
    else window?.maximize()
  })
  ipcMain.handle('window:close', (event) => BrowserWindow.fromWebContents(event.sender)?.close())
  ipcMain.handle('window:is-maximized', (event) => BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false)
  ipcMain.handle('window:open-message', (_event, input: unknown) => {
    if (!windows.validMessageWindowRequest(input)) throw new Error('Invalid message window request')
    windows.createMessageWindow(input)
  })
}
