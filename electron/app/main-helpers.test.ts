import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  windows: [] as Array<{ webContents: { send: ReturnType<typeof vi.fn> } }>,
  dialog: {
    showOpenDialog: vi.fn(async (..._args: unknown[]) => ({ canceled: true, filePaths: [] })),
    showSaveDialog: vi.fn(async (..._args: unknown[]) => ({ canceled: true })),
    showMessageBox: vi.fn(async (..._args: unknown[]) => ({ response: 0 }))
  }
}))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => mocks.windows }, dialog: mocks.dialog }))

import { broadcast, safeFilename, showMessageBox, showOpenDialog, showSaveDialog } from './main-helpers'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.windows.length = 0
})

describe('safeFilename', () => {
  it('replaces characters no file system accepts and keeps ordinary names', () => {
    expect(safeFilename('Quarterly report (final).pdf')).toBe('Quarterly report (final).pdf')
    expect(safeFilename('a<b>c:d"e/f\\g|h?i*j.txt')).toBe('a_b_c_d_e_f_g_h_i_j.txt')
    expect(safeFilename('..\\..\\Windows\\system32\\evil.dll')).toBe('.._.._Windows_system32_evil.dll')
    expect(safeFilename('line\nbreak\u0000null\u001f.txt')).toBe('line_break_null_.txt')
  })

  it('drops trailing dots and spaces, limits the length, and never returns an empty name', () => {
    expect(safeFilename('notes. . ')).toBe('notes')
    expect(safeFilename('x'.repeat(400))).toHaveLength(180)
    expect(safeFilename('')).toBe('attachment')
    expect(safeFilename(' . . ')).toBe('attachment')
  })
})

describe('broadcast', () => {
  it('sends the message to every open window, and to none when there are none', () => {
    broadcast('tasks:changed', { lists: [] })
    const first = { webContents: { send: vi.fn() } }
    const second = { webContents: { send: vi.fn() } }
    mocks.windows.push(first, second)
    const payload = { lists: [1] }
    broadcast('tasks:changed', payload)
    expect(first.webContents.send).toHaveBeenCalledExactlyOnceWith('tasks:changed', payload)
    expect(second.webContents.send).toHaveBeenCalledExactlyOnceWith('tasks:changed', payload)
    broadcast('ping')
    expect(first.webContents.send).toHaveBeenLastCalledWith('ping')
  })
})

describe('owner-aware dialogs', () => {
  const owner = { id: 1 } as unknown as Electron.BrowserWindow

  it('attaches the dialog to its window when there is one', async () => {
    await showOpenDialog(owner, { title: 'Open' })
    await showSaveDialog(owner, { title: 'Save' })
    await showMessageBox(owner, { message: 'Sure?' })
    expect(mocks.dialog.showOpenDialog).toHaveBeenCalledExactlyOnceWith(owner, { title: 'Open' })
    expect(mocks.dialog.showSaveDialog).toHaveBeenCalledExactlyOnceWith(owner, { title: 'Save' })
    expect(mocks.dialog.showMessageBox).toHaveBeenCalledExactlyOnceWith(owner, { message: 'Sure?' })
  })

  it('shows the dialog on its own for a missing owner, without passing a placeholder', async () => {
    for (const missing of [null, undefined]) {
      vi.clearAllMocks()
      expect(await showOpenDialog(missing, { title: 'Open' })).toEqual({ canceled: true, filePaths: [] })
      await showSaveDialog(missing, { title: 'Save' })
      await showMessageBox(missing, { message: 'Sure?' })
      expect(mocks.dialog.showOpenDialog).toHaveBeenCalledExactlyOnceWith({ title: 'Open' })
      expect(mocks.dialog.showSaveDialog).toHaveBeenCalledExactlyOnceWith({ title: 'Save' })
      expect(mocks.dialog.showMessageBox).toHaveBeenCalledExactlyOnceWith({ message: 'Sure?' })
    }
  })
})
