import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import type { CalendarEvent } from '@shared/types/types'
import type { SyncedCalendar, SyncedCalendarEvent } from '@shared/types/productivity-types'
import { WebexMeetingConnector, ZoomMeetingConnector, requestMarker } from '../../electron/productivity/meetings/hosted-meeting-connectors'
import { HostedMeetingCoordinator } from '../../electron/productivity/meetings/meeting-coordinator'
import { MeetingHostHttp, MeetingHostRequestError } from '../../electron/productivity/meetings/meeting-host-http'
import { MEETING_HOSTS, parseMeetingHostClient, type MeetingHostClientConfig } from '../../electron/productivity/meetings/meeting-host-providers'
import { MeetingHostAuthError, MeetingHostVault, type MeetingHostSecretStorage } from '../../electron/productivity/meetings/meeting-host-vault'
import { MeetingLinkStore } from '../../electron/productivity/meetings/meeting-link-store'

// Opt-in live checks for the Zoom and Webex connectors (E47, MEET-01 to MEET-05 of the live-provider matrix).
// They drive the shipped vault, HTTP client, connectors, coordinator, and link store against the real provider
// with a disposable account. There is no calendar account and no Aerio window, so a successful check is only
// ever "Partial": the matrix scenarios also need the manual steps in docs/testing/meeting-host-live-checks.md.
//
// Reports hold fixed codes, counts, booleans, and durations only: no tokens, account identity, meeting ids,
// join links, or provider messages.

export type LiveHost = 'zoom' | 'webex'
export const LIVE_HOSTS: readonly LiveHost[] = ['zoom', 'webex']
export const MEETING_SCENARIOS = ['MEET-01', 'MEET-02', 'MEET-03', 'MEET-04', 'MEET-05'] as const
type Scenario = typeof MEETING_SCENARIOS[number]
type Observations = Record<string, number | boolean>

export interface MeetingCheck { scenario: Scenario; result: 'Partial' | 'Fail' | 'Not run'; code: string; observations: Observations }
export interface MeetingHostRun { alias: string; host: LiveHost; startedAt: string; finishedAt: string; checks: MeetingCheck[]; cleanup: { deleted: number; failed: number } }
export interface MeetingHostReport { schemaVersion: 1; version: string; commit: string; dirty: boolean; operatingSystem: string; runs: MeetingHostRun[] }

export const credentialVariables = (host: LiveHost) => [`AERIO_LIVE_${host.toUpperCase()}_CLIENT_ID`, `AERIO_LIVE_${host.toUpperCase()}_CLIENT_SECRET`] as const

export class MissingCredentialsError extends Error {
  constructor(readonly hosts: LiveHost[]) {
    super(hosts.map((host) => `No credentials configured for ${host}: set ${credentialVariables(host).join(' and ')}.`).join(' '))
    this.name = 'MissingCredentialsError'
  }
}

// Every selected host is validated before any provider is contacted.
export function readClients(hosts: readonly LiveHost[], environment: Record<string, string | undefined>) {
  const missing = hosts.filter((host) => credentialVariables(host).some((name) => !environment[name]?.trim()))
  if (missing.length) throw new MissingCredentialsError(missing)
  return new Map(hosts.map((host) => {
    const [id, secret] = credentialVariables(host)
    return [host, parseMeetingHostClient(host, environment[id], environment[secret])] as const
  }))
}

export function parseArguments(args: readonly string[]) {
  const options = { run: false, hosts: [] as LiveHost[], output: '', revokeCheck: false, noHostPermission: false, aliasSuffix: 'a' }
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index]
    if (flag === '--run') options.run = true
    else if (flag === '--revoke-check') options.revokeCheck = true
    else if (flag === '--no-host-permission') options.noHostPermission = true
    else if (flag === '--host' && LIVE_HOSTS.includes(args[index + 1] as LiveHost)) options.hosts.push(args[index += 1] as LiveHost)
    else if (flag === '--output' && args[index + 1]) options.output = args[index += 1]
    else if (flag === '--alias-suffix' && /^[a-z0-9]{1,12}$/.test(args[index + 1] ?? '')) options.aliasSuffix = args[index += 1]
    else throw new Error('Expected --run --output <directory> [--host zoom|webex]... [--alias-suffix <letters>] [--revoke-check] [--no-host-permission]')
  }
  if (!options.output) throw new Error('Expected --output <directory>')
  if (!options.hosts.length) options.hosts = [...LIVE_HOSTS]
  options.hosts = [...new Set(options.hosts)]
  return options
}

// The vault only writes through secret storage. The key lives in this process, so the temporary vault file
// cannot be read once the run ends (it is also deleted). The backend name satisfies the vault's Linux check;
// nothing here is kept beyond the run.
export function ephemeralStorage(): MeetingHostSecretStorage {
  const key = randomBytes(32)
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString(value) {
      const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv)
      const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), body])
    },
    decryptString(value) {
      const decipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12))
      decipher.setAuthTag(value.subarray(12, 28))
      return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString('utf8')
    }
  }
}

export interface LiveRunOptions {
  host: LiveHost
  alias: string
  client: MeetingHostClientConfig
  directory: string
  fetch: typeof fetch
  openExternal(url: string): Promise<void>
  // Waits for the operator to finish a manual step (MEET-04); absent unless --revoke-check was given.
  confirm?(instruction: string): Promise<void>
  noHostPermission?: boolean
  port?: number
  // Delays between searches while waiting for a new meeting to be listed.
  listDelaysMs?: number[]
  log?(line: string): void
}

class CheckFailure extends Error {
  constructor(readonly code: string) { super(code) }
}
const expect = (condition: unknown, code: string) => { if (!condition) throw new CheckFailure(code) }
const failureCode = (error: unknown, step: string) => {
  if (error instanceof CheckFailure) return error.code
  if (error instanceof MeetingHostAuthError) return `${step}:credentials-refused`
  if (error instanceof MeetingHostRequestError) return `${step}:${error.status ? `http-${error.status}` : 'no-response'}`
  // The vault's own refusals, recognized by their fixed wording; the provider's text is never copied.
  const text = error instanceof Error ? error.message : ''
  if (/does not grant /.test(text)) return `${step}:registration-missing-scope`
  if (/^Port \d+ is in use/.test(text)) return `${step}:callback-port-in-use`
  if (/sign-in timed out/.test(text)) return `${step}:consent-timed-out`
  return `${step}:failed`
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export async function runMeetingHost(options: LiveRunOptions): Promise<MeetingHostRun> {
  const { host } = options
  const definition = MEETING_HOSTS[host]
  const createUrl = `${definition.apiBase}${host === 'zoom' ? '/users/me/meetings' : '/meetings'}`
  const delays = options.listDelaysMs ?? [0, 2_000, 5_000, 10_000, 20_000]
  const run: MeetingHostRun = { alias: options.alias, host, startedAt: new Date().toISOString(), finishedAt: '', checks: [], cleanup: { deleted: 0, failed: 0 } }
  const token: Observations = {}
  const createdIds = new Set<string>()
  const markers = new Set<string>()
  let createPosts = 0
  let dropNextCreateResponse = false

  // Observes the real traffic without changing it, except for the one deliberately dropped response.
  const observed: typeof fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input), method = init?.method ?? 'GET'
    const creating = method === 'POST' && url === createUrl
    if (creating) createPosts += 1
    const response = await options.fetch(input, init)
    if (url === definition.tokenUrl && response.ok) {
      const body = await response.clone().json().catch(() => ({})) as { scope?: string; refresh_token?: string }
      const granted = new Set((body.scope ?? '').split(/[\s,]+/).filter(Boolean))
      token.tokenResponseListsScopes = granted.size > 0
      token.documentedScopesMissingFromTokenResponse = granted.size ? definition.scopes.filter((scope) => !granted.has(scope)).length : 0
      token.refreshTokenIssued = Boolean(body.refresh_token)
    }
    if (creating && response.ok) {
      const body = await response.clone().json().catch(() => ({})) as { id?: string | number }
      if (body.id !== undefined) createdIds.add(String(body.id))
      if (dropNextCreateResponse) {
        // MEET-03: the request reached the provider, and Aerio never sees the answer.
        dropNextCreateResponse = false
        throw new TypeError('fetch failed')
      }
    }
    return response
  }

  const vault = new MeetingHostVault(join(options.directory, 'meeting-host-vault.dat'), {
    storage: ephemeralStorage(), builtIn: { [host]: options.client }, openExternal: options.openExternal, fetch: observed,
    ...(options.port === undefined ? {} : { ports: { [host]: options.port } })
  })
  const http = new MeetingHostHttp(host, vault, { fetch: observed })
  const connector = host === 'zoom' ? new ZoomMeetingConnector(http, () => vault.account(host)) : new WebexMeetingConnector(http, () => vault.account(host))
  const storePath = join(options.directory, 'productivity.sqlite')
  let store = new MeetingLinkStore(storePath)
  let coordinator = new HostedMeetingCoordinator({ store, connector: () => connector })
  const calendar = { id: 'live:calendar', remoteId: 'primary', accountId: 'live', provider: 'gmail', name: 'Live check', color: '#000000', primary: true, canWrite: true } as SyncedCalendar

  // A week ahead on the hour, so the checks never collide with a real meeting that is about to start.
  const base = Math.ceil((Date.now() + 7 * 24 * 3_600_000) / 3_600_000) * 3_600_000
  const draft = (requestId: string, offsetHours = 0, overrides: Partial<CalendarEvent> = {}): CalendarEvent => ({
    id: `draft-${requestId}`, calendarId: calendar.id, title: `Aerio live check ${requestId.slice(0, 6)}`,
    start: new Date(base + offsetHours * 3_600_000).toISOString(), end: new Date(base + offsetHours * 3_600_000 + 30 * 60_000).toISOString(), timeZone: 'UTC',
    location: '', description: '', color: '#000000', attendees: [], reminderMinutes: 10, recurrence: 'none',
    conference: { provider: host, status: 'pending', requestId }, ...overrides
  } as CalendarEvent)
  const newRequestId = () => {
    const requestId = randomBytes(16).toString('hex')
    markers.add(requestMarker(requestId))
    return requestId
  }
  const requestOf = (event: CalendarEvent, requestId: string) => ({ requestId, title: event.title, start: event.start, end: event.end, timeZone: event.timeZone })

  // Meetings of this account that carry one of this run's markers, read with the connector's own HTTP client.
  const markedIds = async (wanted: ReadonlySet<string> = markers) => {
    const has = (item: { agenda?: string; integrationTags?: string[] }) => [...wanted].some((marker) => item.agenda?.includes(marker) || item.integrationTags?.includes(marker))
    const ids: string[] = []
    if (host === 'zoom') {
      let pageToken: string | undefined
      for (let page = 0; page < 10; page += 1) {
        const list = await http.request<{ meetings?: { id?: string | number; agenda?: string }[]; next_page_token?: string }>('GET', http.url('/users/me/meetings', { type: 'scheduled', page_size: 300, next_page_token: pageToken }))
        for (const item of list?.meetings ?? []) if (item.id !== undefined && has(item)) ids.push(String(item.id))
        pageToken = list?.next_page_token || undefined
        if (!pageToken) break
      }
    } else {
      const list = await http.request<{ items?: { id?: string; agenda?: string; integrationTags?: string[] }[] }>('GET', http.url('/meetings', {
        from: new Date(base - 2 * 24 * 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z'), to: new Date(base + 3 * 24 * 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z'), max: 100
      }))
      for (const item of list?.items ?? []) if (item.id && has(item)) ids.push(item.id)
    }
    return [...new Set(ids)]
  }
  const readMeeting = (meetingId: string) => http.request<{ topic?: string; title?: string; start_time?: string; start?: string; integrationTags?: string[] }>('GET', http.url(`/meetings/${encodeURIComponent(meetingId)}`), undefined, { allowNotFound: true })

  const check = async (scenario: Scenario, step: string, body: (observations: Observations) => Promise<void>) => {
    const observations: Observations = {}
    try {
      await body(observations)
      run.checks.push({ scenario, result: 'Partial', code: 'connector-level-checks-passed', observations })
      return true
    } catch (error) {
      run.checks.push({ scenario, result: 'Fail', code: failureCode(error, step), observations })
      return false
    }
  }
  const notRun = (scenario: Scenario, code: string) => { run.checks.push({ scenario, result: 'Not run', code, observations: {} }) }

  let connected = false
  try {
    options.log?.(`${definition.label}: approve the consent page that opens in the browser (redirect ${vault.account(host).redirectUri}).`)
    connected = await check('MEET-01', 'connect', async (observations) => {
      const account = await vault.authorize(host).finally(() => Object.assign(observations, token))
      Object.assign(observations, { connected: account.connected, accountIdentityShown: Boolean(account.email || account.displayName) })
      expect(account.connected, 'not-connected')
      expect(observations.accountIdentityShown, 'no-account-identity')
      expect(token.refreshTokenIssued, 'no-refresh-token')
    })

    if (!connected) {
      for (const scenario of ['MEET-02', 'MEET-03', 'MEET-04', 'MEET-05'] as const) notRun(scenario, 'not-connected')
    } else if (options.noHostPermission) {
      // MEET-05: the connected account is expected to be refused. Anything it does create is removed below.
      notRun('MEET-02', 'skipped-for-no-host-permission-account')
      notRun('MEET-03', 'skipped-for-no-host-permission-account')
      notRun('MEET-04', 'skipped-for-no-host-permission-account')
      await check('MEET-05', 'refusal', async (observations) => {
        const requestId = newRequestId()
        const failure = await coordinator.prepare(calendar, draft(requestId)).then(() => undefined, (error: unknown) => error)
        observations.createRefused = Boolean(failure)
        observations.refusalStatus = failure instanceof MeetingHostRequestError ? failure.status ?? 0 : 0
        observations.refusalWasDefinite = failure instanceof MeetingHostRequestError && !failure.uncertain
        observations.attemptForgotten = !store.get(requestId)
        expect(failure, 'meeting-was-created-by-an-account-expected-to-be-refused')
        expect(observations.refusalWasDefinite, 'refusal-was-not-definite')
        expect(observations.attemptForgotten, 'attempt-left-behind')
        observations.meetingsLeftBehind = createdIds.size
        expect(createdIds.size === 0, 'meeting-left-behind')
      })
    } else {
      await check('MEET-02', 'lifecycle', async (observations) => {
        const requestId = newRequestId(), event = draft(requestId), marker = new Set([requestMarker(requestId)])
        const prepared = await coordinator.prepare(calendar, event)
        const conference = prepared.event.conference
        Object.assign(observations, {
          joinLinkIsHttps: Boolean(conference?.joinUrl?.startsWith('https://')), meetingNumberReturned: Boolean(conference?.conferenceId), dialInReturned: Boolean(conference?.phone),
          detailsWrittenToNotes: Boolean(prepared.event.description?.includes(conference?.joinUrl ?? '\u0000')), joinLinkWrittenToLocation: prepared.event.location === conference?.joinUrl
        })
        expect(observations.joinLinkIsHttps && observations.detailsWrittenToNotes, 'create:no-join-details')
        // How soon the search used after an uncertain outcome can see a meeting that was just created.
        const started = Date.now()
        let searches = 0, found = false
        for (const delay of delays) {
          await sleep(delay)
          searches += 1
          if ((found = Boolean(await connector.findMeeting(requestOf(event, requestId))))) break
        }
        Object.assign(observations, { listedOnFirstSearch: found && searches === 1, searchesUntilListed: found ? searches : -1, millisecondsUntilListed: found ? Date.now() - started : -1 })
        expect(found, 'find:new-meeting-never-listed')
        observations.meetingsWithMarker = (await markedIds(marker)).length
        expect(observations.meetingsWithMarker === 1, 'find:marker-count-is-not-one')
        const meetingId = store.get(requestId)?.meeting?.meetingId ?? ''
        if (host === 'webex') observations.integrationTagStored = Boolean((await readMeeting(meetingId))?.integrationTags?.includes(requestMarker(requestId)))

        const saved = { ...prepared.event, id: `live-event-${requestId}`, remoteId: 'live', accountId: calendar.accountId, provider: 'gmail', readOnly: false } as SyncedCalendarEvent
        const current = coordinator.finish(prepared, saved)
        const moved = { ...current, title: `${event.title} (moved)`, start: draft(requestId, 1).start, end: draft(requestId, 1).end }
        await coordinator.prepare(calendar, moved, current)
        const after = await readMeeting(meetingId)
        observations.titleUpdated = (after?.topic ?? after?.title) === moved.title
        observations.startUpdated = Date.parse(after?.start_time ?? after?.start ?? '') === Date.parse(moved.start)
        expect(observations.titleUpdated && observations.startUpdated, 'update:not-applied')

        await coordinator.eventDeleted(moved)
        observations.cancelledAtProvider = (await readMeeting(meetingId)) === undefined
        expect(observations.cancelledAtProvider, 'delete:meeting-still-exists')
      })

      await check('MEET-03', 'duplicate-prevention', async (observations) => {
        const requestId = newRequestId(), event = draft(requestId, 2), marker = new Set([requestMarker(requestId)])
        const before = createPosts
        dropNextCreateResponse = true
        const first = await coordinator.prepare(calendar, event).then(() => undefined, (error: unknown) => error)
        observations.lostResponseReportedAsUnconfirmed = first instanceof Error && /did not confirm/.test(first.message)
        observations.attemptRecordedBeforeRetry = store.get(requestId)?.state === 'creating'
        expect(observations.lostResponseReportedAsUnconfirmed && observations.attemptRecordedBeforeRetry, 'lost-response-not-recorded')
        // Quit and reopen: the retry runs on a new store handle and coordinator, immediately, as a user who
        // clicks Save again at once would.
        store.close()
        store = new MeetingLinkStore(storePath)
        coordinator = new HostedMeetingCoordinator({ store, connector: () => connector })
        const second = await coordinator.prepare(calendar, event)
        // The calendar write "fails" (finish is never called); a third save must reuse the meeting.
        const third = await coordinator.prepare(calendar, event)
        observations.createRequestsSent = createPosts - before
        observations.retryReusedJoinLink = Boolean(second.event.conference?.joinUrl) && second.event.conference?.joinUrl === third.event.conference?.joinUrl
        await sleep(delays.at(-1) ?? 0)
        observations.meetingsWithMarker = (await markedIds(marker)).length
        expect(observations.createRequestsSent === 1, 'second-create-request-sent')
        expect(observations.meetingsWithMarker === 1, 'marker-count-is-not-one')
        expect(observations.retryReusedJoinLink, 'retry-did-not-reuse-meeting')
      })

      if (!options.confirm) notRun('MEET-04', 'manual-step-required:rerun-with-revoke-check')
      else {
        await check('MEET-04', 'revoked', async (observations) => {
          await options.confirm!(`Remove Aerio's access in the ${definition.label} account now (see docs/testing/meeting-host-live-checks.md), then press Enter.`)
          const before = createPosts
          const failure = await coordinator.prepare(calendar, draft(newRequestId(), 3)).then(() => undefined, (error: unknown) => error)
          observations.saveRefusedAsRevoked = failure instanceof MeetingHostAuthError || (failure instanceof Error && /no longer accepts|revoked or expired/.test(failure.message))
          observations.createRequestsAnswered = createdIds.size
          observations.settingsShowsReconnect = Boolean(vault.account(host).needsReconnect)
          observations.createRequestsSentAfterRevocation = createPosts - before
          expect(observations.saveRefusedAsRevoked, 'revoked-access-not-reported')
          expect(observations.settingsShowsReconnect, 'reconnect-not-offered')
          options.log?.(`${definition.label}: approve the consent page again to reconnect.`)
          const account = await vault.authorize(host)
          observations.reconnected = account.connected && !account.needsReconnect
          expect(observations.reconnected, 'reconnect-failed')
          await connector.findMeeting(requestOf(draft('0'.repeat(32)), '0'.repeat(32)))
          observations.schedulingRestored = true
        })
      }
      notRun('MEET-05', 'needs-an-account-without-host-permission:rerun-with-no-host-permission')
    }
  } finally {
    // Remove every meeting this run created: those the provider answered for, and any listed with a marker.
    const leftovers = new Set(createdIds)
    if (connected) {
      try { for (const id of await markedIds()) leftovers.add(id) } catch { /* fall back to the ids already known */ }
      for (const id of leftovers) {
        try {
          await http.request<void>('DELETE', http.url(`/meetings/${encodeURIComponent(id)}`), undefined, { allowNotFound: true })
          run.cleanup.deleted += 1
        } catch { run.cleanup.failed += 1 }
      }
      // MEET-01, second half: Disconnect removes the grant; Zoom also revokes it.
      const first = run.checks.find((item) => item.scenario === 'MEET-01')
      try {
        const accessToken = await vault.accessToken(host)
        await vault.disconnect(host)
        const disconnected = !vault.account(host).connected
        if (first) first.observations.disconnectRemovedGrant = disconnected
        if (definition.revokeUrl) {
          const probe = await options.fetch(definition.profileUrl, { headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' }, signal: AbortSignal.timeout(30_000) })
          if (first) first.observations.revokedTokenRefusedByProvider = probe.status === 401
          if (first && first.result === 'Partial' && probe.status !== 401) Object.assign(first, { result: 'Fail', code: 'disconnect:token-still-accepted' })
        }
        if (first && first.result === 'Partial' && !disconnected) Object.assign(first, { result: 'Fail', code: 'disconnect:grant-kept' })
      } catch {
        // After a failed MEET-04 there may be no usable grant left to disconnect; that failure is already recorded.
        const revokeFailed = run.checks.some((item) => item.scenario === 'MEET-04' && item.result === 'Fail')
        if (first && first.result === 'Partial' && !revokeFailed) Object.assign(first, { result: 'Fail', code: 'disconnect:failed' })
      }
    }
    store.close()
    run.finishedAt = new Date().toISOString()
  }
  return run
}

const NOTES: Record<Scenario, string> = {
  'MEET-01': 'Runner only: OAuth connect, scope check, and disconnect through the vault; Settings and the missing-scope refusal not checked',
  'MEET-02': 'Runner only: create, search, update, and cancel through the coordinator; no calendar event, invitation, or host portal check',
  'MEET-03': 'Runner only: response dropped after the create request and retried after reopening the link store; no calendar account',
  'MEET-04': 'Runner only: access removed by the operator, refusal and reconnect through the vault; Settings and existing events not checked',
  'MEET-05': 'Runner only: create refused for the connected account and nothing left behind; editor message not checked'
}

// Rows in the execution-log column order. A runner row is never a Pass: see the manual procedure.
export function meetingEvidenceRows(report: MeetingHostReport, diagnosticFilename: string) {
  return report.runs.flatMap((run) => run.checks.filter((check) => check.result !== 'Not run').map((check) =>
    `| ${run.finishedAt.slice(0, 10)} | ${report.commit} / ${report.version} | ${run.alias} | ${check.scenario} | ${check.result} | ${diagnosticFilename} | ${check.result === 'Fail' ? check.code : NOTES[check.scenario]}${run.cleanup.failed ? '; cleanup incomplete' : ''}${report.dirty ? '; working tree differs from commit' : ''} | automated-runner |`
  )).join('\n')
}
