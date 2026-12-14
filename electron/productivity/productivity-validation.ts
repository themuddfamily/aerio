import type { CalendarEvent, Contact, RecurrenceEditScope } from '@shared/types/types'
import { validEventReminders } from '@shared/calendar/event-reminders'
import { validEventConference } from '@shared/calendar/online-meetings'
import { validContactInterchangeFields, validEventInterchangeFields } from '@shared/util/interchange-validation'

/** Shape and size checks for calendar events, contacts and contact groups arriving from a renderer. */

export function validCalendarEvent(value: unknown): value is CalendarEvent {
  if (!value || typeof value !== 'object') return false
  const event = value as Partial<CalendarEvent>
  const validText = (text: unknown, max = 20_000) => typeof text === 'string' && text.length <= max
  if (!validText(event.id, 500) || !event.id || !validText(event.calendarId, 500) || !event.calendarId || !validText(event.title, 500) || !event.title?.trim()) return false
  if (!validText(event.start, 100) || !validText(event.end, 100)) return false
  const start = Date.parse(event.start ?? '')
  const end = Date.parse(event.end ?? '')
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return false
  if (event.location !== undefined && !validText(event.location, 2_000)) return false
  if (event.description !== undefined && !validText(event.description, 100_000)) return false
  if (!validText(event.color, 100) || !Array.isArray(event.attendees) || event.attendees.length > 1_000 || !event.attendees.every((item) => validText(item, 500))) return false
  if (!validEventReminders(event.reminders)) return false
  if (!Number.isInteger(event.reminderMinutes) || Number(event.reminderMinutes) < 0 || Number(event.reminderMinutes) > 40_320) return false
  if (!(event.recurrence === undefined || event.recurrence === 'none' || event.recurrence === 'daily' || event.recurrence === 'weekly' || event.recurrence === 'monthly')) return false
  return validEventInterchangeFields(event) && validEventConference(event.conference)
}

export function validContact(value: unknown): value is Contact {
  if (!value || typeof value !== 'object') return false
  const contact = value as Partial<Contact>
  const validText = (input: unknown, max: number, required = false) => typeof input === 'string' && input.length <= max && (!required || Boolean(input.trim()))
  return validText(contact.id, 500, true) && validText(contact.name, 10_000, true) && validText(contact.email, 10_000) &&
    validText(contact.group, 300, true) && validText(contact.color, 100, true) && typeof contact.favorite === 'boolean' &&
    [contact.phone, contact.company, contact.title, contact.notes].every((field) => field === undefined || validText(field, 100_000)) &&
    validContactInterchangeFields(contact)
}

export const validEventScope = (value: unknown): value is RecurrenceEditScope => value === undefined || value === 'occurrence' || value === 'following' || value === 'series'

export const validGroupName = (name: unknown): name is string => typeof name === 'string' && Boolean(name.trim()) && name.trim().length <= 300
