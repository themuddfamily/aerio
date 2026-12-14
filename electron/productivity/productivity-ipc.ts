import { BrowserWindow, shell, type IpcMain } from 'electron'
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type { Attachment } from '@shared/types/types'
import { DANGEROUS_FILE_MESSAGE, isDangerousToOpen } from '../app/attachment-safety'
import { cleanupRemovedNoteAttachments, createLocalDataBackup, isManagedNoteAttachmentPath, localDataBackupFromUnknown, materializeLocalDataBackup, NOTE_ATTACHMENT_MAX_BYTES, noteAttachmentsDirectory, validLocalModules } from '../app/local-data-backup'
import { showOpenDialog, showSaveDialog } from '../app/main-helpers'
import type { MailTemplateStore } from '../mail/compose/template-store'
import { normalizeRichNotes, noteImageAttachment, noteImageDataUrl, parseNoteImageUpload } from './notes/note-rich-body'
import type { setupServerNotes } from './notes/server-notes-setup'
import type { ProductivityService } from './productivity-service'
import { validCalendarEvent, validContact, validEventScope, validGroupName } from './productivity-validation'
import type { ProductivityStore } from './store'
import type { registerTaskExtras } from './tasks/task-extras-ipc'

/** IPC for local Tasks and Notes data, note attachments and pictures, and calendar and contact writes. */

export interface ProductivityIpcDeps {
  /** The app lock's raw flag. */
  readonly appLock: { readonly locked: boolean }
  readonly productivity: ProductivityService
  readonly taskExtras: ReturnType<typeof registerTaskExtras> | null
  readonly serverNotes: ReturnType<typeof setupServerNotes> | null
  readonly mailTemplateStore: MailTemplateStore | null
  requireProductivityStore(): ProductivityStore
}

export function registerProductivityIpc(ipcMain: Pick<IpcMain, 'handle'>, deps: ProductivityIpcDeps) {
  const { appLock, requireProductivityStore } = deps
  const {
    syncProductivity, createProductivityEvent, updateProductivityEvent, deleteProductivityEvent,
    createProductivityContact, updateProductivityContact, deleteProductivityContact,
    createProductivityContactGroup, renameProductivityContactGroup, deleteProductivityContactGroup, updateProductivityContactGroupMembers
  } = deps.productivity
  ipcMain.handle('productivity:snapshot', () => requireProductivityStore().snapshot())
  ipcMain.handle('productivity:local-snapshot', () => requireProductivityStore().localSnapshot())
  ipcMain.handle('productivity:local-save', (_event, snapshot: unknown) => {
    if (!validLocalModules(snapshot)) throw new Error('Local Tasks or Notes data is invalid')
    const store = requireProductivityStore()
    const previous = store.localSnapshot()
    const next = normalizeRichNotes(snapshot)
    store.saveLocal(next)
    cleanupRemovedNoteAttachments(previous, next)
    deps.taskExtras?.localChanged()
    deps.serverNotes?.service.localSaved(next)
  })
  // Rich Notes pictures (docs/features/notes/rich-notes.md): stored beside note attachments, read back for display only.
  ipcMain.handle('productivity:note-image-save', (_event, input: unknown): Attachment => {
    if (appLock.locked) throw new Error('Unlock Aerio to add pictures to notes')
    const upload = parseNoteImageUpload(input)
    mkdirSync(noteAttachmentsDirectory(), { recursive: true })
    const path = join(noteAttachmentsDirectory(), `${crypto.randomUUID()}.${upload.extension}`)
    writeFileSync(path, upload.bytes, { mode: 0o600 })
    return noteImageAttachment(crypto.randomUUID(), upload, path)
  })
  ipcMain.handle('productivity:note-image-read', (_event, path: unknown) => {
    if (appLock.locked) throw new Error('Unlock Aerio to view note pictures')
    if (typeof path !== 'string' || !path || path.length > 32_767 || !isManagedNoteAttachmentPath(path) || !existsSync(path)) throw new Error('That note picture is no longer available')
    const file = statSync(path)
    if (!file.isFile() || file.size > NOTE_ATTACHMENT_MAX_BYTES) throw new Error('That note picture is no longer available')
    return noteImageDataUrl(readFileSync(path))
  })
  ipcMain.handle('productivity:note-attachments-choose', async (event): Promise<Attachment[]> => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options: Electron.OpenDialogOptions = { title: 'Attach files to note', properties: ['openFile', 'multiSelections'] }
    const result = await showOpenDialog(owner, options)
    if (result.canceled) return []
    if (result.filePaths.length > 50) throw new Error('Attach no more than 50 files to a note')
    const files = result.filePaths.map((source) => ({ source, file: statSync(source) }))
    for (const { source, file } of files) {
      if (!file.isFile() || file.size > NOTE_ATTACHMENT_MAX_BYTES) throw new Error(`“${basename(source)}” must be a file no larger than 25 MB`)
    }
    mkdirSync(noteAttachmentsDirectory(), { recursive: true })
    const copiedPaths: string[] = []
    try {
      return files.map(({ source, file }) => {
        const extension = extname(source)
        const path = join(noteAttachmentsDirectory(), `${crypto.randomUUID()}${extension.length <= 12 ? extension : ''}`)
        copyFileSync(source, path)
        copiedPaths.push(path)
        return { id: crypto.randomUUID(), name: basename(source), size: file.size, path, mime: extension.slice(1) || undefined }
      })
    } catch (error) {
      for (const path of copiedPaths) {
        try { if (existsSync(path)) unlinkSync(path) } catch { /* Do not mask the copy error. */ }
      }
      throw error
    }
  })
  ipcMain.handle('productivity:note-attachment-open', async (_event, path: unknown) => {
    if (typeof path !== 'string' || !path || path.length > 32_767 || !isManagedNoteAttachmentPath(path) || !existsSync(path)) throw new Error('That note attachment is no longer available')
    if (isDangerousToOpen(path)) return { error: DANGEROUS_FILE_MESSAGE }
    const error = await shell.openPath(path)
    return error ? { error } : {}
  })
  ipcMain.handle('productivity:local-export', async (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    const filename = `Aerio-local-data-${new Date().toISOString().slice(0, 10)}.json`
    const options: Electron.SaveDialogOptions = {
      title: 'Export Aerio local data',
      defaultPath: filename,
      filters: [{ name: 'Aerio local data', extensions: ['json'] }]
    }
    const result = await showSaveDialog(owner, options)
    if (result.canceled || !result.filePath) return {}
    const backup = createLocalDataBackup(requireProductivityStore().localSnapshot(), deps.mailTemplateStore)
    writeFileSync(result.filePath, `${JSON.stringify(backup, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    return { savedPath: result.filePath }
  })
  ipcMain.handle('productivity:local-import', async (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options: Electron.OpenDialogOptions = {
      title: 'Restore Aerio local data',
      filters: [{ name: 'Aerio local data', extensions: ['json'] }],
      properties: ['openFile']
    }
    const result = await showOpenDialog(owner, options)
    const path = result.filePaths[0]
    if (result.canceled || !path) return
    const file = statSync(path)
    if (!file.isFile() || file.size > 150 * 1024 * 1024) throw new Error('Choose an Aerio local-data backup smaller than 150 MB')
    let parsed: unknown
    try { parsed = JSON.parse(readFileSync(path, 'utf8')) }
    catch { throw new Error('That file is not a readable Aerio local-data backup') }
    const backup = localDataBackupFromUnknown(parsed)
    if (!backup) throw new Error('That backup is invalid or was created by an unsupported Aerio version')
    const templates = backup.mailTemplates && deps.mailTemplateStore ? deps.mailTemplateStore.prepareRestore(backup.mailTemplates, 'replace') : undefined
    let materialized: ReturnType<typeof materializeLocalDataBackup>
    try { materialized = materializeLocalDataBackup(backup, deps.taskExtras) }
    catch (error) {
      templates?.rollback()
      throw error
    }
    const { snapshot: restored, createdPaths } = materialized
    const store = requireProductivityStore()
    const previous = store.localSnapshot()
    try { store.saveLocal(restored) }
    catch (error) {
      templates?.rollback()
      for (const path of createdPaths) {
        try { if (existsSync(path)) unlinkSync(path) } catch { /* Do not mask the storage error. */ }
      }
      throw error
    }
    cleanupRemovedNoteAttachments(previous, restored)
    deps.taskExtras?.localChanged()
    templates?.commit()
    return restored
  })
  ipcMain.handle('productivity:sync', (_event, accountId: string) => {
    if (typeof accountId !== 'string' || !accountId || accountId.length > 200) throw new Error('Choose a valid account to synchronize')
    return syncProductivity(accountId)
  })
  ipcMain.handle('productivity:event-create', (_event, input: unknown) => {
    if (!validCalendarEvent(input)) throw new Error('Enter valid event details')
    return createProductivityEvent(input)
  })
  ipcMain.handle('productivity:event-update', (_event, input: unknown, scope?: unknown) => {
    if (!validCalendarEvent(input)) throw new Error('Enter valid event details')
    if (!validEventScope(scope)) throw new Error('Choose which events to change')
    return updateProductivityEvent(input, scope)
  })
  ipcMain.handle('productivity:event-delete', (_event, eventId: unknown, scope?: unknown) => {
    if (typeof eventId !== 'string' || !eventId || eventId.length > 500) throw new Error('Choose a valid event')
    if (!validEventScope(scope)) throw new Error('Choose which events to delete')
    return deleteProductivityEvent(eventId, scope)
  })
  ipcMain.handle('productivity:contact-create', (_event, accountId: unknown, input: unknown) => {
    if (typeof accountId !== 'string' || !accountId || accountId.length > 200) throw new Error('Choose a valid provider account')
    if (!validContact(input)) throw new Error('Enter valid contact details')
    return createProductivityContact(accountId, input)
  })
  ipcMain.handle('productivity:contact-update', (_event, input: unknown) => {
    if (!validContact(input)) throw new Error('Enter valid contact details')
    return updateProductivityContact(input)
  })
  ipcMain.handle('productivity:contact-delete', (_event, contactId: unknown) => {
    if (typeof contactId !== 'string' || !contactId || contactId.length > 500) throw new Error('Choose a valid contact')
    return deleteProductivityContact(contactId)
  })
  const validId = (value: unknown): value is string => typeof value === 'string' && Boolean(value) && value.length <= 500
  ipcMain.handle('productivity:contact-group-create', (_event, accountId: unknown, name: unknown) => {
    if (!validId(accountId) || !validGroupName(name)) throw new Error('Enter a group name of up to 300 characters')
    return createProductivityContactGroup(accountId, name)
  })
  ipcMain.handle('productivity:contact-group-rename', (_event, groupId: unknown, name: unknown) => {
    if (!validId(groupId) || !validGroupName(name)) throw new Error('Enter a group name of up to 300 characters')
    return renameProductivityContactGroup(groupId, name)
  })
  ipcMain.handle('productivity:contact-group-delete', (_event, groupId: unknown) => {
    if (!validId(groupId)) throw new Error('Choose a valid contact group')
    return deleteProductivityContactGroup(groupId)
  })
  ipcMain.handle('productivity:contact-group-members', (_event, groupId: unknown, add: unknown, remove: unknown) => {
    const ids = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 1_000 && value.every(validId)
    if (!validId(groupId) || !ids(add) || !ids(remove) || add.length + remove.length === 0) throw new Error('Choose contacts to add or remove')
    return updateProductivityContactGroupMembers(groupId, add, remove)
  })
}
