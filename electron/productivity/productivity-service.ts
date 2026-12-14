import type { CalendarEvent, Contact, RecurrenceEditScope } from '@shared/types/types'
import type { MailAccountSummary } from '@shared/types/mail-types'
import type { ProductivitySnapshot } from '@shared/types/productivity-types'
import { contactEditConflict } from '@shared/contacts/contact-fields'
import type { DiagnosticRecord } from '../app/diagnostics'
import { broadcast } from '../app/main-helpers'
import type { ExchangeProductivityService } from '../exchange/exchange-productivity'
import type { OAuthVault } from '../mail/providers/oauth-vault'
import type { MailWorkerClient } from '../mail/worker/worker-client'
import type { DavService } from './dav/dav-service'
import { GoogleProductivityConnector } from './google-connector'
import type { MeetingHosts } from './meetings/meeting-host-ipc'
import { carryPendingConferences } from './meetings/online-meetings'
import { MicrosoftProductivityConnector, type MicrosoftSharedCalendarOptions } from './microsoft-connector'
import type { ProductivityStore } from './store'

/**
 * Calendar and contact reads and writes for connected accounts. Each call is routed to the service that owns
 * the record: CalDAV/CardDAV, on-premises Exchange, or the Google and Microsoft connectors, with Zoom and Webex
 * meetings prepared around event writes.
 */

/** The current instances, read through getters because main creates and releases them over the app's lifetime. */
export interface ProductivityServiceDeps {
  readonly davService: DavService | null
  readonly exchangeService: ExchangeProductivityService | null
  readonly davIpc: { broadcast(): void } | null
  readonly exchangeIpc: { broadcast(): void } | null
  readonly accountProviders: Map<string, MailAccountSummary['provider']>
  requireProductivityStore(): ProductivityStore
  requireVault(): OAuthVault
  requireMailWorker(): Pick<MailWorkerClient, 'request'>
  requireMeetingHosts(): MeetingHosts
  requireDavService(): DavService
  requireExchangeService(): ExchangeProductivityService
  broadcastProductivity(): void
  diagnostic(record: Omit<DiagnosticRecord, 'timestamp'>): void
}

export type ProductivityService = ReturnType<typeof createProductivityService>

export function createProductivityService(deps: ProductivityServiceDeps) {
  const { accountProviders, requireProductivityStore, requireVault, requireMailWorker, requireMeetingHosts, requireDavService, requireExchangeService, broadcastProductivity, diagnostic } = deps

  // Calendars of attached Microsoft 365 shared mailboxes (E40) are listed by the mail worker's mailbox owners.
  function microsoftSharedCalendars(accountId: string): MicrosoftSharedCalendarOptions {
    return {
      calendars: async () => requireMailWorker().request<import('../mail/mailbox-owners/mailbox-owner-worker').OwnerGraphCalendar[]>({ type: 'owners:graph-calendars', payload: { accountId } }),
      denied: async (refusal) => { await requireMailWorker().request({ type: 'owners:calendar-denied', payload: { accountId, ...refusal } }) }
    }
  }

  async function syncProductivity(accountId: string): Promise<ProductivitySnapshot> {
    if (deps.davService?.hasAccount(accountId)) {
      try { await deps.davService.sync(accountId) } finally { deps.davIpc?.broadcast() }
      return requireProductivityStore().snapshot()
    }
    // An Exchange mail account restored without its calendar cache starts a fresh one.
    if (deps.exchangeService && accountProviders.get(accountId) === 'exchange' && !deps.exchangeService.hasAccount(accountId)) deps.exchangeService.addAccount(accountId)
    if (deps.exchangeService?.hasAccount(accountId)) {
      try { await deps.exchangeService.sync(accountId) } finally { deps.exchangeIpc?.broadcast() }
      return requireProductivityStore().snapshot()
    }
    const provider = accountProviders.get(accountId)
    if (provider !== 'gmail' && provider !== 'microsoft') throw new Error('This mail connection does not provide Calendar or Contacts APIs')
    const store = requireProductivityStore()
    store.setSyncing(accountId)
    const connector = provider === 'gmail'
      ? new GoogleProductivityConnector(
        accountId,
        () => requireVault().accessToken(accountId),
        requireVault().hasGoogleCalendarWriteAccess(accountId),
        requireVault().hasGoogleContactsWriteAccess(accountId)
      )
      : new MicrosoftProductivityConnector(
        accountId,
        () => requireVault().microsoftAccessToken(accountId),
        requireVault().hasMicrosoftCalendarWriteAccess(accountId),
        requireVault().hasMicrosoftContactsWriteAccess(accountId),
        microsoftSharedCalendars(accountId)
      )
    try {
      const previous = store.accountData(accountId)
      const data = await connector.sync(previous, store.checkpoints(accountId))
      data.events = requireMeetingHosts().coordinator.decorate(carryPendingConferences(previous.events, data.events))
      store.replaceAccount(accountId, provider, data, data.checkpoints)
      diagnostic({
        level: 'info', component: 'provider', event: 'productivity-sync-complete', accountId,
        details: { provider, calendars: data.calendars.length, events: data.events.length, contacts: data.contacts.length }
      })
      return store.snapshot()
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 500) : 'Calendar and contacts synchronization failed'
      store.setError(accountId, message)
      diagnostic({ level: 'error', component: 'provider', event: 'productivity-sync-error', accountId, message, details: { provider } })
      throw new Error(message)
    }
  }

  function googleCalendarConnector(accountId: string) {
    return new GoogleProductivityConnector(
      accountId,
      () => requireVault().accessToken(accountId),
      requireVault().hasGoogleCalendarWriteAccess(accountId)
    )
  }

  function microsoftCalendarConnector(accountId: string) {
    return new MicrosoftProductivityConnector(
      accountId,
      () => requireVault().microsoftAccessToken(accountId),
      requireVault().hasMicrosoftCalendarWriteAccess(accountId),
      false,
      microsoftSharedCalendars(accountId)
    )
  }

  function googleContactsConnector(accountId: string) {
    return new GoogleProductivityConnector(
      accountId,
      () => requireVault().accessToken(accountId),
      requireVault().hasGoogleCalendarWriteAccess(accountId),
      requireVault().hasGoogleContactsWriteAccess(accountId)
    )
  }

  function microsoftContactsConnector(accountId: string) {
    return new MicrosoftProductivityConnector(
      accountId,
      () => requireVault().microsoftAccessToken(accountId),
      requireVault().hasMicrosoftCalendarWriteAccess(accountId),
      requireVault().hasMicrosoftContactsWriteAccess(accountId)
    )
  }

  // A shared mailbox's calendar (E40) is read-only because of its permission or removed access, not a missing consent.
  function readOnlyCalendarMessage(calendar: import('@shared/types/productivity-types').SyncedCalendar) {
    if (calendar.sharedMailbox?.revoked) return `Access to ${calendar.sharedMailbox.displayName} was removed. Its cached calendar is read-only until you remove the mailbox in account settings.`
    if (calendar.sharedMailbox) return `You have read-only access to ${calendar.name}. Ask the mailbox owner for permission to edit it.`
    return 'This calendar cannot be edited until its account is reconnected'
  }

  function writableCalendarConnector(calendar: import('@shared/types/productivity-types').SyncedCalendar) {
    return calendar.provider === 'gmail' ? googleCalendarConnector(calendar.accountId) : microsoftCalendarConnector(calendar.accountId)
  }

  async function createProductivityEvent(input: CalendarEvent) {
    const store = requireProductivityStore()
    const calendar = store.snapshot().calendars.find((item) => item.id === input.calendarId)
    if (!calendar) throw new Error('That calendar is no longer available')
    if (calendar.provider === 'dav') {
      if (!calendar.canWrite) throw new Error('This calendar is read-only')
      await requireDavService().createEvent(calendar, input)
      deps.davIpc?.broadcast()
      return store.snapshot()
    }
    if (calendar.provider === 'exchange') {
      await requireExchangeService().createEvent(calendar, input)
      deps.exchangeIpc?.broadcast()
      return store.snapshot()
    }
    if (!calendar.canWrite) throw new Error(readOnlyCalendarMessage(calendar))
    // Zoom and Webex meetings are created before the event and written into it (meeting-coordinator.ts).
    const meetings = requireMeetingHosts().coordinator
    const prepared = await meetings.prepare(calendar, input)
    const saved = meetings.finish(prepared, await writableCalendarConnector(calendar).createEvent(calendar, prepared.event))
    store.upsertEvent(saved)
    broadcast('productivity:changed', { snapshot: store.snapshot() })
    diagnostic({ level: 'info', component: 'provider', event: 'calendar-event-created', accountId: calendar.accountId, details: { provider: calendar.provider, calendarId: calendar.id } })
    // A new series is stored as its master; synchronizing replaces it with the provider's occurrences.
    if (saved.recurrenceRule && !saved.seriesId) return syncProductivity(calendar.accountId).catch(() => store.snapshot())
    return store.snapshot()
  }

  // Series-wide and "this and following" writes go to the provider's series master, then the calendar is
  // synchronized so every affected occurrence is refreshed.
  async function writeProductivitySeries(eventId: string, scope: 'following' | 'series', input?: CalendarEvent) {
    const store = requireProductivityStore()
    const snapshot = store.snapshot()
    const current = snapshot.events.find((item) => item.id === eventId)
    if (!current) throw new Error('That event is no longer available')
    if (current.readOnly) throw new Error(input ? 'This event cannot be edited' : 'This event cannot be deleted')
    if (!current.seriesId) throw new Error('This event is not part of a repeating series')
    const calendar = snapshot.calendars.find((item) => item.id === current.calendarId)
    if (!calendar) throw new Error('That calendar is no longer available')
    if (!calendar.canWrite) throw new Error(readOnlyCalendarMessage(calendar))
    if (current.provider !== calendar.provider || current.accountId !== calendar.accountId) throw new Error('The event’s calendar connection changed; synchronize before editing')
    if (calendar.provider === 'exchange') {
      await requireExchangeService().writeSeries(current, scope, input)
      deps.exchangeIpc?.broadcast()
      return store.snapshot()
    }
    const connector = writableCalendarConnector(calendar)
    if (input) await connector.updateEventSeries(calendar, current, input, scope)
    else await connector.deleteEventSeries(calendar, current, scope)
    diagnostic({ level: 'info', component: 'provider', event: input ? 'calendar-series-updated' : 'calendar-series-deleted', accountId: calendar.accountId, details: { provider: calendar.provider, calendarId: calendar.id, scope } })
    // A failed refresh is recorded on the account's sync state; the write itself already succeeded.
    return syncProductivity(calendar.accountId).catch(() => store.snapshot())
  }

  async function updateProductivityEvent(input: CalendarEvent, scope?: RecurrenceEditScope) {
    // Exchange keeps series masters; a generated occurrence is written through its master.
    const exchangeOccurrence = deps.exchangeService?.occurrenceTarget(input.id)
    if (exchangeOccurrence) {
      if (scope === 'series' || scope === 'following') await requireExchangeService().writeSeries({ ...exchangeOccurrence.master, start: exchangeOccurrence.originalStart, end: new Date(Date.parse(exchangeOccurrence.originalStart) + Date.parse(exchangeOccurrence.master.end) - Date.parse(exchangeOccurrence.master.start)).toISOString() }, scope, input)
      else await requireExchangeService().changeOccurrence(exchangeOccurrence.master, exchangeOccurrence.originalStart, input)
      deps.exchangeIpc?.broadcast()
      return requireProductivityStore().snapshot()
    }
    if (scope === 'following' || scope === 'series') {
      if (requireProductivityStore().snapshot().events.find((item) => item.id === input.id)?.seriesId) return writeProductivitySeries(input.id, scope, input)
    }
    const store = requireProductivityStore()
    const snapshot = store.snapshot()
    const current = snapshot.events.find((item) => item.id === input.id)
    if (!current) throw new Error('That event is no longer available')
    if (current.readOnly) throw new Error('This event cannot be edited')
    if (input.calendarId !== current.calendarId) throw new Error('Moving an existing event to another calendar is not supported yet')
    const calendar = snapshot.calendars.find((item) => item.id === current.calendarId)
    if (!calendar) throw new Error('That calendar is no longer available')
    if (!calendar.canWrite) throw new Error(readOnlyCalendarMessage(calendar))
    if (current.provider !== calendar.provider || current.accountId !== calendar.accountId) throw new Error('The event’s calendar connection changed; synchronize before editing')
    if (calendar.provider === 'dav') {
      await requireDavService().updateEvent(current, input)
      deps.davIpc?.broadcast()
      return store.snapshot()
    }
    if (calendar.provider === 'exchange') {
      await requireExchangeService().updateEvent(current, input)
      deps.exchangeIpc?.broadcast()
      return store.snapshot()
    }
    // A requested meeting is stored with its request id before the write, so a failed or interrupted save is
    // retried under the same id (and the editor reopens with it) instead of requesting a second meeting.
    if (input.conference?.status === 'pending' && input.conference.requestId && !current.conference) store.upsertEvent({ ...current, conference: input.conference })
    const meetings = requireMeetingHosts().coordinator
    const prepared = await meetings.prepare(calendar, input, current)
    const saved = meetings.finish(prepared, await writableCalendarConnector(calendar).updateEvent(calendar, current, prepared.event))
    store.upsertEvent(saved)
    diagnostic({ level: 'info', component: 'provider', event: 'calendar-event-updated', accountId: calendar.accountId, details: { provider: calendar.provider, calendarId: calendar.id } })
    try { await meetings.settle(prepared) } catch (error) { broadcastProductivity(); throw error }
    return store.snapshot()
  }

  async function deleteProductivityEvent(eventId: string, scope?: RecurrenceEditScope) {
    const exchangeOccurrence = deps.exchangeService?.occurrenceTarget(eventId)
    if (exchangeOccurrence) {
      if (scope === 'series' || scope === 'following') await requireExchangeService().writeSeries(exchangeOccurrence.master, scope)
      else await requireExchangeService().changeOccurrence(exchangeOccurrence.master, exchangeOccurrence.originalStart)
      deps.exchangeIpc?.broadcast()
      return requireProductivityStore().snapshot()
    }
    if (scope === 'following' || scope === 'series') {
      if (requireProductivityStore().snapshot().events.find((item) => item.id === eventId)?.seriesId) return writeProductivitySeries(eventId, scope)
    }
    const store = requireProductivityStore()
    const snapshot = store.snapshot()
    const current = snapshot.events.find((item) => item.id === eventId)
    if (!current) throw new Error('That event is no longer available')
    if (current.readOnly) throw new Error('This event cannot be deleted')
    const calendar = snapshot.calendars.find((item) => item.id === current.calendarId)
    if (!calendar) throw new Error('That calendar is no longer available')
    if (!calendar.canWrite) throw new Error(readOnlyCalendarMessage(calendar))
    if (current.provider !== calendar.provider || current.accountId !== calendar.accountId) throw new Error('The event’s calendar connection changed; synchronize before deleting')
    if (calendar.provider === 'dav') {
      await requireDavService().deleteEvent(current)
      deps.davIpc?.broadcast()
      return store.snapshot()
    }
    if (calendar.provider === 'exchange') {
      await requireExchangeService().deleteEvent(current)
      deps.exchangeIpc?.broadcast()
      return store.snapshot()
    }
    await writableCalendarConnector(calendar).deleteEvent(calendar, current)
    store.deleteEvent(current.id)
    diagnostic({ level: 'info', component: 'provider', event: 'calendar-event-deleted', accountId: calendar.accountId, details: { provider: calendar.provider, calendarId: calendar.id } })
    // A Zoom or Webex meeting is cancelled unless the user chose to keep it.
    try { await requireMeetingHosts().coordinator.eventDeleted(current) } catch (error) { broadcastProductivity(); throw error }
    return store.snapshot()
  }

  function writableContactsConnector(accountId: string, provider: 'gmail' | 'microsoft') {
    if (provider !== 'gmail') return microsoftContactsConnector(accountId)
    const connector = googleContactsConnector(accountId)
    connector.useContactGroups(requireProductivityStore().accountData(accountId).contactGroups ?? [])
    return connector
  }

  // Google contactGroups management. Microsoft Graph has no contact-group API for personal contacts;
  // Outlook categories are edited through ordinary contact updates instead.
  function writableContactGroup(groupId: string) {
    const store = requireProductivityStore()
    const group = (store.snapshot().contactGroups ?? []).find((item) => item.id === groupId)
    if (!group) throw new Error('That contact group is no longer available')
    if (group.provider !== 'gmail') throw new Error('This provider does not support contact group management')
    return { store, group, connector: writableContactsConnector(group.accountId, 'gmail') as GoogleProductivityConnector }
  }

  async function createProductivityContactGroup(accountId: string, name: string) {
    if (accountProviders.get(accountId) !== 'gmail') throw new Error('Contact groups can be created for connected Google accounts')
    const store = requireProductivityStore()
    const group = await (writableContactsConnector(accountId, 'gmail') as GoogleProductivityConnector).createContactGroup(name)
    store.upsertContactGroup(group)
    diagnostic({ level: 'info', component: 'provider', event: 'contact-group-created', accountId, details: { provider: 'gmail' } })
    return store.snapshot()
  }

  async function renameProductivityContactGroup(groupId: string, name: string) {
    const { store, group, connector } = writableContactGroup(groupId)
    const renamed = await connector.renameContactGroup(group, name)
    store.upsertContactGroup(renamed)
    // Member contacts carry the group's display name.
    const data = store.accountData(group.accountId)
    const names = new Map((data.contactGroups ?? []).map((item) => [item.remoteId, item.name]))
    for (const contact of data.contacts.filter((item) => item.groupIds?.includes(group.remoteId))) {
      const groups = (contact.groupIds ?? []).flatMap((id) => names.get(id) ?? [])
      store.upsertContact({ ...contact, groups, group: groups[0] ?? 'Google' })
    }
    return store.snapshot()
  }

  async function deleteProductivityContactGroup(groupId: string) {
    const { store, group, connector } = writableContactGroup(groupId)
    await connector.deleteContactGroup(group)
    store.deleteContactGroup(group.id)
    for (const contact of store.accountData(group.accountId).contacts.filter((item) => item.groupIds?.includes(group.remoteId))) {
      const groupIds = (contact.groupIds ?? []).filter((id) => id !== group.remoteId)
      const groups = (contact.groups ?? []).filter((name) => name !== group.name)
      store.upsertContact({ ...contact, groupIds, groups, group: groups[0] ?? 'Google' })
    }
    diagnostic({ level: 'info', component: 'provider', event: 'contact-group-deleted', accountId: group.accountId, details: { provider: 'gmail' } })
    return store.snapshot()
  }

  async function updateProductivityContactGroupMembers(groupId: string, addIds: string[], removeIds: string[]) {
    const { store, group, connector } = writableContactGroup(groupId)
    const contacts = store.accountData(group.accountId).contacts
    const pick = (ids: string[]) => ids.map((id) => {
      const contact = contacts.find((item) => item.id === id)
      if (!contact) throw new Error('A selected contact is no longer available; synchronize Contacts and try again')
      return contact
    })
    const result = await connector.modifyContactGroupMembers(group, pick(addIds), pick(removeIds))
    for (const contact of result.contacts) store.upsertContact(contact)
    diagnostic({ level: 'info', component: 'provider', event: 'contact-group-members-updated', accountId: group.accountId, details: { provider: 'gmail', added: addIds.length, removed: removeIds.length, skipped: result.skipped } })
    return store.snapshot()
  }

  async function createProductivityContact(accountId: string, input: Contact) {
    if (deps.davService?.hasAccount(accountId)) {
      const contact = await deps.davService.createContact(accountId, input)
      deps.davIpc?.broadcast()
      return { contact, snapshot: requireProductivityStore().snapshot() }
    }
    if (deps.exchangeService?.hasAccount(accountId)) {
      const contact = await deps.exchangeService.createContact(accountId, input)
      deps.exchangeIpc?.broadcast()
      return { contact, snapshot: requireProductivityStore().snapshot() }
    }
    const provider = accountProviders.get(accountId)
    if (provider !== 'gmail' && provider !== 'microsoft') throw new Error('Choose a connected Google or Microsoft account')
    const store = requireProductivityStore()
    const saved = await writableContactsConnector(accountId, provider).createContact(input)
    store.upsertContact(saved)
    diagnostic({ level: 'info', component: 'provider', event: 'contact-created', accountId, details: { provider } })
    return { contact: saved, snapshot: store.snapshot() }
  }

  async function updateProductivityContact(input: Contact) {
    const store = requireProductivityStore()
    const current = store.snapshot().contacts.find((contact) => contact.id === input.id)
    if (!current) throw new Error('That contact is no longer available')
    if (current.provider === 'dav') {
      if (current.readOnly) throw new Error('This address book is read-only')
      const contact = await requireDavService().updateContact(current, input)
      deps.davIpc?.broadcast()
      return { contact, snapshot: store.snapshot() }
    }
    if (current.provider === 'exchange') {
      if (current.readOnly) throw new Error('This contacts folder is read-only')
      const contact = await requireExchangeService().updateContact(current, input)
      deps.exchangeIpc?.broadcast()
      return { contact, snapshot: store.snapshot() }
    }
    if (current.readOnly) throw new Error('Reconnect this account once to enable Contacts editing')
    const conflict = contactEditConflict(current, input as Contact & { revision?: unknown })
    if (conflict) throw new Error(conflict)
    const saved = await writableContactsConnector(current.accountId, current.provider).updateContact(current, input)
    store.upsertContact(saved)
    diagnostic({ level: 'info', component: 'provider', event: 'contact-updated', accountId: current.accountId, details: { provider: current.provider } })
    return { contact: saved, snapshot: store.snapshot() }
  }

  async function deleteProductivityContact(contactId: string) {
    const store = requireProductivityStore()
    const current = store.snapshot().contacts.find((contact) => contact.id === contactId)
    if (!current) throw new Error('That contact is no longer available')
    if (current.provider === 'dav') {
      if (current.readOnly) throw new Error('This address book is read-only')
      await requireDavService().deleteContact(current)
      deps.davIpc?.broadcast()
      return store.snapshot()
    }
    if (current.provider === 'exchange') {
      if (current.readOnly) throw new Error('This contacts folder is read-only')
      await requireExchangeService().deleteContact(current)
      deps.exchangeIpc?.broadcast()
      return store.snapshot()
    }
    if (current.readOnly) throw new Error('Reconnect this account once to enable Contacts editing')
    await writableContactsConnector(current.accountId, current.provider).deleteContact(current)
    store.deleteContact(current.id)
    diagnostic({ level: 'info', component: 'provider', event: 'contact-deleted', accountId: current.accountId, details: { provider: current.provider } })
    return store.snapshot()
  }

  return {
    syncProductivity,
    googleCalendarConnector,
    microsoftCalendarConnector,
    writableContactsConnector,
    createProductivityEvent,
    updateProductivityEvent,
    deleteProductivityEvent,
    createProductivityContactGroup,
    renameProductivityContactGroup,
    deleteProductivityContactGroup,
    updateProductivityContactGroupMembers,
    createProductivityContact,
    updateProductivityContact,
    deleteProductivityContact
  }
}
