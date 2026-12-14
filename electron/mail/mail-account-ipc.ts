import { BrowserWindow, type IpcMain } from 'electron'
import { createHash } from 'node:crypto'
import type { ImapAccountInput, ImapServerSettings, ImapServerSettingsUpdate, MailAccountSettingsInput, MailAccountSummary } from '@shared/types/mail-types'
import type { DiagnosticRecord } from '../app/diagnostics'
import { showMessageBox, showOpenDialog } from '../app/main-helpers'
import type { DirectoryService } from '../directory/directory-service'
import type { ExchangeProductivityService } from '../exchange/exchange-productivity'
import type { InvitationStore } from '../productivity/calendar/invitation-store'
import type { setupServerNotes } from '../productivity/notes/server-notes-setup'
import type { ProductivityStore } from '../productivity/store'
import type { TaskService } from '../productivity/tasks/task-service'
import { ImapSmtpClient } from './providers/imap-client'
import type { OAuthVault } from './providers/oauth-vault'
import { PROVIDER_PRESETS, validateImapAccount } from './providers/provider-presets'
import type { MailWorkerClient } from './worker/worker-client'

/** IPC for OAuth client registration, the credential vault, and connecting, changing and removing mail accounts. */

const accountColors = ['#1d7a62', '#3b6fd8', '#8a5dc7', '#c2673d', '#b04d73', '#5d7589']
export function accountColor(accountId: string) {
  return accountColors[Number.parseInt(accountId.slice(0, 2), 16) % accountColors.length]
}

export interface MailAccountIpcDeps {
  readonly mainWindow: BrowserWindow | null
  readonly accountProviders: Map<string, MailAccountSummary['provider']>
  readonly taskService: TaskService | null
  readonly exchangeService: ExchangeProductivityService | null
  readonly exchangeIpc: { broadcast(): void } | null
  readonly directoryService: DirectoryService | null
  readonly serverNotes: ReturnType<typeof setupServerNotes> | null
  readonly invitationStore: InvitationStore | null
  requireVault(): OAuthVault
  requireMailWorker(): Pick<MailWorkerClient, 'request'>
  requireProductivityStore(): ProductivityStore
  diagnostic(record: Omit<DiagnosticRecord, 'timestamp'>): void
}

export function registerMailAccountIpc(ipcMain: Pick<IpcMain, 'handle'>, deps: MailAccountIpcDeps) {
  const { accountProviders, requireVault, requireMailWorker, requireProductivityStore, diagnostic } = deps
  ipcMain.handle('gmail:credentials:status', () => requireVault().status())
  ipcMain.handle('mail:credentials:microsoft-status', () => requireVault().microsoftStatus())
  ipcMain.handle('mail:credentials:microsoft-configure', (_event, clientId: string) => requireVault().configureMicrosoft(clientId))
  ipcMain.handle('mail:credentials:vault-status', () => ({ unreadable: requireVault().unreadable }))
  ipcMain.handle('mail:credentials:vault-reset', async (event): Promise<{ reset: boolean; preservedPath?: string }> => {
    const vault = requireVault()
    if (!vault.unreadable) return { reset: false }
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options: Electron.MessageBoxOptions = {
      type: 'warning',
      title: 'Reset saved credentials',
      message: 'Reset the saved credentials for every account?',
      detail: 'Aerio could not read its saved sign-ins and passwords. Resetting starts a new, empty credential store: every mail, calendar and contacts account will need to sign in again. Your mail, drafts and settings stay on this computer, and a copy of the old credential file is kept next to the new one.',
      buttons: ['Reset saved credentials', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true
    }
    const result = await showMessageBox(owner, options)
    if (result.response !== 0) return { reset: false }
    const preservedPath = vault.discardUnreadable()
    diagnostic({ level: 'warn', component: 'app', event: 'credential-vault-reset', details: { preserved: Boolean(preservedPath) } })
    return { reset: true, ...(preservedPath ? { preservedPath } : {}) }
  })
  ipcMain.handle('mail:providers:presets', () => PROVIDER_PRESETS)
  ipcMain.handle('gmail:credentials:import', async () => {
    const options: Electron.OpenDialogOptions = {
      title: 'Import Google Desktop OAuth credentials',
      filters: [{ name: 'Google OAuth JSON', extensions: ['json'] }],
      properties: ['openFile']
    }
    const result = await showOpenDialog(deps.mainWindow, options)
    if (result.canceled || !result.filePaths[0]) return requireVault().status()
    return requireVault().importConfig(result.filePaths[0])
  })
  ipcMain.handle('mail:accounts:list', () => requireMailWorker().request<MailAccountSummary[]>({ type: 'accounts:list' }))
  ipcMain.handle('mail:accounts:update', (_event, input: MailAccountSettingsInput) => {
    if (!input || typeof input.accountId !== 'string' || typeof input.displayName !== 'string' || !input.displayName.trim() || input.displayName.length > 200) throw new Error('Enter a valid sender name')
    if (!/^#[0-9a-f]{6}$/i.test(input.color)) throw new Error('Choose a valid account colour')
    if (typeof input.signature !== 'string' || input.signature.length > 20_000) throw new Error('The signature is too long')
    if (typeof input.syncEnabled !== 'boolean') throw new Error('Invalid account synchronization setting')
    return (async () => {
      if (!input.syncEnabled) await deps.taskService?.stopAccount(input.accountId)
      try {
        const account = await requireMailWorker().request<MailAccountSummary>({ type: 'accounts:update', payload: { ...input, displayName: input.displayName.trim() } })
        if (input.syncEnabled) deps.taskService?.resumeAccount(input.accountId)
        return account
      } catch (error) {
        if (!input.syncEnabled) deps.taskService?.resumeAccount(input.accountId)
        throw error
      }
    })()
  })
  ipcMain.handle('mail:accounts:verify', (_event, accountId: string) => {
    if (typeof accountId !== 'string' || !accountId) throw new Error('Invalid account id')
    return requireMailWorker().request({ type: 'accounts:verify', payload: { accountId } })
  })
  ipcMain.handle('mail:accounts:reconnect', async (_event, accountId: string) => {
    const account = (await requireMailWorker().request<MailAccountSummary[]>({ type: 'accounts:list' })).find((item) => item.id === accountId)
    if (!account) throw new Error('Account not found')
    if (account.provider !== 'gmail' && account.provider !== 'microsoft') throw new Error('Update the app password or server credentials by reconnecting this IMAP account')
    if (account.provider === 'gmail') await requireVault().authorize({ accountId: account.id, email: account.email })
    else await requireVault().authorizeMicrosoft({ accountId: account.id, email: account.email })
    await requireMailWorker().request({ type: 'accounts:verify', payload: { accountId } })
    await requireMailWorker().request({ type: 'sync:start', payload: { accountId } })
    deps.taskService?.resumeAccount(accountId)
  })
  ipcMain.handle('mail:accounts:imap-settings', (_event, accountId: string): ImapServerSettings => {
    if (accountProviders.get(accountId) === 'gmail' || accountProviders.get(accountId) === 'microsoft') throw new Error('This OAuth account does not use IMAP server settings')
    return requireVault().imapSettings(accountId)
  })
  ipcMain.handle('mail:accounts:imap-update', async (_event, accountId: string, input: ImapServerSettingsUpdate): Promise<ImapServerSettings> => {
    if (!input || typeof input !== 'object') throw new Error('Enter valid IMAP and SMTP server settings')
    const current = requireVault().imapCredential(accountId)
    if (input.password !== undefined && typeof input.password !== 'string') throw new Error('Enter a valid password')
    const candidate = validateImapAccount({ ...current, ...input, password: input.password?.trim() || current.password })
    await new ImapSmtpClient(candidate).verify()
    requireVault().storeImap(accountId, candidate)
    await requireMailWorker().request({ type: 'accounts:verify', payload: { accountId } })
    await requireMailWorker().request({ type: 'sync:start', payload: { accountId } })
    return requireVault().imapSettings(accountId)
  })
  ipcMain.handle('mail:accounts:connect', async () => {
    const authorized = await requireVault().authorize()
    const account: MailAccountSummary = {
      id: authorized.accountId,
      provider: 'gmail',
      email: authorized.email,
      displayName: authorized.email.split('@')[0],
      color: accountColor(authorized.accountId),
      status: 'connecting',
      archived: false,
      signature: '',
      notifications: true,
      syncEnabled: true
    }
    accountProviders.set(account.id, account.provider)
    try {
      await requireMailWorker().request({ type: 'accounts:upsert', payload: account })
      await requireMailWorker().request({ type: 'sync:start', payload: { accountId: account.id } })
      return account
    } catch (error) {
      accountProviders.delete(account.id)
      await requireVault().remove(account.id)
      throw error
    }
  })
  ipcMain.handle('mail:accounts:connect-microsoft', async () => {
    const authorized = await requireVault().authorizeMicrosoft()
    const account: MailAccountSummary = {
      id: authorized.accountId,
      provider: 'microsoft',
      email: authorized.email,
      displayName: authorized.displayName,
      color: accountColor(authorized.accountId),
      status: 'connecting',
      archived: false,
      signature: '',
      notifications: true,
      syncEnabled: true
    }
    accountProviders.set(account.id, account.provider)
    try {
      await requireMailWorker().request({ type: 'accounts:upsert', payload: account })
      await requireMailWorker().request({ type: 'accounts:verify', payload: { accountId: account.id } })
      await requireMailWorker().request({ type: 'sync:start', payload: { accountId: account.id } })
      return account
    } catch (error) {
      accountProviders.delete(account.id)
      await requireVault().remove(account.id)
      await requireMailWorker().request({ type: 'accounts:disconnect', payload: { accountId: account.id, mode: 'delete' } })
      throw error
    }
  })
  ipcMain.handle('mail:accounts:connect-imap', async (_event, rawInput: ImapAccountInput) => {
    const input = validateImapAccount(rawInput)
    await new ImapSmtpClient(input).verify()
    const accountId = createHash('sha256').update(`${input.provider}:${input.email}:${input.username}:${input.imapHost}`).digest('hex').slice(0, 24)
    const account: MailAccountSummary = {
      id: accountId,
      provider: input.provider,
      email: input.email,
      displayName: input.displayName?.trim() || input.email.split('@')[0],
      color: accountColor(accountId),
      status: 'connecting',
      archived: false,
      signature: '',
      notifications: true,
      syncEnabled: true
    }
    requireVault().storeImap(accountId, input)
    accountProviders.set(account.id, account.provider)
    try {
      await requireMailWorker().request({ type: 'accounts:upsert', payload: account })
      await requireMailWorker().request({ type: 'sync:start', payload: { accountId } })
      return account
    } catch (error) {
      accountProviders.delete(account.id)
      await requireVault().remove(account.id)
      await requireMailWorker().request({ type: 'accounts:disconnect', payload: { accountId, mode: 'delete' } })
      throw error
    }
  })
  ipcMain.handle('mail:accounts:disconnect', async (_event, accountId: string, mode: 'archive' | 'delete') => {
    if (typeof accountId !== 'string' || !accountId || !['archive', 'delete'].includes(mode)) throw new Error('Invalid account disconnect request')
    await deps.taskService?.stopAccount(accountId)
    await requireVault().remove(accountId)
    await requireMailWorker().request({ type: 'accounts:disconnect', payload: { accountId, mode } })
    requireProductivityStore().removeAccount(accountId)
    if (deps.exchangeService?.hasAccount(accountId)) { deps.exchangeService.removeAccount(accountId); deps.exchangeIpc?.broadcast() }
    deps.directoryService?.removeAccount(accountId)
    deps.serverNotes?.removeAccount(accountId)
    if (mode === 'delete') deps.invitationStore?.removeAccount(accountId)
    accountProviders.delete(accountId)
    if (mode === 'delete') await deps.taskService?.removeAccount(accountId)
    else await deps.taskService?.accountChanged()
  })
}
