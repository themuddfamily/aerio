import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderProductivityData, SyncedCalendar, SyncedCalendarEvent } from '@shared/types/productivity-types'
import { MicrosoftProductivityConnector, SharedCalendarConflictError, type MicrosoftSharedCalendarSource } from './microsoft-connector'

// Calendars of attached Microsoft 365 shared mailboxes in Calendar (E40): read-only versus writable,
// owner isolation, revoked access, partial failure, and revision-aware writes.

const ACCOUNT = 'ms-1'
const TEAM = 'team@contoso.test'
const BOSS = 'grace@contoso.test'
const GRAPH = 'https://graph.microsoft.com/v1.0'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

type Route = { status?: number; body?: unknown }

/** A Graph fake keyed by method and decoded path (query ignored), recording every request with its headers. */
function graphFake() {
  const routes = new Map<string, Route | ((body: unknown) => Route)>()
  const requests: { method: string; path: string; headers: Record<string, string>; body?: unknown }[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input)
    const path = decodeURIComponent(url.pathname.replace('/v1.0', ''))
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    requests.push({ method, path, headers: { ...(init.headers as Record<string, string>) }, ...(body ? { body } : {}) })
    const route = routes.get(`${method} ${path}`)
    const value = typeof route === 'function' ? route(body) : route
    if (!value) return new Response(JSON.stringify({ error: { code: 'ErrorItemNotFound', message: 'Not found' } }), { status: 404 })
    return new Response(JSON.stringify(value.body ?? {}), { status: value.status ?? 200 })
  }))
  // The account's own calendar and (empty) contacts.
  routes.set('GET /me/calendars', { body: { value: [{ id: 'own', name: 'Calendar', isDefaultCalendar: true, canEdit: true }] } })
  routes.set('GET /me/calendars/own/calendarView/delta', { body: { value: [graphEvent('own-1', 'Own meeting')], '@odata.deltaLink': `${GRAPH}/delta-own` } })
  routes.set('GET /delta-own', { body: { value: [], '@odata.deltaLink': `${GRAPH}/delta-own` } })
  routes.set('GET /me/contacts', { body: { value: [] } })
  return { routes, requests }
}

const graphEvent = (id: string, subject: string, changeKey = 'ck-1') => ({
  id, subject, changeKey, '@odata.etag': `W/"${changeKey}"`, start: { dateTime: '2026-10-20T09:00:00.0000000', timeZone: 'UTC' }, end: { dateTime: '2026-10-20T10:00:00.0000000', timeZone: 'UTC' }, isOrganizer: true
})

const source = (overrides: Partial<MicrosoftSharedCalendarSource> = {}): MicrosoftSharedCalendarSource => ({
  ownerId: 'mbx-team', address: TEAM, ownerName: 'Team', calendarId: 'cal', name: 'Team – Calendar', readOnly: false, revoked: false, ...overrides
})

const denied = { status: 403, body: { error: { code: 'ErrorAccessDenied', message: 'Access is denied.' } } }

function connector(sources: MicrosoftSharedCalendarSource[] | (() => Promise<MicrosoftSharedCalendarSource[]>), refusals: unknown[] = []) {
  return new MicrosoftProductivityConnector(ACCOUNT, async () => 'token', true, false, {
    calendars: typeof sources === 'function' ? sources : async () => sources,
    denied: (refusal) => { refusals.push(refusal) }
  })
}

const input = (event: SyncedCalendarEvent, title: string) => ({ ...event, title })

describe('Microsoft Graph shared calendars', () => {
  it('synchronizes shared calendars under /users/{address} with their rights and keeps mailboxes apart', async () => {
    const fake = graphFake()
    // Two mailboxes use the same calendar id and event id.
    fake.routes.set(`GET /users/${TEAM}/calendars/cal/calendarView/delta`, { body: { value: [graphEvent('e1', 'Team standup', 'team-ck')], '@odata.deltaLink': `${GRAPH}/delta-team` } })
    fake.routes.set(`GET /users/${BOSS}/calendars/cal/calendarView/delta`, { body: { value: [graphEvent('e1', 'Board meeting', 'boss-ck')], '@odata.deltaLink': `${GRAPH}/delta-boss` } })
    const data = await connector([source(), source({ ownerId: 'mbx-boss', address: BOSS, ownerName: 'Grace', name: 'Grace – Calendar', readOnly: true })]).sync()

    expect(data.calendars.map((calendar) => [calendar.id, calendar.name, calendar.canWrite, calendar.sharedMailbox?.address])).toEqual([
      [`${ACCOUNT}:microsoft-calendar:own`, 'Calendar', true, undefined],
      [`${ACCOUNT}:microsoft-calendar:mbx-team:cal`, 'Team – Calendar', true, TEAM],
      [`${ACCOUNT}:microsoft-calendar:mbx-boss:cal`, 'Grace – Calendar', false, BOSS]
    ])
    const byTitle = (title: string) => data.events.find((event) => event.title === title)!
    expect(byTitle('Team standup')).toMatchObject({ id: `${ACCOUNT}:microsoft-event:mbx-team:cal:e1`, calendarId: `${ACCOUNT}:microsoft-calendar:mbx-team:cal`, readOnly: false, revision: 'team-ck' })
    expect(byTitle('Board meeting')).toMatchObject({ id: `${ACCOUNT}:microsoft-event:mbx-boss:cal:e1`, calendarId: `${ACCOUNT}:microsoft-calendar:mbx-boss:cal`, readOnly: true, revision: 'boss-ck' })
    // The account's own events keep their ids and carry no shared revision.
    expect(byTitle('Own meeting')).toMatchObject({ id: `${ACCOUNT}:microsoft-event:own:own-1`, readOnly: false })
    expect(byTitle('Own meeting').revision).toBeUndefined()
    expect(data.checkpoints).toMatchObject({ 'events:own': `${GRAPH}/delta-own`, 'events:mbx-team:cal': `${GRAPH}/delta-team`, 'events:mbx-boss:cal': `${GRAPH}/delta-boss` })

    // Incremental: each shared calendar continues from its own delta link.
    fake.routes.set('GET /delta-team', { body: { value: [{ id: 'e1', '@removed': { reason: 'deleted' } }], '@odata.deltaLink': `${GRAPH}/delta-team-2` } })
    fake.routes.set('GET /delta-boss', { body: { value: [], '@odata.deltaLink': `${GRAPH}/delta-boss` } })
    const next = await connector([source(), source({ ownerId: 'mbx-boss', address: BOSS, ownerName: 'Grace', name: 'Grace – Calendar', readOnly: true })]).sync(data, data.checkpoints)
    expect(next.events.map((event) => event.title).sort()).toEqual(['Board meeting', 'Own meeting'])
  })

  it('keeps a revoked or refused shared calendar read-only from the cache and still synchronizes everything else', async () => {
    const fake = graphFake()
    fake.routes.set(`GET /users/${TEAM}/calendars/cal/calendarView/delta`, { body: { value: [graphEvent('e1', 'Team standup')], '@odata.deltaLink': `${GRAPH}/delta-team` } })
    fake.routes.set(`GET /users/${BOSS}/calendars/cal/calendarView/delta`, { body: { value: [graphEvent('e1', 'Board meeting')], '@odata.deltaLink': `${GRAPH}/delta-boss` } })
    const boss = source({ ownerId: 'mbx-boss', address: BOSS, ownerName: 'Grace', name: 'Grace – Calendar' })
    const first = await connector([source(), boss]).sync()
    expect(first.calendars.filter((calendar) => calendar.sharedMailbox).every((calendar) => calendar.canWrite)).toBe(true)

    // Team: the mailbox owner is marked access removed. Grace: Graph now refuses this one calendar.
    fake.requests.length = 0
    fake.routes.set('GET /delta-boss', denied)
    fake.routes.set(`GET /users/${BOSS}/calendars/cal/calendarView/delta`, denied)
    fake.routes.set('GET /delta-own', { body: { value: [graphEvent('own-2', 'Later own meeting')], '@odata.deltaLink': `${GRAPH}/delta-own-2` } })
    const second = await connector([source({ revoked: true }), boss, source({ ownerId: 'mbx-new', address: 'gone@contoso.test', ownerName: 'Gone', revoked: true })]).sync(first, first.checkpoints)
    expect(fake.requests.some((request) => request.path.includes(TEAM))).toBe(false)
    const team = second.calendars.find((calendar) => calendar.sharedMailbox?.ownerId === 'mbx-team')!
    expect(team).toMatchObject({ canWrite: false, sharedMailbox: { revoked: true } })
    expect(second.calendars.find((calendar) => calendar.sharedMailbox?.ownerId === 'mbx-boss')).toMatchObject({ canWrite: false })
    // A revoked mailbox that was never cached adds nothing.
    expect(second.calendars.some((calendar) => calendar.sharedMailbox?.ownerId === 'mbx-new')).toBe(false)
    expect(second.events.filter((event) => event.calendarId !== `${ACCOUNT}:microsoft-calendar:own`).map((event) => [event.title, event.readOnly]).sort()).toEqual([['Board meeting', true], ['Team standup', true]])
    expect(second.events.map((event) => event.title)).toEqual(expect.arrayContaining(['Own meeting', 'Later own meeting']))
    // No checkpoint is kept for them, so restored access reads the calendar again from the start.
    expect(Object.keys(second.checkpoints)).toEqual(['events:own'])

    // Writes to the cached copy are refused before anything is sent.
    fake.requests.length = 0
    const event = second.events.find((item) => item.title === 'Team standup')!
    await expect(connector([]).updateEvent(team, event, input(event, 'Changed'))).rejects.toThrow(/Access to Team was removed/)
    expect(fake.requests).toEqual([])

    // Access is back: the calendar is read again and is writable.
    const third = await connector([source(), boss]).sync(second, second.checkpoints)
    expect(third.calendars.find((calendar) => calendar.sharedMailbox?.ownerId === 'mbx-team')).toMatchObject({ canWrite: true })
    expect(third.events.find((item) => item.title === 'Team standup')).toMatchObject({ readOnly: false })
    expect(third.calendars.find((calendar) => calendar.sharedMailbox?.ownerId === 'mbx-team')?.sharedMailbox?.revoked).toBeUndefined()

    // The mailbox was removed from Aerio: its calendar and events go with it.
    const fourth = await connector([boss]).sync(third, third.checkpoints)
    expect(fourth.calendars.some((calendar) => calendar.sharedMailbox?.ownerId === 'mbx-team')).toBe(false)
    expect(fourth.events.some((item) => item.title === 'Team standup')).toBe(false)
  })

  it('keeps the cached shared calendars as they are when the attached mailboxes cannot be listed', async () => {
    const fake = graphFake()
    fake.routes.set(`GET /users/${TEAM}/calendars/cal/calendarView/delta`, { body: { value: [graphEvent('e1', 'Team standup')], '@odata.deltaLink': `${GRAPH}/delta-team` } })
    const first = await connector([source()]).sync()
    const second = await connector(async () => { throw new Error('The mail engine is not ready') }).sync(first, first.checkpoints)
    expect(second.calendars.find((calendar) => calendar.sharedMailbox)).toMatchObject({ canWrite: true })
    expect(second.events.find((event) => event.title === 'Team standup')).toMatchObject({ readOnly: false })
    expect(second.checkpoints['events:mbx-team:cal']).toBe(`${GRAPH}/delta-team`)
  })

  it('applies a lowered permission to every cached event of the calendar', async () => {
    const fake = graphFake()
    fake.routes.set(`GET /users/${TEAM}/calendars/cal/calendarView/delta`, { body: { value: [graphEvent('e1', 'Team standup')], '@odata.deltaLink': `${GRAPH}/delta-team` } })
    const first = await connector([source()]).sync()
    const second = await connector([source({ readOnly: true })]).sync(first, first.checkpoints)
    expect(second.calendars.find((calendar) => calendar.sharedMailbox)).toMatchObject({ canWrite: false })
    expect(second.events.find((event) => event.title === 'Team standup')).toMatchObject({ readOnly: true })
    const calendar = second.calendars.find((item) => item.sharedMailbox)!
    await expect(connector([]).deleteEvent(calendar, second.events.find((event) => event.title === 'Team standup')!)).rejects.toThrow(/read-only access to Team – Calendar/)
  })
})

describe('Microsoft Graph shared calendar writes', () => {
  const calendar: SyncedCalendar = {
    id: `${ACCOUNT}:microsoft-calendar:mbx-team:cal`, remoteId: 'cal', accountId: ACCOUNT, provider: 'microsoft', name: 'Team – Calendar', color: '#2f6fb5', primary: false, canWrite: true,
    sharedMailbox: { ownerId: 'mbx-team', address: TEAM, displayName: 'Team' }
  }
  const cached = async (fake: ReturnType<typeof graphFake>) => {
    fake.routes.set(`GET /users/${TEAM}/calendars/cal/calendarView/delta`, { body: { value: [graphEvent('e1', 'Team standup', 'ck-1')], '@odata.deltaLink': `${GRAPH}/delta-team` } })
    const data: ProviderProductivityData = await connector([source()]).sync()
    fake.requests.length = 0
    return data.events.find((event) => event.title === 'Team standup')!
  }

  it('creates, updates, and deletes in the shared mailbox with the cached revision checked and If-Match sent', async () => {
    const fake = graphFake()
    const event = await cached(fake)
    fake.routes.set(`GET /users/${TEAM}/events/e1`, { body: { id: 'e1', changeKey: 'ck-1', '@odata.etag': 'W/"ck-1"' } })
    fake.routes.set(`PATCH /users/${TEAM}/calendars/cal/events/e1`, { body: graphEvent('e1', 'Renamed', 'ck-2') })
    const updated = await connector([]).updateEvent(calendar, event, input(event, 'Renamed'))
    expect(updated).toMatchObject({ id: event.id, title: 'Renamed', revision: 'ck-2' })
    expect(fake.requests.map((request) => `${request.method} ${request.path}`)).toEqual([`GET /users/${TEAM}/events/e1`, `PATCH /users/${TEAM}/calendars/cal/events/e1`])
    expect(fake.requests[1].headers['If-Match']).toBe('W/"ck-1"')

    fake.requests.length = 0
    fake.routes.set(`GET /users/${TEAM}/events/e1`, { body: { id: 'e1', changeKey: 'ck-2', '@odata.etag': 'W/"ck-2"' } })
    fake.routes.set(`DELETE /users/${TEAM}/calendars/cal/events/e1`, {})
    await connector([]).deleteEvent(calendar, updated)
    expect(fake.requests.at(-1)).toMatchObject({ method: 'DELETE', path: `/users/${TEAM}/calendars/cal/events/e1`, headers: { 'If-Match': 'W/"ck-2"' } })

    fake.requests.length = 0
    fake.routes.set(`POST /users/${TEAM}/calendars/cal/events`, { status: 201, body: graphEvent('e2', 'Planning', 'ck-9') })
    const created = await connector([]).createEvent(calendar, { ...input(event, 'Planning'), id: 'local' })
    expect(created).toMatchObject({ id: `${ACCOUNT}:microsoft-event:mbx-team:cal:e2`, revision: 'ck-9' })
    expect(fake.requests.every((request) => request.path.startsWith(`/users/${TEAM}/`))).toBe(true)
  })

  it('refuses to overwrite an event that changed elsewhere, before and during the write', async () => {
    const fake = graphFake()
    const event = await cached(fake)
    // Someone else changed the event after it was cached.
    fake.routes.set(`GET /users/${TEAM}/events/e1`, { body: { id: 'e1', changeKey: 'ck-other', '@odata.etag': 'W/"ck-other"' } })
    const stale = connector([]).updateEvent(calendar, event, input(event, 'Mine'))
    await expect(stale).rejects.toBeInstanceOf(SharedCalendarConflictError)
    await expect(stale).rejects.toThrow(/changed in Team since Aerio last synchronized it/)
    await expect(connector([]).deleteEvent(calendar, event)).rejects.toBeInstanceOf(SharedCalendarConflictError)
    expect(fake.requests.some((request) => request.method === 'PATCH' || request.method === 'DELETE')).toBe(false)

    // The event changed between the check and the write: Graph answers 412 to If-Match.
    fake.routes.set(`GET /users/${TEAM}/events/e1`, { body: { id: 'e1', changeKey: 'ck-1', '@odata.etag': 'W/"ck-1"' } })
    fake.routes.set(`PATCH /users/${TEAM}/calendars/cal/events/e1`, { status: 412, body: { error: { code: 'ErrorIrresolvableConflict', message: 'The send or update operation could not be performed because the change key passed in the request does not match the current change key for the item.' } } })
    await expect(connector([]).updateEvent(calendar, event, input(event, 'Mine'))).rejects.toBeInstanceOf(SharedCalendarConflictError)
  })

  it('explains a refused change, reports it to the mailbox owners, and never touches the own calendar path', async () => {
    const fake = graphFake()
    const event = await cached(fake)
    const refusals: unknown[] = []
    fake.routes.set(`GET /users/${TEAM}/events/e1`, { body: { id: 'e1', changeKey: 'ck-1', '@odata.etag': 'W/"ck-1"' } })
    fake.routes.set(`PATCH /users/${TEAM}/calendars/cal/events/e1`, denied)
    await expect(connector([], refusals).updateEvent(calendar, event, input(event, 'Mine'))).rejects.toThrow(/Microsoft 365 refused the change: you have read-only access to this calendar in Team/)
    expect(refusals).toEqual([{ ownerId: 'mbx-team', calendarId: 'cal', detail: 'Access is denied.' }])
    expect(fake.requests.some((request) => request.path.startsWith('/me/'))).toBe(false)

    // Read-only shared calendars are refused before anything is sent.
    fake.requests.length = 0
    await expect(connector([], refusals).updateEvent({ ...calendar, canWrite: false }, event, input(event, 'Mine'))).rejects.toThrow(/read-only access to Team – Calendar/)
    await expect(connector([], refusals).createEvent({ ...calendar, canWrite: false }, { ...input(event, 'New'), id: 'local' })).rejects.toThrow(/read-only access to Team – Calendar/)
    expect(fake.requests).toEqual([])
    expect(refusals).toHaveLength(1)
  })

  it('leaves writes to the account’s own calendar unchanged', async () => {
    const fake = graphFake()
    const own: SyncedCalendar = { id: `${ACCOUNT}:microsoft-calendar:own`, remoteId: 'own', accountId: ACCOUNT, provider: 'microsoft', name: 'Calendar', color: '#6558e8', primary: true, canWrite: true }
    const data = await connector([]).sync()
    const event = data.events.find((item) => item.title === 'Own meeting')!
    fake.requests.length = 0
    fake.routes.set('PATCH /me/calendars/own/events/own-1', { body: graphEvent('own-1', 'Renamed') })
    await connector([]).updateEvent(own, event, input(event, 'Renamed'))
    expect(fake.requests.map((request) => `${request.method} ${request.path}`)).toEqual(['PATCH /me/calendars/own/events/own-1'])
    expect(fake.requests[0].headers['If-Match']).toBeUndefined()
  })
})
