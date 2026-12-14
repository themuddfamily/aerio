import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import { validContactInterchangeFields, validContactLists } from '@shared/util/interchange-validation'
import type { LocalModuleSnapshot } from '@shared/types/productivity-types'
import { parseMailTemplateBackup, type MailTemplateBackup, type MailTemplateStore } from '../mail/compose/template-store'
import { NOTE_ATTACHMENT_LIMIT, normalizeRichNotes, validNoteRichFields } from '../productivity/notes/note-rich-body'
import { TaskAttachmentFiles } from '../productivity/tasks/task-attachments'
import { archivedAttachmentsMatch, type ArchivedTaskAttachment } from '../productivity/tasks/task-backup'
import { validLocalTaskExtras, type registerTaskExtras } from '../productivity/tasks/task-extras-ipc'

// Local Tasks, Notes and Contacts: snapshot validation, managed note attachment files,
// and the export/restore backup format. Used by the local-data IPC handlers in main.ts.

type TaskExtras = ReturnType<typeof registerTaskExtras>

export const NOTE_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024
const NOTE_BACKUP_ATTACHMENT_MAX_BYTES = 100 * 1024 * 1024

export function noteAttachmentsDirectory() {
  return join(app.getPath('userData'), 'note-attachments')
}

export function isManagedNoteAttachmentPath(path: string) {
  const root = resolve(noteAttachmentsDirectory())
  const candidate = resolve(path)
  const nested = relative(root, candidate)
  return Boolean(nested) && !nested.startsWith('..') && !isAbsolute(nested)
}

function referencedNoteAttachmentPaths(snapshot: LocalModuleSnapshot) {
  return new Set(snapshot.notes.flatMap((note) => note.attachments ?? []).flatMap((attachment) => attachment.path ? [resolve(attachment.path)] : []))
}

export function cleanupRemovedNoteAttachments(previous: LocalModuleSnapshot, next: LocalModuleSnapshot) {
  const retained = referencedNoteAttachmentPaths(next)
  for (const path of referencedNoteAttachmentPaths(previous)) {
    if (!retained.has(path) && isManagedNoteAttachmentPath(path) && existsSync(path)) {
      try { unlinkSync(path) } catch { /* The next cleanup pass can retry an in-use file. */ }
    }
  }
}

export function validLocalModules(value: unknown): value is LocalModuleSnapshot {
  if (!value || typeof value !== 'object') return false
  const input = value as Partial<LocalModuleSnapshot>
  if (!Array.isArray(input.tasks) || !Array.isArray(input.notes) || input.tasks.length > 100_000 || input.notes.length > 100_000) return false
  if (input.contacts !== undefined && (!Array.isArray(input.contacts) || input.contacts.length > 100_000)) return false
  const uniqueIds = (records: { id: string }[]) => new Set(records.map((record) => record?.id)).size === records.length
  if (!uniqueIds(input.tasks) || !uniqueIds(input.notes) || !uniqueIds(input.contacts ?? [])) return false
  const text = (candidate: unknown, max: number, required = false) => typeof candidate === 'string' && candidate.length <= max && (!required || Boolean(candidate.trim()))
  return input.tasks.every((task) => task && text(task.id, 300, true) && text(task.listId, 300, true) && text(task.title, 10_000, true) &&
      (task.notes === undefined || text(task.notes, 1_000_000)) && (task.due === undefined || (text(task.due, 100) && Number.isFinite(Date.parse(task.due)))) &&
      ['low', 'normal', 'high'].includes(task.priority) && typeof task.completed === 'boolean' && Array.isArray(task.subtasks) && task.subtasks.length <= 10_000 &&
      uniqueIds(task.subtasks) && task.subtasks.every((subtask) => subtask && text(subtask.id, 300, true) && text(subtask.title, 10_000, true) && typeof subtask.completed === 'boolean') &&
      (task.recurrence === undefined || ['none', 'daily', 'weekly', 'monthly'].includes(task.recurrence)) &&
      validLocalTaskExtras(task)) &&
    input.notes.every((note) => note && text(note.id, 300, true) && text(note.folder, 300, true) && text(note.title, 10_000, true) && text(note.content, 10_000_000) &&
      Array.isArray(note.tags) && note.tags.length <= 1_000 && note.tags.every((tag) => text(tag, 300, true)) && typeof note.pinned === 'boolean' && typeof note.archived === 'boolean' &&
      text(note.updatedAt, 100) && Number.isFinite(Date.parse(note.updatedAt)) && (note.color === undefined || text(note.color, 100)) &&
      validNoteRichFields(note) &&
      (note.attachments === undefined || (Array.isArray(note.attachments) && note.attachments.length <= NOTE_ATTACHMENT_LIMIT && uniqueIds(note.attachments) && note.attachments.every((attachment) =>
        attachment && text(attachment.id, 300, true) && text(attachment.name, 1_000, true) && Number.isSafeInteger(attachment.size) && attachment.size >= 0 && attachment.size <= NOTE_ATTACHMENT_MAX_BYTES &&
        text(attachment.path, 32_767, true) && (attachment.mime === undefined || text(attachment.mime, 300)))))) &&
    (input.contacts ?? []).every((contact) => contact && text(contact.id, 300, true) && text(contact.name, 10_000, true) && text(contact.email, 10_000) &&
      text(contact.group, 300, true) && text(contact.color, 100, true) && typeof contact.favorite === 'boolean' && contact.source === 'local' &&
      [contact.phone, contact.company, contact.title, contact.notes].every((field) => field === undefined || text(field, 1_000_000)) &&
      validContactInterchangeFields(contact)) &&
    (input.contactLists === undefined || validContactLists(input.contactLists))
}

interface ArchivedNoteAttachment {
  id: string
  name: string
  size: number
  mime?: string
  dataBase64: string
}

export interface LocalDataBackup {
  format: 'aerio-local-data'
  schemaVersion: 1 | 2 | 3
  exportedAt: string
  data: LocalModuleSnapshot
  attachments?: ArchivedNoteAttachment[]
  /** Schema 3 (E44): local task attachment files. Earlier schemas restore tasks without attachments. */
  taskAttachments?: ArchivedTaskAttachment[]
  /** Optional so older backups still restore; when present it replaces local mail templates. */
  mailTemplates?: MailTemplateBackup
}

export function localDataBackupFromUnknown(value: unknown): LocalDataBackup | undefined {
  if (!value || typeof value !== 'object') return
  const backup = value as Partial<LocalDataBackup>
  if (backup.format !== 'aerio-local-data' || (backup.schemaVersion !== 1 && backup.schemaVersion !== 2 && backup.schemaVersion !== 3) || typeof backup.exportedAt !== 'string' || !Number.isFinite(Date.parse(backup.exportedAt)) || !validLocalModules(backup.data)) return
  if (backup.schemaVersion === 1 && backup.data.notes.some((note) => (note.attachments?.length ?? 0) > 0)) return
  const taskAttachments = backup.data.tasks.flatMap((task) => task.attachments ?? [])
  if (backup.schemaVersion === 3 ? !archivedAttachmentsMatch(taskAttachments, backup.taskAttachments ?? []) : backup.taskAttachments !== undefined || taskAttachments.length > 0) return
  if (backup.mailTemplates !== undefined && !parseMailTemplateBackup(backup.mailTemplates)) return
  if (backup.schemaVersion !== 1 && (!Array.isArray(backup.attachments) || backup.attachments.length > 5_000 || !backup.attachments.every((attachment) =>
    attachment && typeof attachment.id === 'string' && Boolean(attachment.id.trim()) && attachment.id.length <= 300 &&
    typeof attachment.name === 'string' && Boolean(attachment.name.trim()) && attachment.name.length <= 1_000 &&
    Number.isSafeInteger(attachment.size) && attachment.size >= 0 && attachment.size <= NOTE_ATTACHMENT_MAX_BYTES &&
    (attachment.mime === undefined || (typeof attachment.mime === 'string' && attachment.mime.length <= 300)) &&
    typeof attachment.dataBase64 === 'string' && attachment.dataBase64.length <= Math.ceil(NOTE_ATTACHMENT_MAX_BYTES / 3) * 4 + 4 &&
    /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(attachment.dataBase64)))) return
  if (backup.schemaVersion !== 1 && new Set(backup.attachments!.map((attachment) => attachment.id)).size !== backup.attachments!.length) return
  if (backup.schemaVersion !== 1) {
    const archived = new Map(backup.attachments!.map((attachment) => [attachment.id, attachment]))
    const referenced = new Set<string>()
    for (const attachment of backup.data.notes.flatMap((note) => note.attachments ?? [])) {
      const stored = archived.get(attachment.id)
      if (!stored || stored.name !== attachment.name || stored.size !== attachment.size || stored.mime !== attachment.mime) return
      referenced.add(attachment.id)
    }
    if (referenced.size !== archived.size) return
  }
  return backup as LocalDataBackup
}

export function createLocalDataBackup(snapshot: LocalModuleSnapshot, mailTemplateStore: MailTemplateStore | null | undefined): LocalDataBackup {
  const archived = new Map<string, ArchivedNoteAttachment>()
  const sources = new Map<string, string>()
  let total = 0
  for (const attachment of snapshot.notes.flatMap((note) => note.attachments ?? [])) {
    const previous = archived.get(attachment.id)
    if (previous) {
      if (previous.name !== attachment.name || previous.size !== attachment.size || previous.mime !== attachment.mime || !attachment.path || sources.get(attachment.id) !== resolve(attachment.path)) throw new Error('Notes contain conflicting attachment references; fix them before exporting')
      continue
    }
    if (!attachment.path || !isManagedNoteAttachmentPath(attachment.path) || !existsSync(attachment.path)) throw new Error(`The note attachment “${attachment.name}” is unavailable`)
    const bytes = Buffer.from(readFileSync(attachment.path))
    if (bytes.byteLength !== attachment.size || bytes.byteLength > NOTE_ATTACHMENT_MAX_BYTES) throw new Error(`The note attachment “${attachment.name}” changed or is too large`)
    total += bytes.byteLength
    if (total > NOTE_BACKUP_ATTACHMENT_MAX_BYTES) throw new Error('Note attachments exceed the 100 MB backup limit')
    archived.set(attachment.id, { id: attachment.id, name: attachment.name, size: bytes.byteLength, mime: attachment.mime, dataBase64: bytes.toString('base64') })
    sources.set(attachment.id, resolve(attachment.path))
  }
  const taskAttachments = new TaskAttachmentFiles(join(app.getPath('userData'), 'task-attachments')).archive(snapshot.tasks.flatMap((task) => task.attachments ?? []), NOTE_BACKUP_ATTACHMENT_MAX_BYTES - total)
  return {
    format: 'aerio-local-data', schemaVersion: 3, exportedAt: new Date().toISOString(), data: snapshot, attachments: [...archived.values()], taskAttachments,
    ...(mailTemplateStore ? { mailTemplates: mailTemplateStore.exportBackup() } : {})
  }
}

export function materializeLocalDataBackup(backup: LocalDataBackup, taskExtras: TaskExtras | null | undefined): { snapshot: LocalModuleSnapshot; createdPaths: string[] } {
  if (backup.schemaVersion === 1) return { snapshot: normalizeRichNotes(backup.data), createdPaths: [] }
  const archived = new Map((backup.attachments ?? []).map((attachment) => [attachment.id, attachment]))
  const paths = new Map<string, string>()
  const createdPaths: string[] = []
  let total = 0
  try {
    const notes = backup.data.notes.map((note) => ({
      ...note,
      attachments: note.attachments?.map((attachment) => {
        const stored = archived.get(attachment.id)
        if (!stored) throw new Error(`The backup is missing the attachment “${attachment.name}”`)
        const bytes = Buffer.from(stored.dataBase64, 'base64')
        if (bytes.byteLength !== stored.size || bytes.toString('base64') !== stored.dataBase64 || bytes.byteLength > NOTE_ATTACHMENT_MAX_BYTES) {
          throw new Error(`The backup attachment “${attachment.name}” is invalid`)
        }
        total += paths.has(attachment.id) ? 0 : bytes.byteLength
        if (total > NOTE_BACKUP_ATTACHMENT_MAX_BYTES) throw new Error('Note attachments exceed the 100 MB restore limit')
        let path = paths.get(attachment.id)
        if (!path) {
          const extension = extname(stored.name)
          path = join(noteAttachmentsDirectory(), `${crypto.randomUUID()}${extension.length <= 12 ? extension : ''}`)
          mkdirSync(noteAttachmentsDirectory(), { recursive: true })
          createdPaths.push(path)
          writeFileSync(path, bytes, { mode: 0o600 })
          paths.set(attachment.id, path)
        }
        return { id: stored.id, name: stored.name, size: stored.size, mime: stored.mime, path, ...(attachment.inline ? { inline: true } : {}) }
      })
    }))
    if (!taskExtras) throw new Error('Task storage is not ready')
    const tasks = taskExtras.materializeLocalTasks(backup.data.tasks, backup.taskAttachments ?? [])
    createdPaths.push(...tasks.created)
    return { snapshot: normalizeRichNotes({ ...backup.data, notes, tasks: tasks.tasks }), createdPaths }
  } catch (error) {
    for (const path of createdPaths) {
      try { if (existsSync(path)) unlinkSync(path) } catch { /* Do not mask the restore validation error. */ }
    }
    throw error
  }
}
