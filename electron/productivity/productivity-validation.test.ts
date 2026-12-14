import { describe, expect, it } from 'vitest'
import { validCalendarEvent, validContact, validEventScope, validGroupName } from './productivity-validation'

const event = {
  id: 'event-1', calendarId: 'calendar-1', title: 'Planning', start: '2026-12-14T10:00:00Z', end: '2026-12-14T11:00:00Z',
  color: '#123456', attendees: ['a@example.test'], reminderMinutes: 15
}
const contact = { id: 'contact-1', name: 'Ada Lovelace', email: 'ada@example.test', group: 'Friends', color: '#123456', favorite: false }

describe('validCalendarEvent', () => {
  it('accepts a complete event with optional text and a simple recurrence', () => {
    expect(validCalendarEvent(event)).toBe(true)
    expect(validCalendarEvent({ ...event, location: 'Room 4', description: 'Agenda', recurrence: 'weekly' })).toBe(true)
  })

  it.each([
    ['nothing', null], ['a string', 'event'],
    ['no id', { ...event, id: '' }], ['no calendar', { ...event, calendarId: '' }], ['a blank title', { ...event, title: '   ' }],
    ['an over-long title', { ...event, title: 'x'.repeat(501) }], ['an unreadable start', { ...event, start: 'tomorrow' }],
    ['an end before the start', { ...event, end: '2026-12-14T09:00:00Z' }], ['an end equal to the start', { ...event, end: event.start }],
    ['an over-long location', { ...event, location: 'x'.repeat(2_001) }], ['an over-long description', { ...event, description: 'x'.repeat(100_001) }],
    ['attendees that are not a list', { ...event, attendees: 'a@example.test' }], ['too many attendees', { ...event, attendees: new Array(1_001).fill('a@example.test') }],
    ['a non-text attendee', { ...event, attendees: [42] }], ['a fractional reminder', { ...event, reminderMinutes: 1.5 }],
    ['a negative reminder', { ...event, reminderMinutes: -1 }], ['a reminder beyond four weeks', { ...event, reminderMinutes: 40_321 }],
    ['an unknown recurrence', { ...event, recurrence: 'yearly' }]
  ])('rejects %s', (_label, value) => {
    expect(validCalendarEvent(value)).toBe(false)
  })
})

describe('validContact', () => {
  it('accepts a complete contact with optional fields', () => {
    expect(validContact(contact)).toBe(true)
    expect(validContact({ ...contact, email: '', phone: '+1 555 0100', company: 'Analytical Engines', title: 'Mathematician', notes: 'Met in London' })).toBe(true)
  })

  it.each([
    ['nothing', undefined], ['no id', { ...contact, id: ' ' }], ['a blank name', { ...contact, name: '' }], ['a non-text email', { ...contact, email: 3 }],
    ['no group', { ...contact, group: '' }], ['an over-long group', { ...contact, group: 'x'.repeat(301) }], ['no colour', { ...contact, color: '' }],
    ['a non-boolean favourite', { ...contact, favorite: 'yes' }], ['an over-long note', { ...contact, notes: 'x'.repeat(100_001) }], ['a non-text phone', { ...contact, phone: 5550100 }]
  ])('rejects %s', (_label, value) => {
    expect(validContact(value)).toBe(false)
  })
})

describe('validEventScope and validGroupName', () => {
  it('accepts the three scopes or none', () => {
    for (const scope of [undefined, 'occurrence', 'following', 'series']) expect(validEventScope(scope)).toBe(true)
    for (const scope of [null, '', 'all', 1]) expect(validEventScope(scope)).toBe(false)
  })

  it('requires a non-blank group name of at most 300 characters after trimming', () => {
    expect(validGroupName('Team')).toBe(true)
    expect(validGroupName(` ${'x'.repeat(300)} `)).toBe(true)
    for (const name of ['', '   ', 'x'.repeat(301), 42, null]) expect(validGroupName(name)).toBe(false)
  })
})
