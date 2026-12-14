// @vitest-environment jsdom

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ContextMenuProvider } from '@/ui/ContextMenu'
import type { AppPreferences, CalendarEvent } from '@shared/types/types'
import type { LocalModuleSnapshot, ProductivitySnapshot } from '@shared/types/productivity-types'
import App from './App'
import { publishNotice } from './notices'

const crash = vi.hoisted(() => ({ notes: false, profile: false }))
const mailMock = vi.hoisted(() => ({ unmounts: 0, crashWhenHidden: false }))

vi.mock('./TitleBar', () => ({ default: ({ children }: any) => <div data-testid="title-bar">{children}</div> }))
vi.mock('@/features/settings/components/SettingsModal', () => ({ default: (props: any) => <div role="dialog" aria-label="Settings mock"><button onClick={() => props.onChange({ ...props.preferences, settings: { ...props.preferences.settings, density: 'compact' } })}>Change density</button><button onClick={async () => {
  props.onLocalDataRestoreStart?.()
  try { const snapshot = await api.productivity.importLocalData(); if (snapshot) props.onLocalDataRestored?.(snapshot) }
  finally { props.onLocalDataRestoreEnd?.() }
}}>Restore fixture</button><button onClick={props.onClose}>Close settings</button></div> }))
vi.mock('./ProfileModal', () => ({ default: (props: any) => { if (crash.profile) throw new Error('Profile dialog exploded'); return <div role="dialog" aria-label="Profile mock"><span>{props.profile.displayName}</span><button onClick={() => props.onSave({ displayName: 'Saved Person', email: 'saved@example.test' })}>Save profile</button><button onClick={props.onClose}>Close profile</button></div> } }))
// The mock follows the real view's keep-mounted contract: it reports an open composer and renders it into the host App provides.
vi.mock('@/features/mail/ConnectedMailView', async () => {
  const { useEffect, useState } = await import('react')
  const { createPortal } = await import('react-dom')
  return { default: (props: any) => {
    const [composing, setComposing] = useState(false)
    const { onKeepMountedChange } = props
    useEffect(() => { onKeepMountedChange?.(composing) }, [composing, onKeepMountedChange])
    useEffect(() => () => { mailMock.unmounts += 1; onKeepMountedChange?.(false) }, [onKeepMountedChange])
    if (mailMock.crashWhenHidden && !props.active) throw new Error('Mail view exploded')
    const composer = composing && <div role="dialog" aria-label="Composer mock"><input aria-label="Message body" /><button onClick={() => setComposing(false)}>Close composer</button></div>
    return <section aria-label="Mail mock" data-active={String(props.active)}><span>Compose {props.composeRequest.id}:{props.composeRequest.initialTo ?? ''}</span><span>Quick {props.quickActionRequest?.id}:{props.quickActionRequest?.quickActionId}</span><span>Pin {props.pinRequest?.id}:{props.pinRequest?.action}</span><button onClick={() => props.onToast('Mail says hello')}>Mail toast</button><button onClick={() => setComposing(true)}>Open composer</button>{composer && (props.composerHost ? createPortal(composer, props.composerHost) : composer)}</section>
  } }
})
vi.mock('@/features/calendar/CalendarView', () => ({ default: (props: any) => <section aria-label="Calendar mock"><span>Calendar query:{props.query}</span><span>{props.sourceMessage}</span><span>Writable:{[...props.writableCalendarIds].join(',')}</span><button onClick={() => void props.onSync()}>Sync calendar</button><button onClick={() => void props.onEnableEditing()}>Enable editing</button><button onClick={() => void props.onSaveProviderEvent(providerEvent, false)}>Create provider event</button><button onClick={() => void props.onSaveProviderEvent(providerEvent, true)}>Update provider event</button><button onClick={() => void props.onDeleteProviderEvent(providerEvent)}>Delete provider event</button></section> }))
vi.mock('@/features/contacts/ContactsView', () => ({ default: (props: any) => <section aria-label="Contacts mock"><span>Contacts query:{props.query}</span><button onClick={() => props.onCompose('ada@example.test')}>Email Ada</button><button onClick={() => void props.onSync()}>Sync contacts</button><button onClick={() => void props.onEnableEditing()}>Enable contact editing</button><button onClick={() => void props.onSaveProviderContact(props.providerAccounts[0].id, productivity.contacts[0], false)}>Create provider contact</button><button onClick={() => void props.onSaveProviderContact(props.providerAccounts[0].id, productivity.contacts[0], true)}>Update provider contact</button><button onClick={() => void props.onDeleteProviderContact(productivity.contacts[0].id)}>Delete provider contact</button></section> }))
vi.mock('@/features/tasks/TasksView', () => ({ default: (props: any) => <section aria-label="Tasks mock"><button onClick={() => props.onChange({ ...props.state, tasks: [...props.state.tasks, { id: 'task-2', listId: 'inbox', title: 'Added task', priority: 'normal', completed: false, subtasks: [] }] })}>Change tasks</button><button onClick={() => props.onToast('Task toast')}>Task toast</button></section> }))
vi.mock('@/features/chat/ChatView', () => ({ default: (props: any) => <section aria-label="Chat mock"><span>Rooms:{props.snapshot.rooms.length}</span><span>Open:{props.openRequest?.roomId ?? ''}</span></section> }))
vi.mock('@/features/notes/NotesView', () => ({ default: (props: any) => { if (crash.notes) throw new Error('Notes view exploded'); return <section aria-label="Notes mock"><button onClick={() => props.onChange({ ...props.state, notes: [...props.state.notes, { id: 'note-2', folder: 'Notes', title: 'Added note', content: '', tags: [], pinned: false, archived: false, updatedAt: '2026-08-08T10:00:00Z' }] })}>Change notes</button></section> } }))

const preferences: AppPreferences = {
  schemaVersion: 1,
  settings: { theme: 'dark', density: 'comfortable', closeToTray: true, notifications: true, startModule: 'mail' }
}
const providerEvent: CalendarEvent = {
  id: 'event-1', calendarId: 'calendar-1', title: 'Planning', start: '2026-08-08T10:00:00Z', end: '2026-08-08T11:00:00Z', color: '#6558e8', attendees: [], reminderMinutes: 10
}
const productivity: ProductivitySnapshot = {
  calendars: [{ id: 'calendar-1', remoteId: 'remote-calendar', accountId: 'gmail', provider: 'gmail', name: 'Work Calendar', color: '#6558e8', primary: true, canWrite: true }],
  events: [{ ...providerEvent, remoteId: 'remote-event', accountId: 'gmail', provider: 'gmail', readOnly: false }],
  contacts: [{ id: 'contact-1', remoteId: 'remote-contact', accountId: 'gmail', provider: 'gmail', readOnly: true, name: 'Ada', email: 'ada@example.test', group: 'Work', favorite: true, color: '#6558e8' }],
  sync: [{ accountId: 'gmail', module: 'calendar', phase: 'ready', lastSyncedAt: '2026-08-08T09:00:00Z' }]
}
const localModules: LocalModuleSnapshot = {
  tasks: [{ id: 'task-1', listId: 'inbox', title: 'Existing task', priority: 'normal', completed: false, subtasks: [] }],
  notes: [{ id: 'note-1', folder: 'Notes', title: 'Existing note', content: '', tags: [], pinned: false, archived: false, updatedAt: '2026-08-08T09:00:00Z' }]
}
const gmailAccount = { id: 'gmail', provider: 'gmail', email: 'me@gmail.test', displayName: 'Google User', color: '#6558e8', status: 'ready', archived: false, signature: '', notifications: true, syncEnabled: true }
const microsoftAccount = { ...gmailAccount, id: 'microsoft', provider: 'microsoft', email: 'me@microsoft.test', displayName: 'Microsoft User' }
let composeCommand: (() => void) | undefined
let appLockListener: ((status: { enabled: boolean; locked: boolean }) => void) | undefined
let accountResults: any[]

const api = {
  loadPreferences: vi.fn(async () => preferences),
  savePreferences: vi.fn(async () => ({ savedAt: new Date().toISOString() })),
  appLock: {
    status: vi.fn(async () => ({ enabled: false, locked: false })),
    enable: vi.fn(async () => ({ enabled: true, locked: false })),
    disable: vi.fn(async () => ({ enabled: false, locked: false })),
    lock: vi.fn(async () => ({ enabled: true, locked: true })),
    unlock: vi.fn(async () => ({ enabled: true, locked: false })),
    onStatus: vi.fn((callback: (status: { enabled: boolean; locked: boolean }) => void) => { appLockListener = callback; return vi.fn() })
  },
  onComposeCommand: vi.fn((callback: () => void) => { composeCommand = callback; return vi.fn() }),
  mail: {
    accounts: { list: vi.fn(async () => accountResults), reconnect: vi.fn(async () => gmailAccount) },
    quickActions: { list: vi.fn(async () => [{ id: 'quick-1', name: 'File receipt', steps: [{ action: 'archive' }], shortcut: 2, showInToolbar: false, createdAt: '', updatedAt: '' }]) }
  },
  productivity: {
    snapshot: vi.fn(async () => productivity),
    sync: vi.fn(async (_accountId: string) => productivity),
    createEvent: vi.fn(async () => productivity),
    updateEvent: vi.fn(async () => productivity),
    deleteEvent: vi.fn(async () => productivity),
    createContact: vi.fn(async (_accountId: string, contact: any) => ({ contact, snapshot: productivity })),
    updateContact: vi.fn(async (contact: any) => ({ contact, snapshot: productivity })),
    deleteContact: vi.fn(async () => productivity),
    chooseNoteAttachments: vi.fn(async () => []),
    openNoteAttachment: vi.fn(async () => ({})),
    localSnapshot: vi.fn(async () => localModules),
    importLocalData: vi.fn<() => Promise<LocalModuleSnapshot | undefined>>(),
    saveLocal: vi.fn(async () => undefined)
  }
}

const renderApp = () => render(<ContextMenuProvider><App /></ContextMenuProvider>)

beforeEach(() => {
  vi.clearAllMocks()
  composeCommand = undefined
  appLockListener = undefined
  accountResults = [gmailAccount, microsoftAccount]
  api.loadPreferences.mockResolvedValue(preferences)
  api.savePreferences.mockResolvedValue({ savedAt: new Date().toISOString() })
  api.appLock.status.mockResolvedValue({ enabled: false, locked: false })
  api.appLock.lock.mockResolvedValue({ enabled: true, locked: true })
  api.appLock.unlock.mockResolvedValue({ enabled: true, locked: false })
  api.mail.accounts.list.mockImplementation(async () => accountResults)
  api.mail.accounts.reconnect.mockResolvedValue(gmailAccount)
  api.productivity.snapshot.mockResolvedValue(productivity)
  api.productivity.sync.mockResolvedValue(productivity)
  api.productivity.createEvent.mockResolvedValue(productivity)
  api.productivity.updateEvent.mockResolvedValue(productivity)
  api.productivity.deleteEvent.mockResolvedValue(productivity)
  api.productivity.createContact.mockImplementation(async (_accountId: string, contact: any) => ({ contact, snapshot: productivity }))
  api.productivity.updateContact.mockImplementation(async (contact: any) => ({ contact, snapshot: productivity }))
  api.productivity.deleteContact.mockResolvedValue(productivity)
  api.productivity.localSnapshot.mockResolvedValue(localModules)
  api.productivity.importLocalData.mockReset()
  api.productivity.saveLocal.mockResolvedValue(undefined)
  Object.defineProperty(window, 'aerio', { configurable: true, value: api })
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })) })
})

const chatGate = (enabled: boolean) => ({ enabled, preview: false, checks: [], sdkVersion: 'matrix-js-sdk 45.2.0', message: enabled ? 'Chat is available.' : 'Chat stays unavailable until these checks pass: two-device interoperability.' })
const chatRoom = { accountId: 'chat-1', roomId: '!r:example.org', name: 'Team', encrypted: true, membership: 'join', isDirect: false, unread: 3, muted: false, previews: false }
function chatApi(enabled: boolean) {
  let listener: ((event: any) => void) | undefined
  return {
    api: {
      snapshot: vi.fn(async () => ({ gate: chatGate(enabled), accounts: [], rooms: enabled ? [chatRoom, { ...chatRoom, roomId: '!i:example.org', membership: 'invite', unread: 0 }] : [], verifications: [] })),
      onEvent: vi.fn((callback: (event: any) => void) => { listener = callback; return vi.fn() })
    },
    emit: (event: any) => listener?.(event)
  }
}

describe('App Chat gate', () => {
  it('offers Teams workspace while preserving a closed Matrix gate', async () => {
    const chat = chatApi(false)
    const providerChat = { snapshot: vi.fn(async () => ({ available: true, providers: [{ id: 'teams', name: 'Microsoft Teams', available: true, detail: 'Work or school', fields: [] }], accounts: [], rooms: [] })), onEvent: vi.fn(() => vi.fn()) }
    Object.defineProperty(window, 'aerio', { configurable: true, value: { ...api, chat: chat.api, providerChat } })
    renderApp(); await screen.findByRole('region', { name: 'Mail mock' })
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Chat' }))
    expect(await screen.findByRole('heading', { name: 'Connect chat' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Matrix' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Chat mock' })).not.toBeInTheDocument()
  })

  it('keeps Chat out of navigation while the gate is closed', async () => {
    const chat = chatApi(false)
    Object.defineProperty(window, 'aerio', { configurable: true, value: { ...api, chat: chat.api } })
    renderApp(); await screen.findByRole('region', { name: 'Mail mock' })
    await waitFor(() => expect(chat.api.snapshot).toHaveBeenCalled())
    expect(screen.queryByRole('button', { name: 'Chat' })).not.toBeInTheDocument()
    fireEvent.keyDown(window, { key: '6', ctrlKey: true })
    expect(screen.queryByRole('region', { name: 'Chat mock' })).not.toBeInTheDocument()
  })

  it('shows Chat with unread and invitation counts once the gate passes, and routes notification clicks', async () => {
    const chat = chatApi(true)
    Object.defineProperty(window, 'aerio', { configurable: true, value: { ...api, chat: chat.api } })
    const user = userEvent.setup()
    renderApp(); await screen.findByRole('region', { name: 'Mail mock' })
    const button = await screen.findByRole('button', { name: 'Chat' })
    expect(button).toHaveTextContent('4')
    await user.click(button)
    expect(await screen.findByRole('region', { name: 'Chat mock' })).toHaveTextContent('Rooms:2')
    await user.click(screen.getByRole('button', { name: 'Mail' }))
    fireEvent.keyDown(window, { key: '6', ctrlKey: true })
    expect(await screen.findByRole('region', { name: 'Chat mock' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Mail' }))
    act(() => chat.emit({ type: 'open-room', accountId: 'chat-1', roomId: '!r:example.org' }))
    expect(await screen.findByRole('region', { name: 'Chat mock' })).toHaveTextContent('Open:!r:example.org')
    // A pushed snapshot that closes the gate removes the module again.
    act(() => chat.emit({ type: 'snapshot', snapshot: { gate: chatGate(false), accounts: [], rooms: [], verifications: [] } }))
    expect(screen.queryByRole('button', { name: 'Chat' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Chat mock' })).not.toBeInTheDocument()
  })
})

describe('App', () => {
  it('defers workspace data until the local app lock is unlocked', async () => {
    api.appLock.status.mockResolvedValueOnce({ enabled: true, locked: true })
    const user = userEvent.setup()
    renderApp()
    expect(await screen.findByRole('heading', { name: 'Unlock Aerio' })).toBeInTheDocument()
    expect(api.loadPreferences).not.toHaveBeenCalled()
    await user.type(screen.getByLabelText('Passphrase'), 'correct horse battery staple')
    await user.click(screen.getByRole('button', { name: 'Unlock Aerio' }))
    expect(api.appLock.unlock).toHaveBeenCalledWith('correct horse battery staple')
    expect(await screen.findByRole('region', { name: 'Mail mock' })).toBeInTheDocument()
  })

  it('locks an enabled workspace with Ctrl+L and lock-state events', async () => {
    const user = userEvent.setup()
    api.appLock.status.mockResolvedValueOnce({ enabled: true, locked: false })
    renderApp()
    expect(await screen.findByRole('region', { name: 'Mail mock' })).toBeInTheDocument()
    await user.keyboard('{Control>}l{/Control}')
    expect(api.appLock.lock).toHaveBeenCalled()
    appLockListener?.({ enabled: true, locked: true })
    expect(await screen.findByRole('heading', { name: 'Unlock Aerio' })).toBeInTheDocument()
  })

  it.each(['restored', 'cancelled'] as const)('protects pending local edits while a backup restore is %s', async (outcome) => {
    const user = userEvent.setup()
    let finishRestore!: (snapshot: LocalModuleSnapshot | undefined) => void
    api.productivity.importLocalData.mockImplementation(() => new Promise((resolve) => { finishRestore = resolve }))
    renderApp()
    await screen.findByRole('region', { name: 'Mail mock' })
    await act(() => new Promise((resolve) => setTimeout(resolve, 450)))
    expect(api.productivity.saveLocal).not.toHaveBeenCalled()
    // Tasks and Settings load on demand; fetch both first so the edit and the restore below stay synchronous.
    await user.click(screen.getByRole('button', { name: 'Settings' }))
    await screen.findByRole('dialog', { name: 'Settings mock' })
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Settings mock' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Tasks' }))
    await screen.findByRole('region', { name: 'Tasks mock' })
    // Edit and start the restore synchronously so the edit is still pending (inside the save debounce) when the restore begins.
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Change tasks' }))
      fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    })
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Restore fixture' })) })
    await act(() => new Promise((resolve) => setTimeout(resolve, 450)))
    expect(api.productivity.saveLocal).not.toHaveBeenCalled()
    await act(async () => { finishRestore(outcome === 'restored' ? { tasks: [], notes: [], contacts: [] } : undefined) })
    await act(() => new Promise((resolve) => setTimeout(resolve, 450)))
    if (outcome === 'restored') expect(api.productivity.saveLocal).not.toHaveBeenCalled()
    else await waitFor(() => expect(api.productivity.saveLocal).toHaveBeenCalledWith(expect.objectContaining({ tasks: expect.arrayContaining([expect.objectContaining({ id: 'task-2' })]) })), { timeout: 1200 })
  })

  it('hydrates the shell, changes theme/settings/profile, navigates, and persists local modules', async () => {
    const user = userEvent.setup()
    renderApp()
    expect(screen.getByText('Bringing your day into focus…')).toBeInTheDocument()
    expect(await screen.findByRole('region', { name: 'Mail mock' })).toBeInTheDocument()
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'))
    expect(document.documentElement.dataset.density).toBe('comfortable')

    await user.click(screen.getByRole('button', { name: 'Toggle theme' }))
    expect(document.documentElement.dataset.theme).toBe('light')
    await waitFor(() => expect(api.savePreferences).toHaveBeenCalledWith(expect.objectContaining({ settings: expect.objectContaining({ theme: 'light' }) })), { timeout: 1200 })

    await user.click(screen.getByRole('button', { name: 'Settings' }))
    await user.click(await screen.findByRole('button', { name: 'Change density' }))
    expect(document.documentElement.dataset.density).toBe('compact')
    await user.click(screen.getByRole('button', { name: 'Close settings' }))

    await user.click(screen.getByRole('button', { name: 'Profile: Google User' }))
    await user.click(await screen.findByRole('button', { name: 'Save profile' }))
    expect(screen.getByRole('button', { name: 'Profile: Saved Person' })).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Close profile' }))

    await user.click(screen.getByRole('button', { name: 'Tasks' }))
    await user.click(await screen.findByRole('button', { name: 'Change tasks' }))
    await waitFor(() => expect(api.productivity.saveLocal).toHaveBeenCalledWith(expect.objectContaining({ tasks: expect.arrayContaining([expect.objectContaining({ id: 'task-2' })]) })), { timeout: 1200 })
    await user.click(screen.getByRole('button', { name: 'Notes' }))
    await user.click(await screen.findByRole('button', { name: 'Change notes' }))
    await waitFor(() => expect(api.productivity.saveLocal).toHaveBeenCalledWith(expect.objectContaining({ notes: expect.arrayContaining([expect.objectContaining({ id: 'note-2' })]) })), { timeout: 1200 })

    await user.click(screen.getByRole('button', { name: 'What’s new' }))
    expect(await screen.findByRole('dialog', { name: 'What’s new in Aerio' })).toBeInTheDocument()
  })

  it('supports command search, keyboard navigation, module shortcuts, compose commands, and context menus', async () => {
    const user = userEvent.setup()
    renderApp(); await screen.findByRole('region', { name: 'Mail mock' })

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    const palette = screen.getByRole('dialog', { name: 'Command palette' })
    await user.type(screen.getByPlaceholderText('Search Aerio…'), 'calendar')
    expect(screen.getByRole('button', { name: /Search Mail for “calendar”/ })).toBeInTheDocument()
    fireEvent.keyDown(screen.getByPlaceholderText('Search Aerio…'), { key: 'ArrowDown' })
    fireEvent.keyDown(screen.getByPlaceholderText('Search Aerio…'), { key: 'Enter' })
    expect(await screen.findByRole('region', { name: 'Calendar mock' })).toBeInTheDocument()
    expect(palette).not.toBeInTheDocument()

    fireEvent.keyDown(window, { key: '3', ctrlKey: true })
    await user.click(await screen.findByRole('button', { name: 'Email Ada' }))
    expect(screen.getByRole('region', { name: 'Mail mock' })).toHaveTextContent('Compose 1:ada@example.test')
    fireEvent.keyDown(window, { key: 'n', ctrlKey: true })
    expect(screen.getByRole('region', { name: 'Mail mock' })).toHaveTextContent('Compose 2:')
    composeCommand?.()
    await waitFor(() => expect(screen.getByRole('region', { name: 'Mail mock' })).toHaveTextContent('Compose 3:'))

    fireEvent.contextMenu(screen.getByRole('button', { name: 'Mail' }))
    await user.click(screen.getByRole('menuitem', { name: 'Search Mail' }))
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()
  })

  it('lists saved mail quick actions in the command palette and forwards the chosen one to Mail', async () => {
    const user = userEvent.setup()
    renderApp(); await screen.findByRole('region', { name: 'Mail mock' })
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    await user.type(screen.getByPlaceholderText('Search Aerio…'), 'receipt')
    await user.click(await screen.findByRole('button', { name: /Run quick action: File receipt/ }))
    expect(screen.getByRole('region', { name: 'Mail mock' })).toHaveTextContent('Quick 1:quick-1')
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Calendar' }))
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(screen.queryByRole('button', { name: /Run quick action/ })).not.toBeInTheDocument()
  })

  it('offers Pin and Unpin for the mail selection in the command palette', async () => {
    const user = userEvent.setup()
    renderApp(); await screen.findByRole('region', { name: 'Mail mock' })
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    await user.type(screen.getByPlaceholderText('Search Aerio…'), 'unpin')
    await user.click(await screen.findByRole('button', { name: /Unpin selected conversations/ }))
    expect(screen.getByRole('region', { name: 'Mail mock' })).toHaveTextContent('Pin 1:unpin')
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    await user.type(screen.getByPlaceholderText('Search Aerio…'), 'pin selected')
    await user.click(await screen.findByRole('button', { name: /Pin selected conversations to the top/ }))
    expect(screen.getByRole('region', { name: 'Mail mock' })).toHaveTextContent('Pin 2:pin')

    await user.click(screen.getByRole('button', { name: 'Calendar' }))
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(screen.queryByRole('button', { name: /selected conversations/ })).not.toBeInTheDocument()
  })

  it('synchronizes supported providers, exposes provider status, and writes calendar events', async () => {
    const user = userEvent.setup()
    renderApp(); await screen.findByRole('region', { name: 'Mail mock' })
    await user.click(screen.getByRole('button', { name: 'Calendar' }))
    expect(screen.getByText(/Last synchronized/)).toBeInTheDocument()
    expect(screen.getByText('Writable:calendar-1')).toBeInTheDocument()

    await user.click(await screen.findByRole('button', { name: 'Sync calendar' }))
    await waitFor(() => expect(api.productivity.sync).toHaveBeenCalledWith('gmail'))
    expect(api.productivity.sync).toHaveBeenCalledWith('microsoft')
    expect(await screen.findByRole('status')).toHaveTextContent('Calendar and Contacts synchronized')

    await user.click(await screen.findByRole('button', { name: 'Enable editing' }))
    await waitFor(() => expect(api.mail.accounts.reconnect).toHaveBeenCalledWith('gmail'))
    expect(screen.getByRole('status')).toHaveTextContent('Google Calendar editing enabled')

    await user.click(await screen.findByRole('button', { name: 'Create provider event' }))
    await user.click(await screen.findByRole('button', { name: 'Update provider event' }))
    await user.click(await screen.findByRole('button', { name: 'Delete provider event' }))
    await waitFor(() => expect(api.productivity.createEvent).toHaveBeenCalledWith(providerEvent))
    expect(api.productivity.updateEvent).toHaveBeenCalledWith(providerEvent)
    expect(api.productivity.deleteEvent).toHaveBeenCalledWith('event-1')
  })

  it('reconnects provider Contacts and routes provider contact writes', async () => {
    const user = userEvent.setup()
    renderApp(); await screen.findByRole('region', { name: 'Mail mock' })
    await user.click(screen.getByRole('button', { name: 'Contacts' }))
    await user.click(await screen.findByRole('button', { name: 'Enable contact editing' }))
    await waitFor(() => expect(api.mail.accounts.reconnect).toHaveBeenCalledWith('gmail'))
    expect(screen.getByRole('status')).toHaveTextContent('Google Contacts editing enabled')

    await user.click(await screen.findByRole('button', { name: 'Create provider contact' }))
    await user.click(await screen.findByRole('button', { name: 'Update provider contact' }))
    await user.click(await screen.findByRole('button', { name: 'Delete provider contact' }))
    await waitFor(() => expect(api.productivity.createContact).toHaveBeenCalledWith('gmail', productivity.contacts[0]))
    expect(api.productivity.updateContact).toHaveBeenCalledWith(productivity.contacts[0])
    expect(api.productivity.deleteContact).toHaveBeenCalledWith('contact-1')
  })

  it('reports unsupported and partially failed provider synchronization and missing Google editing', async () => {
    const user = userEvent.setup()
    accountResults = [{ ...gmailAccount, id: 'imap', provider: 'imap', email: 'me@imap.test' }]
    renderApp(); await screen.findByRole('region', { name: 'Mail mock' })
    await user.click(screen.getByRole('button', { name: 'Calendar' }))
    await user.click(await screen.findByRole('button', { name: 'Sync calendar' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Connect Google or Microsoft')
    await user.click(screen.getByRole('button', { name: 'Calendar' }))
    await user.click(await screen.findByRole('button', { name: 'Enable editing' }))
    expect(screen.getByRole('status')).toHaveTextContent('Connect Google or Microsoft')
  })

  it('reports partial provider failures while retaining the latest successful snapshot', async () => {
    const user = userEvent.setup()
    api.productivity.sync.mockImplementation(async (accountId: string) => {
      if (accountId === 'gmail') throw new Error('Google calendar unavailable')
      return productivity
    })
    renderApp(); await screen.findByRole('region', { name: 'Mail mock' })
    await user.click(screen.getByRole('button', { name: 'Calendar' }))
    await user.click(await screen.findByRole('button', { name: 'Sync calendar' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Some provider data could not synchronize: Google calendar unavailable')
    expect(api.productivity.snapshot).toHaveBeenCalledTimes(3)
  })

  it('surfaces preference and local-module persistence failures', async () => {
    const user = userEvent.setup()
    api.savePreferences.mockRejectedValueOnce(new Error('preferences unavailable'))
    renderApp(); await screen.findByRole('region', { name: 'Mail mock' })
    await user.click(screen.getByRole('button', { name: 'Toggle theme' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Preferences could not be saved'), { timeout: 1200 })
    expect(screen.getByRole('status')).toHaveTextContent('preferences unavailable')
    api.productivity.saveLocal.mockRejectedValueOnce(new Error('local storage unavailable'))
    await user.click(screen.getByRole('button', { name: 'Tasks' }))
    await user.click(await screen.findByRole('button', { name: 'Change tasks' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Local Tasks or Notes could not be saved'), { timeout: 1200 })
  })

  it('executes shell context menus and applies the system theme', async () => {
    const user = userEvent.setup()
    renderApp(); await screen.findByRole('region', { name: 'Mail mock' })

    fireEvent.contextMenu(screen.getByRole('button', { name: 'Settings' }))
    await user.click(screen.getByRole('menuitem', { name: 'Open settings' }))
    expect(await screen.findByRole('dialog', { name: 'Settings mock' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Close settings' }))

    fireEvent.contextMenu(screen.getByRole('button', { name: 'Profile: Google User' }))
    await user.click(screen.getByRole('menuitem', { name: 'Open profile' }))
    expect(await screen.findByRole('dialog', { name: 'Profile mock' })).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Close profile' }))

    fireEvent.contextMenu(screen.getByRole('button', { name: 'Toggle theme' }))
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'System theme' }))
    expect(document.documentElement.dataset.theme).toBe('dark')

    fireEvent.contextMenu(screen.getByRole('button', { name: 'Calendar' }))
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Open on startup' }))
    await waitFor(() => expect(api.savePreferences).toHaveBeenCalledWith(expect.objectContaining({ settings: expect.objectContaining({ startModule: 'calendar' }) })), { timeout: 1200 })

    fireEvent.contextMenu(screen.getByRole('button', { name: /Search mail or run a command/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Search and commands' }))
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeInTheDocument()
    fireEvent.mouseDown(document.querySelector('.command-backdrop')!)
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()
  })

  it('surfaces hydration and save failures while tolerating an unavailable provider snapshot', async () => {
    api.mail.accounts.list.mockRejectedValueOnce(new Error('accounts unavailable'))
    api.productivity.snapshot.mockRejectedValueOnce(new Error('snapshot unavailable'))
    api.productivity.localSnapshot.mockRejectedValueOnce(new Error('local unavailable'))
    renderApp()
    expect(await screen.findByRole('region', { name: 'Mail mock' })).toBeInTheDocument()
    expect(await screen.findByRole('status')).toHaveTextContent(/Mail accounts could not be loaded|Local Tasks and Notes could not be opened/)
  })

  it('renders light system appearance, avatar and badge fallbacks, provider errors, and the v1 module rail', async () => {
    api.loadPreferences.mockResolvedValueOnce({ ...preferences, settings: { ...preferences.settings, theme: 'system', profile: { displayName: ' ', avatarDataUrl: 'data:image/png;base64,AA==' } } })
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })) })
    api.productivity.snapshot.mockResolvedValueOnce({ ...productivity, sync: [{ accountId: 'gmail', module: 'calendar', phase: 'error' }] })
    api.productivity.localSnapshot.mockResolvedValueOnce({
      ...localModules,
      tasks: Array.from({ length: 10 }, (_, index) => ({ id: `overdue-${index}`, listId: 'Today', title: `Overdue ${index}`, due: '2020-01-01T00:00:00Z', priority: 'normal' as const, completed: false, subtasks: [] }))
    })
    const user = userEvent.setup()
    renderApp(); await screen.findByRole('region', { name: 'Mail mock' })
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'))
    expect(screen.getByRole('button', { name: /Profile:/ }).querySelector('img')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Tasks' })).toHaveTextContent('9+')
    await user.click(screen.getByRole('button', { name: 'Calendar' }))
    expect(screen.getByText('A provider needs attention.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Chat' })).not.toBeInTheDocument()
  })

  it('uses non-Error provider fallbacks and preserves command-search queries', async () => {
    api.productivity.sync.mockRejectedValueOnce('offline')
    const user = userEvent.setup()
    renderApp(); await screen.findByRole('region', { name: 'Mail mock' })
    await user.click(screen.getByRole('button', { name: 'Contacts' }))
    await user.click(await screen.findByRole('button', { name: 'Sync contacts' }))
    expect(await screen.findByRole('status')).toHaveTextContent('me@gmail.test could not synchronize')

    api.mail.accounts.reconnect.mockRejectedValueOnce('offline')
    await user.click(screen.getByRole('button', { name: 'Calendar' }))
    await user.click(await screen.findByRole('button', { name: 'Enable editing' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Calendar editing could not be enabled')

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    const search = screen.getByPlaceholderText('Search Aerio…')
    await user.type(search, 'planning')
    fireEvent.keyDown(search, { key: 'ArrowUp' })
    await user.click(screen.getByRole('button', { name: /Search Calendar for “planning”/ }))
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(screen.getByPlaceholderText('Search Aerio…')).toHaveValue('planning')
  })
})

describe('App keyboard shortcuts', () => {
  const withShortcuts = (bindings: Record<string, string[]>) => api.loadPreferences.mockResolvedValue({ ...preferences, settings: { ...preferences.settings, keyboardShortcuts: { version: 1, bindings } } })

  it('applies saved overrides to global commands, the palette, tooltips, and menus', async () => {
    withShortcuts({ 'app.commandPalette': ['Mod+J'], 'module.calendar': [], 'mail.compose': ['Alt+M'] })
    renderApp(); await screen.findByRole('region', { name: 'Mail mock' })
    fireEvent.keyDown(window, { key: 'k', code: 'KeyK', ctrlKey: true })
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'j', code: 'KeyJ', ctrlKey: true })
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Compose a new message/ })).toHaveTextContent('Alt+M')
    expect(screen.getByRole('button', { name: /Open Contacts/ })).toHaveTextContent('Ctrl+3')
    expect(await screen.findByRole('button', { name: /Run quick action: File receipt/ })).toHaveTextContent('Ctrl+Shift+2')
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.keyDown(window, { key: '2', code: 'Digit2', ctrlKey: true })
    expect(screen.getByRole('region', { name: 'Mail mock' })).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'µ', code: 'KeyM', altKey: true })
    expect(screen.getByRole('region', { name: 'Mail mock' })).toHaveTextContent('Compose 1:')
    expect(screen.getByRole('button', { name: 'Calendar' })).toHaveAttribute('title', 'Calendar')
    expect(screen.getByRole('button', { name: 'Contacts' })).toHaveAttribute('title', 'Contacts · Ctrl+3')
    expect(screen.getByTestId('title-bar')).toHaveTextContent('Ctrl+J')
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Mail' }))
    expect(screen.getByRole('menuitem', { name: 'New message' })).toHaveAttribute('aria-keyshortcuts', 'Alt+M')
  })

  it('keeps plain-key shortcuts from firing while typing and opens help from the keymap', async () => {
    const user = userEvent.setup()
    withShortcuts({ 'app.help': ['H'] })
    renderApp(); await screen.findByRole('region', { name: 'Mail mock' })
    fireEvent.keyDown(window, { key: 'k', code: 'KeyK', ctrlKey: true })
    await user.type(screen.getByPlaceholderText('Search Aerio…'), 'h')
    expect(screen.getByPlaceholderText('Search Aerio…')).toHaveValue('h')
    expect(screen.queryByRole('dialog', { name: 'Aerio help' })).not.toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.keyDown(document.body, { key: 'h', code: 'KeyH' })
    const help = await screen.findByRole('dialog', { name: 'Aerio help' })
    expect(help).toHaveTextContent('Search and run a command')
    expect(help).toHaveTextContent('Ctrl+K')
  })

  it('ignores global shortcuts while the workspace is locked', async () => {
    api.appLock.status.mockResolvedValueOnce({ enabled: true, locked: true })
    renderApp()
    await screen.findByRole('heading', { name: 'Unlock Aerio' })
    fireEvent.keyDown(window, { key: 'l', code: 'KeyL', ctrlKey: true })
    expect(api.appLock.lock).not.toHaveBeenCalled()
  })
})


describe('Mail agenda integration', () => {
  it('shows the sidebar alongside Mail, remembers hiding, and opens Calendar', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'localStorage')
    const stored = new Map<string, string>()
    Object.defineProperty(window, 'localStorage', { configurable: true, value: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key)
    } })
    window.localStorage.removeItem('aerio.mail.dailyAgenda')
    const view = renderApp()
    await screen.findByRole('region', { name: 'Mail mock' })
    expect(screen.getByRole('complementary', { name: 'Daily agenda' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Hide daily agenda' }))
    expect(screen.queryByRole('complementary', { name: 'Daily agenda' })).not.toBeInTheDocument()
    expect(window.localStorage.getItem('aerio.mail.dailyAgenda')).toBe('hidden')
    view.unmount()
    renderApp()
    await screen.findByRole('region', { name: 'Mail mock' })
    expect(screen.queryByRole('complementary', { name: 'Daily agenda' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Toggle daily agenda' }))
    fireEvent.click(screen.getByRole('button', { name: 'Open day in Calendar' }))
    expect(await screen.findByRole('region', { name: 'Calendar mock' })).toBeInTheDocument()
    window.localStorage.removeItem('aerio.mail.dailyAgenda')
    if (descriptor) Object.defineProperty(window, 'localStorage', descriptor)
  })
})


describe('Shared message toolbar preferences', () => {
  it('retains a detached-reader update when saving another setting', async () => {
    let changed: ((commands: import('@shared/mail/message-toolbar').MessageToolbarCommand[]) => void) | undefined
    Object.defineProperty(api, 'messageToolbar', { configurable: true, value: { onChange: (callback: typeof changed) => { changed = callback; return vi.fn() } } })
    try {
      renderApp(); await screen.findByRole('region', { name: 'Mail mock' })
      act(() => changed?.(['trash', 'reply']))
      fireEvent.click(screen.getByRole('button', { name: 'Toggle theme' }))
      await waitFor(() => expect(api.savePreferences).toHaveBeenCalledWith(expect.objectContaining({ settings: expect.objectContaining({ messageToolbar: ['trash', 'reply'], theme: 'light' }) })))
    } finally { delete (api as typeof api & { messageToolbar?: unknown }).messageToolbar }
  })
})


describe('Application profile switching', () => {
  it('flushes preferences and the local workspace before requesting a profile restart', async () => {
    const switchProfile = vi.fn(async () => {})
    Object.defineProperty(api, 'appProfiles', { configurable: true, value: {
      list: async () => ({ currentId: 'default', profiles: [{ id: 'default', name: 'Personal', createdAt: '' }, { id: 'work', name: 'Work', createdAt: '' }] }),
      switch: switchProfile
    } })
    try {
      renderApp(); await screen.findByRole('region', { name: 'Mail mock' })
      fireEvent.click(screen.getByRole('button', { name: 'Switch application profiles' }))
      await screen.findByRole('button', { name: 'Switch to Work' })
      fireEvent.click(screen.getByRole('button', { name: 'Switch to Work' }))
      await waitFor(() => expect(switchProfile).toHaveBeenCalledWith('work'))
      expect(api.productivity.saveLocal).toHaveBeenCalledWith(localModules)
      expect(api.savePreferences).toHaveBeenCalledWith(expect.objectContaining({ schemaVersion: 1 }))
      expect(api.productivity.saveLocal.mock.invocationCallOrder.at(-1)).toBeLessThan(switchProfile.mock.invocationCallOrder[0])
    } finally { delete (api as typeof api & { appProfiles?: unknown }).appProfiles }
  })
})

describe('Applying synchronized preferences', () => {
  it('updates the workspace and preserves the received settings in subsequent autosaves', async () => {
    let applied: ((preferences: AppPreferences) => void) | undefined
    Object.defineProperty(api, 'settingsSync', { configurable: true, value: { onApplied: (callback: typeof applied) => { applied = callback; return vi.fn() } } })
    try {
      renderApp(); await screen.findByRole('region', { name: 'Mail mock' })
      const next: AppPreferences = { ...preferences, settings: { ...preferences.settings, theme: 'light', density: 'compact' } }
      act(() => applied?.(next))
      await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'))
      await waitFor(() => expect(api.savePreferences).toHaveBeenCalledWith(next))
    } finally { delete (api as typeof api & { settingsSync?: unknown }).settingsSync }
  })
})

describe('Failure containment and on-demand views', () => {
  afterEach(() => { crash.notes = false; crash.profile = false; vi.restoreAllMocks() })

  it('keeps the shell and the other views working when one view throws, and recovers with Try again', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const user = userEvent.setup()
    renderApp(); await screen.findByRole('region', { name: 'Mail mock' })
    crash.notes = true
    await user.click(screen.getByRole('button', { name: 'Notes' }))
    const fallback = await screen.findByRole('alert')
    expect(fallback).toHaveClass('error-fallback', 'panel')
    expect(screen.getByRole('heading', { name: 'Notes ran into a problem' })).toBeInTheDocument()
    expect(screen.getByText('Error details').closest('details')).not.toHaveAttribute('open')
    expect(logged).toHaveBeenCalledWith('[Aerio] Notes failed to render:', expect.objectContaining({ message: 'Notes view exploded' }))
    // Navigation, the title bar and the toast live outside the failed view.
    expect(screen.getByRole('navigation', { name: 'Aerio modules' })).toBeInTheDocument()
    expect(screen.getByTestId('title-bar')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Mail' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Mail mock' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Tasks' }))
    expect(await screen.findByRole('region', { name: 'Tasks mock' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Notes' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    crash.notes = false
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('region', { name: 'Notes mock' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('contains a dialog that throws and returns to the working view when it is closed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const user = userEvent.setup()
    renderApp(); await screen.findByRole('region', { name: 'Mail mock' })
    crash.profile = true
    await user.click(screen.getByRole('button', { name: /^Profile:/ }))
    expect(await screen.findByRole('alert')).toHaveClass('error-fallback', 'overlay')
    expect(screen.getByRole('region', { name: 'Mail mock' })).toBeInTheDocument()
    crash.profile = false
    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Profile mock' })).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Mail mock' })).toBeInTheDocument()
  })

  it('shows notices published from outside React in the toast', async () => {
    renderApp(); await screen.findByRole('region', { name: 'Mail mock' })
    let delivered = false
    act(() => { delivered = publishNotice('Something went wrong in the background. Aerio is still running.') })
    expect(delivered).toBe(true)
    expect(screen.getByRole('status')).toHaveTextContent('Something went wrong in the background. Aerio is still running.')
  })

  it('stops delivering notices once the application unmounts', async () => {
    const view = renderApp(); await screen.findByRole('region', { name: 'Mail mock' })
    view.unmount()
    expect(publishNotice('Nobody is listening')).toBe(false)
  })
})

describe('Mail composer across module switches', () => {
  beforeEach(() => { mailMock.unmounts = 0; mailMock.crashWhenHidden = false })
  afterEach(() => { mailMock.crashWhenHidden = false; vi.restoreAllMocks() })

  const openComposer = async (user: ReturnType<typeof userEvent.setup>) => {
    renderApp(); await screen.findByRole('region', { name: 'Mail mock' })
    await user.click(screen.getByRole('button', { name: 'Open composer' }))
    await user.type(screen.getByRole('textbox', { name: 'Message body' }), 'Half-written reply')
  }

  it('renders the composer outside the Mail view so it can stay on screen', async () => {
    const user = userEvent.setup()
    await openComposer(user)
    const composer = screen.getByRole('dialog', { name: 'Composer mock' })
    expect(composer.closest('.mail-composer-host')).not.toBeNull()
    expect(composer.closest('.mail-with-agenda')).toBeNull()
    expect(composer.closest('.module-content')).toBeNull()
  })

  it('keeps an open composer and its content when the module changes by the rail or by shortcut, with Mail hidden and inert', async () => {
    const user = userEvent.setup()
    await openComposer(user)
    const composer = screen.getByRole('dialog', { name: 'Composer mock' })
    const body = screen.getByRole('textbox', { name: 'Message body' })

    await user.click(screen.getByRole('button', { name: 'Calendar' }))
    expect(await screen.findByRole('region', { name: 'Calendar mock' })).toBeInTheDocument()
    // The same composer element, still accessible and still holding what was typed.
    expect(screen.getByRole('dialog', { name: 'Composer mock' })).toBe(composer)
    expect(screen.getByRole('textbox', { name: 'Message body' })).toBe(body)
    expect(body).toHaveValue('Half-written reply')
    await user.type(body, ' continued')
    expect(body).toHaveValue('Half-written reply continued')
    // Mail is still mounted, but hidden, inert and told it is inactive (its shortcuts are off).
    expect(screen.queryByRole('region', { name: 'Mail mock' })).not.toBeInTheDocument()
    const mail = screen.getByRole('region', { name: 'Mail mock', hidden: true })
    expect(mail).toHaveAttribute('data-active', 'false')
    expect(mail.closest('.mail-with-agenda')).toHaveAttribute('hidden')
    expect(mail.closest('.mail-with-agenda')).toHaveAttribute('inert')
    expect(mailMock.unmounts).toBe(0)

    // A global module shortcut switches underneath the composer without closing it.
    fireEvent.keyDown(window, { key: '4', ctrlKey: true })
    expect(await screen.findByRole('region', { name: 'Tasks mock' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Calendar mock' })).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Composer mock' })).toBe(composer)
    expect(screen.getByRole('textbox', { name: 'Message body' })).toHaveValue('Half-written reply continued')
    expect(mailMock.unmounts).toBe(0)

    // Coming back shows the same Mail instance again.
    await user.click(screen.getByRole('button', { name: 'Mail' }))
    expect(screen.getByRole('region', { name: 'Mail mock' })).toBe(mail)
    expect(mail).toHaveAttribute('data-active', 'true')
    expect(mail.closest('.mail-with-agenda')).not.toHaveAttribute('hidden')
    expect(screen.getByRole('textbox', { name: 'Message body' })).toHaveValue('Half-written reply continued')
    expect(mailMock.unmounts).toBe(0)
  })

  it('unmounts Mail as before once the composer is closed over another module', async () => {
    const user = userEvent.setup()
    await openComposer(user)
    await user.click(screen.getByRole('button', { name: 'Notes' }))
    expect(await screen.findByRole('region', { name: 'Notes mock' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Mail mock', hidden: true })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Close composer' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Mail mock', hidden: true })).not.toBeInTheDocument())
    expect(screen.queryByRole('dialog', { name: 'Composer mock' })).not.toBeInTheDocument()
    expect(mailMock.unmounts).toBe(1)
    expect(screen.getByRole('region', { name: 'Notes mock' })).toBeInTheDocument()
  })

  it('still unmounts Mail on a module switch when no composer is open', async () => {
    const user = userEvent.setup()
    renderApp(); await screen.findByRole('region', { name: 'Mail mock' })
    await user.click(screen.getByRole('button', { name: 'Calendar' }))
    expect(await screen.findByRole('region', { name: 'Calendar mock' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Mail mock', hidden: true })).not.toBeInTheDocument()
    expect(mailMock.unmounts).toBe(1)
  })

  it('contains a hidden Mail view that throws: the other module keeps working and Mail is dropped', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const user = userEvent.setup()
    await openComposer(user)
    mailMock.crashWhenHidden = true
    await user.click(screen.getByRole('button', { name: 'Tasks' }))
    expect(await screen.findByRole('region', { name: 'Tasks mock' })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    expect(logged).toHaveBeenCalledWith('[Aerio] Mail failed to render:', expect.objectContaining({ message: 'Mail view exploded' }))
    expect(screen.queryByRole('region', { name: 'Mail mock', hidden: true })).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Mail ran into a problem')
    mailMock.crashWhenHidden = false
    await user.click(screen.getByRole('button', { name: 'Mail' }))
    expect(await screen.findByRole('region', { name: 'Mail mock' })).toBeInTheDocument()
  })
})
