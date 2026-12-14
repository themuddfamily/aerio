import { singleProviderReminder } from '@shared/calendar/event-reminders'
import type { CalendarEvent, Contact } from '@shared/types/types'
import type { ProviderProductivityData, ProviderProductivitySyncResult, SyncedCalendar, SyncedCalendarEvent, SyncedContact } from '@shared/types/productivity-types'
import { ProductivityApiError, retryingJson, type ProductivityConnector } from './connector'
import { addDaysIso, eventRecurrenceRule, formatRecurrenceRule, isAllDayEvent, occurrenceKey, occurrencesBefore, parseRecurrenceRule, wallParts, isoDay } from '@shared/calendar/recurrence'
import { shiftSeriesTiming } from '@shared/calendar/recurrence-edit'
import { graphRecurrenceToRule, ruleToGraphRecurrence, type GraphRecurrence } from '@shared/calendar/provider-recurrence'
import { isIanaTimeZone, resolveTimeZoneName, wallTimeInZone, windowsTimeZoneName } from '@shared/calendar/time-zones'
import { eventAttendees, fromGraphAttendee, participant, toGraphAttendee, withAttendees, type GraphAttendee } from '@shared/calendar/event-attendees'
import type { EventResponseInput } from '@shared/types/invitation-types'
import { mapMicrosoftRichContact, microsoftRichContactBody, microsoftRichContactSelect, type GraphRichContact } from './contacts/microsoft-contacts'
import { conferenceWrite } from '@shared/calendar/online-meetings'
import {
  assertConferenceCreatable, assertConferenceRemovable, graphOnlineMeetingSelect, graphTeamsMeeting, mapGraphConference, microsoftConferenceSupport,
  type GraphOnlineMeetingFields
} from './meetings/online-meetings'

interface GraphPage<T> { value: T[]; '@odata.nextLink'?: string; '@odata.deltaLink'?: string }
interface GraphCalendar {
  id: string
  name?: string
  color?: string
  isDefaultCalendar?: boolean
  canEdit?: boolean
  allowedOnlineMeetingProviders?: string[]
  defaultOnlineMeetingProvider?: string
}
interface GraphEvent extends GraphOnlineMeetingFields {
  id: string
  changeKey?: string
  '@odata.etag'?: string
  '@removed'?: { reason?: string }
  subject?: string
  bodyPreview?: string
  location?: { displayName?: string }
  start?: { dateTime?: string; timeZone?: string }
  end?: { dateTime?: string; timeZone?: string }
  attendees?: GraphAttendee[]
  organizer?: { emailAddress?: { address?: string; name?: string } }
  responseStatus?: { response?: string; time?: string }
  iCalUId?: string
  uid?: string
  recurrence?: GraphRecurrence | null
  isReminderOn?: boolean
  reminderMinutesBeforeStart?: number
  isCancelled?: boolean
  isOrganizer?: boolean
  isAllDay?: boolean
  type?: 'singleInstance' | 'occurrence' | 'exception' | 'seriesMaster' | string
  seriesMasterId?: string
  originalStart?: string
  originalStartTimeZone?: string
}
interface GraphContact {
  id: string
  '@removed'?: { reason?: string }
  changeKey?: string
  parentFolderId?: string
  displayName?: string
  givenName?: string
  surname?: string
  emailAddresses?: { address?: string }[]
  businessPhones?: string[]
  mobilePhone?: string
  companyName?: string
  jobTitle?: string
  personalNotes?: string
  categories?: string[]
}

export const microsoftContactBody = (contact: Contact) => {
  const parts = contact.name.trim().split(/\s+/)
  const surname = parts.length > 1 ? parts.pop() : undefined
  const givenName = parts.join(' ') || contact.name.trim()
  return {
    displayName: contact.name,
    givenName,
    surname,
    emailAddresses: contact.email ? [{ address: contact.email, name: contact.name }] : [],
    businessPhones: contact.phone ? [contact.phone] : [],
    companyName: contact.company ?? '',
    jobTitle: contact.title ?? '',
    personalNotes: contact.notes ?? '',
    categories: contact.group && contact.group !== 'Outlook' ? [contact.group] : []
  }
}

const utc = (value?: string) => !value ? undefined : /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value : `${value}Z`
const recurrence = (value?: string) => {
  const normalized = value?.toLowerCase() ?? ''
  return normalized.includes('daily') ? 'daily' : normalized.includes('weekly') ? 'weekly' : normalized.includes('monthly') ? 'monthly' : 'none'
}

const pad = (value: number) => String(value).padStart(2, '0')
const graphWall = (ms: number, zone: string) => {
  const wall = wallTimeInZone(ms, zone)
  return `${wall.year}-${pad(wall.month)}-${pad(wall.day)}T${pad(wall.hour)}:${pad(wall.minute)}:${pad(wall.second)}`
}

// Graph time for an Aerio value: wall time in the event's zone (by Windows name) when Graph knows the zone,
// otherwise UTC. All-day events are written as midnight dates with isAllDay.
function graphTimes(event: CalendarEvent) {
  const iana = event.timeZone && isIanaTimeZone(event.timeZone) ? event.timeZone : undefined
  const windows = windowsTimeZoneName(iana)
  if (isAllDayEvent(event)) {
    const zone = windows ?? 'UTC'
    return { zone, startDate: event.start.slice(0, 10), start: { dateTime: `${event.start.slice(0, 10)}T00:00:00`, timeZone: zone }, end: { dateTime: `${event.end.slice(0, 10)}T00:00:00`, timeZone: zone } }
  }
  if (iana && windows && windows !== 'UTC') {
    return {
      zone: windows, startDate: graphWall(Date.parse(event.start), iana).slice(0, 10),
      start: { dateTime: graphWall(Date.parse(event.start), iana), timeZone: windows }, end: { dateTime: graphWall(Date.parse(event.end), iana), timeZone: windows }
    }
  }
  return { zone: 'UTC', startDate: new Date(event.start).toISOString().slice(0, 10), start: { dateTime: event.start, timeZone: 'UTC' }, end: { dateTime: event.end, timeZone: 'UTC' } }
}

// `instance` writes a single occurrence (or a master without touching its pattern): `recurrence` is omitted.
// Rules Graph cannot express throw UnsupportedRecurrenceError rather than being simplified silently.
export const microsoftEventBody = (event: CalendarEvent, options: { instance?: boolean } = {}) => {
  const reminder = singleProviderReminder(event, 'Microsoft')
  const times = graphTimes(event)
  const rule = eventRecurrenceRule(event)
  const body = {
    subject: event.title,
    body: { contentType: 'text', content: event.description ?? '' },
    start: times.start,
    end: times.end,
    location: { displayName: event.location ?? '' },
    attendees: eventAttendees(event).map(toGraphAttendee),
    isReminderOn: reminder !== undefined,
    reminderMinutesBeforeStart: reminder ?? 0,
    ...(isAllDayEvent(event) ? { isAllDay: true } : {})
  }
  if (options.instance || event.seriesId) return body
  return { ...body, recurrence: rule ? ruleToGraphRecurrence(formatRecurrenceRule(rule), times.startDate, times.zone) : null }
}

// With Prefer: outlook.timezone="UTC", all-day events may come back as midnight UTC or as the UTC instant
// of local midnight; both are reduced to the local calendar date.
function allDayDate(value: string, zone: string | undefined) {
  if (/T00:00:00(?:\.0+)?Z?$/.test(value) || !zone) return value.slice(0, 10)
  return isoDay(wallParts(utc(value)!, zone).day)
}

/** A calendar of an attached shared mailbox (E40), as listed by the mail worker's mailbox owners. */
export interface MicrosoftSharedCalendarSource {
  ownerId: string
  address: string
  ownerName: string
  calendarId: string
  name: string
  readOnly: boolean
  /** Access to the mailbox was removed: keep the cached copy read-only and do not contact Graph. */
  revoked: boolean
}

export interface MicrosoftSharedCalendarOptions {
  calendars(): Promise<MicrosoftSharedCalendarSource[]>
  /** Graph answered 403 to a change in a shared calendar. */
  denied?(refusal: { ownerId: string; calendarId: string; detail: string }): void | Promise<void>
}

const SHARED_COLORS = ['#2f6fb5', '#1f8a70', '#b5562f', '#7457c0', '#a8457a', '#57793a']
const sharedCalendarId = (accountId: string, ownerId: string, calendarId: string) => `${accountId}:microsoft-calendar:${ownerId}:${calendarId}`
/** Event ids include the owning mailbox for shared calendars, so two mailboxes can never collide. */
const eventScope = (calendar: SyncedCalendar) => calendar.sharedMailbox ? `${calendar.sharedMailbox.ownerId}:${calendar.remoteId}` : calendar.remoteId
const graphRoot = (calendar?: SyncedCalendar) => `https://graph.microsoft.com/v1.0/${calendar?.sharedMailbox ? `users/${encodeURIComponent(calendar.sharedMailbox.address)}` : 'me'}`

export function mapMicrosoftEvent(accountId: string, calendar: SyncedCalendar, event: GraphEvent): SyncedCalendarEvent | undefined {
  const start = utc(event.start?.dateTime)
  const end = utc(event.end?.dateTime)
  if (!start || !end || event.isCancelled) return
  const zone = resolveTimeZoneName(event.originalStartTimeZone)
  const recurrenceRule = event.seriesMasterId ? undefined : graphRecurrenceToRule(event.recurrence)
  const allDay = event.isAllDay ? { allDay: true, start: allDayDate(event.start!.dateTime!, zone), end: allDayDate(event.end!.dateTime!, zone) } : {}
  const details = (event.attendees ?? []).flatMap((attendee) => fromGraphAttendee(attendee) ?? [])
  const organizer = participant(event.organizer?.emailAddress?.address, event.organizer?.emailAddress?.name, event.isOrganizer)
  // `uid` is shared by a series master and its occurrences; iCalUId differs per occurrence.
  const icalUid = event.uid ?? event.iCalUId
  const conference = mapGraphConference(event)
  return withAttendees({
    id: `${accountId}:microsoft-event:${eventScope(calendar)}:${event.id}`,
    remoteId: event.id,
    accountId,
    provider: 'microsoft',
    calendarId: calendar.id,
    title: event.subject?.trim() || '(Untitled event)',
    start,
    end,
    location: event.location?.displayName,
    description: event.bodyPreview,
    color: calendar.color,
    attendees: (event.attendees ?? []).flatMap((attendee) => attendee.emailAddress?.address ? [attendee.emailAddress.address] : []),
    reminderMinutes: event.reminderMinutesBeforeStart ?? 30,
    reminders: event.isReminderOn === false ? [] : [event.reminderMinutesBeforeStart ?? 30],
    recurrence: recurrence(event.recurrence?.pattern?.type),
    readOnly: !calendar.canWrite || event.isOrganizer === false,
    ...allDay,
    ...(zone && !event.isAllDay ? { timeZone: zone } : {}),
    ...(recurrenceRule ? { recurrenceRule } : {}),
    ...(event.seriesMasterId ? { seriesId: event.seriesMasterId } : {}),
    ...(event.seriesMasterId && event.originalStart ? { originalStart: event.isAllDay ? allDayDate(event.originalStart, zone) : new Date(utc(event.originalStart)!).toISOString() } : {}),
    ...(organizer ? { organizer } : {}),
    ...(icalUid ? { icalUid } : {}),
    ...(conference ? { conference } : {}),
    ...(calendar.sharedMailbox && event.changeKey ? { revision: event.changeKey } : {})
  } satisfies SyncedCalendarEvent, details)
}

// calendarView never returns series masters, so one stored from a write is replaced by its occurrences.
const isStoredMaster = (event: SyncedCalendarEvent) => Boolean(event.recurrenceRule && !event.seriesId)

export function mapMicrosoftContact(accountId: string, contact: GraphContact, readOnly = false): SyncedContact | undefined {
  const name = contact.displayName?.trim() || `${contact.givenName ?? ''} ${contact.surname ?? ''}`.trim()
  if (!name) return
  return {
    id: `${accountId}:microsoft-contact:${contact.id}`,
    remoteId: contact.id,
    accountId,
    provider: 'microsoft',
    revision: contact.changeKey,
    folderId: contact.parentFolderId,
    name,
    email: contact.emailAddresses?.[0]?.address ?? '',
    phone: contact.mobilePhone ?? contact.businessPhones?.[0],
    company: contact.companyName,
    title: contact.jobTitle,
    group: contact.categories?.[0] ?? 'Outlook',
    notes: contact.personalNotes,
    favorite: false,
    color: '#3b6fd8',
    readOnly
  }
}

/** An event of a shared calendar changed on the server since it was cached. */
export class SharedCalendarConflictError extends Error {
  constructor(calendar: SyncedCalendar) {
    super(`This event changed in ${calendar.sharedMailbox?.displayName ?? 'the shared mailbox'} since Aerio last synchronized it. Synchronize Calendar, then make your change again.`)
    this.name = 'SharedCalendarConflictError'
  }
}

export class MicrosoftProductivityConnector implements ProductivityConnector {
  readonly provider = 'microsoft' as const

  constructor(
    private readonly accountId: string,
    private readonly token: () => Promise<string>,
    private readonly calendarWriteAuthorized = false,
    private readonly contactsWriteAuthorized = false,
    private readonly shared?: MicrosoftSharedCalendarOptions
  ) {}

  async sync(
    previous: ProviderProductivityData = { calendars: [], events: [], contacts: [] },
    checkpoints: Record<string, string> = {}
  ): Promise<ProviderProductivitySyncResult> {
    const remoteCalendars = await this.pages<GraphCalendar>('https://graph.microsoft.com/v1.0/me/calendars?$select=id,name,color,isDefaultCalendar,canEdit,allowedOnlineMeetingProviders,defaultOnlineMeetingProvider')
    const calendars: SyncedCalendar[] = remoteCalendars.map((calendar) => ({
      id: `${this.accountId}:microsoft-calendar:${calendar.id}`,
      remoteId: calendar.id,
      accountId: this.accountId,
      provider: 'microsoft',
      name: calendar.name?.trim() || 'Calendar',
      color: graphColor(calendar.color),
      primary: Boolean(calendar.isDefaultCalendar),
      canWrite: this.calendarWriteAuthorized && Boolean(calendar.canEdit),
      conferences: microsoftConferenceSupport(calendar.allowedOnlineMeetingProviders, calendar.defaultOnlineMeetingProvider, this.calendarWriteAuthorized && Boolean(calendar.canEdit))
    }))
    const from = new Date(); from.setUTCFullYear(from.getUTCFullYear() - 1)
    const to = new Date(); to.setUTCFullYear(to.getUTCFullYear() + 2)
    const events: SyncedCalendarEvent[] = []
    const nextCheckpoints: Record<string, string> = {}
    for (const calendar of calendars) {
      const key = `events:${calendar.remoteId}`
      const synced = await this.syncEvents(calendar, previous.events, checkpoints[key], from, to)
      events.push(...synced.items)
      if (synced.checkpoint) nextCheckpoints[key] = synced.checkpoint
    }
    await this.syncSharedCalendars(previous, checkpoints, from, to, calendars, events, nextCheckpoints)
    const contactSync = await this.syncContacts(previous.contacts, checkpoints.contacts)
    if (contactSync.checkpoint) nextCheckpoints.contacts = contactSync.checkpoint
    return { calendars, events, contacts: contactSync.items, checkpoints: nextCheckpoints }
  }

  /**
   * Calendars of attached shared mailboxes (E40), after the account's own. One calendar's failure never
   * stops the others or the account's own data:
   *   - a mailbox whose access was removed keeps its cached calendar, read-only, without a request;
   *   - 403/404 for one calendar keeps its cached copy read-only until the mailbox owners are checked again;
   *   - any other failure leaves the cached copy and its checkpoint as they were.
   */
  private async syncSharedCalendars(
    previous: ProviderProductivityData, checkpoints: Record<string, string>, from: Date, to: Date,
    calendars: SyncedCalendar[], events: SyncedCalendarEvent[], nextCheckpoints: Record<string, string>
  ) {
    if (!this.shared) return
    const eventsOf = (calendarId: string) => previous.events.filter((event) => event.calendarId === calendarId)
    let sources: MicrosoftSharedCalendarSource[]
    try {
      sources = await this.shared.calendars()
    } catch {
      // The list of attached mailboxes is unavailable: keep what is cached.
      for (const calendar of previous.calendars.filter((item) => item.sharedMailbox)) {
        calendars.push(calendar)
        events.push(...eventsOf(calendar.id))
        const key = `events:${eventScope(calendar)}`
        if (checkpoints[key]) nextCheckpoints[key] = checkpoints[key]
      }
      return
    }
    for (const [index, source] of sources.entries()) {
      const id = sharedCalendarId(this.accountId, source.ownerId, source.calendarId)
      if (calendars.some((calendar) => calendar.id === id)) continue
      const cached = previous.calendars.find((calendar) => calendar.id === id)
      const calendar: SyncedCalendar = {
        id, remoteId: source.calendarId, accountId: this.accountId, provider: 'microsoft', name: source.name.trim() || 'Calendar',
        color: cached?.color ?? SHARED_COLORS[index % SHARED_COLORS.length], primary: false,
        canWrite: this.calendarWriteAuthorized && !source.readOnly && !source.revoked,
        sharedMailbox: { ownerId: source.ownerId, address: source.address, displayName: source.ownerName, ...(source.revoked ? { revoked: true } : {}) }
      }
      const key = `events:${eventScope(calendar)}`
      const keepReadOnly = () => {
        if (!cached) return
        calendars.push({ ...calendar, canWrite: false })
        events.push(...eventsOf(id).map((event) => ({ ...event, readOnly: true })))
      }
      if (source.revoked) { keepReadOnly(); continue }
      try {
        // A changed permission re-reads the calendar, so every cached event gets the new read-only state.
        const synced = await this.syncEvents(calendar, previous.events, cached && cached.canWrite === calendar.canWrite ? checkpoints[key] : undefined, from, to)
        calendars.push(calendar)
        events.push(...synced.items)
        if (synced.checkpoint) nextCheckpoints[key] = synced.checkpoint
      } catch (error) {
        if (error instanceof ProductivityApiError && (error.status === 403 || error.status === 404)) { keepReadOnly(); continue }
        if (!cached) continue
        calendars.push({ ...calendar, canWrite: cached.canWrite && calendar.canWrite })
        events.push(...eventsOf(id))
        if (checkpoints[key]) nextCheckpoints[key] = checkpoints[key]
      }
    }
  }

  private async syncEvents(calendar: SyncedCalendar, previous: SyncedCalendarEvent[], checkpoint: string | undefined, from: Date, to: Date) {
    const run = async (deltaLink?: string) => {
      const initial = new URL(`${graphRoot(calendar)}/calendars/${encodeURIComponent(calendar.remoteId)}/calendarView/delta`)
      initial.search = new URLSearchParams({ startDateTime: from.toISOString(), endDateTime: to.toISOString() }).toString()
      const delta = await this.deltaPages<GraphEvent>(deltaLink ?? initial.toString())
      const current = deltaLink ? new Map(previous.filter((event) => event.calendarId === calendar.id && !isStoredMaster(event)).map((event) => [event.id, event])) : new Map<string, SyncedCalendarEvent>()
      for (const event of delta.items) {
        const id = `${this.accountId}:microsoft-event:${eventScope(calendar)}:${event.id}`
        const mapped = mapMicrosoftEvent(this.accountId, calendar, event)
        if (mapped) current.set(id, mapped)
        else if (event['@removed'] || event.isCancelled) current.delete(id)
      }
      return { items: [...current.values()], checkpoint: delta.checkpoint }
    }
    try {
      return await run(checkpoint)
    } catch (error) {
      if (!checkpoint || !(error instanceof ProductivityApiError) || (error.status !== 404 && error.status !== 410)) throw error
      return run()
    }
  }

  private async syncContacts(previous: SyncedContact[], checkpoint?: string) {
    const run = async (deltaLink?: string) => {
      let initial = deltaLink
      if (!initial) {
        const knownFolder = previous.find((contact) => contact.folderId)?.folderId
        const folderId = knownFolder ?? await this.defaultContactFolderId()
        if (!folderId) return { items: [] as SyncedContact[], checkpoint: undefined }
        initial = `https://graph.microsoft.com/v1.0/me/contactFolders/${encodeURIComponent(folderId)}/contacts/delta?$select=${microsoftRichContactSelect}`
      }
      const delta = await this.deltaPages<GraphRichContact>(initial)
      const current = deltaLink ? new Map(previous.map((contact) => [contact.remoteId, contact])) : new Map<string, SyncedContact>()
      for (const contact of delta.items) {
        if (contact['@removed']) {
          current.delete(contact.id)
          continue
        }
        const mapped = mapMicrosoftRichContact(this.accountId, contact, !this.contactsWriteAuthorized)
        if (mapped) current.set(contact.id, mapped)
      }
      return { items: [...current.values()], checkpoint: delta.checkpoint }
    }
    try {
      return await run(checkpoint)
    } catch (error) {
      if (!checkpoint || !(error instanceof ProductivityApiError) || (error.status !== 404 && error.status !== 410)) throw error
      return run()
    }
  }

  private async defaultContactFolderId() {
    const page = await retryingJson<GraphPage<GraphContact>>(this.provider, 'https://graph.microsoft.com/v1.0/me/contacts?$top=1&$select=id,parentFolderId', this.token)
    return page.value[0]?.parentFolderId
  }

  // A Teams request sends its stable request id as transactionId, so Graph recognizes a retried POST of the
  // same meeting instead of creating a second event and meeting.
  async createEvent(calendar: SyncedCalendar, event: CalendarEvent) {
    this.assertWritable(calendar)
    const write = conferenceWrite(event)
    if (write.kind === 'create') assertConferenceCreatable(calendar, write.provider)
    const body = {
      ...microsoftEventBody(event),
      ...(write.kind === 'create' ? { ...graphTeamsMeeting, transactionId: write.requestId } : {})
    }
    const remote = await this.guarded(calendar, () => retryingJson<GraphEvent>(this.provider, this.eventsUrl(calendar), this.token, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    }))
    return this.mapWrittenEvent(calendar, remote)
  }

  // Online meeting fields are only sent to add a meeting, so unrelated edits never touch an existing one. The
  // body is only rewritten when the notes changed: Aerio reads bodyPreview, and rewriting the body would drop
  // the HTML (including Teams join details) it does not show.
  async updateEvent(calendar: SyncedCalendar, current: SyncedCalendarEvent, event: CalendarEvent) {
    this.assertWritable(calendar)
    const url = `${this.eventsUrl(calendar)}/${encodeURIComponent(current.remoteId)}`
    const remote = await this.guarded(calendar, async () => {
      const match = await this.revisionHeaders(calendar, current)
      const meeting = await this.meetingPatch(calendar, this.eventUrl(calendar, current.remoteId), event, current.conference)
      const { body: content, ...fields } = microsoftEventBody(event, { instance: Boolean(current.seriesId) })
      const notesChanged = (current.description ?? '') !== (event.description ?? '')
      return retryingJson<GraphEvent>(this.provider, url, this.token, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', ...match }, body: JSON.stringify({ ...fields, ...(notesChanged ? { body: content } : {}), ...meeting })
      })
    })
    return this.mapWrittenEvent(calendar, remote)
  }

  // Teams fields for a PATCH. Before adding a meeting the event is re-read, so one created by an earlier attempt
  // whose response was lost, or by another client, is kept rather than requested again.
  private async meetingPatch(calendar: SyncedCalendar, url: string, event: CalendarEvent, known?: CalendarEvent['conference']) {
    const write = conferenceWrite(event, known)
    if (write.kind === 'keep') return {}
    if (write.kind === 'remove') {
      assertConferenceRemovable({ ...calendar, conferences: calendar.conferences ?? microsoftConferenceSupport([], undefined, false) })
      return {}
    }
    assertConferenceCreatable(calendar, write.provider)
    const latest = await retryingJson<GraphEvent>(this.provider, `${url}?$select=${graphOnlineMeetingSelect}`, this.token)
    if (conferenceWrite(event, mapGraphConference(latest)).kind !== 'create') return {}
    return graphTeamsMeeting
  }

  // Applies an occurrence edit to the series master, or ends the master's range before the occurrence and
  // starts a new series from it ("this and following").
  async updateEventSeries(calendar: SyncedCalendar, current: SyncedCalendarEvent, event: CalendarEvent, scope: 'following' | 'series') {
    this.assertWritable(calendar)
    return this.guarded(calendar, () => this.writeEventSeries(calendar, current, event, scope))
  }

  private async writeEventSeries(calendar: SyncedCalendar, current: SyncedCalendarEvent, event: CalendarEvent, scope: 'following' | 'series') {
    const { master, timing, split } = await this.seriesMaster(calendar, current)
    if (scope === 'following' && occurrenceKey(split) !== occurrenceKey(timing.start)) {
      const rule = parseRecurrenceRule(graphRecurrenceToRule(master.recurrence))
      if (!rule || !master.recurrence?.pattern) throw new Error('Microsoft did not return this series’ repeat pattern; synchronize and try again')
      const remaining = rule.count !== undefined ? Math.max(1, rule.count - occurrencesBefore({ ...timing, recurrenceRule: formatRecurrenceRule(rule) } as CalendarEvent, split)) : undefined
      await this.endSeriesBefore(calendar, master, timing, split)
      const successor = { ...event, seriesId: undefined, originalStart: undefined, recurrenceExceptions: undefined, recurrenceRule: formatRecurrenceRule({ ...rule, count: remaining }) }
      // Graph cannot copy a meeting to another event: a Teams master gives the new series its own Teams meeting.
      const write = conferenceWrite(event, mapGraphConference(master))
      if (write.kind === 'create') assertConferenceCreatable(calendar, write.provider)
      const teams = write.kind === 'create' || (write.kind === 'keep' && master.isOnlineMeeting && master.onlineMeetingProvider === 'teamsForBusiness')
      await retryingJson<GraphEvent>(this.provider, this.eventsUrl(calendar), this.token, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...microsoftEventBody(successor), ...(teams ? graphTeamsMeeting : {}) })
      })
      return
    }
    const shifted = shiftSeriesTiming(timing, split, event)
    const meeting = await this.meetingPatch(calendar, this.eventUrl(calendar, master.id), event, mapGraphConference(master))
    await this.patchMaster(calendar, master, { ...microsoftEventBody({ ...event, ...shifted, seriesId: undefined }, { instance: true }), ...meeting })
  }

  async deleteEventSeries(calendar: SyncedCalendar, current: SyncedCalendarEvent, scope: 'following' | 'series') {
    this.assertWritable(calendar)
    await this.guarded(calendar, async () => {
      const { master, timing, split } = await this.seriesMaster(calendar, current)
      if (scope === 'following' && occurrenceKey(split) !== occurrenceKey(timing.start)) {
        if (!master.recurrence?.pattern) throw new Error('Microsoft did not return this series’ repeat pattern; synchronize and try again')
        await this.endSeriesBefore(calendar, master, timing, split)
        return
      }
      await retryingJson<void>(this.provider, this.eventUrl(calendar, master.id), this.token, { method: 'DELETE', headers: this.masterMatch(calendar, master) })
    })
  }

  // In a shared calendar the occurrence's cached revision is checked first, so a series changed elsewhere is
  // not overwritten; the master is then written with If-Match on the copy just read.
  private async seriesMaster(calendar: SyncedCalendar, current: SyncedCalendarEvent) {
    if (!current.seriesId) throw new Error('This event is not part of a repeating series')
    await this.revisionHeaders(calendar, current)
    const master = await retryingJson<GraphEvent>(this.provider, this.eventUrl(calendar, current.seriesId), this.token, { headers: { Prefer: 'outlook.timezone="UTC"' } })
    const mapped = master.start?.dateTime && master.end?.dateTime
      ? mapMicrosoftEvent(this.accountId, { id: current.calendarId, remoteId: '', accountId: this.accountId, provider: 'microsoft', name: '', color: '', primary: false, canWrite: true }, master)
      : undefined
    if (!mapped) throw new Error('Microsoft did not return valid series details')
    const timing = { start: mapped.start, end: mapped.end, allDay: mapped.allDay, timeZone: mapped.timeZone }
    return { master, timing, split: current.originalStart ?? current.start }
  }

  // Graph ranges end on a date in the series' zone: the day before the split occurrence.
  private async endSeriesBefore(calendar: SyncedCalendar, master: GraphEvent, timing: { start: string; allDay?: boolean; timeZone?: string }, split: string) {
    const zone = timing.timeZone ?? resolveTimeZoneName(master.recurrence?.range?.recurrenceTimeZone) ?? 'UTC'
    const splitDate = /^\d{4}-\d{2}-\d{2}$/.test(split) ? split : isoDay(wallParts(split, zone).day)
    const range = { ...master.recurrence!.range, type: 'endDate', endDate: addDaysIso(splitDate, -1) }
    delete (range as { numberOfOccurrences?: number }).numberOfOccurrences
    await this.patchMaster(calendar, master, { recurrence: { pattern: master.recurrence!.pattern, range } })
  }

  private async patchMaster(calendar: SyncedCalendar, master: GraphEvent, body: object) {
    const written = await retryingJson<GraphEvent | undefined>(this.provider, this.eventUrl(calendar, master.id), this.token, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', ...this.masterMatch(calendar, master) }, body: JSON.stringify(body)
    })
    // A later write to the same master in this operation matches the revision this one produced.
    if (written?.['@odata.etag']) master['@odata.etag'] = written['@odata.etag']
    else delete master['@odata.etag']
  }

  private masterMatch(calendar: SyncedCalendar, master: GraphEvent): Record<string, string> {
    return calendar.sharedMailbox && master['@odata.etag'] ? { 'If-Match': master['@odata.etag'] } : {}
  }

  async deleteEvent(calendar: SyncedCalendar, event: SyncedCalendarEvent) {
    this.assertWritable(calendar)
    await this.guarded(calendar, async () => {
      const match = await this.revisionHeaders(calendar, event)
      await retryingJson<void>(this.provider, `${this.eventsUrl(calendar)}/${encodeURIComponent(event.remoteId)}`, this.token, { method: 'DELETE', headers: match })
    })
  }

  // RSVP through Graph's accept/tentativelyAccept/decline actions with sendResponse=true. A proposed time is
  // only accepted on tentativelyAccept and decline, and only when the organizer allows new time proposals
  // (Graph then rejects the request, which is reported as is). `remoteId` may be a series master.
  async respondToEvent(calendar: SyncedCalendar, remoteId: string, input: EventResponseInput) {
    if (calendar.accountId !== this.accountId || calendar.provider !== this.provider || !this.calendarWriteAuthorized) {
      throw new Error('Reconnect this Microsoft account once to enable Calendar responses')
    }
    if (input.proposed && input.response === 'accepted') throw new Error('Microsoft accepts a proposed time only with a tentative or decline response')
    const action = input.response === 'accepted' ? 'accept' : input.response === 'tentative' ? 'tentativelyAccept' : 'decline'
    if (calendar.sharedMailbox) this.assertWritable(calendar)
    const url = this.eventUrl(calendar, remoteId)
    const graphTime = (value: string) => ({ dateTime: new Date(value).toISOString().replace(/Z$/, ''), timeZone: 'UTC' })
    await this.guarded(calendar, () => retryingJson<void>(this.provider, `${url}/${action}`, this.token, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sendResponse: true,
        ...(input.comment?.trim() ? { comment: input.comment.trim().slice(0, 2_000) } : {}),
        ...(input.proposed ? { proposedNewTime: { start: graphTime(input.proposed.start), end: graphTime(input.proposed.end) } } : {})
      })
    }))
    // A decline removes the meeting from the calendar; there is nothing left to read back.
    if (input.response === 'declined') return undefined
    const remote = await retryingJson<GraphEvent>(this.provider, url, this.token, { headers: { Prefer: 'outlook.timezone="UTC"' } })
    return mapMicrosoftEvent(this.accountId, calendar, remote)
  }

  async createContact(contact: Contact) {
    this.assertContactsWritable()
    const remote = await retryingJson<GraphContact>(this.provider, this.contactsUrl(), this.token, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(microsoftRichContactBody(contact))
    })
    return this.mapWrittenContact(remote)
  }

  async updateContact(current: SyncedContact, contact: Contact) {
    this.assertContactsWritable(current)
    await this.assertCurrentContactRevision(current)
    const remote = await retryingJson<GraphContact>(this.provider, `${this.contactsUrl()}/${encodeURIComponent(current.remoteId)}`, this.token, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(microsoftRichContactBody(contact, current))
    })
    return this.mapWrittenContact(remote)
  }

  async deleteContact(contact: SyncedContact) {
    this.assertContactsWritable(contact)
    await this.assertCurrentContactRevision(contact)
    await retryingJson<void>(this.provider, `${this.contactsUrl()}/${encodeURIComponent(contact.remoteId)}`, this.token, { method: 'DELETE' })
  }

  private eventsUrl(calendar: SyncedCalendar) {
    return `${graphRoot(calendar)}/calendars/${encodeURIComponent(calendar.remoteId)}/events`
  }

  private eventUrl(calendar: SyncedCalendar, remoteId: string) {
    return `${graphRoot(calendar)}/events/${encodeURIComponent(remoteId)}`
  }

  /**
   * Shared calendars only: reads the event's current revision before a change. A revision other than the
   * cached one means it changed elsewhere, and the write is refused instead of overwriting it. The
   * returned If-Match header makes Graph refuse (412) a change made between this check and the write.
   */
  private async revisionHeaders(calendar: SyncedCalendar, event: SyncedCalendarEvent): Promise<Record<string, string>> {
    if (!calendar.sharedMailbox) return {}
    const latest = await retryingJson<GraphEvent>(this.provider, `${this.eventUrl(calendar, event.remoteId)}?$select=id,changeKey`, this.token)
    if (event.revision && latest.changeKey && latest.changeKey !== event.revision) throw new SharedCalendarConflictError(calendar)
    return latest['@odata.etag'] ? { 'If-Match': latest['@odata.etag'] } : {}
  }

  /** Runs a write to a shared calendar and explains refusals; other calendars pass through unchanged. */
  private async guarded<T>(calendar: SyncedCalendar, work: () => Promise<T>): Promise<T> {
    const shared = calendar.sharedMailbox
    if (!shared) return work()
    try {
      return await work()
    } catch (error) {
      if (!(error instanceof ProductivityApiError)) throw error
      if (error.status === 412) throw new SharedCalendarConflictError(calendar)
      if (error.status === 404) throw new Error(`This event or calendar no longer exists in ${shared.displayName}. Synchronize Calendar to update it.`)
      if (error.status !== 403) throw error
      // The mail worker checks the mailbox: access removed, or this calendar is now read-only.
      try { await this.shared?.denied?.({ ownerId: shared.ownerId, calendarId: calendar.remoteId, detail: error.message }) } catch { /* The refusal is reported below either way. */ }
      throw new Error(`Microsoft 365 refused the change: you have read-only access to this calendar in ${shared.displayName}. Ask the mailbox owner for permission to edit it. (${error.message})`)
    }
  }

  private assertWritable(calendar: SyncedCalendar) {
    if (calendar.sharedMailbox && calendar.accountId === this.accountId && calendar.provider === this.provider && this.calendarWriteAuthorized) {
      if (calendar.sharedMailbox.revoked) throw new Error(`Access to ${calendar.sharedMailbox.displayName} was removed. Its cached calendar is read-only until you remove the mailbox in account settings.`)
      if (!calendar.canWrite) throw new Error(`You have read-only access to ${calendar.name}. Ask the mailbox owner for permission to edit it.`)
    }
    if (calendar.accountId !== this.accountId || calendar.provider !== this.provider || !calendar.canWrite || !this.calendarWriteAuthorized) {
      throw new Error('Reconnect this Microsoft account once to enable Calendar editing')
    }
  }

  private mapWrittenEvent(calendar: SyncedCalendar, remote: GraphEvent) {
    const mapped = mapMicrosoftEvent(this.accountId, calendar, remote)
    if (!mapped) throw new Error('Microsoft saved the event but did not return valid event details')
    return mapped
  }

  private contactsUrl() {
    return 'https://graph.microsoft.com/v1.0/me/contacts'
  }

  private assertContactsWritable(contact?: SyncedContact) {
    if (!this.contactsWriteAuthorized || (contact && (contact.accountId !== this.accountId || contact.provider !== this.provider || contact.readOnly))) {
      throw new Error('Reconnect this Microsoft account once to enable Contacts editing')
    }
  }

  private async assertCurrentContactRevision(contact: SyncedContact) {
    if (!contact.revision) throw new Error('Synchronize Contacts before editing this Microsoft contact')
    const latest = await retryingJson<GraphContact>(this.provider, `${this.contactsUrl()}/${encodeURIComponent(contact.remoteId)}?$select=id,changeKey`, this.token)
    if (!latest.changeKey || latest.changeKey !== contact.revision) {
      throw new Error('This Microsoft contact changed elsewhere; synchronize Contacts and merge your changes')
    }
  }

  private mapWrittenContact(remote: GraphRichContact) {
    const mapped = mapMicrosoftRichContact(this.accountId, remote, false)
    if (!mapped) throw new Error('Microsoft saved the contact but did not return valid contact details')
    return mapped
  }

  private async pages<T>(initialUrl: string) {
    const items: T[] = []
    let url: string | undefined = initialUrl
    while (url) {
      const page: GraphPage<T> = await retryingJson(this.provider, url, this.token, { headers: { Prefer: 'outlook.timezone="UTC"' } })
      items.push(...page.value)
      url = page['@odata.nextLink']
    }
    return items
  }

  private async deltaPages<T>(initialUrl: string) {
    const items: T[] = []
    let url: string | undefined = initialUrl
    let checkpoint: string | undefined
    while (url) {
      const page: GraphPage<T> = await retryingJson(this.provider, url, this.token, { headers: { Prefer: 'outlook.timezone="UTC", odata.maxpagesize=1000' } })
      items.push(...page.value)
      checkpoint = page['@odata.deltaLink'] ?? checkpoint
      url = page['@odata.nextLink']
    }
    return { items, checkpoint }
  }
}

function graphColor(color?: string) {
  const colors: Record<string, string> = {
    auto: '#6558e8', lightBlue: '#3b82c4', lightGreen: '#4d8f78', lightOrange: '#b76a3c', lightGray: '#687080',
    lightYellow: '#9c7725', lightTeal: '#247d82', lightPink: '#a54f78', lightBrown: '#805b45', lightRed: '#b24752', maxColor: '#6558e8'
  }
  return colors[color ?? 'auto'] ?? '#6558e8'
}
