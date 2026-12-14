import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { OAuth2Client, CodeChallengeMethod, type Credentials } from 'google-auth-library'
import { safeStorage, shell } from 'electron'
import type { MailCredentialStatus, ImapAccountInput, ImapServerSettings, MailProviderId } from '@shared/types/mail-types'
import type { Pop3ConnectionConfig } from '@shared/types/pop3-types'
import {
  parseDesktopOAuthConfig,
  parseMicrosoftClientId,
  type BuiltInOAuthClients,
  type DesktopOAuthConfig
} from './oauth-config'
import { sendOAuthCallbackPage } from './oauth-callback-page'
import { assertSecureCredentialStorage } from '../store/secure-storage'
import { mailSettingsScopeStatus, type MailSettingsFeature } from '../mail-settings-scopes'

interface StoredOAuthData {
  googleConfig?: DesktopOAuthConfig
  googleTokens: Record<string, Credentials>
  googleCalendarWrite: Record<string, boolean>
  microsoftConfig?: { clientId: string }
  microsoftTokens: Record<string, MicrosoftTokenSet>
  imapAccounts: Record<string, ImapAccountInput>
  /** POP3 connection settings and passwords (E38). */
  pop3Accounts?: Record<string, Pop3ConnectionConfig>
  exchangeAccounts?: Record<string, import('../../exchange/exchange-config').ExchangeAccountConfig>
}

interface MicrosoftTokenSet {
  accessToken: string
  refreshToken: string
  expiresAt: number
  scope?: string
}

const SCOPES = [
  'https://www.googleapis.com/auth/gmail.modify',
  // Automatic replies (users.settings.vacation) and server rules
  // (users.settings.filters). Existing grants keep working without it; both
  // screens detect its absence and offer a reconnect.
  'https://www.googleapis.com/auth/gmail.settings.basic',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events',
  // Free/busy lookup for the scheduling assistant (freeBusy.query does not accept
  // calendar.events). Older grants are asked to reconnect from the assistant.
  'https://www.googleapis.com/auth/calendar.freebusy',
  'https://www.googleapis.com/auth/contacts',
  'https://www.googleapis.com/auth/tasks'
]
// The .Shared permissions open shared and delegated mailboxes through /users/{address} (E40).
const MICROSOFT_SCOPES = ['openid', 'profile', 'offline_access', 'User.Read', 'Mail.ReadWrite', 'Mail.Send', 'MailboxSettings.ReadWrite', 'Calendars.ReadWrite', 'Contacts.ReadWrite', 'Tasks.ReadWrite', 'Mail.ReadWrite.Shared', 'Mail.Send.Shared', 'Calendars.ReadWrite.Shared']
// Permissions added after the first release. A legacy grant without a stored
// scope list must never ask for these during a silent refresh.
const MICROSOFT_INTERACTIVE_ONLY_SCOPES = new Set(['Tasks.ReadWrite', 'MailboxSettings.ReadWrite', 'Mail.ReadWrite.Shared', 'Mail.Send.Shared', 'Calendars.ReadWrite.Shared'])
// Opt-in permissions (cloud attachments) are requested only when the user asks
// for them, and requested again on later reconnects so a reconnect never drops them.
// The organization directory (E41) adds directory.readonly, or User.ReadBasic.All/People.Read and
// optionally Place.Read.All/GroupMember.Read.All, the same way.
const OPTIONAL_GOOGLE_SCOPES = ['https://www.googleapis.com/auth/drive.file', 'https://www.googleapis.com/auth/directory.readonly']
const OPTIONAL_MICROSOFT_SCOPES = ['Chat.ReadWrite', 'ChatMessage.Send', 'Team.ReadBasic.All', 'Channel.ReadBasic.All', 'ChannelMessage.Read.All', 'ChannelMessage.Send', 'Files.ReadWrite', 'User.ReadBasic.All', 'People.Read', 'Place.Read.All', 'GroupMember.Read.All']

export interface OAuthAuthorizeOptions {
  /** Opt-in scopes added to this grant on top of the mail scopes. */
  additionalScopes?: string[]
}

const UNREADABLE_SAVE_MESSAGE = 'Aerio couldn\'t read its saved credentials, so it didn\'t change them. Restart Aerio and try again.'
const UNREADABLE_READ_MESSAGE = 'Aerio couldn\'t read its saved credentials. Restart Aerio and try again.'

/**
 * The vault file exists (or may exist) but could not be read, decrypted, or parsed. Nothing is
 * written while this lasts, because a save would replace every stored account with the few held in memory.
 */
export class OAuthVaultUnreadableError extends Error {
  constructor(message: string, readonly reason?: unknown) {
    super(message)
    this.name = 'OAuthVaultUnreadableError'
  }
}

const emptyData = (): StoredOAuthData => ({ googleTokens: {}, googleCalendarWrite: {}, microsoftTokens: {}, imapAccounts: {} })

export class OAuthVault {
  private data: StoredOAuthData = emptyData()
  private accessCache = new Map<string, { token: string; expiresAt: number }>()
  /** True once memory is known to mirror the file: it was read, or it does not exist. */
  private loaded = false
  /** Why the file could not be read while memory does not mirror it. Saving is refused until a load succeeds. */
  private loadFailure: { reason: unknown } | undefined

  constructor(private readonly path: string, private readonly builtIn: BuiltInOAuthClients = {}) {
    this.load()
  }

  private ensureEncryption() {
    assertSecureCredentialStorage(safeStorage)
  }

  private load() {
    try {
      this.ensureEncryption()
      let contents: string
      try {
        contents = readFileSync(this.path, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') throw error
        // No vault file: nothing on disk can be lost, so memory is authoritative and saving is fine.
        this.loaded = true
        this.loadFailure = undefined
        return
      }
      const encrypted = Buffer.from(contents, 'base64')
      const parsed = JSON.parse(safeStorage.decryptString(encrypted)) as StoredOAuthData & { config?: DesktopOAuthConfig; tokens?: Record<string, Credentials> }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('The credential vault does not contain a credential record')
      this.data = {
        googleConfig: parsed.googleConfig ?? parsed.config,
        googleTokens: parsed.googleTokens ?? parsed.tokens ?? {},
        googleCalendarWrite: parsed.googleCalendarWrite ?? {},
        microsoftConfig: parsed.microsoftConfig,
        microsoftTokens: parsed.microsoftTokens ?? {},
        imapAccounts: parsed.imapAccounts ?? {},
        pop3Accounts: parsed.pop3Accounts ?? {},
        exchangeAccounts: parsed.exchangeAccounts ?? {}
      }
      this.loaded = true
      this.loadFailure = undefined
    } catch (error) {
      // Keep any credentials already held in memory. This also prevents a
      // transient read failure from replacing a valid vault with an empty one.
      // After an earlier successful load, memory still holds every stored account,
      // so saving stays safe. Otherwise the file holds accounts memory does not, and
      // save() refuses to replace it until a load succeeds (a locked keyring, a
      // failed decryption, or corrupt contents must never wipe the other accounts).
      if (!this.loaded) this.loadFailure = { reason: error }
    }
  }

  /** True while the stored credentials could not be read and saving is refused. */
  get unreadable() {
    return this.loadFailure !== undefined
  }

  /**
   * Called before a change is made in memory. Retries the read first, so a
   * failure that has passed (for example a keyring unlocked since startup) heals without a restart.
   */
  private ensureWritable() {
    this.ensureEncryption()
    if (this.loadFailure) this.load()
    if (this.loadFailure) throw new OAuthVaultUnreadableError(UNREADABLE_SAVE_MESSAGE, this.loadFailure.reason)
  }

  private missing(message: string) {
    return this.loadFailure ? new OAuthVaultUnreadableError(UNREADABLE_READ_MESSAGE, this.loadFailure.reason) : new Error(message)
  }

  /**
   * Explicit reset for a vault that stays unreadable (for example a profile copied from another
   * computer). Call only after the user confirms: every account then needs to be connected again.
   * The unreadable file is renamed, never deleted; the returned path is the preserved copy.
   * Returns undefined when the vault turned out to be readable or absent, in which case nothing is reset.
   */
  discardUnreadable(): string | undefined {
    this.ensureEncryption()
    if (this.loadFailure) this.load()
    if (!this.loadFailure) return undefined
    let preserved: string | undefined = `${this.path}.unreadable-${Date.now()}`
    try {
      renameSync(this.path, preserved)
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') throw error
      preserved = undefined
    }
    this.data = emptyData()
    this.accessCache.clear()
    this.loaded = true
    this.loadFailure = undefined
    return preserved
  }

  private save() {
    this.ensureEncryption()
    if (this.loadFailure) throw new OAuthVaultUnreadableError(UNREADABLE_SAVE_MESSAGE, this.loadFailure.reason)
    const encrypted = safeStorage.encryptString(JSON.stringify(this.data))
    const temporary = `${this.path}.partial`
    writeFileSync(temporary, encrypted.toString('base64'), { mode: 0o600 })
    renameSync(temporary, this.path)
  }

  status(): MailCredentialStatus {
    const clientId = this.googleConfig()?.clientId
    return {
      configured: Boolean(clientId),
      clientIdHint: clientId ? `${clientId.slice(0, 10)}…${clientId.slice(-12)}` : undefined,
      source: this.builtIn.googleConfig ? 'built-in' : this.data.googleConfig ? 'user' : undefined
    }
  }

  importConfig(path: string) {
    if (this.builtIn.googleConfig) throw new Error('This Aerio build already includes its Google OAuth registration')
    this.ensureWritable()
    this.data.googleConfig = parseDesktopOAuthConfig(JSON.parse(readFileSync(path, 'utf8')))
    this.save()
    return this.status()
  }

  private googleConfig() {
    return this.builtIn.googleConfig ?? this.data.googleConfig
  }

  private config() {
    const config = this.googleConfig()
    if (!config) throw new Error('This Aerio build does not include Google OAuth credentials')
    return config
  }

  private oauth(redirectUri?: string) {
    const config = this.config()
    return new OAuth2Client(config.clientId, config.clientSecret, redirectUri)
  }

  /** Scopes for an interactive grant: the base set, opt-ins already granted to this account, and new opt-ins. */
  private interactiveScopes(base: string[], optional: string[], provider: 'gmail' | 'microsoft', accountId: string | undefined, additional: string[] = []) {
    const granted = new Set(accountId ? this.grantedScopes(accountId, provider) ?? [] : [])
    return Array.from(new Set([...base, ...optional.filter((scope) => granted.has(scope)), ...additional]))
  }

  async authorize(expected?: { accountId: string; email: string }, options: OAuthAuthorizeOptions = {}) {
    this.config()
    // Fail before the browser opens when the new grant could not be saved.
    this.ensureWritable()
    const oauth = this.oauth()
    const { codeVerifier, codeChallenge } = await oauth.generateCodeVerifierAsync()
    const state = randomBytes(32).toString('base64url')
    const callback = await new Promise<{ redirectUri: string; code: Promise<string>; close: () => void }>((resolve, reject) => {
      let settleCode: ((code: string) => void) | undefined
      let rejectCode: ((error: Error) => void) | undefined
      const code = new Promise<string>((resolveCode, rejectValue) => {
        settleCode = resolveCode
        rejectCode = rejectValue
      })
      const timeout = setTimeout(() => {
        server.close()
        rejectCode?.(new Error('Google sign-in timed out after five minutes'))
      }, 5 * 60_000)
      const server = createServer((request, response) => {
        const url = new URL(request.url ?? '/', 'http://127.0.0.1')
        if (url.pathname !== '/oauth/callback') {
          sendOAuthCallbackPage(response, 404, { kind: 'not-found' })
          return
        }
        if (url.searchParams.get('state') !== state) {
          sendOAuthCallbackPage(response, 400, { kind: 'invalid-state', provider: 'Google' })
          rejectCode?.(new Error('Google returned an invalid OAuth state'))
          return
        }
        const error = url.searchParams.get('error')
        const returnedCode = url.searchParams.get('code')
        if (error || !returnedCode) {
          sendOAuthCallbackPage(response, 400, { kind: 'denied', provider: 'Google' })
          rejectCode?.(new Error(error ? `Google sign-in failed: ${error}` : 'Google did not return an authorization code'))
          return
        }
        sendOAuthCallbackPage(response, 200, { kind: 'success', provider: 'Google' })
        settleCode?.(returnedCode)
      })
      server.on('error', (error) => {
        clearTimeout(timeout)
        reject(error)
      })
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        if (!address || typeof address === 'string') {
          reject(new Error('Could not start the secure local sign-in callback'))
          return
        }
        resolve({
          redirectUri: `http://127.0.0.1:${address.port}/oauth/callback`,
          code,
          close: () => {
            clearTimeout(timeout)
            server.close()
          }
        })
      })
    })

    const authUrl = oauth.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      scope: this.interactiveScopes(SCOPES, OPTIONAL_GOOGLE_SCOPES, 'gmail', expected?.accountId, options.additionalScopes),
      ...(options.additionalScopes?.length ? { include_granted_scopes: true } : {}),
      state,
      code_challenge: codeChallenge,
      code_challenge_method: CodeChallengeMethod.S256,
      redirect_uri: callback.redirectUri
    })
    await shell.openExternal(authUrl)
    try {
      const code = await callback.code
      const exchangingClient = this.oauth(callback.redirectUri)
      const result = await exchangingClient.getToken({ code, codeVerifier, redirect_uri: callback.redirectUri })
      exchangingClient.setCredentials(result.tokens)
      const accessToken = await exchangingClient.getAccessToken()
      if (!accessToken.token) throw new Error('Google did not return an access token')
      const profileResponse = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
        headers: { Authorization: `Bearer ${accessToken.token}` }
      })
      if (!profileResponse.ok) throw new Error(`Could not read the Gmail profile (${profileResponse.status})`)
      const profile = await profileResponse.json() as { emailAddress: string }
      const accountId = createHash('sha256').update(profile.emailAddress.toLowerCase()).digest('hex').slice(0, 24)
      if (expected && expected.accountId !== accountId) throw new Error(`Sign in to ${expected.email}, not a different Google account`)
      this.ensureWritable()
      this.data.googleTokens[accountId] = { ...result.tokens, ...exchangingClient.credentials }
      const grantedScopes = new Set((exchangingClient.credentials.scope ?? result.tokens.scope ?? '').split(/\s+/).filter(Boolean))
      this.data.googleCalendarWrite[accountId] = grantedScopes.has('https://www.googleapis.com/auth/calendar') ||
        grantedScopes.has('https://www.googleapis.com/auth/calendar.events')
      this.accessCache.set(accountId, {
        token: accessToken.token,
        expiresAt: Number(exchangingClient.credentials.expiry_date ?? Date.now() + 5 * 60_000)
      })
      this.save()
      return { accountId, email: profile.emailAddress }
    } finally {
      callback.close()
    }
  }

  async accessToken(accountId: string) {
    const cached = this.accessCache.get(accountId)
    if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token
    let credentials = this.data.googleTokens[accountId]
    if (!credentials) {
      this.load()
      credentials = this.data.googleTokens[accountId]
    }
    if (!credentials) throw this.missing('This account needs to be connected again')
    const oauth = this.oauth()
    oauth.setCredentials(credentials)
    const result = await oauth.getAccessToken()
    if (!result.token) throw new Error('Google did not provide an access token')
    this.data.googleTokens[accountId] = { ...credentials, ...oauth.credentials }
    this.save()
    this.accessCache.set(accountId, {
      token: result.token,
      expiresAt: Number(oauth.credentials.expiry_date ?? Date.now() + 5 * 60_000)
    })
    return result.token
  }

  hasGoogleCalendarWriteAccess(accountId: string) {
    let credentials = this.data.googleTokens[accountId]
    if (!credentials) {
      this.load()
      credentials = this.data.googleTokens[accountId]
    }
    const scopes = new Set((credentials?.scope ?? '').split(/\s+/).filter(Boolean))
    return this.data.googleCalendarWrite[accountId] === true ||
      scopes.has('https://www.googleapis.com/auth/calendar') ||
      scopes.has('https://www.googleapis.com/auth/calendar.events')
  }

  hasGoogleContactsWriteAccess(accountId: string) {
    let credentials = this.data.googleTokens[accountId]
    if (!credentials) {
      this.load()
      credentials = this.data.googleTokens[accountId]
    }
    const scopes = new Set((credentials?.scope ?? '').split(/\s+/).filter(Boolean))
    return scopes.has('https://www.googleapis.com/auth/contacts')
  }

  hasGoogleTasksAccess(accountId: string, write = false) {
    let credentials = this.data.googleTokens[accountId]
    if (!credentials) {
      this.load()
      credentials = this.data.googleTokens[accountId]
    }
    const scopes = new Set((credentials?.scope ?? '').split(/\s+/).filter(Boolean))
    return scopes.has('https://www.googleapis.com/auth/tasks') || (!write && scopes.has('https://www.googleapis.com/auth/tasks.readonly'))
  }

  microsoftStatus(): MailCredentialStatus {
    const clientId = this.microsoftClientId()
    return {
      configured: Boolean(clientId),
      clientIdHint: clientId ? `${clientId.slice(0, 8)}…${clientId.slice(-4)}` : undefined,
      source: this.builtIn.microsoftClientId ? 'built-in' : this.data.microsoftConfig ? 'user' : undefined
    }
  }

  configureMicrosoft(clientId: string) {
    if (this.builtIn.microsoftClientId) throw new Error('This Aerio build already includes its Microsoft OAuth registration')
    const value = parseMicrosoftClientId(clientId)
    this.ensureWritable()
    this.data.microsoftConfig = { clientId: value }
    this.save()
    return this.microsoftStatus()
  }

  private microsoftClientId() {
    return this.builtIn.microsoftClientId ?? this.data.microsoftConfig?.clientId
  }

  async authorizeMicrosoft(expected?: { accountId: string; email: string }, options: OAuthAuthorizeOptions = {}) {
    const clientId = this.microsoftClientId()
    if (!clientId) throw new Error('Configure the Microsoft Entra application client ID first')
    this.ensureWritable()
    const verifier = randomBytes(64).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const state = randomBytes(32).toString('base64url')
    const callback = await new Promise<{ redirectUri: string; code: Promise<string>; close: () => void }>((resolve, reject) => {
      let settle: ((code: string) => void) | undefined
      let fail: ((error: Error) => void) | undefined
      const code = new Promise<string>((resolveCode, rejectCode) => { settle = resolveCode; fail = rejectCode })
      const server = createServer((request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')
        if (url.pathname !== '/') {
          sendOAuthCallbackPage(response, 404, { kind: 'not-found' })
          return
        }
        if (url.searchParams.get('state') !== state) {
          sendOAuthCallbackPage(response, 400, { kind: 'invalid-state', provider: 'Microsoft' })
          fail?.(new Error('Microsoft returned an invalid OAuth state'))
          return
        }
        const returnedCode = url.searchParams.get('code')
        const oauthError = url.searchParams.get('error_description') ?? url.searchParams.get('error')
        if (!returnedCode || oauthError) {
          sendOAuthCallbackPage(response, 400, { kind: 'denied', provider: 'Microsoft' })
          fail?.(new Error(oauthError ?? 'Microsoft did not return an authorization code'))
          return
        }
        sendOAuthCallbackPage(response, 200, { kind: 'success', provider: 'Microsoft' })
        settle?.(returnedCode)
      })
      const timeout = setTimeout(() => { server.close(); fail?.(new Error('Microsoft sign-in timed out after five minutes')) }, 5 * 60_000)
      server.on('error', reject)
      server.listen(0, 'localhost', () => {
        const address = server.address()
        if (!address || typeof address === 'string') return reject(new Error('Could not start the local Microsoft sign-in callback'))
        resolve({ redirectUri: `http://localhost:${address.port}`, code, close: () => { clearTimeout(timeout); server.close() } })
      })
    })
    const scopes = this.interactiveScopes(MICROSOFT_SCOPES, OPTIONAL_MICROSOFT_SCOPES, 'microsoft', expected?.accountId, options.additionalScopes)
    const authorization = new URL('https://login.microsoftonline.com/common/oauth2/v2.0/authorize')
    authorization.search = new URLSearchParams({ client_id: clientId, response_type: 'code', redirect_uri: callback.redirectUri, response_mode: 'query', scope: scopes.join(' '), state, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account' }).toString()
    await shell.openExternal(authorization.toString())
    try {
      const code = await callback.code
      const tokenResponse = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: clientId, grant_type: 'authorization_code', code, redirect_uri: callback.redirectUri, code_verifier: verifier, scope: scopes.join(' ') })
      })
      const token = await tokenResponse.json() as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error_description?: string }
      if (!tokenResponse.ok || !token.access_token || !token.refresh_token) throw new Error(token.error_description ?? 'Microsoft did not return renewable credentials')
      const profileResponse = await fetch('https://graph.microsoft.com/v1.0/me?$select=id,displayName,mail,userPrincipalName', { headers: { Authorization: `Bearer ${token.access_token}` } })
      const profile = await profileResponse.json() as { id?: string; displayName?: string; mail?: string; userPrincipalName?: string; error?: { message?: string } }
      if (!profileResponse.ok || !profile.id) throw new Error(profile.error?.message ?? 'Could not read the Microsoft profile')
      const email = profile.mail ?? profile.userPrincipalName
      if (!email) throw new Error('The Microsoft account does not expose a mailbox address')
      const accountId = createHash('sha256').update(`microsoft:${profile.id}`).digest('hex').slice(0, 24)
      if (expected && expected.accountId !== accountId) throw new Error(`Sign in to ${expected.email}, not a different Microsoft account`)
      this.ensureWritable()
      this.data.microsoftTokens[accountId] = { accessToken: token.access_token, refreshToken: token.refresh_token, expiresAt: Date.now() + Number(token.expires_in ?? 3600) * 1_000, scope: token.scope }
      this.accessCache.set(accountId, { token: token.access_token, expiresAt: this.data.microsoftTokens[accountId].expiresAt })
      this.save()
      return { accountId, email, displayName: profile.displayName ?? email.split('@')[0] }
    } finally {
      callback.close()
    }
  }

  async microsoftAccessToken(accountId: string) {
    const cached = this.accessCache.get(accountId)
    if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token
    const clientId = this.microsoftClientId()
    let current = this.data.microsoftTokens[accountId]
    if (!current) {
      this.load()
      current = this.data.microsoftTokens[accountId]
    }
    if (!clientId) throw new Error('This Microsoft account needs to be connected again')
    if (!current) throw this.missing('This Microsoft account needs to be connected again')
    const response = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      // Refresh renews the granted permissions; added Tasks or mailbox-settings
      // consent belongs in an interactive reconnect, not a legacy mailbox's token refresh.
      body: new URLSearchParams({ client_id: clientId, grant_type: 'refresh_token', refresh_token: current.refreshToken, scope: current.scope ?? MICROSOFT_SCOPES.filter((scope) => !MICROSOFT_INTERACTIVE_ONLY_SCOPES.has(scope)).join(' ') })
    })
    const token = await response.json() as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error_description?: string }
    if (!response.ok || !token.access_token) throw new Error(token.error_description ?? 'Microsoft token refresh failed')
    const next = { accessToken: token.access_token, refreshToken: token.refresh_token ?? current.refreshToken, expiresAt: Date.now() + Number(token.expires_in ?? 3600) * 1_000, scope: token.scope ?? current.scope }
    this.data.microsoftTokens[accountId] = next
    this.accessCache.set(accountId, { token: next.accessToken, expiresAt: next.expiresAt })
    this.save()
    return next.accessToken
  }

  hasMicrosoftCalendarWriteAccess(accountId: string) {
    let credentials = this.data.microsoftTokens[accountId]
    if (!credentials) {
      this.load()
      credentials = this.data.microsoftTokens[accountId]
    }
    return new Set((credentials?.scope ?? '').split(/\s+/).filter(Boolean)).has('Calendars.ReadWrite')
  }

  hasMicrosoftTasksAccess(accountId: string, write = false) {
    let credentials = this.data.microsoftTokens[accountId]
    if (!credentials) { this.load(); credentials = this.data.microsoftTokens[accountId] }
    const scopes = new Set((credentials?.scope ?? '').split(/\s+/).filter(Boolean))
    return scopes.has('Tasks.ReadWrite') || (!write && scopes.has('Tasks.Read'))
  }

  hasMicrosoftContactsWriteAccess(accountId: string) {
    let credentials = this.data.microsoftTokens[accountId]
    if (!credentials) {
      this.load()
      credentials = this.data.microsoftTokens[accountId]
    }
    return new Set((credentials?.scope ?? '').split(/\s+/).filter(Boolean)).has('Contacts.ReadWrite')
  }

  /**
   * Scopes the provider reported for this account's grant, or undefined when
   * the stored grant predates scope tracking and access must be probed instead.
   * Microsoft Graph scopes are returned without their resource prefix.
   */
  grantedScopes(accountId: string, provider: 'gmail' | 'microsoft'): string[] | undefined {
    const stored = () => provider === 'gmail' ? this.data.googleTokens[accountId] : this.data.microsoftTokens[accountId]
    let credentials = stored()
    if (!credentials) {
      this.load()
      credentials = stored()
    }
    const scope = credentials?.scope ?? undefined
    if (!scope?.trim()) return undefined
    const values = scope.split(/\s+/).filter(Boolean)
    return provider === 'microsoft' ? values.map((value) => value.replace(/^https:\/\/graph\.microsoft\.com\//i, '')) : values
  }

  /** Whether the account may use mailbox-settings features (server rules, automatic replies). */
  mailSettingsAccess(accountId: string, provider: MailProviderId, feature: MailSettingsFeature) {
    const scopes = provider === 'gmail' || provider === 'microsoft' ? this.grantedScopes(accountId, provider) : undefined
    return mailSettingsScopeStatus(provider, scopes?.join(' '), feature)
  }

  storeImap(accountId: string, input: ImapAccountInput) {
    this.ensureWritable()
    this.data.imapAccounts[accountId] = input
    this.save()
  }

  imapCredential(accountId: string) {
    let config = this.data.imapAccounts[accountId]
    if (!config) {
      this.load()
      config = this.data.imapAccounts[accountId]
    }
    if (!config) throw this.missing('This mail account needs to be connected again')
    return config
  }

  imapSettings(accountId: string): ImapServerSettings {
    const config = this.imapCredential(accountId)
    return {
      username: config.username,
      imapHost: config.imapHost,
      imapPort: config.imapPort,
      imapSecurity: config.imapSecurity,
      smtpHost: config.smtpHost,
      smtpPort: config.smtpPort,
      smtpSecurity: config.smtpSecurity,
      allowInvalidCertificates: Boolean(config.allowInvalidCertificates),
      passwordConfigured: Boolean(config.password)
    }
  }

  storePop3(accountId: string, config: Pop3ConnectionConfig) {
    this.ensureWritable()
    this.data.pop3Accounts = { ...(this.data.pop3Accounts ?? {}), [accountId]: config }
    this.save()
  }

  /** The stored POP3 connection, or undefined when it was never saved here (for example after a profile restore). */
  pop3Config(accountId: string) {
    if (!this.data.pop3Accounts?.[accountId]) this.load()
    return this.data.pop3Accounts?.[accountId]
  }

  pop3Credential(accountId: string) {
    const config = this.pop3Config(accountId)
    if (!config) throw new Error('Authentication failed: this POP3 account needs its password entered again')
    return config
  }

  /** On-premises Exchange (EWS) settings with the password or token; see exchange/exchange-config.ts. */
  storeExchange(accountId: string, config: import('../../exchange/exchange-config').ExchangeAccountConfig) {
    this.ensureWritable()
    this.data.exchangeAccounts = { ...this.data.exchangeAccounts, [accountId]: config }
    this.save()
  }

  exchangeCredential(accountId: string) {
    let config = this.data.exchangeAccounts?.[accountId]
    if (!config) {
      this.load()
      config = this.data.exchangeAccounts?.[accountId]
    }
    if (!config) throw this.missing('This Exchange account needs to be connected again')
    return config
  }

  async credential(accountId: string, provider: MailProviderId) {
    if (provider === 'gmail') return { type: 'oauth' as const, accessToken: await this.accessToken(accountId) }
    if (provider === 'microsoft') return { type: 'oauth' as const, accessToken: await this.microsoftAccessToken(accountId) }
    if (provider === 'pop3') return { type: 'pop3' as const, config: this.pop3Credential(accountId) }
    if (provider === 'exchange') return { type: 'exchange' as const, config: this.exchangeCredential(accountId) }
    return { type: 'imap' as const, config: this.imapCredential(accountId) }
  }

  async remove(accountId: string) {
    // One more attempt to read an unreadable vault, so the account's stored grant can be revoked and erased.
    if (this.loadFailure) this.load()
    const credentials = this.data.googleTokens[accountId]
    if (credentials) {
      try {
        const oauth = this.oauth()
        oauth.setCredentials(credentials)
        await oauth.revokeCredentials()
      } catch {
        // Local removal still succeeds if Google is unreachable.
      }
    }
    delete this.data.googleTokens[accountId]
    delete this.data.googleCalendarWrite[accountId]
    delete this.data.microsoftTokens[accountId]
    delete this.data.imapAccounts[accountId]
    if (this.data.pop3Accounts) delete this.data.pop3Accounts[accountId]
    if (this.data.exchangeAccounts) delete this.data.exchangeAccounts[accountId]
    this.accessCache.delete(accountId)
    // An unreadable vault is left untouched: memory holds none of its accounts, so writing
    // would erase the others. Removing an account from Aerio still succeeds.
    if (this.loadFailure) return
    this.save()
  }
}
