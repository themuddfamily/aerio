import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ImapAccountInput } from '@shared/types/mail-types'

const mocks = vi.hoisted(() => {
  const files = new Map<string, string>()
  const oauthQueue: any[] = []
  const oauthInstances: Array<{ args: unknown[]; client: any }> = []
  const servers: any[] = []
  let encryptionAvailable = true
  let callbackPlan: ((url: string, server: any) => void) | undefined
  let serverAddress: any = { port: 43123 }
  let serverError: unknown

  const OAuth2Client = vi.fn(function (this: unknown, ...args: unknown[]) {
    const client = oauthQueue.shift()
    if (!client) throw new Error('No mock Google OAuth client queued')
    oauthInstances.push({ args, client })
    return client
  })

  const createServer = vi.fn((handler: (request: any, response: any) => void) => {
    const errorHandlers: Array<(error: unknown) => void> = []
    const server = {
      handler,
      close: vi.fn(),
      on: vi.fn((event: string, callback: (error: unknown) => void) => {
        if (event === 'error') errorHandlers.push(callback)
        return server
      }),
      listen: vi.fn((_port: number, _host: string, callback: () => void) => {
        if (serverError) {
          for (const errorHandler of errorHandlers) errorHandler(serverError)
        } else callback()
        return server
      }),
      address: vi.fn(() => serverAddress)
    }
    servers.push(server)
    return server
  })

  const shell = {
    openExternal: vi.fn(async (authorizationUrl: string) => {
      const server = servers.at(-1)
      if (!server) throw new Error('No OAuth callback server')
      if (callbackPlan) callbackPlan(authorizationUrl, server)
      else {
        const authorization = new URL(authorizationUrl)
        const state = authorization.searchParams.get('state')
        const microsoft = authorization.hostname === 'login.microsoftonline.com'
        server.handler(
          { url: `${microsoft ? '/' : '/oauth/callback'}?state=${encodeURIComponent(state ?? '')}&code=authorization-code` },
          {}
        )
      }
    })
  }

  return {
    files,
    oauthQueue,
    oauthInstances,
    servers,
    OAuth2Client,
    createServer,
    shell,
    safeStorage: {
      isEncryptionAvailable: vi.fn(() => encryptionAvailable),
      getSelectedStorageBackend: vi.fn(() => 'gnome_libsecret'),
      encryptString: vi.fn((value: string) => Buffer.from(`encrypted:${value}`)),
      decryptString: vi.fn((value: Buffer) => value.toString().replace(/^encrypted:/, ''))
    },
    fs: {
      readFileSync: vi.fn((path: string) => {
        const value = files.get(path)
        if (value === undefined) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: 'ENOENT' })
        return value
      }),
      writeFileSync: vi.fn((path: string, value: string) => { files.set(path, value) }),
      renameSync: vi.fn((source: string, destination: string) => {
        const value = files.get(source)
        if (value === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        files.set(destination, value)
        files.delete(source)
      })
    },
    parseDesktopOAuthConfig: vi.fn(() => ({ clientId: 'user-client.apps.googleusercontent.com', clientSecret: 'user-secret' })),
    parseMicrosoftClientId: vi.fn((value: string) => value.trim()),
    callbackPage: vi.fn(),
    setEncryptionAvailable(value: boolean) { encryptionAvailable = value },
    setCallbackPlan(value?: (url: string, server: any) => void) { callbackPlan = value },
    setServerAddress(value: any) { serverAddress = value },
    setServerError(value?: unknown) { serverError = value }
  }
})

vi.mock('node:fs', () => mocks.fs)
vi.mock('node:http', () => ({ createServer: mocks.createServer }))
vi.mock('electron', () => ({ safeStorage: mocks.safeStorage, shell: mocks.shell }))
vi.mock('google-auth-library', () => ({
  OAuth2Client: mocks.OAuth2Client,
  CodeChallengeMethod: { S256: 'S256' }
}))
vi.mock('./oauth-config', () => ({
  parseDesktopOAuthConfig: mocks.parseDesktopOAuthConfig,
  parseMicrosoftClientId: mocks.parseMicrosoftClientId
}))
vi.mock('./oauth-callback-page', () => ({ sendOAuthCallbackPage: mocks.callbackPage }))

import { OAuthVault } from './oauth-vault'

const vaultPath = 'C:\\data\\oauth-vault.dat'
const googleConfig = { clientId: 'built-in-client.apps.googleusercontent.com', clientSecret: 'built-in-secret' }
const microsoftClientId = '4369b922-aba6-4a2c-acef-2e1c51b8f372'
const imap: ImapAccountInput = {
  provider: 'imap', email: 'person@example.test', username: 'person', password: 'secret',
  imapHost: 'imap.example.test', imapPort: 993, imapSecurity: 'tls',
  smtpHost: 'smtp.example.test', smtpPort: 587, smtpSecurity: 'starttls'
}

function stored(data: unknown) {
  return Buffer.from(`encrypted:${JSON.stringify(data)}`).toString('base64')
}

function googleClient(overrides: Record<string, unknown> = {}) {
  const client: any = {
    credentials: {},
    generateCodeVerifierAsync: vi.fn().mockResolvedValue({ codeVerifier: 'verifier', codeChallenge: 'challenge' }),
    generateAuthUrl: vi.fn().mockReturnValue('https://accounts.google.test/authorize'),
    getToken: vi.fn().mockResolvedValue({ tokens: {} }),
    setCredentials: vi.fn((credentials: unknown) => { client.credentials = { ...(credentials as object) } }),
    getAccessToken: vi.fn().mockResolvedValue({ token: 'google-access-token' }),
    revokeCredentials: vi.fn().mockResolvedValue(undefined),
    ...overrides
  }
  return client
}

function jsonResponse(body: unknown, ok = true, status = ok ? 200 : 400) {
  return { ok, status, json: vi.fn().mockResolvedValue(body) }
}

function privateData(vault: OAuthVault) {
  return (vault as unknown as { data: any }).data
}

function privateCache(vault: OAuthVault) {
  return (vault as unknown as { accessCache: Map<string, { token: string; expiresAt: number }> }).accessCache
}

describe('OAuthVault storage and configuration', () => {
  beforeEach(() => {
    mocks.files.clear()
    mocks.oauthQueue.length = 0
    mocks.oauthInstances.length = 0
    mocks.servers.length = 0
    mocks.setEncryptionAvailable(true)
    mocks.setCallbackPlan()
    mocks.setServerAddress({ port: 43123 })
    mocks.setServerError()
    mocks.OAuth2Client.mockClear()
    mocks.createServer.mockClear()
    mocks.shell.openExternal.mockClear()
    mocks.safeStorage.isEncryptionAvailable.mockClear()
    mocks.safeStorage.getSelectedStorageBackend.mockReturnValue('gnome_libsecret')
    mocks.safeStorage.encryptString.mockClear()
    mocks.safeStorage.decryptString.mockClear()
    mocks.fs.readFileSync.mockClear()
    mocks.fs.writeFileSync.mockClear()
    mocks.fs.renameSync.mockClear()
    mocks.parseDesktopOAuthConfig.mockClear()
    mocks.parseMicrosoftClientId.mockClear()
    mocks.callbackPage.mockClear()
    vi.unstubAllGlobals()
  })

  it('loads legacy Google keys while filling newer collections with defaults', () => {
    mocks.files.set(vaultPath, stored({
      config: { clientId: 'legacy.apps.googleusercontent.com', clientSecret: 'legacy-secret' },
      tokens: { google1: { refresh_token: 'refresh' } }
    }))
    const vault = new OAuthVault(vaultPath)
    expect(vault.status()).toEqual({
      configured: true,
      clientIdHint: 'legacy.app…rcontent.com',
      source: 'user'
    })
    expect(privateData(vault)).toMatchObject({
      googleTokens: { google1: { refresh_token: 'refresh' } },
      googleCalendarWrite: {}, microsoftTokens: {}, imapAccounts: {}
    })
  })

  it('keeps an empty in-memory vault when encrypted storage is missing or malformed', () => {
    expect(new OAuthVault(vaultPath).status()).toEqual({ configured: false, clientIdHint: undefined, source: undefined })
    mocks.files.set(vaultPath, stored('not-an-object'))
    expect(new OAuthVault(vaultPath).status().configured).toBe(false)
    mocks.setEncryptionAvailable(false)
    const vault = new OAuthVault(vaultPath)
    expect(() => vault.storeImap('imap-1', imap)).toThrow('Secure credential storage is unavailable')
  })

  it('imports and atomically saves a user Google desktop configuration', () => {
    mocks.files.set('selected.json', '{"installed":{}}')
    const vault = new OAuthVault(vaultPath)
    expect(vault.importConfig('selected.json')).toEqual({
      configured: true,
      clientIdHint: 'user-clien…rcontent.com',
      source: 'user'
    })
    expect(mocks.parseDesktopOAuthConfig).toHaveBeenCalledWith({ installed: {} })
    expect(mocks.fs.writeFileSync).toHaveBeenCalledWith(`${vaultPath}.partial`, expect.any(String), { mode: 0o600 })
    expect(mocks.fs.renameSync).toHaveBeenCalledWith(`${vaultPath}.partial`, vaultPath)
  })

  it('refuses Linux plaintext fallback before reading or saving an existing credential vault', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const original = stored({ googleTokens: { google1: { refresh_token: 'existing-refresh' } } })
    mocks.files.set(vaultPath, original)
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: 'linux' })
      mocks.safeStorage.getSelectedStorageBackend.mockReturnValue('basic_text')
      const vault = new OAuthVault(vaultPath)
      expect(mocks.fs.readFileSync).not.toHaveBeenCalled()
      expect(mocks.safeStorage.decryptString).not.toHaveBeenCalled()
      expect(() => vault.storeImap('imap-1', imap)).toThrow(/without OS encryption/)
      expect(mocks.safeStorage.encryptString).not.toHaveBeenCalled()
      expect(mocks.fs.writeFileSync).not.toHaveBeenCalled()
      expect(mocks.fs.renameSync).not.toHaveBeenCalled()
      expect(mocks.files.get(vaultPath)).toBe(original)
    } finally {
      Object.defineProperty(process, 'platform', platform)
      mocks.safeStorage.getSelectedStorageBackend.mockReturnValue('gnome_libsecret')
    }
  })

  it('preserves an existing Linux vault when its secret service becomes unavailable', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const original = stored({ googleTokens: { google1: { refresh_token: 'existing-refresh' } } })
    mocks.files.set(vaultPath, original)
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: 'linux' })
      const vault = new OAuthVault(vaultPath)
      expect(privateData(vault).googleTokens.google1.refresh_token).toBe('existing-refresh')
      mocks.safeStorage.getSelectedStorageBackend.mockReturnValue('unknown')
      expect(() => vault.storeImap('imap-1', imap)).toThrow(/without OS encryption/)
      expect(mocks.safeStorage.encryptString).not.toHaveBeenCalled()
      expect(mocks.fs.writeFileSync).not.toHaveBeenCalled()
      expect(mocks.files.get(vaultPath)).toBe(original)
    } finally {
      Object.defineProperty(process, 'platform', platform)
      mocks.safeStorage.getSelectedStorageBackend.mockReturnValue('gnome_libsecret')
    }
  })

  it('prefers built-in Google and Microsoft registrations and prevents replacement', () => {
    const vault = new OAuthVault(vaultPath, { googleConfig, microsoftClientId })
    expect(vault.status()).toMatchObject({ configured: true, source: 'built-in' })
    expect(vault.microsoftStatus()).toEqual({ configured: true, clientIdHint: '4369b922…f372', source: 'built-in' })
    expect(() => vault.importConfig('selected.json')).toThrow('already includes its Google OAuth registration')
    expect(() => vault.configureMicrosoft('replacement')).toThrow('already includes its Microsoft OAuth registration')
  })

  it('configures and reports a user Microsoft registration', () => {
    const vault = new OAuthVault(vaultPath)
    expect(vault.microsoftStatus()).toEqual({ configured: false, clientIdHint: undefined, source: undefined })
    expect(vault.configureMicrosoft(` ${microsoftClientId} `)).toEqual({
      configured: true, clientIdHint: '4369b922…f372', source: 'user'
    })
    expect(mocks.parseMicrosoftClientId).toHaveBeenCalledWith(` ${microsoftClientId} `)
  })

  it('stores, retrieves, and summarizes IMAP credentials', () => {
    const vault = new OAuthVault(vaultPath)
    vault.storeImap('imap-1', { ...imap, allowInvalidCertificates: true })
    expect(vault.imapCredential('imap-1')).toMatchObject({ username: 'person', password: 'secret' })
    expect(vault.imapSettings('imap-1')).toEqual({
      username: 'person', imapHost: 'imap.example.test', imapPort: 993, imapSecurity: 'tls',
      smtpHost: 'smtp.example.test', smtpPort: 587, smtpSecurity: 'starttls',
      allowInvalidCertificates: true, passwordConfigured: true
    })
    expect(new OAuthVault(vaultPath).imapCredential('imap-1')).toMatchObject({ email: 'person@example.test' })
  })

  it('stores POP3 passwords encrypted, routes POP3 credential requests, and removes them with the account', async () => {
    const vault = new OAuthVault(vaultPath)
    const pop3 = { email: 'person@example.test', username: 'person', password: 'pop-secret', pop3Host: 'pop.example.test', pop3Port: 995, pop3Security: 'tls' as const, smtpHost: 'smtp.example.test', smtpPort: 465, smtpSecurity: 'tls' as const }
    expect(vault.pop3Config('pop-1')).toBeUndefined()
    expect(() => vault.pop3Credential('pop-1')).toThrow(/Authentication failed: this POP3 account needs its password/)
    vault.storePop3('pop-1', pop3)
    expect(new OAuthVault(vaultPath).pop3Config('pop-1')).toEqual(pop3)
    await expect(vault.credential('pop-1', 'pop3')).resolves.toEqual({ type: 'pop3', config: pop3 })
    await vault.remove('pop-1')
    expect(new OAuthVault(vaultPath).pop3Config('pop-1')).toBeUndefined()
  })

  it('reloads once before reporting a missing IMAP credential', () => {
    const vault = new OAuthVault(vaultPath)
    expect(() => vault.imapCredential('missing')).toThrow('needs to be connected again')
    expect(mocks.fs.readFileSync).toHaveBeenCalledTimes(2)
  })

  it('routes generic credential requests to the correct provider', async () => {
    const vault = new OAuthVault(vaultPath)
    vi.spyOn(vault, 'accessToken').mockResolvedValue('google-token')
    vi.spyOn(vault, 'microsoftAccessToken').mockResolvedValue('microsoft-token')
    vi.spyOn(vault, 'imapCredential').mockReturnValue(imap)
    await expect(vault.credential('a', 'gmail')).resolves.toEqual({ type: 'oauth', accessToken: 'google-token' })
    await expect(vault.credential('b', 'microsoft')).resolves.toEqual({ type: 'oauth', accessToken: 'microsoft-token' })
    await expect(vault.credential('c', 'fastmail')).resolves.toEqual({ type: 'imap', config: imap })
  })
})

describe('OAuthVault unreadable storage', () => {
  const twoAccounts = () => stored({
    googleTokens: { google1: { refresh_token: 'google-refresh' } },
    microsoftTokens: { microsoft1: { accessToken: 'a', refreshToken: 'microsoft-refresh', expiresAt: 0 } },
    imapAccounts: { 'imap-existing': imap }
  })
  const pop3 = { email: 'person@example.test', username: 'person', password: 'pop-secret', pop3Host: 'pop.example.test', pop3Port: 995, pop3Security: 'tls' as const, smtpHost: 'smtp.example.test', smtpPort: 465, smtpSecurity: 'tls' as const }
  const refusal = /couldn't read its saved credentials, so it didn't change them\. Restart Aerio and try again\./
  const realDecrypt = (value: Buffer) => value.toString().replace(/^encrypted:/, '')
  const realRead = (path: string) => {
    const value = mocks.files.get(path)
    if (value === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    return value
  }

  beforeEach(() => {
    mocks.files.clear()
    mocks.oauthQueue.length = 0
    mocks.oauthInstances.length = 0
    mocks.servers.length = 0
    mocks.setEncryptionAvailable(true)
    mocks.setCallbackPlan()
    mocks.setServerAddress({ port: 43123 })
    mocks.setServerError()
    mocks.shell.openExternal.mockClear()
    mocks.safeStorage.encryptString.mockClear()
    mocks.OAuth2Client.mockClear()
    mocks.safeStorage.decryptString.mockReset().mockImplementation(realDecrypt)
    mocks.fs.readFileSync.mockReset().mockImplementation(realRead)
    mocks.fs.writeFileSync.mockClear()
    mocks.fs.renameSync.mockClear()
    vi.unstubAllGlobals()
  })

  afterEach(() => {
    mocks.safeStorage.decryptString.mockReset().mockImplementation(realDecrypt)
    mocks.fs.readFileSync.mockReset().mockImplementation(realRead)
    vi.useRealTimers()
  })

  it('treats a missing vault file as empty and saves normally', () => {
    const vault = new OAuthVault(vaultPath)
    expect(vault.unreadable).toBe(false)
    vault.storeImap('imap-1', imap)
    expect(new OAuthVault(vaultPath).imapCredential('imap-1')).toMatchObject({ password: 'secret' })
  })

  it.each([
    ['a failed decryption', () => { mocks.safeStorage.decryptString.mockImplementation(() => { throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.') }) }],
    ['corrupt JSON', () => { mocks.files.set(vaultPath, Buffer.from('encrypted:{"googleTokens":').toString('base64')) }],
    ['a non-object record', () => { mocks.files.set(vaultPath, stored(null)) }],
    ['a read error other than a missing file', () => { mocks.fs.readFileSync.mockImplementation(() => { throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }) }) }]
  ])('never overwrites the other accounts after %s', async (_name, breakIt) => {
    mocks.files.set(vaultPath, twoAccounts())
    breakIt()
    const original = mocks.files.get(vaultPath)
    const vault = new OAuthVault(vaultPath, { googleConfig, microsoftClientId })
    expect(vault.unreadable).toBe(true)

    expect(() => vault.storeImap('imap-new', imap)).toThrow(refusal)
    expect(() => vault.storePop3('pop-new', pop3)).toThrow(refusal)
    expect(() => vault.storeExchange('exchange-new', {} as never)).toThrow(refusal)
    await expect(vault.authorize()).rejects.toThrow(refusal)
    await expect(vault.authorizeMicrosoft()).rejects.toThrow(refusal)
    // Nothing reached the browser, the encryptor, or the disk, and no half-made change stays in memory.
    expect(mocks.shell.openExternal).not.toHaveBeenCalled()
    expect(mocks.safeStorage.encryptString).not.toHaveBeenCalled()
    expect(mocks.fs.writeFileSync).not.toHaveBeenCalled()
    expect(mocks.fs.renameSync).not.toHaveBeenCalled()
    expect(mocks.files.get(vaultPath)).toBe(original)
    expect(privateData(vault).imapAccounts).toEqual({})

    // Lookups explain the real problem instead of asking for every account to be reconnected.
    expect(() => vault.imapCredential('imap-existing')).toThrow("Aerio couldn't read its saved credentials. Restart Aerio and try again.")
    await expect(vault.accessToken('google1')).rejects.toThrow(/couldn't read its saved credentials/)
    await expect(vault.microsoftAccessToken('microsoft1')).rejects.toThrow(/couldn't read its saved credentials/)

    // Removing an account still succeeds, without touching the unreadable file.
    await expect(vault.remove('imap-existing')).resolves.toBeUndefined()
    expect(mocks.fs.writeFileSync).not.toHaveBeenCalled()
    expect(mocks.files.get(vaultPath)).toBe(original)
  })

  it('refuses a user configuration change while the vault is unreadable', () => {
    mocks.files.set(vaultPath, twoAccounts())
    mocks.files.set('selected.json', '{"installed":{}}')
    mocks.safeStorage.decryptString.mockImplementation(() => { throw new Error('locked') })
    const vault = new OAuthVault(vaultPath)
    expect(() => vault.importConfig('selected.json')).toThrow(refusal)
    expect(() => vault.configureMicrosoft(microsoftClientId)).toThrow(refusal)
    expect(vault.status().configured).toBe(false)
    expect(vault.microsoftStatus().configured).toBe(false)
    expect(mocks.fs.writeFileSync).not.toHaveBeenCalled()
  })

  it('recovers without a restart once the vault can be read again, keeping every account', () => {
    mocks.files.set(vaultPath, twoAccounts())
    mocks.safeStorage.decryptString.mockImplementationOnce(() => { throw new Error('keyring locked') })
    const vault = new OAuthVault(vaultPath)
    expect(vault.unreadable).toBe(true)
    vault.storeImap('imap-new', imap)
    expect(vault.unreadable).toBe(false)
    const reopened = privateData(new OAuthVault(vaultPath))
    expect(Object.keys(reopened.imapAccounts).sort()).toEqual(['imap-existing', 'imap-new'])
    expect(reopened.googleTokens.google1.refresh_token).toBe('google-refresh')
    expect(reopened.microsoftTokens.microsoft1.refreshToken).toBe('microsoft-refresh')
  })

  it('clears the failed state when a later lookup reads the vault', () => {
    mocks.files.set(vaultPath, twoAccounts())
    mocks.safeStorage.decryptString.mockImplementationOnce(() => { throw new Error('keyring locked') })
    const vault = new OAuthVault(vaultPath)
    expect(vault.imapCredential('imap-existing')).toMatchObject({ password: 'secret' })
    expect(vault.unreadable).toBe(false)
  })

  it('does not overwrite a vault that secure storage could not open at startup', () => {
    mocks.files.set(vaultPath, twoAccounts())
    mocks.setEncryptionAvailable(false)
    const vault = new OAuthVault(vaultPath)
    expect(vault.unreadable).toBe(true)
    expect(() => vault.storeImap('imap-new', imap)).toThrow('Secure credential storage is unavailable')
    // The keyring unlocks: the stored accounts are read before anything is written.
    mocks.setEncryptionAvailable(true)
    vault.storeImap('imap-new', imap)
    expect(Object.keys(privateData(new OAuthVault(vaultPath)).imapAccounts).sort()).toEqual(['imap-existing', 'imap-new'])
  })

  it('keeps credentials in memory and keeps saving when a later re-read fails transiently', () => {
    mocks.files.set(vaultPath, twoAccounts())
    const vault = new OAuthVault(vaultPath)
    mocks.safeStorage.decryptString.mockImplementation(() => { throw new Error('transient') })
    expect(() => vault.imapCredential('missing')).toThrow('needs to be connected again')
    expect(vault.unreadable).toBe(false)
    expect(vault.imapCredential('imap-existing')).toMatchObject({ password: 'secret' })
    // Memory still mirrors the whole file, so this save loses nothing.
    vault.storeImap('imap-new', imap)
    mocks.safeStorage.decryptString.mockImplementation(realDecrypt)
    const reopened = privateData(new OAuthVault(vaultPath))
    expect(Object.keys(reopened.imapAccounts).sort()).toEqual(['imap-existing', 'imap-new'])
    expect(reopened.googleTokens.google1.refresh_token).toBe('google-refresh')
  })

  it('keeps a copy of an unreadable vault when it is explicitly reset', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    mocks.files.set(vaultPath, twoAccounts())
    const original = mocks.files.get(vaultPath)
    mocks.safeStorage.decryptString.mockImplementation(() => { throw new Error('copied from another computer') })
    const vault = new OAuthVault(vaultPath)
    const preserved = vault.discardUnreadable()
    expect(preserved).toBe(`${vaultPath}.unreadable-1700000000000`)
    expect(mocks.files.get(preserved!)).toBe(original)
    expect(mocks.files.has(vaultPath)).toBe(false)
    expect(vault.unreadable).toBe(false)
    mocks.safeStorage.decryptString.mockImplementation(realDecrypt)
    vault.storeImap('imap-new', imap)
    expect(Object.keys(privateData(new OAuthVault(vaultPath)).imapAccounts)).toEqual(['imap-new'])
    expect(mocks.files.get(preserved!)).toBe(original)
  })

  it('resets nothing when the vault is readable, absent, or secure storage is unavailable', () => {
    expect(new OAuthVault(vaultPath).discardUnreadable()).toBeUndefined()
    mocks.files.set(vaultPath, twoAccounts())
    const original = mocks.files.get(vaultPath)
    expect(new OAuthVault(vaultPath).discardUnreadable()).toBeUndefined()

    // A failure that has passed is retried first, so a readable vault is never set aside.
    mocks.safeStorage.decryptString.mockImplementationOnce(() => { throw new Error('keyring locked') })
    const healed = new OAuthVault(vaultPath)
    expect(healed.discardUnreadable()).toBeUndefined()
    expect(healed.imapCredential('imap-existing')).toMatchObject({ password: 'secret' })

    mocks.setEncryptionAvailable(false)
    expect(() => new OAuthVault(vaultPath).discardUnreadable()).toThrow('Secure credential storage is unavailable')
    expect(mocks.fs.renameSync).not.toHaveBeenCalled()
    expect(mocks.files.get(vaultPath)).toBe(original)
  })
})

describe('OAuthVault access tokens', () => {
  beforeEach(() => {
    mocks.files.clear()
    mocks.oauthQueue.length = 0
    mocks.oauthInstances.length = 0
    mocks.setEncryptionAvailable(true)
    mocks.fs.readFileSync.mockClear()
    mocks.fs.writeFileSync.mockClear()
    mocks.fs.renameSync.mockClear()
    vi.unstubAllGlobals()
  })

  it('returns a sufficiently fresh Google token from memory', async () => {
    const vault = new OAuthVault(vaultPath, { googleConfig })
    privateCache(vault).set('google-1', { token: 'cached', expiresAt: Date.now() + 120_000 })
    await expect(vault.accessToken('google-1')).resolves.toBe('cached')
    expect(mocks.OAuth2Client).not.toHaveBeenCalled()
  })

  it('refreshes and persists Google credentials, using a fallback expiry', async () => {
    const vault = new OAuthVault(vaultPath, { googleConfig })
    privateData(vault).googleTokens['google-1'] = { refresh_token: 'old-refresh', scope: 'scope-a' }
    const oauth = googleClient()
    oauth.getAccessToken.mockImplementation(async () => {
      oauth.credentials = { refresh_token: 'new-refresh' }
      return { token: 'fresh-token' }
    })
    mocks.oauthQueue.push(oauth)
    await expect(vault.accessToken('google-1')).resolves.toBe('fresh-token')
    expect(oauth.setCredentials).toHaveBeenCalledWith({ refresh_token: 'old-refresh', scope: 'scope-a' })
    expect(privateData(vault).googleTokens['google-1']).toMatchObject({ refresh_token: 'new-refresh', scope: 'scope-a' })
    expect(privateCache(vault).get('google-1')).toMatchObject({ token: 'fresh-token', expiresAt: expect.any(Number) })
  })

  it('reloads missing Google credentials and gives a reconnect error', async () => {
    const vault = new OAuthVault(vaultPath, { googleConfig })
    await expect(vault.accessToken('missing')).rejects.toThrow('needs to be connected again')
    expect(mocks.fs.readFileSync).toHaveBeenCalledTimes(2)
  })

  it('rejects an empty Google access-token response', async () => {
    const vault = new OAuthVault(vaultPath, { googleConfig })
    privateData(vault).googleTokens['google-1'] = { refresh_token: 'refresh' }
    mocks.oauthQueue.push(googleClient({ getAccessToken: vi.fn().mockResolvedValue({ token: null }) }))
    await expect(vault.accessToken('google-1')).rejects.toThrow('did not provide an access token')
  })

  it('recognizes stored or scope-derived Google Calendar write access', () => {
    const vault = new OAuthVault(vaultPath)
    privateData(vault).googleTokens = {
      marker: { scope: 'readonly' },
      calendar: { scope: 'https://www.googleapis.com/auth/calendar' },
      events: { scope: 'one https://www.googleapis.com/auth/calendar.events two' }
    }
    privateData(vault).googleCalendarWrite.marker = true
    expect(vault.hasGoogleCalendarWriteAccess('marker')).toBe(true)
    expect(vault.hasGoogleCalendarWriteAccess('calendar')).toBe(true)
    expect(vault.hasGoogleCalendarWriteAccess('events')).toBe(true)
    expect(vault.hasGoogleCalendarWriteAccess('missing')).toBe(false)
  })

  it('requires exact Google Tasks scopes and separates read-only from writable access', () => {
    const vault = new OAuthVault(vaultPath)
    privateData(vault).googleTokens = {
      write: { scope: 'one https://www.googleapis.com/auth/tasks two' },
      readonly: { scope: 'https://www.googleapis.com/auth/tasks.readonly' },
      legacy: { scope: 'https://www.googleapis.com/auth/contacts' },
      lookalike: { scope: 'https://www.googleapis.com/auth/tasks.other' }
    }
    expect(vault.hasGoogleTasksAccess('write')).toBe(true)
    expect(vault.hasGoogleTasksAccess('write', true)).toBe(true)
    expect(vault.hasGoogleTasksAccess('readonly')).toBe(true)
    expect(vault.hasGoogleTasksAccess('readonly', true)).toBe(false)
    expect(vault.hasGoogleTasksAccess('legacy')).toBe(false)
    expect(vault.hasGoogleTasksAccess('lookalike')).toBe(false)
    expect(vault.hasGoogleTasksAccess('missing')).toBe(false)
  })

  it('recognizes provider Contacts write scopes without treating read-only access as writable', () => {
    const vault = new OAuthVault(vaultPath)
    privateData(vault).googleTokens = {
      write: { scope: 'https://www.googleapis.com/auth/contacts' },
      readonly: { scope: 'https://www.googleapis.com/auth/contacts.readonly' }
    }
    privateData(vault).microsoftTokens = {
      write: { accessToken: 'a', refreshToken: 'r', expiresAt: 0, scope: 'Mail.ReadWrite Contacts.ReadWrite' },
      readonly: { accessToken: 'a', refreshToken: 'r', expiresAt: 0, scope: 'Contacts.Read' }
    }
    expect(vault.hasGoogleContactsWriteAccess('write')).toBe(true)
    expect(vault.hasGoogleContactsWriteAccess('readonly')).toBe(false)
    expect(vault.hasMicrosoftContactsWriteAccess('write')).toBe(true)
    expect(vault.hasMicrosoftContactsWriteAccess('readonly')).toBe(false)
  })

  it('requires exact Microsoft Tasks grants and never infers access from mailbox permission', () => {
    const vault = new OAuthVault(vaultPath)
    privateData(vault).microsoftTokens = Object.fromEntries(Object.entries({ write: 'Mail.ReadWrite Tasks.ReadWrite', readonly: 'Tasks.Read', legacy: 'Mail.ReadWrite Contacts.ReadWrite', lookalike: 'Tasks.ReadWrite.All', wrongCase: 'tasks.readwrite' }).map(([id, scope]) => [id, { accessToken: 'a', refreshToken: 'r', expiresAt: 0, scope }]))
    expect(vault.hasMicrosoftTasksAccess('write', true)).toBe(true)
    expect(vault.hasMicrosoftTasksAccess('write')).toBe(true)
    expect(vault.hasMicrosoftTasksAccess('readonly')).toBe(true)
    expect(vault.hasMicrosoftTasksAccess('readonly', true)).toBe(false)
    for (const id of ['legacy', 'lookalike', 'wrongCase', 'missing']) expect(vault.hasMicrosoftTasksAccess(id)).toBe(false)
  })

  it.each([undefined, 'Mail.ReadWrite Tasks.Read', 'Mail.ReadWrite Tasks.ReadWrite'])('refreshes only the existing Microsoft grant %s', async (scope) => {
    const vault = new OAuthVault(vaultPath, { microsoftClientId })
    privateData(vault).microsoftTokens.account = { accessToken: 'old', refreshToken: 'r', expiresAt: 0, scope }
    const fetch = vi.fn().mockResolvedValue(jsonResponse({ access_token: 'renewed', expires_in: 120 }))
    vi.stubGlobal('fetch', fetch)
    await vault.microsoftAccessToken('account')
    const requested = (fetch.mock.calls[0][1] as RequestInit).body as URLSearchParams
    if (scope !== undefined) expect(requested.get('scope')).toBe(scope)
    else {
      expect(requested.get('scope')).not.toContain('Tasks.')
      expect(requested.get('scope')).not.toContain('MailboxSettings.')
    }
    expect(vault.hasMicrosoftTasksAccess('account', true)).toBe(scope?.includes('Tasks.ReadWrite') ?? false)
  })

  it('reports granted provider scopes for automatic replies, or undefined for untracked legacy grants', () => {
    const vault = new OAuthVault(vaultPath)
    privateData(vault).googleTokens = { tracked: { scope: 'https://www.googleapis.com/auth/gmail.modify  https://www.googleapis.com/auth/gmail.settings.basic' }, legacy: { refresh_token: 'r' } }
    privateData(vault).microsoftTokens = {
      tracked: { accessToken: 'a', refreshToken: 'r', expiresAt: 0, scope: 'https://graph.microsoft.com/MailboxSettings.ReadWrite Mail.ReadWrite' },
      blank: { accessToken: 'a', refreshToken: 'r', expiresAt: 0, scope: ' ' }
    }
    expect(vault.grantedScopes('tracked', 'gmail')).toEqual(['https://www.googleapis.com/auth/gmail.modify', 'https://www.googleapis.com/auth/gmail.settings.basic'])
    expect(vault.grantedScopes('legacy', 'gmail')).toBeUndefined()
    expect(vault.grantedScopes('missing', 'gmail')).toBeUndefined()
    expect(vault.grantedScopes('tracked', 'microsoft')).toEqual(['MailboxSettings.ReadWrite', 'Mail.ReadWrite'])
    expect(vault.grantedScopes('blank', 'microsoft')).toBeUndefined()
  })

  it('reports mailbox-settings scopes for server rules and never refreshes them into legacy grants', async () => {
    const vault = new OAuthVault(vaultPath, { microsoftClientId })
    privateData(vault).googleTokens = { granted: { scope: 'https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/gmail.settings.basic' }, legacy: { scope: 'https://www.googleapis.com/auth/gmail.modify' } }
    privateData(vault).microsoftTokens = { granted: { accessToken: 'a', refreshToken: 'r', expiresAt: 0, scope: 'Mail.ReadWrite MailboxSettings.ReadWrite' }, legacy: { accessToken: 'a', refreshToken: 'r', expiresAt: 0 } }
    expect(vault.mailSettingsAccess('granted', 'gmail', 'server-rules')).toMatchObject({ granted: true, missing: [] })
    expect(vault.mailSettingsAccess('legacy', 'gmail', 'server-rules')).toMatchObject({ granted: false, missing: ['https://www.googleapis.com/auth/gmail.settings.basic'], message: expect.stringContaining('Reconnect') })
    expect(vault.mailSettingsAccess('granted', 'microsoft', 'automatic-replies')).toMatchObject({ granted: true })
    // An untracked legacy grant is tried; a provider 403 then asks for a reconnect.
    expect(vault.mailSettingsAccess('legacy', 'microsoft', 'server-rules')).toMatchObject({ granted: true, known: false })
    expect(vault.mailSettingsAccess('imap-1', 'imap', 'server-rules')).toMatchObject({ supported: false })
    const fetch = vi.fn().mockResolvedValue(jsonResponse({ access_token: 'renewed', expires_in: 120 }))
    vi.stubGlobal('fetch', fetch)
    await vault.microsoftAccessToken('legacy')
    expect(((fetch.mock.calls[0][1] as RequestInit).body as URLSearchParams).get('scope')).not.toContain('MailboxSettings')
  })

  it('returns a sufficiently fresh Microsoft token from memory', async () => {
    const vault = new OAuthVault(vaultPath, { microsoftClientId })
    privateCache(vault).set('microsoft-1', { token: 'cached', expiresAt: Date.now() + 120_000 })
    await expect(vault.microsoftAccessToken('microsoft-1')).resolves.toBe('cached')
  })

  it('refreshes Microsoft credentials and retains an omitted refresh token', async () => {
    const vault = new OAuthVault(vaultPath, { microsoftClientId })
    privateData(vault).microsoftTokens['microsoft-1'] = { accessToken: 'old', refreshToken: 'refresh', expiresAt: 0 }
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ access_token: 'new', expires_in: 120 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(vault.microsoftAccessToken('microsoft-1')).resolves.toBe('new')
    expect(privateData(vault).microsoftTokens['microsoft-1']).toMatchObject({ accessToken: 'new', refreshToken: 'refresh' })
    const request = fetchMock.mock.calls[0]
    expect(request[0]).toContain('/token')
    expect(String((request[1] as any).body)).toContain('grant_type=refresh_token')
  })

  it('reports missing or rejected Microsoft refresh credentials', async () => {
    const missing = new OAuthVault(vaultPath)
    await expect(missing.microsoftAccessToken('missing')).rejects.toThrow('needs to be connected again')

    const vault = new OAuthVault(vaultPath, { microsoftClientId })
    privateData(vault).microsoftTokens['microsoft-1'] = { accessToken: 'old', refreshToken: 'refresh', expiresAt: 0 }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ error_description: 'Refresh revoked' }, false)))
    await expect(vault.microsoftAccessToken('microsoft-1')).rejects.toThrow('Refresh revoked')

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({}, true)))
    await expect(vault.microsoftAccessToken('microsoft-1')).rejects.toThrow('Microsoft token refresh failed')
  })

  it('removes every local credential even when Google revocation fails', async () => {
    const vault = new OAuthVault(vaultPath, { googleConfig })
    privateData(vault).googleTokens.account = { refresh_token: 'refresh' }
    privateData(vault).googleCalendarWrite.account = true
    privateData(vault).microsoftTokens.account = { accessToken: 'a', refreshToken: 'r', expiresAt: 0 }
    privateData(vault).imapAccounts.account = imap
    privateCache(vault).set('account', { token: 'cached', expiresAt: Infinity })
    const oauth = googleClient({ revokeCredentials: vi.fn().mockRejectedValue(new Error('offline')) })
    mocks.oauthQueue.push(oauth)
    await vault.remove('account')
    expect(oauth.revokeCredentials).toHaveBeenCalledOnce()
    expect(privateData(vault).googleTokens.account).toBeUndefined()
    expect(privateData(vault).googleCalendarWrite.account).toBeUndefined()
    expect(privateData(vault).microsoftTokens.account).toBeUndefined()
    expect(privateData(vault).imapAccounts.account).toBeUndefined()
    expect(privateCache(vault).has('account')).toBe(false)

    // Removing an account without Google credentials skips revocation.
    await vault.remove('another')
  })
})

describe('OAuthVault interactive authorization', () => {
  beforeEach(() => {
    mocks.files.clear()
    mocks.oauthQueue.length = 0
    mocks.oauthInstances.length = 0
    mocks.servers.length = 0
    mocks.setEncryptionAvailable(true)
    mocks.setCallbackPlan()
    mocks.setServerAddress({ port: 43123 })
    mocks.setServerError()
    mocks.shell.openExternal.mockClear()
    mocks.callbackPage.mockClear()
    vi.unstubAllGlobals()
  })

  afterEach(() => vi.useRealTimers())

  it('authorizes Google with PKCE, reads the profile, and records Calendar scope', async () => {
    const authorizationClient = googleClient()
    authorizationClient.generateAuthUrl.mockImplementation((options: Record<string, unknown>) => {
      const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
      url.searchParams.set('state', String(options.state))
      return url.toString()
    })
    const exchangeClient = googleClient({
      getToken: vi.fn().mockResolvedValue({ tokens: { refresh_token: 'refresh' } })
    })
    exchangeClient.getAccessToken.mockImplementation(async () => {
      exchangeClient.credentials = {
        ...exchangeClient.credentials,
        scope: 'https://www.googleapis.com/auth/calendar.events',
        expiry_date: Date.now() + 300_000
      }
      return { token: 'access' }
    })
    mocks.oauthQueue.push(authorizationClient, exchangeClient)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ emailAddress: 'Person@Example.test' })))
    const vault = new OAuthVault(vaultPath, { googleConfig })
    const account = await vault.authorize()
    expect(account).toEqual({ accountId: expect.stringMatching(/^[0-9a-f]{24}$/), email: 'Person@Example.test' })
    expect(authorizationClient.generateAuthUrl).toHaveBeenCalledWith(expect.objectContaining({
      access_type: 'offline', prompt: 'consent', code_challenge: 'challenge',
      code_challenge_method: 'S256', redirect_uri: 'http://127.0.0.1:43123/oauth/callback',
      scope: expect.arrayContaining(['https://www.googleapis.com/auth/contacts', 'https://www.googleapis.com/auth/tasks', 'https://www.googleapis.com/auth/gmail.settings.basic'])
    }))
    expect(mocks.oauthInstances[1].args).toEqual([googleConfig.clientId, googleConfig.clientSecret, 'http://127.0.0.1:43123/oauth/callback'])
    expect(exchangeClient.getToken).toHaveBeenCalledWith({ code: 'authorization-code', codeVerifier: 'verifier', redirect_uri: 'http://127.0.0.1:43123/oauth/callback' })
    expect(vault.hasGoogleCalendarWriteAccess(account.accountId)).toBe(true)
    expect(mocks.servers[0].close).toHaveBeenCalledOnce()
    expect(mocks.callbackPage).toHaveBeenCalledWith({}, 200, { kind: 'success', provider: 'Google' })
  })

  it('closes Google authorization after profile and expected-account failures', async () => {
    const authorizeOnce = async (profileResponse: any, expected?: { accountId: string; email: string }) => {
      const first = googleClient()
      first.generateAuthUrl.mockImplementation((options: Record<string, unknown>) => `https://accounts.google.test/?state=${options.state}`)
      mocks.oauthQueue.push(first, googleClient({ getToken: vi.fn().mockResolvedValue({ tokens: {} }) }))
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(profileResponse))
      return new OAuthVault(vaultPath, { googleConfig }).authorize(expected)
    }
    await expect(authorizeOnce(jsonResponse({}, false, 503))).rejects.toThrow('Could not read the Gmail profile (503)')
    await expect(authorizeOnce(jsonResponse({ emailAddress: 'other@example.test' }), { accountId: 'wrong', email: 'wanted@example.test' }))
      .rejects.toThrow('Sign in to wanted@example.test')
    expect(mocks.servers.every((server) => server.close.mock.calls.length === 1)).toBe(true)
  })

  it('reports an empty Google token and missing Google configuration', async () => {
    await expect(new OAuthVault(vaultPath).authorize()).rejects.toThrow('does not include Google OAuth credentials')
    const first = googleClient()
    first.generateAuthUrl.mockImplementation((options: Record<string, unknown>) => `https://accounts.google.test/?state=${options.state}`)
    mocks.oauthQueue.push(first, googleClient({ getAccessToken: vi.fn().mockResolvedValue({ token: null }) }))
    await expect(new OAuthVault(vaultPath, { googleConfig }).authorize()).rejects.toThrow('did not return an access token')
  })

  it('rejects invalid, denied, and missing-code Google callbacks', async () => {
    const callbackCases = [
      { query: 'state=wrong&code=code', message: 'invalid OAuth state', kind: 'invalid-state' },
      { query: 'error=access_denied', message: 'sign-in failed: access_denied', kind: 'denied' },
      { query: '', message: 'did not return an authorization code', kind: 'denied' }
    ]
    for (const testCase of callbackCases) {
      const first = googleClient()
      first.generateAuthUrl.mockImplementation((options: Record<string, unknown>) => `https://accounts.google.test/?state=${options.state}`)
      mocks.oauthQueue.push(first)
      mocks.setCallbackPlan((authorizationUrl, server) => {
        const state = new URL(authorizationUrl).searchParams.get('state')
        const query = testCase.kind === 'invalid-state'
          ? testCase.query
          : `state=${encodeURIComponent(state ?? '')}${testCase.query ? `&${testCase.query}` : ''}`
        server.handler({ url: `/oauth/callback?${query}` }, {})
      })
      await expect(new OAuthVault(vaultPath, { googleConfig }).authorize()).rejects.toThrow(testCase.message)
      expect(mocks.callbackPage).toHaveBeenLastCalledWith({}, 400, expect.objectContaining({ kind: testCase.kind, provider: 'Google' }))
    }
  })

  it('ignores unrelated Google callback paths before accepting the real callback', async () => {
    const first = googleClient()
    first.generateAuthUrl.mockImplementation((options: Record<string, unknown>) => `https://accounts.google.test/?state=${options.state}`)
    mocks.oauthQueue.push(first, googleClient())
    mocks.setCallbackPlan((authorizationUrl, server) => {
      const state = new URL(authorizationUrl).searchParams.get('state')
      server.handler({ url: '/favicon.ico' }, {})
      server.handler({ url: `/oauth/callback?state=${state}&code=ok` }, {})
    })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ emailAddress: 'person@example.test' })))
    await expect(new OAuthVault(vaultPath, { googleConfig }).authorize()).resolves.toMatchObject({ email: 'person@example.test' })
    expect(mocks.callbackPage).toHaveBeenCalledWith({}, 404, { kind: 'not-found' })
  })

  it('authorizes Microsoft with PKCE and mailbox profile fallbacks', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'access', refresh_token: 'refresh' }))
      .mockResolvedValueOnce(jsonResponse({ id: 'profile-id', userPrincipalName: 'person@example.test' })))
    const vault = new OAuthVault(vaultPath, { microsoftClientId })
    const account = await vault.authorizeMicrosoft()
    expect(account).toEqual({ accountId: expect.stringMatching(/^[0-9a-f]{24}$/), email: 'person@example.test', displayName: 'person' })
    const opened = new URL(String(mocks.shell.openExternal.mock.calls.at(-1)?.[0]))
    expect(opened.origin + opened.pathname).toBe('https://login.microsoftonline.com/common/oauth2/v2.0/authorize')
    expect(opened.searchParams.get('code_challenge_method')).toBe('S256')
    expect(opened.searchParams.get('scope')).toContain('Mail.Send')
    expect(opened.searchParams.get('scope')).toContain('Contacts.ReadWrite')
    expect(opened.searchParams.get('scope')).toContain('Tasks.ReadWrite')
    expect(opened.searchParams.get('scope')).toContain('MailboxSettings.ReadWrite')
    expect(privateData(vault).microsoftTokens[account.accountId]).toMatchObject({ accessToken: 'access', refreshToken: 'refresh' })
    expect(mocks.servers[0].close).toHaveBeenCalledOnce()
  })

  it('requests Teams scopes only on explicit connector consent', async () => {
    const scopesFor = async (additionalScopes?: string[]) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ error_description: 'stop' }, false)))
      const vault = new OAuthVault(vaultPath, { microsoftClientId })
      await vault.authorizeMicrosoft(undefined, { additionalScopes }).catch(() => undefined)
      return new URL(String(mocks.shell.openExternal.mock.calls.at(-1)?.[0])).searchParams.get('scope')!.split(' ')
    }
    const baseline = await scopesFor()
    expect(baseline).not.toContain('Chat.ReadWrite'); expect(baseline).not.toContain('ChannelMessage.Read.All')
    const chat = await scopesFor(['Chat.ReadWrite', 'ChatMessage.Send'])
    expect(chat).toContain('Chat.ReadWrite'); expect(chat).toContain('ChatMessage.Send'); expect(chat).not.toContain('ChannelMessage.Read.All')
    expect(await scopesFor(['Team.ReadBasic.All', 'Channel.ReadBasic.All', 'ChannelMessage.Read.All', 'ChannelMessage.Send'])).toEqual(expect.arrayContaining(['Team.ReadBasic.All', 'Channel.ReadBasic.All', 'ChannelMessage.Read.All', 'ChannelMessage.Send']))
  })

  it('asks for opt-in cloud storage scopes only when requested and keeps them on later reconnects', async () => {
    const microsoftAccount = { accountId: 'b5e7f0d4b3e0a2c1f9e8d7c6', email: 'person@example.test' }
    const authorizeMicrosoft = async (vault: OAuthVault, options?: { additionalScopes?: string[] }) => {
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(jsonResponse({ access_token: 'access', refresh_token: 'refresh', scope: 'Mail.ReadWrite Files.ReadWrite' }))
        .mockResolvedValueOnce(jsonResponse({ id: 'profile-id', mail: 'person@example.test' })))
      await vault.authorizeMicrosoft(undefined, options).catch(() => undefined)
      return new URL(String(mocks.shell.openExternal.mock.calls.at(-1)?.[0])).searchParams.get('scope')!.split(' ')
    }
    const vault = new OAuthVault(vaultPath, { microsoftClientId })
    expect(await authorizeMicrosoft(vault)).not.toContain('Files.ReadWrite')
    expect(await authorizeMicrosoft(vault, { additionalScopes: ['Files.ReadWrite'] })).toContain('Files.ReadWrite')
    privateData(vault).microsoftTokens[microsoftAccount.accountId] = { accessToken: 'a', refreshToken: 'r', expiresAt: 0, scope: 'https://graph.microsoft.com/Files.ReadWrite Mail.ReadWrite' }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ error_description: 'stop' }, false)))
    await vault.authorizeMicrosoft(microsoftAccount).catch(() => undefined)
    expect(new URL(String(mocks.shell.openExternal.mock.calls.at(-1)?.[0])).searchParams.get('scope')).toContain('Files.ReadWrite')

    const google = new OAuthVault(vaultPath, { googleConfig })
    const scopesFor = async (expected?: { accountId: string; email: string }, options?: { additionalScopes?: string[] }) => {
      const client = googleClient({ getToken: vi.fn().mockRejectedValue(new Error('stop')) })
      client.generateAuthUrl.mockImplementation((value: Record<string, unknown>) => `https://accounts.google.com/o/oauth2/v2/auth?state=${String(value.state)}`)
      mocks.oauthQueue.push(client, googleClient({ getToken: vi.fn().mockRejectedValue(new Error('stop')) }))
      await google.authorize(expected, options).catch(() => undefined)
      return client.generateAuthUrl.mock.calls[0][0] as { scope: string[]; include_granted_scopes?: boolean }
    }
    const plain = await scopesFor({ accountId: 'other', email: 'x@example.test' })
    expect(plain.scope).not.toContain('https://www.googleapis.com/auth/drive.file')
    expect(plain.include_granted_scopes).toBeUndefined()
    privateData(google).googleTokens.drive = { refresh_token: 'r', scope: 'https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/drive.file' }
    expect((await scopesFor({ accountId: 'drive', email: 'x@example.test' })).scope).toContain('https://www.googleapis.com/auth/drive.file')
    expect(await scopesFor({ accountId: 'other', email: 'x@example.test' }, { additionalScopes: ['https://www.googleapis.com/auth/drive.file'] }))
      .toMatchObject({ scope: expect.arrayContaining(['https://www.googleapis.com/auth/gmail.modify', 'https://www.googleapis.com/auth/drive.file']), include_granted_scopes: true })
  })

  it('requires Microsoft configuration and renewable token credentials', async () => {
    await expect(new OAuthVault(vaultPath).authorizeMicrosoft()).rejects.toThrow('Configure the Microsoft Entra')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ error_description: 'Consent denied' }, false)))
    await expect(new OAuthVault(vaultPath, { microsoftClientId }).authorizeMicrosoft()).rejects.toThrow('Consent denied')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({}, true)))
    await expect(new OAuthVault(vaultPath, { microsoftClientId }).authorizeMicrosoft()).rejects.toThrow('renewable credentials')
  })

  it('reports Microsoft profile, mailbox, and expected-account failures', async () => {
    const run = async (profile: unknown, ok = true, expected?: { accountId: string; email: string }) => {
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(jsonResponse({ access_token: 'access', refresh_token: 'refresh' }))
        .mockResolvedValueOnce(jsonResponse(profile, ok)))
      return new OAuthVault(vaultPath, { microsoftClientId }).authorizeMicrosoft(expected)
    }
    await expect(run({ error: { message: 'Graph denied' } }, false)).rejects.toThrow('Graph denied')
    await expect(run({}, true)).rejects.toThrow('Could not read the Microsoft profile')
    await expect(run({ id: 'profile-id' })).rejects.toThrow('does not expose a mailbox address')
    await expect(run({ id: 'profile-id', mail: 'other@example.test' }, true, { accountId: 'wrong', email: 'wanted@example.test' }))
      .rejects.toThrow('Sign in to wanted@example.test')
  })

  it('handles Microsoft callback validation and unrelated paths', async () => {
    const cases = [
      { query: 'state=wrong&code=ok', message: 'invalid OAuth state', kind: 'invalid-state' },
      { query: 'error_description=No+thanks', message: 'No thanks', kind: 'denied' },
      { query: '', message: 'did not return an authorization code', kind: 'denied' }
    ]
    for (const testCase of cases) {
      mocks.setCallbackPlan((authorizationUrl, server) => {
        const state = new URL(authorizationUrl).searchParams.get('state')
        const query = testCase.kind === 'invalid-state'
          ? testCase.query
          : `state=${encodeURIComponent(state ?? '')}${testCase.query ? `&${testCase.query}` : ''}`
        server.handler({ url: `/?${query}` }, {})
      })
      await expect(new OAuthVault(vaultPath, { microsoftClientId }).authorizeMicrosoft()).rejects.toThrow(testCase.message)
      expect(mocks.callbackPage).toHaveBeenLastCalledWith({}, 400, expect.objectContaining({ kind: testCase.kind, provider: 'Microsoft' }))
    }

    mocks.setCallbackPlan((authorizationUrl, server) => {
      const state = new URL(authorizationUrl).searchParams.get('state')
      server.handler({ url: '/favicon.ico' }, {})
      server.handler({ url: `/?state=${state}&code=ok` }, {})
    })
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'a', refresh_token: 'r' }))
      .mockResolvedValueOnce(jsonResponse({ id: 'id', mail: 'mail@example.test' })))
    await expect(new OAuthVault(vaultPath, { microsoftClientId }).authorizeMicrosoft()).resolves.toMatchObject({ email: 'mail@example.test' })
    expect(mocks.callbackPage).toHaveBeenCalledWith({}, 404, { kind: 'not-found' })
  })

  it('reports callback server startup failures for both providers', async () => {
    mocks.setServerAddress(undefined)
    mocks.oauthQueue.push(googleClient())
    await expect(new OAuthVault(vaultPath, { googleConfig }).authorize()).rejects.toThrow('Could not start the secure local sign-in callback')
    await expect(new OAuthVault(vaultPath, { microsoftClientId }).authorizeMicrosoft()).rejects.toThrow('Could not start the local Microsoft sign-in callback')

    mocks.setServerAddress('named-pipe')
    mocks.oauthQueue.push(googleClient())
    await expect(new OAuthVault(vaultPath, { googleConfig }).authorize()).rejects.toThrow('Could not start the secure local sign-in callback')

    mocks.setServerAddress({ port: 1 })
    mocks.setServerError(new Error('EADDRINUSE'))
    mocks.oauthQueue.push(googleClient())
    await expect(new OAuthVault(vaultPath, { googleConfig }).authorize()).rejects.toThrow('EADDRINUSE')
    await expect(new OAuthVault(vaultPath, { microsoftClientId }).authorizeMicrosoft()).rejects.toThrow('EADDRINUSE')
  })

  it('times out abandoned Google and Microsoft callback sessions', async () => {
    vi.useFakeTimers()
    mocks.setCallbackPlan(() => undefined)
    mocks.oauthQueue.push(googleClient())
    const googleAuthorization = new OAuthVault(vaultPath, { googleConfig }).authorize()
    const googleFailure = expect(googleAuthorization).rejects.toThrow('Google sign-in timed out after five minutes')
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await googleFailure

    const microsoftAuthorization = new OAuthVault(vaultPath, { microsoftClientId }).authorizeMicrosoft()
    const microsoftFailure = expect(microsoftAuthorization).rejects.toThrow('Microsoft sign-in timed out after five minutes')
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await microsoftFailure
  })
})
