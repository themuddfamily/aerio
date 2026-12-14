// Opt-in live checks for the Exchange Server (EWS) rows of docs/testing/live-provider-test-matrix.md.
// The EWS client and Autodiscover are injected, so this module contacts nothing by itself and the
// unit test can drive it with the in-process fixture. A fixture run is never live evidence: the
// CLI (exchange-live-runner.mjs) refuses loopback endpoints. See docs/testing/exchange-live-validation.md.

export const exchangeClasses = ['exchange-2016', 'exchange-2019', 'exchange-se']
export const exchangeScenarios = ['EWS-DISC-01', 'EWS-AUTH-01', 'EWS-SYNC-01', 'EWS-CONFLICT-01']
const discoveryStatuses = ['found', 'confirm-redirect', 'not-found']
const discoverySources = ['domain', 'autodiscover-host', 'http-redirect', 'srv']
const redirectReasons = ['http-redirect', 'srv', 'redirect-url', 'redirect-address']
const authMethods = ['basic', 'ntlm', 'bearer']
const syncFolders = ['inbox', 'sentitems', 'drafts', 'deleteditems', 'junkemail', 'archive']
const PAGE_SIZE = 100

/** A failed expectation with a fixed, secret-free reason. */
export class CheckFailure extends Error {
  constructor(reason) { super(reason); this.name = 'CheckFailure'; this.reason = reason }
}
/** A scenario that was not run; reported as Blocked, never as a result. */
export class CheckSkipped extends Error {
  constructor(reason) { super(reason); this.name = 'CheckSkipped'; this.reason = reason }
}

export function parseExchangeConfig(value) {
  if (!value || value.schemaVersion !== 1 || !Array.isArray(value.accounts) || !value.accounts.length || value.accounts.length > 20 || Object.keys(value).some((key) => !['schemaVersion', 'accounts', 'timeoutMs'].includes(key))) throw new Error('Invalid Exchange live test configuration')
  const timeoutMs = value.timeoutMs ?? 600_000
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 3_600_000) throw new Error('Invalid Exchange live test timeout')
  const aliases = new Set()
  const optional = (item, allowed) => item === undefined || allowed.includes(item)
  return { timeoutMs, accounts: value.accounts.map((account) => {
    if (!account || Object.keys(account).some((key) => !['alias', 'accountClass', 'credentialEnv', 'scenarios', 'syncFolder', 'expectDiscovery', 'expectSource', 'expectAuth'].includes(key)) ||
      !exchangeClasses.includes(account.accountClass) || typeof account.alias !== 'string' || !/^[a-z0-9-]{1,64}$/.test(account.alias) || !account.alias.startsWith(`${account.accountClass}-`) || account.alias.length <= account.accountClass.length + 1 || aliases.has(account.alias) ||
      typeof account.credentialEnv !== 'string' || !/^AERIO_LIVE_EXCHANGE_[A-Z0-9_]{1,70}$/.test(account.credentialEnv) ||
      (account.scenarios !== undefined && (!Array.isArray(account.scenarios) || !account.scenarios.length || account.scenarios.some((scenario) => !exchangeScenarios.includes(scenario)) || new Set(account.scenarios).size !== account.scenarios.length)) ||
      !optional(account.syncFolder, syncFolders) || !optional(account.expectDiscovery, discoveryStatuses) || !optional(account.expectSource, discoverySources) || !optional(account.expectAuth, authMethods)) throw new Error('Invalid Exchange live test account configuration')
    aliases.add(account.alias)
    return {
      alias: account.alias, accountClass: account.accountClass, credentialEnv: account.credentialEnv,
      scenarios: exchangeScenarios.filter((scenario) => (account.scenarios ?? exchangeScenarios).includes(scenario)),
      syncFolder: account.syncFolder ?? 'inbox', expectDiscovery: account.expectDiscovery ?? 'found',
      ...(account.expectSource ? { expectSource: account.expectSource } : {}), ...(account.expectAuth ? { expectAuth: account.expectAuth } : {})
    }
  }) }
}

const isLoopback = (hostname) => /^(localhost|127(\.\d{1,3}){3}|\[?::1\]?)$/i.test(hostname) || hostname.toLowerCase().endsWith('.localhost')

/** Reads one account's credential JSON from its named environment variable. Never logged or reported. */
export function readExchangeCredential(account, environment, options = {}) {
  let value
  try { value = JSON.parse(environment[account.credentialEnv] ?? '') } catch { throw new Error('Exchange live test credential unavailable') }
  if (!value || value.type !== 'exchange' || Object.keys(value).some((key) => !['type', 'email', 'username', 'password', 'bearerToken', 'ewsUrl', 'auth', 'trustedHosts'].includes(key)) ||
    typeof value.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email) ||
    (value.username !== undefined && (typeof value.username !== 'string' || !value.username || /[\r\n]/.test(value.username))) ||
    (value.password !== undefined && (typeof value.password !== 'string' || !value.password)) ||
    (value.bearerToken !== undefined && (typeof value.bearerToken !== 'string' || !value.bearerToken || /\s/.test(value.bearerToken))) ||
    !['auto', ...authMethods].includes(value.auth) || typeof value.ewsUrl !== 'string' ||
    (value.trustedHosts !== undefined && (!Array.isArray(value.trustedHosts) || value.trustedHosts.length > 10 || value.trustedHosts.some((host) => typeof host !== 'string' || !/^[a-z0-9.-]{1,253}$/i.test(host))))) throw new Error('Invalid Exchange live test credential')
  if (value.auth === 'bearer' ? !value.bearerToken : value.auth === 'auto' ? !value.password && !value.bearerToken : !value.password) throw new Error('Invalid Exchange live test credential')
  let url
  try { url = new URL(value.ewsUrl) } catch { throw new Error('Invalid Exchange live test credential') }
  if (url.username || url.password) throw new Error('Invalid Exchange live test credential')
  const loopback = isLoopback(url.hostname)
  // Loopback is the in-process fixture's address. It can exercise this runner but is not a server.
  if (loopback && !options.allowLoopback) throw new CheckFailure('loopback-endpoint-is-not-a-live-server')
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) throw new Error('Invalid Exchange live test credential')
  return {
    email: value.email.toLowerCase(), username: value.username ?? value.email, ewsUrl: url.toString(), auth: value.auth,
    ...(value.password ? { password: value.password } : {}), ...(value.bearerToken ? { bearerToken: value.bearerToken } : {}),
    trustedHosts: (value.trustedHosts ?? []).map((host) => host.toLowerCase())
  }
}

/** Fixed categories only: raw server errors can carry addresses and host names. */
export function exchangeFailureCode(error) {
  if (error instanceof CheckFailure) return error.reason
  if (error?.name === 'EwsAuthError') return 'authentication'
  if (error?.name === 'EwsUnsupportedError') return 'unsupported-server-or-authentication'
  if (error?.name === 'EwsNetworkError') return 'network'
  if (error?.name === 'EwsHttpError') return 'http-error'
  if (error?.name === 'EwsError' && typeof error.code === 'string' && /^Error[A-Za-z]{1,80}$/.test(error.code)) return `ews-${error.code}`
  if (/timeout|timed out|did not respond in time/i.test(String(error?.message ?? ''))) return 'timeout'
  if (/certificate|TLS/i.test(String(error?.message ?? ''))) return 'tls'
  return 'check-failed'
}

/** The matrix server row a reported ServerVersionInfo belongs to (same thresholds as formatServerVersion). */
export function serverClass(version) {
  if (!version || version.major !== 15) return undefined
  if (version.minor === 1) return 'exchange-2016'
  if (version.minor === 2) return version.build >= 2562 ? 'exchange-se' : 'exchange-2019'
  return undefined
}

async function discovery(account, credential, deps, detail) {
  if (!credential.password) throw new CheckSkipped('autodiscover-needs-a-password-credential')
  const result = await deps.autodiscover({ email: credential.email, username: credential.username, password: credential.password, trustedHosts: credential.trustedHosts })
  if (!discoveryStatuses.includes(result?.status)) throw new CheckFailure('discovery-invalid-result')
  detail.status = result.status
  detail.attempts = Array.isArray(result.attempts) ? result.attempts.length : 0
  if (result.status === 'found' && discoverySources.includes(result.source)) detail.source = result.source
  if (result.status === 'confirm-redirect' && redirectReasons.includes(result.reason)) detail.redirectReason = result.reason
  if (result.status !== account.expectDiscovery) throw new CheckFailure(`discovery-${result.status}-expected-${account.expectDiscovery}`)
  if (result.status !== 'found') return
  if (account.expectSource && result.source !== account.expectSource) throw new CheckFailure(`discovery-source-${detail.source ?? 'unknown'}-expected-${account.expectSource}`)
  let host
  try { host = new URL(result.ewsUrl).host.toLowerCase() } catch { throw new CheckFailure('discovery-returned-invalid-ews-url') }
  detail.endpointMatches = host === new URL(credential.ewsUrl).host.toLowerCase()
  if (!detail.endpointMatches) throw new CheckFailure('discovered-ews-host-differs-from-configured')
}

async function authentication(account, credential, deps, detail) {
  const client = deps.createClient(credential)
  try {
    await client.probe()
    const method = client.authMethod ?? (credential.auth === 'auto' ? undefined : credential.auth)
    if (authMethods.includes(method)) detail.method = method
    const version = client.serverVersion
    if (version && [version.major, version.minor, version.build, version.revision].every((part) => Number.isSafeInteger(part) && part >= 0)) detail.serverVersion = `${version.major}.${version.minor}.${version.build}.${version.revision}`
    detail.detectedClass = serverClass(version) ?? 'unknown'
    if (detail.detectedClass !== account.accountClass) throw new CheckFailure(`server-reports-${detail.detectedClass}-not-${account.accountClass}`)
    if (account.expectAuth && method !== account.expectAuth) throw new CheckFailure(`authenticated-with-${detail.method ?? 'unknown'}-expected-${account.expectAuth}`)
  } finally { client.close() }
}

/** Initial SyncFolderItems listing from `state`, adding created item ids to `ids`. */
async function listPages(client, folder, state, ids, onPage) {
  for (let pages = 1; ; pages++) {
    if (pages > 5_000) throw new CheckFailure('too-many-sync-pages')
    const page = await client.syncFolderItems(folder, state, { maxChanges: PAGE_SIZE })
    if (page.changes.length > PAGE_SIZE) throw new CheckFailure('page-exceeds-100-items')
    for (const change of page.changes) {
      // A disposable, quiescent mailbox has only creations in an initial listing.
      if (change.type !== 'create') throw new CheckFailure('mailbox-changed-during-listing')
      if (ids.has(change.id)) throw new CheckFailure('duplicate-item')
      ids.add(change.id)
    }
    if (!page.syncState || (page.syncState === state && !page.includesLastItemInRange)) throw new CheckFailure('checkpoint-did-not-advance')
    state = page.syncState
    onPage?.(pages, state)
    if (page.includesLastItemInRange) return pages
  }
}

async function synchronization(account, credential, deps, detail) {
  const folder = { id: account.syncFolder }
  const full = new Set()
  let checkpoint, head, total
  const first = deps.createClient(credential)
  try {
    const [info] = await first.getFolders([folder])
    if (info instanceof Error) throw info
    total = info.totalCount
    detail.pages = await listPages(first, folder, undefined, full, (page, state) => { if (page === 2) { checkpoint = state; head = new Set(full) } })
    detail.items = full.size
  } finally { first.close() }
  if (full.size <= 512) throw new CheckFailure('folder-needs-more-than-512-items')
  if (Number.isSafeInteger(total) && total !== full.size) throw new CheckFailure('listed-items-differ-from-folder-total')
  // Resume from the checkpoint saved after page 2 on a new connection, as after a restart.
  const second = deps.createClient(credential)
  try {
    const resumed = new Set(head)
    await listPages(second, folder, checkpoint, resumed)
    if (resumed.size !== full.size || [...full].some((id) => !resumed.has(id))) throw new CheckFailure('resumed-listing-differs')
    detail.resumedFromPage = 2
    let accepted = false
    try {
      await second.syncFolderItems(folder, Buffer.from('aerio-live-check-invalid-sync-state').toString('base64'), { maxChanges: 1 })
      accepted = true
    } catch (error) {
      if (error?.name !== 'EwsError' || error.code !== 'ErrorInvalidSyncStateData') throw error
      detail.invalidStateCode = error.code
    }
    if (accepted) throw new CheckFailure('invalid-sync-state-was-accepted')
  } finally { second.close() }
}

const conflictKinds = [
  { kind: 'contact', folder: 'contacts', tag: 'Contact', uri: 'contacts:JobTitle', field: 'JobTitle', create: (marker) => `<t:Contact><t:DisplayName>${marker}</t:DisplayName><t:GivenName>${marker}</t:GivenName></t:Contact>` },
  { kind: 'event', folder: 'calendar', tag: 'CalendarItem', uri: 'item:Subject', field: 'Subject', create: (marker) => `<t:CalendarItem><t:Subject>${marker}</t:Subject><t:Start>2035-01-15T10:00:00Z</t:Start><t:End>2035-01-15T10:30:00Z</t:End></t:CalendarItem>` }
]

async function conflicts(account, credential, deps, detail) {
  if (!deps.acceptMutations) throw new CheckSkipped('mutation-opt-in-not-given')
  const marker = `Aerio live check ${deps.marker()}`
  if (!/^[A-Za-z0-9 -]{1,80}$/.test(marker)) throw new CheckFailure('invalid-marker')
  const client = deps.createClient(credential)
  const created = []
  try {
    for (const item of conflictKinds) {
      const options = { conflictResolution: 'NeverOverwrite', ...(item.kind === 'event' ? { sendMeetingUpdates: 'SendToNone' } : {}) }
      const update = (value) => `<t:SetItemField><t:FieldURI FieldURI="${item.uri}"/><t:${item.tag}><t:${item.field}>${marker} ${value}</t:${item.field}></t:${item.tag}></t:SetItemField>`
      const [original] = await client.createItems(item.create(marker), { folder: { id: item.folder }, ...(item.kind === 'event' ? { sendMeetingInvitations: 'SendToNone' } : {}) })
      if (!original?.id) throw new CheckFailure(`${item.kind}-was-not-created`)
      created.push(original.id)
      if (!original.changeKey) throw new CheckFailure(`${item.kind}-has-no-change-key`)
      // The "other client" edit: it moves the server's ChangeKey past the one Aerio would hold.
      const [current] = await client.updateItems([{ item: original, updates: update('server') }], options)
      if (current instanceof Error) throw current
      if (!current?.changeKey || current.changeKey === original.changeKey) throw new CheckFailure(`${item.kind}-change-key-did-not-advance`)
      const [stale] = await client.updateItems([{ item: original, updates: update('stale') }], options)
      if (!(stale instanceof Error)) throw new CheckFailure(`${item.kind}-stale-write-was-accepted`)
      if (stale.name !== 'EwsError' || !['ErrorIrresolvableConflict', 'ErrorStaleObject'].includes(stale.code)) throw stale
      const [server] = await client.getItems([original.id], { properties: [item.uri] })
      if (server instanceof Error) throw server
      if (server?.children?.find((child) => child.name === item.field)?.text.trim() !== `${marker} server`) throw new CheckFailure(`${item.kind}-server-version-was-overwritten`)
      detail[item.kind] = stale.code
    }
  } finally {
    try {
      if (created.length && (await client.deleteItems(created, 'HardDelete', { sendMeetingCancellations: 'SendToNone' })).some(Boolean)) detail.cleanup = 'failed'
    } catch { detail.cleanup = 'failed' }
    // The marker is random text created by this run; it lets the tester find leftovers by hand.
    if (detail.cleanup === 'failed') detail.leftoverMarker = marker
    client.close()
  }
  if (detail.cleanup === 'failed') throw new CheckFailure('test-items-were-not-removed')
}

const checks = { 'EWS-DISC-01': discovery, 'EWS-AUTH-01': authentication, 'EWS-SYNC-01': synchronization, 'EWS-CONFLICT-01': conflicts }

/**
 * Runs the selected scenarios for each account. `deps`: `autodiscover(input)`, `createClient(credential)`
 * returning an EwsClient, `acceptMutations`, and `marker()` for the items EWS-CONFLICT-01 creates.
 */
export async function runExchangeAccounts(config, credentials, deps, metadata) {
  const runs = []
  for (const account of config.accounts) {
    const run = { alias: account.alias, accountClass: account.accountClass, startedAt: new Date().toISOString(), checks: [] }
    const credential = credentials.get(account.alias)
    for (const scenario of account.scenarios) {
      const detail = {}
      let timer
      try {
        await Promise.race([checks[scenario](account, credential, deps, detail), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Check timeout')), config.timeoutMs) })])
        run.checks.push({ scenario, result: 'Pass', detail })
      } catch (error) {
        run.checks.push(error instanceof CheckSkipped ? { scenario, result: 'Skipped', reason: error.reason, detail } : { scenario, result: 'Fail', reason: exchangeFailureCode(error), detail })
      } finally { clearTimeout(timer) }
    }
    run.finishedAt = new Date().toISOString()
    runs.push(run)
  }
  return { schemaVersion: 1, harness: 'exchange-ews', ...metadata, runs }
}

const partialNotes = {
  'EWS-DISC-01': (detail) => `Autodiscover through the EWS layer returned ${detail.status}${detail.source ? ` via ${detail.source}` : ''}${detail.redirectReason ? ` (${detail.redirectReason}) before sending credentials` : ''}; the other discovery methods, the consent prompt and the manual URL fallback in Aerio were not tested`,
  'EWS-AUTH-01': (detail) => `Connected with ${detail.method ?? 'the configured method'} to ${detail.serverVersion ?? 'an unreported version'}; the other methods, the refusal messages and re-authentication in Aerio were not tested`,
  'EWS-SYNC-01': (detail) => `${detail.items} items listed once in ${detail.pages} pages of at most 100, resumed from the page 2 checkpoint, invalid sync state refused; killing Aerio mid-folder and a mailbox move or restore were not tested`,
  'EWS-CONFLICT-01': () => 'Stale ChangeKey writes to a contact and an event were refused and the server version kept; review in Aerio, stale deletes and convergence in Outlook and OWA were not tested'
}

/**
 * Execution-log rows. An automated check never yields Pass: every scenario's pass criteria include
 * steps in Aerio or Outlook that only the manual procedure covers, so the best result is Partial.
 */
export function exchangeEvidenceRows(report, diagnosticFilename) {
  return report.runs.flatMap((run) => run.checks.map((check) => {
    const result = check.result === 'Fail' ? 'Fail' : check.result === 'Skipped' ? 'Blocked' : 'Partial'
    const note = check.result === 'Pass' ? partialNotes[check.scenario](check.detail) : check.result === 'Skipped' ? `Not run: ${check.reason}` : check.reason
    return `| ${run.finishedAt.slice(0, 10)} | ${report.commit} / ${report.version} | ${run.alias} | ${check.scenario} | ${result} | ${diagnosticFilename} | ${note}${report.dirty ? '; working tree differs from commit' : ''} | automated-runner |`
  })).join('\n')
}
