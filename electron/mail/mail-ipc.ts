import { app, BrowserWindow, shell, type IpcMain } from 'electron'
import { mkdirSync } from 'node:fs'
import { arch, platform, release } from 'node:os'
import { join } from 'node:path'
import type { AppPreferences } from '@shared/types/types'
import type {
  ApplyMailActionInput,
  CreateMailFolderInput,
  DeleteMailFolderInput,
  MailAccountSummary,
  MailAccountUnreadCounts,
  MailAttachmentPage,
  MailContactHistoryPage,
  MailDiagnosticHealth,
  MailDraftAttachmentFile,
  MailDraftInput,
  MailDraftRecord,
  MailDraftResult,
  MailFolderDeletePreview,
  MailFolderMutationResult,
  MailFolderUnreadCounts,
  MailLabel,
  MailMessageSource,
  MailPage,
  MailQuery,
  MailQuickAction,
  MailQuickActionRunResult,
  MailReceiptInfo,
  MailRecipientSuggestion,
  MailReplyWatch,
  MailReplyWatchInput,
  MailRule,
  MailRuleRunResult,
  MailSavedSearch,
  MailSavedSearchInput,
  MailSnooze,
  MailStorageStats,
  MailThreadDetail,
  PendingOperation,
  SyncProgress,
  UpdateMailFolderInput
} from '@shared/types/mail-types'
import { validateMailQuickAction, validateMailQuickActionTargets } from '@shared/mail/mail-quick-actions'
import { validateMailSavedSearch } from '@shared/mail/mail-saved-search'
import { normalizeReadReceiptPolicy } from '@shared/mail/mail-send-options'
import { DANGEROUS_ATTACHMENT_MESSAGE, isDangerousToOpen } from '../app/attachment-safety'
import type { DiagnosticLogger, DiagnosticRecord } from '../app/diagnostics'
import { safeFilename, showSaveDialog } from '../app/main-helpers'
import type { ChatRuntime } from '../chat/chat-main'
import type { TaskService } from '../productivity/tasks/task-service'
import { normalizeAttachmentQuery } from './attachments/attachment-index'
import { validateFutureDate } from './compose/draft-validation'
import { normalizeContactHistoryQuery } from './contact-history'
import { registerMailFolderPreferenceHandlers } from './folders/folder-preference-ipc'
import { validateCreateFolder, validateDeleteFolder, validateFolderReference, validateUpdateFolder } from './folders/folder-validation'
import { assertOpenPgpSendable } from './openpgp/openpgp-ipc'
import type { OpenPgpKeyring } from './openpgp/openpgp-keyring'
import type { OAuthVault } from './providers/oauth-vault'
import { registerMailRuleHandlers } from './rules/server-rule-ipc'
import { assertSmimeSendable } from './smime/smime-ipc'
import type { SmimeStore } from './smime/smime-store'
import type { MessageLocalStore } from './store/message-local-store'
import type { MailWorkerClient } from './worker/worker-client'

/**
 * IPC for reading and changing mail through the mail worker: conversations, actions, reminders, reply watches,
 * drafts and sending, folders, rules, saved searches, quick actions, synchronization, diagnostics, connectivity
 * and attachments. Every handler validates what the renderer sent before the worker sees it.
 */

export interface MailIpcDeps {
  readonly mainWindow: BrowserWindow | null
  readonly accountProviders: Map<string, MailAccountSummary['provider']>
  readonly approvedAttachmentPaths: Set<string>
  readonly messageLocalStore: MessageLocalStore | null
  readonly diagnostics: DiagnosticLogger | null
  readonly taskService: TaskService | null
  readonly davIpc: { flushNow(): unknown } | null
  readonly exchangeIpc: { flushNow(): unknown } | null
  readonly chatRuntime: ChatRuntime | null
  /** The renderer's last reported connectivity; other services read it to decide whether to go online. */
  taskNetworkOnline: boolean
  requireMailWorker(): MailWorkerClient
  requireVault(): OAuthVault
  requireOpenPgp(): OpenPgpKeyring
  requireSmime(): SmimeStore
  loadPreferences(): AppPreferences
  validateDraft(input: MailDraftInput, forSend?: boolean): MailDraftInput
  mailAttachmentTempDirectory(): string
  diagnostic(record: Omit<DiagnosticRecord, 'timestamp'>): void
}

export function registerMailIpc(ipcMain: Pick<IpcMain, 'handle'>, deps: MailIpcDeps) {
  const { accountProviders, approvedAttachmentPaths, requireMailWorker, requireVault, requireOpenPgp, requireSmime, loadPreferences, validateDraft, mailAttachmentTempDirectory, diagnostic } = deps
  ipcMain.handle('mail:labels:list', (_event, accountIds?: string[]) =>
    requireMailWorker().request<MailLabel[]>({ type: 'labels:list', payload: { accountIds } }))
  ipcMain.handle('mail:recipients:suggest', (_event, query: string, accountIds?: string[]) =>
    requireMailWorker().request<MailRecipientSuggestion[]>({ type: 'recipients:suggest', payload: { query: typeof query === 'string' ? query.slice(0, 200) : '', accountIds } }))
  ipcMain.handle('mail:threads:list', (_event, query: MailQuery) =>
    requireMailWorker().request<MailPage>({ type: 'mail:list', payload: query }))
  ipcMain.handle('mail:folders:unread-counts', (_event, accountIds?: string[]) =>
    requireMailWorker().request<MailFolderUnreadCounts>({ type: 'mail:unread-counts', payload: { accountIds } }))
  ipcMain.handle('mail:accounts:unread-counts', () =>
    requireMailWorker().request<MailAccountUnreadCounts>({ type: 'mail:account-unread-counts' }))
  ipcMain.handle('mail:threads:get', async (_event, accountId: string, threadId: string, allowRemoteImages?: boolean) => {
    const thread = await requireMailWorker().request<MailThreadDetail>({ type: 'mail:thread', payload: { accountId, threadId, allowRemoteImages } })
    return { ...thread, messages: thread.messages.map((message) => ({ ...message, local: deps.messageLocalStore?.get({ accountId, messageId: message.id }) })) }
  })
  ipcMain.handle('mail:message:source', (_event, accountId: string, messageId: string) =>
    requireMailWorker().request<MailMessageSource>({ type: 'mail:source', payload: { accountId, messageId } }))
  // The receipt policy is read here, never trusted from the renderer.
  ipcMain.handle('mail:receipts:inspect', (_event, accountId: string, messageId: string) => {
    if (typeof accountId !== 'string' || !accountId || accountId.length > 200 || typeof messageId !== 'string' || !messageId || messageId.length > 500) throw new Error('Choose a valid message')
    return requireMailWorker().request<MailReceiptInfo>({ type: 'receipts:inspect', payload: { accountId, messageId, policy: normalizeReadReceiptPolicy(loadPreferences().settings.readReceiptPolicy) } })
  })
  ipcMain.handle('mail:receipts:respond', (_event, accountId: string, messageId: string, decision: 'send' | 'decline') => {
    if (typeof accountId !== 'string' || !accountId || accountId.length > 200 || typeof messageId !== 'string' || !messageId || messageId.length > 500 || (decision !== 'send' && decision !== 'decline')) throw new Error('Choose a valid read receipt response')
    return requireMailWorker().request<MailReceiptInfo>({ type: 'receipts:respond', payload: { accountId, messageId, decision, policy: normalizeReadReceiptPolicy(loadPreferences().settings.readReceiptPolicy) } })
  })
  ipcMain.handle('mail:actions:apply', (_event, input: ApplyMailActionInput) =>
    requireMailWorker().request<PendingOperation>({ type: 'mail:action', payload: input }))
  ipcMain.handle('mail:actions:undo', (_event, operationId: string) =>
    requireMailWorker().request<boolean>({ type: 'mail:undo', payload: { operationId } }))
  ipcMain.handle('mail:snooze', (_event, accountId: string, threadIds: string[], until: string) => {
    if (typeof accountId !== 'string' || !accountId || accountId.length > 200 || !Array.isArray(threadIds) || !threadIds.length || threadIds.length > 500 || threadIds.some((id) => typeof id !== 'string' || !id || id.length > 500)) throw new Error('Choose valid conversations to snooze')
    return requireMailWorker().request<MailSnooze[]>({ type: 'mail:snooze', payload: { accountId, threadIds, until: validateFutureDate(until, 'Reminder time') } })
  })
  ipcMain.handle('mail:unsnooze', (_event, accountId: string, threadIds: string[]) => {
    if (typeof accountId !== 'string' || !accountId || !Array.isArray(threadIds) || !threadIds.length || threadIds.some((id) => typeof id !== 'string' || !id)) throw new Error('Choose valid conversations to restore')
    return requireMailWorker().request<boolean>({ type: 'mail:unsnooze', payload: { accountId, threadIds } })
  })
  ipcMain.handle('mail:reply-watches:list', (_event, accountIds?: string[]) =>
    requireMailWorker().request<MailReplyWatch[]>({ type: 'reply-watches:list', payload: { accountIds: Array.isArray(accountIds) ? accountIds.filter((id) => typeof id === 'string').slice(0, 100) : undefined } }))
  ipcMain.handle('mail:reply-watches:create', (_event, input: MailReplyWatchInput) => {
    const valid = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 500
    if (!input || !valid(input.accountId) || (valid(input.draftId) === valid(input.messageId))) throw new Error('Choose a sent or outgoing message to watch')
    return requireMailWorker().request<MailReplyWatch>({ type: 'reply-watches:create', payload: {
      accountId: input.accountId,
      ...(input.draftId ? { draftId: input.draftId } : { messageId: input.messageId }),
      deadlineAt: input.deadlineAt ? validateFutureDate(input.deadlineAt, 'Reply deadline') : undefined
    } })
  })
  ipcMain.handle('mail:reply-watches:cancel', (_event, id: string) => {
    if (typeof id !== 'string' || !id || id.length > 200) throw new Error('Invalid reply watch')
    return requireMailWorker().request<boolean>({ type: 'reply-watches:cancel', payload: { id } })
  })
  ipcMain.handle('mail:drafts:save', (_event, input: MailDraftInput) =>
    requireMailWorker().request({ type: 'drafts:save', payload: validateDraft(input) }))
  // Sign/Encrypt drafts are checked before queuing; delivery checks again and never falls back to plaintext.
  ipcMain.handle('mail:drafts:send', (_event, input: MailDraftInput) => {
    const draft = validateDraft(input, true)
    return assertOpenPgpSendable(requireOpenPgp(), requireMailWorker(), draft)
      .then(() => assertSmimeSendable(requireSmime(), requireMailWorker(), draft))
      .then(() => requireMailWorker().request({ type: 'drafts:send', payload: draft }))
  })
  ipcMain.handle('mail:drafts:schedule', (_event, input: MailDraftInput, deliveryAt: string) => {
    const draft = validateDraft(input, true)
    const at = validateFutureDate(deliveryAt, 'Scheduled send time')
    return assertOpenPgpSendable(requireOpenPgp(), requireMailWorker(), draft)
      .then(() => assertSmimeSendable(requireSmime(), requireMailWorker(), draft))
      .then(() => requireMailWorker().request({ type: 'drafts:schedule', payload: { input: draft, deliveryAt: at } }))
  })
  ipcMain.handle('mail:drafts:cancel-send', (_event, id: string) => {
    if (typeof id !== 'string' || !id || id.length > 200) throw new Error('Invalid queued message id')
    return requireMailWorker().request<MailDraftResult>({ type: 'drafts:cancel-send', payload: { id } })
  })
  ipcMain.handle('mail:drafts:list', async (_event, accountIds?: string[]) => {
    const drafts = await requireMailWorker().request<MailDraftRecord[]>({ type: 'drafts:list', payload: { accountIds } })
    for (const draft of drafts) for (const path of draft.attachmentPaths) approvedAttachmentPaths.add(path)
    return drafts
  })
  ipcMain.handle('mail:drafts:get', async (_event, id: string) => {
    if (typeof id !== 'string' || !id || id.length > 200) throw new Error('Invalid draft id')
    const draft = await requireMailWorker().request<MailDraftRecord | undefined>({ type: 'drafts:get', payload: { id } })
    if (draft) for (const path of draft.attachmentPaths) approvedAttachmentPaths.add(path)
    return draft
  })
  ipcMain.handle('mail:drafts:delete', (_event, id: string) => {
    if (typeof id !== 'string' || !id || id.length > 200) throw new Error('Invalid draft id')
    return requireMailWorker().request<MailDraftResult>({ type: 'drafts:delete', payload: { id } })
  })
  ipcMain.handle('mail:drafts:stage-message-attachments', async (_event, draftId: string, accountId: string, messageId: string) => {
    if (![draftId, accountId, messageId].every((value) => typeof value === 'string' && value.length > 0 && value.length <= 500)) throw new Error('Invalid attachment staging request')
    const files = await requireMailWorker().request<MailDraftAttachmentFile[]>({ type: 'drafts:stage-message-attachments', payload: { draftId, accountId, messageId } })
    for (const file of files) approvedAttachmentPaths.add(file.path)
    return files
  })
  ipcMain.handle('mail:folders:create', (_event, input: CreateMailFolderInput) =>
    requireMailWorker().request<MailFolderMutationResult>({ type: 'folders:create', payload: validateCreateFolder(input) }))
  ipcMain.handle('mail:folders:update', (_event, input: UpdateMailFolderInput) =>
    requireMailWorker().request<MailFolderMutationResult>({ type: 'folders:update', payload: validateUpdateFolder(input) }))
  ipcMain.handle('mail:folders:delete', (_event, input: DeleteMailFolderInput) =>
    requireMailWorker().request<MailFolderMutationResult>({ type: 'folders:delete', payload: validateDeleteFolder(input) }))
  ipcMain.handle('mail:folders:delete-preview', (_event, accountId: string, labelId: string) =>
    requireMailWorker().request<MailFolderDeletePreview>({ type: 'folders:delete-preview', payload: validateFolderReference(accountId, labelId) }))
  registerMailFolderPreferenceHandlers(ipcMain, (command) => requireMailWorker().request(command))
  ipcMain.handle('mail:rules:list', (_event, accountIds?: string[]) =>
    requireMailWorker().request<MailRule[]>({ type: 'rules:list', payload: { accountIds } }))
  registerMailRuleHandlers(ipcMain, {
    request: (command) => requireMailWorker().request(command),
    provider: (accountId) => accountProviders.get(accountId),
    accessToken: async (accountId, provider) => {
      const credential = await requireVault().credential(accountId, provider)
      if (credential.type !== 'oauth') throw new Error('This account has no server rules')
      return credential.accessToken
    },
    access: (accountId, provider) => requireVault().mailSettingsAccess(accountId, provider, 'server-rules'),
    diagnostic: (event, accountId, details) => diagnostic({ level: 'info', component: 'provider', event, accountId, details })
  })
  ipcMain.handle('mail:rules:delete', (_event, id: string) => {
    if (typeof id !== 'string' || !id || id.length > 200) throw new Error('Invalid rule id')
    return requireMailWorker().request({ type: 'rules:delete', payload: { id } })
  })
  ipcMain.handle('mail:rules:run', (_event, id: string) => {
    if (typeof id !== 'string' || !id || id.length > 200) throw new Error('Invalid rule id')
    return requireMailWorker().request<MailRuleRunResult>({ type: 'rules:run', payload: { id } })
  })
  ipcMain.handle('mail:saved-searches:list', () =>
    requireMailWorker().request<MailSavedSearch[]>({ type: 'saved-searches:list' }))
  ipcMain.handle('mail:saved-searches:save', (_event, input: MailSavedSearchInput) =>
    requireMailWorker().request<MailSavedSearch>({ type: 'saved-searches:save', payload: validateMailSavedSearch(input) }))
  ipcMain.handle('mail:saved-searches:delete', (_event, id: string) => {
    if (typeof id !== 'string' || !id || id.length > 500) throw new Error('Invalid saved search id')
    return requireMailWorker().request({ type: 'saved-searches:delete', payload: { id } })
  })
  const quickActionId = (id: unknown) => {
    if (typeof id !== 'string' || !id || id.length > 500) throw new Error('Invalid quick action id')
    return id
  }
  ipcMain.handle('mail:quick-actions:list', () =>
    requireMailWorker().request<MailQuickAction[]>({ type: 'quick-actions:list' }))
  ipcMain.handle('mail:quick-actions:save', (_event, input: unknown) =>
    requireMailWorker().request<MailQuickAction>({ type: 'quick-actions:save', payload: validateMailQuickAction(input) }))
  ipcMain.handle('mail:quick-actions:delete', (_event, id: unknown) =>
    requireMailWorker().request({ type: 'quick-actions:delete', payload: { id: quickActionId(id) } }))
  ipcMain.handle('mail:quick-actions:run', (_event, id: unknown, targets: unknown) =>
    requireMailWorker().request<MailQuickActionRunResult>({ type: 'quick-actions:run', payload: { id: quickActionId(id), targets: validateMailQuickActionTargets(targets) } }))
  ipcMain.handle('mail:sync:start', (_event, accountId?: string) =>
    requireMailWorker().request({ type: 'sync:start', payload: { accountId } }))
  ipcMain.handle('mail:sync:pause', (_event, accountId: string) =>
    requireMailWorker().request({ type: 'sync:pause', payload: { accountId } }))
  ipcMain.handle('mail:sync:resume', (_event, accountId: string) =>
    requireMailWorker().request({ type: 'sync:resume', payload: { accountId } }))
  ipcMain.handle('mail:sync:rebuild', (_event, accountId: string) =>
    requireMailWorker().request({ type: 'sync:rebuild', payload: { accountId } }))
  ipcMain.handle('mail:sync:progress', () =>
    requireMailWorker().request<SyncProgress[]>({ type: 'sync:progress' }))
  ipcMain.handle('mail:storage', () =>
    requireMailWorker().request<MailStorageStats>({ type: 'storage:stats' }))
  ipcMain.handle('mail:diagnostics:health', () =>
    requireMailWorker().request<MailDiagnosticHealth>({ type: 'diagnostics:health' }))
  ipcMain.handle('mail:diagnostics:export', async (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    const result = await showSaveDialog(owner, { title: 'Export Aerio diagnostics', defaultPath: `aerio-diagnostics-${new Date().toISOString().slice(0, 10)}.json`, filters: [{ name: 'JSON', extensions: ['json'] }] })
    if (result.canceled || !result.filePath) return {}
    const health = await requireMailWorker().request<MailDiagnosticHealth>({ type: 'diagnostics:health' })
    deps.diagnostics?.exportBundle(result.filePath, {
      appVersion: app.getVersion(),
      electronVersion: process.versions.electron,
      nodeVersion: process.versions.node,
      operatingSystem: `${platform()} ${release()} ${arch()}`,
      packaged: app.isPackaged
    }, health)
    diagnostic({ level: 'info', component: 'app', event: 'diagnostics-exported' })
    return { savedPath: result.filePath }
  })
  ipcMain.handle('mail:network', (_event, online: boolean) => {
    if (typeof online !== 'boolean') throw new Error('Invalid network state')
    deps.taskNetworkOnline = online
    if (online) void deps.taskService?.flush().catch(() => {})
    if (online) void deps.davIpc?.flushNow()
    if (online) void deps.exchangeIpc?.flushNow()
    deps.chatRuntime?.networkChanged()
    return requireMailWorker().request({ type: 'network', payload: { online } })
  })
  ipcMain.handle('mail:attachments:list', (_event, query: unknown) =>
    requireMailWorker().request<MailAttachmentPage>({ type: 'attachments:list', payload: normalizeAttachmentQuery(query) }))
  ipcMain.handle('mail:contact-history:messages', (_event, query: unknown) =>
    requireMailWorker().request<MailContactHistoryPage>({ type: 'contacts:history', payload: normalizeContactHistoryQuery(query) }))
  ipcMain.handle('mail:attachment:open', async (_event, accountId: string, messageId: string, attachmentId: string, filename: string) => {
    // Programs, scripts and shortcuts are never launched from a message; the user can still save them.
    const name = safeFilename(typeof filename === 'string' ? filename : '')
    if (typeof filename !== 'string' || isDangerousToOpen(filename) || isDangerousToOpen(name)) return { error: DANGEROUS_ATTACHMENT_MESSAGE }
    const directory = mailAttachmentTempDirectory()
    mkdirSync(directory, { recursive: true })
    const targetPath = join(directory, `${crypto.randomUUID()}-${name}`)
    await requireMailWorker().request({ type: 'attachment:extract', payload: { accountId, messageId, attachmentId, targetPath } })
    const error = await shell.openPath(targetPath)
    return error ? { error } : {}
  })
  ipcMain.handle('mail:attachment:save', async (_event, accountId: string, messageId: string, attachmentId: string, filename: string) => {
    const options: Electron.SaveDialogOptions = { title: 'Save attachment', defaultPath: safeFilename(filename) }
    const result = await showSaveDialog(deps.mainWindow, options)
    if (result.canceled || !result.filePath) return {}
    await requireMailWorker().request({ type: 'attachment:extract', payload: { accountId, messageId, attachmentId, targetPath: result.filePath } })
    return { savedPath: result.filePath }
  })
}
