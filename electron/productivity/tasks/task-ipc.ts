import { BrowserWindow, type IpcMain } from 'electron'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import type { ProviderTaskInput, TaskFieldPatch, TaskLocalMetadata, TaskResolution } from '@shared/types/task-provider-types'
import { showOpenDialog, showSaveDialog } from '../../app/main-helpers'
import { parseTaskBackup } from './task-backup'
import type { registerTaskExtras } from './task-extras-ipc'
import type { TaskService } from './task-service'

/** IPC for connected (provider) task lists and tasks, and their backup file. */

export interface TaskIpcDeps {
  readonly taskService: TaskService | null
  readonly taskExtras: ReturnType<typeof registerTaskExtras> | null
}

export function registerTaskIpc(ipcMain: Pick<IpcMain, 'handle'>, deps: TaskIpcDeps) {
  const tasks = () => {
    if (!deps.taskService) throw new Error('Task storage is not ready')
    return deps.taskService
  }
  const taskId = (value: unknown) => {
    if (typeof value !== 'string' || !value || value.length > 2048) throw new Error('Invalid task identity')
    return value
  }
  ipcMain.handle('tasks:snapshot', () => tasks().snapshot())
  ipcMain.handle('tasks:list:create', (_event, accountId: unknown, title: string) => tasks().createList(taskId(accountId), title))
  ipcMain.handle('tasks:list:rename', (_event, listId: unknown, title: string) => tasks().renameList(taskId(listId), title))
  ipcMain.handle('tasks:list:delete', (_event, listId: unknown) => tasks().deleteList(taskId(listId)))
  ipcMain.handle('tasks:list:resolve', (_event, id: unknown, resolution: TaskResolution) => tasks().resolveList(taskId(id), resolution))
  ipcMain.handle('tasks:export', async (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options: Electron.SaveDialogOptions = { title: 'Back up connected tasks', defaultPath: `Aerio-connected-tasks-${new Date().toISOString().slice(0, 10)}.json`, filters: [{ name: 'Aerio connected tasks', extensions: ['json'] }] }
    const result = await showSaveDialog(owner, options)
    if (result.canceled || !result.filePath) return {}
    const exported = await tasks().exportBackup()
    const backup = deps.taskExtras ? deps.taskExtras.embedBackup(exported) : exported
    const contents = `${JSON.stringify(backup, null, 2)}\n`
    if (Buffer.byteLength(contents, 'utf8') > 150 * 1024 * 1024) throw new Error('Connected-task backups must be smaller than 150 MB')
    writeFileSync(result.filePath, contents, { encoding: 'utf8', mode: 0o600 })
    return { savedPath: result.filePath }
  })
  ipcMain.handle('tasks:import', async (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options: Electron.OpenDialogOptions = { title: 'Restore connected tasks', filters: [{ name: 'Aerio connected tasks', extensions: ['json'] }], properties: ['openFile'] }
    const result = await showOpenDialog(owner, options)
    const path = result.filePaths[0]
    if (result.canceled || !path) return
    const file = statSync(path)
    if (!file.isFile() || file.size > 150 * 1024 * 1024) throw new Error('Choose a connected-task backup smaller than 150 MB')
    let parsed: unknown
    try { parsed = JSON.parse(readFileSync(path, 'utf8')) } catch { throw new Error('That file is not a readable connected-task backup') }
    const validated = parseTaskBackup(parsed)
    const materialized = deps.taskExtras ? deps.taskExtras.materializeBackup(validated) : { backup: validated, created: [] }
    try { return await tasks().restoreBackup(materialized.backup) }
    catch (error) { deps.taskExtras?.removeFiles(materialized.created); throw error }
  })
  ipcMain.handle('tasks:sync', (_event, id: unknown) => tasks().sync(taskId(id)))
  ipcMain.handle('tasks:create', (_event, accountId: unknown, listId: unknown, input: ProviderTaskInput, parentId: unknown, local?: TaskLocalMetadata) => tasks().create(taskId(accountId), taskId(listId), input, parentId === undefined ? undefined : taskId(parentId), local))
  ipcMain.handle('tasks:update', (_event, id: unknown, patch: TaskFieldPatch, local?: TaskLocalMetadata) => tasks().update(taskId(id), patch, local))
  ipcMain.handle('tasks:delete', (_event, id: unknown) => tasks().delete(taskId(id)))
  ipcMain.handle('tasks:move', (_event, id: unknown, parentId: unknown) => tasks().move(taskId(id), parentId === undefined ? undefined : taskId(parentId)))
  ipcMain.handle('tasks:local', (_event, id: unknown, local: TaskLocalMetadata) => tasks().setLocal(taskId(id), local))
  ipcMain.handle('tasks:undo', (_event, id: unknown) => tasks().undo(taskId(id)))
  ipcMain.handle('tasks:resolve', (_event, id: unknown, resolution: TaskResolution) => tasks().resolve(taskId(id), resolution))
}
