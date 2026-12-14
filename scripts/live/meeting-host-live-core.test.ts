import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MEETING_HOSTS } from '../../electron/productivity/meetings/meeting-host-providers'
import { MissingCredentialsError, meetingEvidenceRows, parseArguments, readClients, runMeetingHost, type LiveHost, type MeetingHostReport } from './meeting-host-live-core'

// These fixtures prove the runner's own behavior against an in-memory stand-in. They are not live results:
// nothing here contacts Zoom or Webex.

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const client = { clientId: 'liveClientId123', clientSecret: 'liveClientSecret456' }

function standIn(host: LiveHost, behavior: { neverListed?: boolean; refuseCreate?: boolean } = {}) {
  const definition = MEETING_HOSTS[host]
  const meetings = new Map<string, Record<string, unknown>>()
  const state = { accessRemoved: false, tokenRevoked: false, creates: 0 }
  const fetchStandIn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const address = String(input), url = new URL(address), method = init?.method ?? 'GET'
    if (address === definition.tokenUrl) {
      if (state.accessRemoved) return json(400, { error: 'invalid_grant', reason: 'SECRET provider text' })
      state.tokenRevoked = false
      return json(200, { access_token: `${host}-SECRET-access`, refresh_token: `${host}-SECRET-refresh`, expires_in: 3600, scope: definition.scopes.join(' ') })
    }
    if (address === definition.revokeUrl) { state.tokenRevoked = true; return json(200, { status: 'success' }) }
    if (state.accessRemoved || state.tokenRevoked) return json(401, { message: 'SECRET provider text' })
    if (address === definition.profileUrl) return json(200, { id: 'user-1', email: 'private-host@example.test', emails: ['private-host@example.test'], display_name: 'Private Host', displayName: 'Private Host' })
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
    const id = url.pathname.match(/\/meetings\/([^/]+)$/)?.[1]
    if (method === 'POST') {
      if (behavior.refuseCreate) return json(403, { message: 'SECRET provider text' })
      state.creates += 1
      const created = host === 'zoom'
        ? { ...body, id: 85_700_000_000 + state.creates, join_url: `https://us02web.zoom.us/j/8570000000${state.creates}?pwd=SECRET`, password: 'SECRETpw' }
        : { ...body, id: `series-${state.creates}`, webLink: `https://acme.webex.com/j.php?MTID=SECRET${state.creates}`, password: 'SECRETpw', meetingNumber: '25512345678' }
      meetings.set(String(created.id), created)
      return json(host === 'zoom' ? 201 : 200, created)
    }
    if (id) {
      const meeting = meetings.get(id)
      if (!meeting) return json(404, { message: 'Meeting does not exist' })
      if (method === 'GET') return json(200, meeting)
      if (method === 'DELETE') { meetings.delete(id); return new Response(null, { status: 204 }) }
      meetings.set(id, { ...meeting, ...body })
      return method === 'PATCH' ? new Response(null, { status: 204 }) : json(200, meetings.get(id))
    }
    const listed = behavior.neverListed ? [] : [...meetings.values()]
    if (host === 'zoom') return json(200, { meetings: listed.map(({ id: meetingId, topic, agenda }) => ({ id: meetingId, topic, agenda })) })
    const tag = url.searchParams.get('integrationTag')
    return json(200, { items: listed.filter((item) => !tag || (item.integrationTags as string[] | undefined)?.includes(tag)) })
  }) as typeof fetch
  // The browser leg: the consent page is "approved" and the loopback callback receives the code.
  const openExternal = async (authorize: string) => {
    state.accessRemoved = false
    const authorization = new URL(authorize)
    const callback = new URL(authorization.searchParams.get('redirect_uri')!)
    callback.searchParams.set('code', 'auth-code')
    callback.searchParams.set('state', authorization.searchParams.get('state')!)
    await fetch(callback)
  }
  return { meetings, state, fetch: fetchStandIn, openExternal }
}

let directory: string
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'aerio-live-meetings-test-')) })
afterEach(() => { rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })

const run = (host: LiveHost, provider: ReturnType<typeof standIn>, options: Partial<Parameters<typeof runMeetingHost>[0]> = {}) =>
  runMeetingHost({ host, alias: `${host}-a`, client, directory, fetch: provider.fetch, openExternal: provider.openExternal, port: 0, listDelaysMs: [0], ...options })
const results = (value: Awaited<ReturnType<typeof run>>) => Object.fromEntries(value.checks.map((check) => [check.scenario, `${check.result}:${check.code}`]))
const report = (value: Awaited<ReturnType<typeof run>>): MeetingHostReport => ({ schemaVersion: 1, version: '0.5.0', commit: 'abcdef1234567890', dirty: false, operatingSystem: 'test', runs: [value] })

describe('meeting-host live runner (stand-in provider)', () => {
  it('runs the Zoom checks, leaves no meeting behind, and reports them as Partial without secrets', async () => {
    const provider = standIn('zoom')
    const result = await run('zoom', provider)
    expect(results(result)).toEqual({
      'MEET-01': 'Partial:connector-level-checks-passed', 'MEET-02': 'Partial:connector-level-checks-passed', 'MEET-03': 'Partial:connector-level-checks-passed',
      'MEET-04': 'Not run:manual-step-required:rerun-with-revoke-check', 'MEET-05': 'Not run:needs-an-account-without-host-permission:rerun-with-no-host-permission'
    })
    const [connect, lifecycle, duplicate] = result.checks
    expect(connect.observations).toMatchObject({ tokenResponseListsScopes: true, documentedScopesMissingFromTokenResponse: 0, refreshTokenIssued: true, accountIdentityShown: true, disconnectRemovedGrant: true, revokedTokenRefusedByProvider: true })
    expect(lifecycle.observations).toMatchObject({ joinLinkIsHttps: true, detailsWrittenToNotes: true, listedOnFirstSearch: true, meetingsWithMarker: 1, titleUpdated: true, startUpdated: true, cancelledAtProvider: true })
    // The response to the create request was dropped once; the retry found the meeting instead of creating another.
    expect(duplicate.observations).toMatchObject({ lostResponseReportedAsUnconfirmed: true, attemptRecordedBeforeRetry: true, createRequestsSent: 1, meetingsWithMarker: 1, retryReusedJoinLink: true })
    expect(provider.state.creates).toBe(2)
    expect(provider.meetings.size).toBe(0)
    expect(result.cleanup).toEqual({ deleted: 2, failed: 0 })

    const serialized = JSON.stringify(report(result)) + meetingEvidenceRows(report(result), 'evidence.json')
    expect(serialized).not.toMatch(/SECRET|private-host|Private Host|zoom\.us\/j|8570000000|liveClient/)
    const rows = meetingEvidenceRows(report(result), 'evidence.json').split('\n')
    expect(rows).toHaveLength(3)
    expect(rows.every((row) => row.includes('| Partial | evidence.json | Runner only:') && row.endsWith('| automated-runner |'))).toBe(true)
    expect(rows.join('\n')).not.toContain('| Pass |')
  })

  it('runs the Webex checks including the operator-assisted revocation and reconnect', async () => {
    const provider = standIn('webex')
    const result = await run('webex', provider, { confirm: async () => { provider.state.accessRemoved = true } })
    expect(results(result)).toMatchObject({ 'MEET-02': 'Partial:connector-level-checks-passed', 'MEET-03': 'Partial:connector-level-checks-passed', 'MEET-04': 'Partial:connector-level-checks-passed' })
    expect(result.checks[1].observations.integrationTagStored).toBe(true)
    expect(result.checks[3].observations).toMatchObject({ saveRefusedAsRevoked: true, settingsShowsReconnect: true, reconnected: true, schedulingRestored: true })
    // Webex has no revoke endpoint, so the runner does not claim the token was refused afterwards.
    expect(result.checks[0].observations).toMatchObject({ disconnectRemovedGrant: true })
    expect(result.checks[0].observations.revokedTokenRefusedByProvider).toBeUndefined()
    expect(provider.meetings.size).toBe(0)
  })

  it('fails, and still cleans up, when the provider never lists a new meeting and the retry creates a second one', async () => {
    const provider = standIn('zoom', { neverListed: true })
    const result = await run('zoom', provider)
    expect(results(result)).toMatchObject({ 'MEET-02': 'Fail:find:new-meeting-never-listed', 'MEET-03': 'Fail:second-create-request-sent' })
    expect(result.checks[2].observations.createRequestsSent).toBe(2)
    expect(provider.state.creates).toBe(3)
    expect(provider.meetings.size).toBe(0)
    expect(meetingEvidenceRows(report(result), 'evidence.json')).toContain('| zoom-a | MEET-03 | Fail | evidence.json | second-create-request-sent | automated-runner |')
  })

  it('checks a refused account for MEET-05, and fails when that account can create a meeting after all', async () => {
    const refused = await run('webex', standIn('webex', { refuseCreate: true }), { noHostPermission: true })
    expect(results(refused)).toMatchObject({ 'MEET-02': 'Not run:skipped-for-no-host-permission-account', 'MEET-05': 'Partial:connector-level-checks-passed' })
    expect(refused.checks.at(-1)!.observations).toMatchObject({ createRefused: true, refusalStatus: 403, refusalWasDefinite: true, attemptForgotten: true, meetingsLeftBehind: 0 })
    const provider = standIn('webex')
    const allowed = await run('webex', provider, { noHostPermission: true })
    expect(results(allowed)['MEET-05']).toBe('Fail:meeting-was-created-by-an-account-expected-to-be-refused')
    expect(provider.meetings.size).toBe(0)
  })

  it('reports a failed connection without attempting any meeting', async () => {
    const provider = standIn('zoom')
    provider.state.accessRemoved = true
    const result = await run('zoom', provider, { openExternal: async (authorize) => { await provider.openExternal(authorize); provider.state.accessRemoved = true } })
    expect(results(result)).toEqual({ 'MEET-01': 'Fail:connect:failed', 'MEET-02': 'Not run:not-connected', 'MEET-03': 'Not run:not-connected', 'MEET-04': 'Not run:not-connected', 'MEET-05': 'Not run:not-connected' })
    expect(provider.state.creates).toBe(0)
    expect(JSON.stringify(result)).not.toContain('SECRET')
  })
})

describe('meeting-host live runner configuration', () => {
  it('names the missing variables for every selected host before anything is contacted', () => {
    expect(() => readClients(['zoom', 'webex'], { AERIO_LIVE_ZOOM_CLIENT_ID: client.clientId })).toThrow(MissingCredentialsError)
    expect(() => readClients(['zoom', 'webex'], {})).toThrow('No credentials configured for zoom: set AERIO_LIVE_ZOOM_CLIENT_ID and AERIO_LIVE_ZOOM_CLIENT_SECRET. No credentials configured for webex: set AERIO_LIVE_WEBEX_CLIENT_ID and AERIO_LIVE_WEBEX_CLIENT_SECRET.')
    expect(readClients(['webex'], { AERIO_LIVE_WEBEX_CLIENT_ID: client.clientId, AERIO_LIVE_WEBEX_CLIENT_SECRET: client.clientSecret }).get('webex')).toEqual(client)
  })

  it('parses the command line strictly', () => {
    expect(parseArguments(['--run', '--output', 'out'])).toMatchObject({ run: true, hosts: ['zoom', 'webex'], output: 'out', revokeCheck: false, noHostPermission: false, aliasSuffix: 'a' })
    expect(parseArguments(['--run', '--host', 'webex', '--host', 'webex', '--output', 'out', '--revoke-check', '--alias-suffix', 'b'])).toMatchObject({ hosts: ['webex'], revokeCheck: true, aliasSuffix: 'b' })
    expect(() => parseArguments(['--run', '--host', 'teams', '--output', 'out'])).toThrow(/Expected --run/)
    expect(() => parseArguments(['--run'])).toThrow(/Expected --output/)
  })

  it('exits cleanly from the real command line without opt-in or without credentials', () => {
    const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('AERIO_LIVE_')))
    const cli = (args: string[], extra: Record<string, string> = {}) => spawnSync(process.execPath, ['--import', 'tsx', resolve('scripts/live/meeting-host-live.mjs'), ...args],
      { cwd: resolve('.'), encoding: 'utf8', env: { ...environment, ...extra } })
    const disabled = cli(['--output', join(directory, 'out')])
    expect(disabled.status).toBe(1)
    expect(disabled.stderr).toContain('Meeting-host live checks are opt-in: set AERIO_LIVE_TESTS=1 and pass --run. Nothing was contacted and no result was recorded.')
    const unconfigured = cli(['--run', '--output', join(directory, 'out')], { AERIO_LIVE_TESTS: '1' })
    expect(unconfigured.status).toBe(1)
    expect(unconfigured.stderr).toContain('No credentials configured for zoom: set AERIO_LIVE_ZOOM_CLIENT_ID and AERIO_LIVE_ZOOM_CLIENT_SECRET.')
    expect(unconfigured.stderr).toContain('No credentials configured for webex')
    expect(unconfigured.stderr).toContain('Nothing was contacted and no result was recorded.')
    expect(unconfigured.stdout).toBe('')
  }, 60_000)
})
