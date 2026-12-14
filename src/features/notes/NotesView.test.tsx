// @vitest-environment jsdom

import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ContextMenuProvider } from '@/ui/ContextMenu'
import type { AppState, Note } from '@shared/types/types'
import NotesView, { parseNoteTags } from './NotesView'

const note = (overrides: Partial<Note>): Note => ({
  id: 'note-1', folder: 'Personal', title: 'Alpha plan', content: 'First body', tags: ['work'], pinned: false, archived: false, updatedAt: '2026-10-10T10:00:00Z', ...overrides
})
const seed = (): Note[] => [
  note({}),
  note({ id: 'note-2', title: 'Beta list', content: 'Second body', tags: ['home'], updatedAt: '2026-10-09T10:00:00Z' })
]

let current: AppState
function Harness({ notes, query = '', onToast }: { notes: Note[]; query?: string; onToast(message: string): void }) {
  const [state, setState] = useState<AppState>({ accounts: [], events: [], contacts: [], tasks: [], notes })
  current = state
  return <ContextMenuProvider><NotesView state={state} query={query} onChange={setState} onToast={onToast} /></ContextMenuProvider>
}
const renderNotes = (notes = seed(), query = '') => {
  const onToast = vi.fn()
  const view = render(<Harness notes={notes} query={query} onToast={onToast} />)
  return { onToast, setQuery: (next: string) => view.rerender(<Harness notes={notes} query={next} onToast={onToast} />) }
}
const stored = (id: string) => current.notes.find((item) => item.id === id)
const tagInput = () => screen.getByLabelText('Note tags') as HTMLInputElement
const titleInput = () => screen.getByLabelText('Note title') as HTMLInputElement
const sidebarItem = (label: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('.sidebar-item')).find((button) => button.querySelector('span')?.textContent === label)!

beforeEach(() => {
  vi.clearAllMocks()
  window.confirm = vi.fn(() => true)
  Object.defineProperty(window, 'aerio', { configurable: true, value: { productivity: { chooseNoteAttachments: vi.fn(async () => []), openNoteAttachment: vi.fn(async () => ({})) } } })
})

describe('parseNoteTags', () => {
  it('trims, drops blanks, and removes case-insensitive repeats', () => {
    expect(parseNoteTags(' work, Home ,, WORK,home , ideas,')).toEqual(['work', 'Home', 'ideas'])
    expect(parseNoteTags(' , ')).toEqual([])
  })
})

describe('NotesView tag field', () => {
  it('keeps the comma while typing so several tags can be entered', async () => {
    const user = userEvent.setup()
    renderNotes()
    await user.click(tagInput())
    await user.type(tagInput(), ',')
    expect(tagInput()).toHaveValue('work,')
    await user.type(tagInput(), ' urgent, ')
    expect(tagInput()).toHaveValue('work, urgent, ')
    expect(stored('note-1')?.tags).toEqual(['work', 'urgent'])
    await user.type(tagInput(), 'later')
    expect(stored('note-1')?.tags).toEqual(['work', 'urgent', 'later'])
  })

  it('tidies the text and removes repeated tags on Enter and on blur', async () => {
    const user = userEvent.setup()
    renderNotes()
    await user.clear(tagInput())
    await user.type(tagInput(), 'Work,  work ,home,,{Enter}')
    expect(tagInput()).toHaveValue('Work, home')
    expect(stored('note-1')?.tags).toEqual(['Work', 'home'])
    await user.type(tagInput(), ', HOME, new ,')
    expect(tagInput()).toHaveValue('Work, home, HOME, new ,')
    await user.tab()
    expect(tagInput()).toHaveValue('Work, home, new')
    expect(stored('note-1')?.tags).toEqual(['Work', 'home', 'new'])
  })

  it('shows the other note’s tags after switching notes mid-edit', async () => {
    const user = userEvent.setup()
    renderNotes()
    await user.click(tagInput())
    await user.type(tagInput(), ', draft,')
    await user.click(screen.getByRole('button', { name: /Beta list/ }))
    expect(tagInput()).toHaveValue('home')
    expect(stored('note-1')?.tags).toEqual(['work', 'draft'])
    expect(stored('note-2')?.tags).toEqual(['home'])
  })

  it('does not save anything when focus passes through without a change', async () => {
    const user = userEvent.setup()
    renderNotes()
    const before = stored('note-1')
    await user.click(tagInput())
    await user.tab()
    expect(stored('note-1')).toBe(before)
  })
})

describe('NotesView selection while editing', () => {
  it('keeps typing in the same note when the title stops matching the search', async () => {
    const user = userEvent.setup()
    const { setQuery } = renderNotes(seed(), 'a')
    expect(titleInput()).toHaveValue('Alpha plan')
    await user.clear(titleInput())
    await user.type(titleInput(), 'Zzz')
    // "Zzz" with body "First body" and tag "work" no longer contains the search text.
    expect(titleInput()).toHaveValue('Zzz')
    expect(stored('note-1')?.title).toBe('Zzz')
    expect(stored('note-2')?.title).toBe('Beta list')
    // The edited note stays listed and selected while it is being edited.
    expect(screen.getByRole('button', { name: /Zzz/ })).toHaveClass('selected')
    // Changing the search releases it and falls back to a matching note.
    setQuery('beta')
    expect(titleInput()).toHaveValue('Beta list')
    expect(screen.queryByRole('button', { name: /Zzz/ })).not.toBeInTheDocument()
  })

  it('keeps the note open when a tag edit removes it from the active tag filter', async () => {
    const user = userEvent.setup()
    renderNotes()
    await user.click(sidebarItem('work'))
    expect(screen.getByRole('heading', { name: '#work' })).toBeInTheDocument()
    await user.clear(tagInput())
    await user.type(tagInput(), 'play')
    expect(titleInput()).toHaveValue('Alpha plan')
    expect(stored('note-1')?.tags).toEqual(['play'])
    expect(stored('note-2')?.tags).toEqual(['home'])
    // Leaving the filter releases the note.
    await user.click(sidebarItem('home'))
    expect(titleInput()).toHaveValue('Beta list')
  })

  it('holds a note that was only selected by default', async () => {
    const user = userEvent.setup()
    // Nothing matches the initial selection id, so the editor opens the first listed note.
    renderNotes([note({ id: 'note-0', title: 'Hidden', archived: true }), ...seed()], 'plan')
    expect(titleInput()).toHaveValue('Alpha plan')
    fireEvent.change(titleInput(), { target: { value: 'Alpha' } })
    await user.type(titleInput(), ' two')
    expect(stored('note-1')?.title).toBe('Alpha two')
    expect(stored('note-2')?.title).toBe('Beta list')
  })

  it('falls back to another note when the edited note is deleted', async () => {
    const user = userEvent.setup()
    renderNotes(seed(), 'a')
    await user.clear(titleInput())
    await user.type(titleInput(), 'Zzz')
    await user.click(screen.getByTitle('Delete'))
    expect(stored('note-1')).toBeUndefined()
    expect(titleInput()).toHaveValue('Beta list')
  })
})

describe('NotesView delete confirmation', () => {
  it('asks before the toolbar Delete removes a note and keeps it when declined', async () => {
    const user = userEvent.setup()
    const { onToast } = renderNotes()
    vi.mocked(window.confirm).mockReturnValueOnce(false)
    await user.click(screen.getByTitle('Delete'))
    expect(window.confirm).toHaveBeenCalledWith('Delete “Alpha plan”?')
    expect(stored('note-1')).toBeDefined()
    expect(onToast).not.toHaveBeenCalledWith('Note deleted')
    await user.click(screen.getByTitle('Delete'))
    expect(window.confirm).toHaveBeenCalledTimes(2)
    expect(stored('note-1')).toBeUndefined()
    expect(onToast).toHaveBeenCalledWith('Note deleted')
  })

  it('uses the same confirmation from the context menu', async () => {
    const user = userEvent.setup()
    renderNotes()
    vi.mocked(window.confirm).mockReturnValueOnce(false)
    fireEvent.contextMenu(screen.getByRole('button', { name: /Alpha plan/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Delete note' }))
    expect(window.confirm).toHaveBeenCalledWith('Delete “Alpha plan”?')
    expect(stored('note-1')).toBeDefined()
  })
})
