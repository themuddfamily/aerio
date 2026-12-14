// These tests drive the live Exchange runner against the in-process EWS fixture and fakes. They prove
// the runner's behavior and evidence scope only; nothing here is a result from a real Exchange server.
import { afterEach, describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { EwsClient } from '../../electron/exchange/ews-client'
import { EwsFixtureServer } from '../../electron/exchange/ews-fixture-server'
import { parseExchangeConfig, readExchangeCredential, runExchangeAccounts, exchangeEvidenceRows, exchangeFailureCode, serverClass, CheckFailure } from './exchange-live-core.mjs'

const servers = []
afterEach(async () => { for (const server of servers.splice(0)) await server.stop() })

const account = (extra = {}) => ({ alias: 'exchange-2019-a', accountClass: 'exchange-2019', credentialEnv: 'AERIO_LIVE_EXCHANGE_2019_A', ...extra })
const config = (extra) => parseExchangeConfig({ schemaVersion: 1, timeoutMs: 20_000, accounts: [account(extra)] })
const metadata = { version: '0.5.0', commit: 'abcdef1234567890', dirty: false }
const secret = (ewsUrl, extra = {}) => JSON.stringify({ type: 'exchange', email: 'ada@contoso.test', username: 'CONTOSO\\ada', password: 'Pa55w0rd!', ewsUrl, auth: 'auto', ...extra })

async function fixtureRun(extra, options = {}) {
  const server = await new EwsFixtureServer(options.server).start()
  servers.push(server)
  for (let index = 0; index < (options.messages ?? 530); index++) server.addMessage(server.folder('inbox').id, { subject: `Message ${index}` })
  const selected = config(extra)
  const credential = readExchangeCredential(selected.accounts[0], { AERIO_LIVE_EXCHANGE_2019_A: secret(server.url) }, { allowLoopback: true })
  const report = await runExchangeAccounts(selected, new Map([['exchange-2019-a', credential]]), {
    autodiscover: options.autodiscover ?? (async () => ({ status: 'found', email: 'ada@contoso.test', ewsUrl: server.url, autodiscoverUrl: 'https://private.contoso.test/autodiscover/autodiscover.xml', source: 'autodiscover-host', attempts: [{ url: 'https://private.contoso.test', error: 'HTTP 404' }] })),
    createClient: (value) => new EwsClient({ url: value.ewsUrl, credentials: { auth: value.auth, username: value.username, password: value.password }, sleep: async () => undefined }),
    acceptMutations: options.acceptMutations ?? false,
    marker: () => 'abc12345'
  }, metadata)
  return { server, report, checks: Object.fromEntries(report.runs[0].checks.map((check) => [check.scenario, check])) }
}

describe('Exchange live runner configuration', () => {
  it('accepts only Exchange account classes, matching aliases, and AERIO_LIVE_EXCHANGE_ credential names', () => {
    expect(config().accounts[0]).toMatchObject({ scenarios: ['EWS-DISC-01', 'EWS-AUTH-01', 'EWS-SYNC-01', 'EWS-CONFLICT-01'], syncFolder: 'inbox', expectDiscovery: 'found' })
    for (const extra of [{ alias: 'exchange-2016-a' }, { accountClass: 'microsoft-365' }, { credentialEnv: 'AERIO_LIVE_GMAIL_A' }, { credentialEnv: 'PATH' }, { scenarios: ['SYNC-01'] }, { syncFolder: '../x' }, { password: 'inline' }, { expectAuth: 'kerberos' }]) {
      expect(() => config(extra), JSON.stringify(extra)).toThrow(/Invalid Exchange live test/)
    }
  })

  it('validates credentials and refuses loopback, plain HTTP, and embedded credentials', () => {
    const selected = config().accounts[0]
    const read = (value, options) => readExchangeCredential(selected, { AERIO_LIVE_EXCHANGE_2019_A: value }, options)
    expect(() => read(undefined)).toThrow('Exchange live test credential unavailable')
    expect(read(secret('https://mail.contoso.test/EWS/Exchange.asmx'))).toMatchObject({ auth: 'auto', trustedHosts: [] })
    expect(() => read(secret('http://mail.contoso.test/EWS/Exchange.asmx'))).toThrow('Invalid Exchange live test credential')
    expect(() => read(secret('https://ada:pw@mail.contoso.test/EWS/Exchange.asmx'))).toThrow('Invalid Exchange live test credential')
    expect(() => read(secret('https://mail.contoso.test/EWS/Exchange.asmx', { auth: 'bearer' }))).toThrow('Invalid Exchange live test credential')
    expect(() => read(secret('https://mail.contoso.test/EWS/Exchange.asmx', { extra: 1 }))).toThrow('Invalid Exchange live test credential')
    for (const url of ['http://127.0.0.1:8080/EWS/Exchange.asmx', 'https://localhost/EWS/Exchange.asmx', 'https://[::1]/EWS/Exchange.asmx']) {
      expect(() => read(secret(url)), url).toThrow(CheckFailure)
    }
  })

  it('maps reported versions to matrix rows and errors to fixed categories', () => {
    expect(serverClass({ major: 15, minor: 1, build: 2507, revision: 6 })).toBe('exchange-2016')
    expect(serverClass({ major: 15, minor: 2, build: 1544, revision: 4 })).toBe('exchange-2019')
    expect(serverClass({ major: 15, minor: 2, build: 2562, revision: 17 })).toBe('exchange-se')
    expect(serverClass({ major: 14, minor: 3, build: 1, revision: 0 })).toBeUndefined()
    expect(exchangeFailureCode(Object.assign(new Error('401 for ada@contoso.test at https://private.test'), { name: 'EwsAuthError' }))).toBe('authentication')
    expect(exchangeFailureCode(Object.assign(new Error('private text'), { name: 'EwsError', code: 'ErrorFolderNotFound' }))).toBe('ews-ErrorFolderNotFound')
    expect(exchangeFailureCode(Object.assign(new Error('private text'), { name: 'EwsError', code: 'x y <z>' }))).toBe('check-failed')
  })

  it('exits without contacting anything when no server is configured', () => {
    const run = (environment) => spawnSync(process.execPath, [resolve('node_modules/tsx/dist/cli.mjs'), resolve('scripts/live/exchange-live-runner.mjs'), '--run', '--config', resolve('does-not-exist.json')], { encoding: 'utf8', env: { ...process.env, ...environment } })
    const optedOut = run({ AERIO_LIVE_TESTS: '' })
    expect(optedOut.status).toBe(2)
    expect(optedOut.stderr).toContain('No Exchange server is configured for live checks')
    expect(optedOut.stderr).toContain('AERIO_LIVE_TESTS=1')
    const noFile = run({ AERIO_LIVE_TESTS: '1' })
    expect(noFile.status).toBe(2)
    expect(noFile.stderr).toContain('No server was contacted and no result was recorded')
    expect(noFile.stdout).toBe('')
  }, 30_000)
})

describe('Exchange live runner checks (fixture, not live evidence)', () => {
  it('reports every scenario as Partial at most, with secret-free output', async () => {
    const { server, report, checks } = await fixtureRun({}, { acceptMutations: true })
    expect(report.runs[0].checks.map((check) => [check.scenario, check.result, check.reason])).toEqual([['EWS-DISC-01', 'Pass', undefined], ['EWS-AUTH-01', 'Pass', undefined], ['EWS-SYNC-01', 'Pass', undefined], ['EWS-CONFLICT-01', 'Pass', undefined]])
    expect(checks['EWS-DISC-01'].detail).toEqual({ status: 'found', attempts: 1, source: 'autodiscover-host', endpointMatches: true })
    expect(checks['EWS-AUTH-01'].detail).toEqual({ method: 'ntlm', serverVersion: '15.2.1118.7', detectedClass: 'exchange-2019' })
    expect(checks['EWS-SYNC-01'].detail).toEqual({ pages: 6, items: 530, resumedFromPage: 2, invalidStateCode: 'ErrorInvalidSyncStateData' })
    expect(checks['EWS-CONFLICT-01'].detail).toEqual({ contact: 'ErrorIrresolvableConflict', event: 'ErrorIrresolvableConflict' })
    // The items the conflict check created are removed again.
    expect([...server.items.values()].filter((item) => item.kind !== 'message')).toEqual([])
    const rows = exchangeEvidenceRows(report, 'live-exchange-test.json')
    expect(rows.split('\n')).toHaveLength(4)
    expect(rows).not.toMatch(/\| Pass \|/)
    expect(rows.match(/\| Partial \|/g)).toHaveLength(4)
    expect(rows).toContain('| exchange-2019-a | EWS-SYNC-01 | Partial | live-exchange-test.json | 530 items listed once in 6 pages')
    const serialized = JSON.stringify(report) + rows
    for (const value of ['Pa55w0rd', 'contoso', 'ada@', '127.0.0.1', 'private']) expect(serialized, value).not.toContain(value)
    expect(exchangeEvidenceRows({ ...report, dirty: true }, 'x.json')).toContain('working tree differs from commit')
  })

  it('leaves the mailbox untouched and reports Blocked without the mutation opt-in', async () => {
    const { server, report, checks } = await fixtureRun({ scenarios: ['EWS-CONFLICT-01'] }, { messages: 0 })
    expect(checks['EWS-CONFLICT-01']).toMatchObject({ result: 'Skipped', reason: 'mutation-opt-in-not-given' })
    expect(server.log.some((entry) => ['CreateItem', 'UpdateItem', 'DeleteItem'].includes(entry.operation))).toBe(false)
    expect(exchangeEvidenceRows(report, 'x.json')).toContain('| EWS-CONFLICT-01 | Blocked | x.json | Not run: mutation-opt-in-not-given |')
  })

  it('fails on a small folder, a version that does not match the row, wrong credentials, and unexpected discovery', async () => {
    const small = await fixtureRun({ scenarios: ['EWS-SYNC-01'] }, { messages: 120 })
    expect(small.checks['EWS-SYNC-01']).toMatchObject({ result: 'Fail', reason: 'folder-needs-more-than-512-items', detail: { pages: 2, items: 120 } })
    const version = await fixtureRun({ scenarios: ['EWS-AUTH-01'] }, { messages: 0, server: { version: { major: 15, minor: 1, build: 2507, revision: 6 } } })
    expect(version.checks['EWS-AUTH-01']).toMatchObject({ result: 'Fail', reason: 'server-reports-exchange-2016-not-exchange-2019' })
    const method = await fixtureRun({ scenarios: ['EWS-AUTH-01'], expectAuth: 'basic' }, { messages: 0 })
    expect(method.checks['EWS-AUTH-01']).toMatchObject({ result: 'Fail', reason: 'authenticated-with-ntlm-expected-basic' })
    const password = await fixtureRun({ scenarios: ['EWS-AUTH-01', 'EWS-SYNC-01'] }, { messages: 0, server: { password: 'changed' } })
    expect(password.report.runs[0].checks.map((check) => check.reason)).toEqual(['authentication', 'authentication'])
    const discovery = await fixtureRun({ scenarios: ['EWS-DISC-01'] }, { messages: 0, autodiscover: async () => ({ status: 'not-found', email: 'ada@contoso.test', attempts: [{ url: 'https://private.contoso.test', error: 'secret' }] }) })
    expect(discovery.checks['EWS-DISC-01']).toMatchObject({ result: 'Fail', reason: 'discovery-not-found-expected-found', detail: { status: 'not-found', attempts: 1 } })
    expect(exchangeEvidenceRows(discovery.report, 'x.json')).toContain('| EWS-DISC-01 | Fail | x.json | discovery-not-found-expected-found |')
    const consent = await fixtureRun({ scenarios: ['EWS-DISC-01'], expectDiscovery: 'confirm-redirect' }, { messages: 0, autodiscover: async () => ({ status: 'confirm-redirect', email: 'ada@contoso.test', fromUrl: 'http://private.contoso.test', toUrl: 'https://private.other.test', host: 'private.other.test', reason: 'http-redirect', attempts: [] }) })
    expect(consent.checks['EWS-DISC-01']).toMatchObject({ result: 'Pass', detail: { status: 'confirm-redirect', redirectReason: 'http-redirect' } })
    expect(JSON.stringify(consent.report)).not.toContain('private')
  })
})
