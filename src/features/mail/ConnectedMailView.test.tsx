// @vitest-environment jsdom

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MailAccountSummary, MailDraftRecord, MailPage, MailQuickAction, MailQuickActionRunResult, MailSavedSearch, MailThreadDetail, SyncProgress } from '@shared/types/mail-types'
import { ContextMenuProvider } from '@/ui/ContextMenu'
import ConnectedMailView from './ConnectedMailView'
import { KeymapProvider } from '@/lib/use-keymap'
import { formatMailDateHeading } from './lib/mail-date'

// Counts conversation-row renders (each row renders one avatar).
const avatarRenders = vi.hoisted(() => ({ count: 0 }))
vi.mock('./components/MailComposeModal', () => ({ default: (props: any) => <div role="dialog" aria-label="Compose mock"><span>{props.draft ? `Editing ${props.draft.subject}` : props.replyAll ? 'Reply all' : props.forward ? 'Forward' : props.reply ? 'Reply' : `New ${props.initialTo ?? ''}`}</span><button onClick={() => props.onSent({ id: 'send-1', status: 'send-pending', updatedAt: new Date().toISOString(), undoUntil: new Date(Date.now() + 60_000).toISOString() })}>Queue send</button><button onClick={props.onClose}>Close compose</button></div> }))
vi.mock('./components/MailAccountSetupModal', () => ({ default: (props: any) => <div role="dialog" aria-label="Account setup mock"><button onClick={() => props.onConnected()}>Finish account</button><button onClick={props.onClose}>Close setup</button></div> }))
vi.mock('./components/MailAccountSettingsModal', () => ({ default: (props: any) => <div role="dialog" aria-label="Account settings mock"><span>{props.account.email}</span><button onClick={() => props.onSaved({ ...props.account, displayName: 'Updated' })}>Save account</button><button onClick={props.onClose}>Close settings</button></div> }))
vi.mock('./components/MailOrganizeModal', () => ({ default: (props: any) => <div role="dialog" aria-label="Organize mock"><button onClick={() => props.onApply([{ accountId: props.items[0].accountId, threadIds: props.items.map((item: any) => item.id), action: props.mode === 'move' ? 'move' : 'label', labelId: 'project' }])}>Apply organize</button><button onClick={props.onClose}>Close organize</button></div> }))
vi.mock('./components/MailMessageSourceModal', () => ({ default: (props: any) => <div role="dialog" aria-label="Source mock"><span>{props.mode}:{props.content}</span><button onClick={props.onClose}>Close source</button></div> }))
vi.mock('./components/MailAttachmentsModal', () => ({ default: (props: any) => <div role="dialog" aria-label="Attachments mock"><span>{props.accounts.length} accounts</span><button onClick={props.onClose}>Close attachments</button></div> }))
vi.mock('./components/MailRulesModal', () => ({ default: (props: any) => <div role="dialog" aria-label="Rules mock"><button onClick={props.onClose}>Close rules</button></div> }))
vi.mock('./components/MailSearchFiltersPanel', () => ({ default: (props: any) => <div role="dialog" aria-label="Filters mock">
  <button onClick={() => props.onApply({ subject: 'Launch' })}>Apply filters</button>
  {Object.entries({ from: 'Nobody', to: 'nobody@example.test', subject: 'Missing', attachmentName: 'missing.pdf', dateFrom: '2026-09-01', dateTo: '2026-01-01', hasAttachments: true, unread: true, starred: true, important: true }).map(([field, value]) => <button key={field} onClick={() => props.onApply({ [field]: value })}>{`Filter draft ${field}`}</button>)}
  <button onClick={props.onClose}>Close filters</button>
</div> }))
vi.mock('./components/MailSnoozeModal', () => ({ default: (props: any) => <div role="dialog" aria-label="Snooze mock"><button onClick={() => props.onApply(new Date(Date.now() + 60_000).toISOString())}>Apply snooze</button><button onClick={props.onClose}>Close snooze</button></div> }))
vi.mock('@/ui/SenderAvatar', () => ({ default: ({ name }: any) => { avatarRenders.count += 1; return <span>{name?.slice(0, 1)}</span> } }))
vi.mock('./components/ThreadListPreview', () => ({ default: (props: any) => <div data-testid="thread-preview"><button onClick={() => props.onSelect(props.thread.messages[0])}>Select preview message</button><button onClick={() => props.onOpenWindow(props.thread.messages[0])}>Open preview window</button></div> }))
vi.mock('./components/ThreadMessageAccordion', () => ({ default: (props: any) => <section data-testid={`accordion-${props.message.id}`} onContextMenu={props.onContextMenu}><button onClick={props.onToggle}>{props.expanded ? 'Collapse mail message' : 'Expand mail message'}</button>{props.onReply && <button onClick={props.onReply}>Reply to provider message</button>}{props.onMoreActions && <button onClick={props.onMoreActions}>Message options</button>}{props.expanded && props.onLoadRemoteImages && <button onClick={props.onLoadRemoteImages}>Load remote images</button>}{props.expanded && <span>{props.message.text}</span>}{props.children}</section> }))
vi.mock('./components/MailPaneResizer', () => ({
  useResizableMailPanes: () => ({ containerRef: { current: null }, style: {}, widths: { sidebar: 220, list: 420 }, startResize: vi.fn(), resizeWithKeyboard: vi.fn(), resetWidths: vi.fn() }),
  MailPaneSeparator: ({ pane }: any) => <div data-testid={`separator-${pane}`} />
}))

const account = (overrides: Partial<MailAccountSummary> = {}): MailAccountSummary => ({
  id: 'account', provider: 'gmail', email: 'me@example.test', displayName: 'Me', color: '#6558e8', status: 'ready', archived: false,
  signature: '', notifications: true, syncEnabled: true, ...overrides
})
const summary = (overrides: any = {}) => ({
  accountId: 'account', id: 'thread-1', subject: 'Launch &amp; plans', participants: ['Ada'], senderEmail: 'ada@example.test', snippet: 'Ready &amp; waiting',
  lastDate: '2026-08-08T10:00:00Z', unread: true, starred: true, important: false, trashed: false, draft: false, hasAttachments: true,
  labelIds: ['INBOX', 'UNREAD', 'STARRED', 'project'], messageCount: 2, ...overrides
})
const detail: MailThreadDetail = {
  accountId: 'account', id: 'thread-1', subject: 'Launch & plans', messages: [{
    accountId: 'account', id: 'message-1', threadId: 'thread-1', fromName: 'Ada', fromEmail: 'ada@example.test', to: ['me@example.test'], cc: [], subject: 'Launch & plans', messageIdHeader: '<message@example.test>',
    date: '2026-08-08T09:00:00Z', text: 'Message body', html: '<p>Message body</p>', sanitizedHtml: '<p>Message body</p>', labelIds: ['INBOX', 'UNREAD'],
    attachments: [{ id: 'attachment', messageId: 'message-1', filename: 'report.pdf', mimeType: 'application/pdf', size: 2048 }]
  }]
}
const initialPage: MailPage = { items: [summary(), summary({ id: 'thread-2', subject: 'Second conversation', participants: ['Grace'], senderEmail: 'grace@example.test', lastDate: '2026-08-07T10:00:00Z', unread: false, starred: false, hasAttachments: false, labelIds: ['INBOX'], messageCount: 1 })], total: 3, nextCursor: 'next' }
const localDraft: MailDraftRecord = { id: 'draft-1', accountId: 'account', to: ['reader@example.test'], cc: [], bcc: [], subject: 'Local draft', text: 'Draft body', attachmentPaths: [], status: 'local', updatedAt: '2026-08-08T10:00:00Z' }
const scheduledDraft: MailDraftRecord = { ...localDraft, id: 'scheduled-1', subject: 'Scheduled draft', status: 'scheduled', deliveryAt: '2026-08-09T10:00:00Z' }

let emitMail: ((event: any) => void) | undefined
let observerCallback: ((entries: Array<{ isIntersecting: boolean }>) => void) | undefined
let accountsResult: MailAccountSummary[] = [account()]
let pageResult: MailPage = initialPage
let unreadCountsResult = { inbox: 2, starred: 1, important: 0, sent: 0, drafts: 0, scheduled: 0, snoozed: 0, archive: 1, spam: 0, trash: 0, all: 3 }
let accountUnreadCountsResult = { account: 2 }
const api = {
  mail: {
    accounts: { list: vi.fn(async () => accountsResult), disconnect: vi.fn(async () => undefined) },
    sync: { progress: vi.fn(async (): Promise<SyncProgress[]> => []), start: vi.fn(async () => undefined), pause: vi.fn(async () => undefined), resume: vi.fn(async () => undefined) },
    mail: {
      labels: vi.fn(async () => [{ accountId: 'account', id: 'project', name: 'Project', type: 'user' }]),
      list: vi.fn(async (query: any) => query.cursor ? { items: [summary({ id: 'thread-3', subject: 'Loaded later', lastDate: '2026-08-06T10:00:00Z' })], total: 3 } : pageResult),
      unreadCounts: vi.fn(async () => unreadCountsResult),
      accountUnreadCounts: vi.fn(async () => accountUnreadCountsResult),
      thread: vi.fn(async () => detail), source: vi.fn(async () => ({ headers: 'Header: value', source: 'raw source' })),
      action: vi.fn(async (input: any) => ({ id: `operation-${input.action}`, accountId: input.accountId, kind: input.action, status: 'queued', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), undoUntil: new Date(Date.now() + 60_000).toISOString() })),
      undo: vi.fn(async () => true), snooze: vi.fn(async () => []), unsnooze: vi.fn(async () => true)
    },
    drafts: { list: vi.fn(async () => [localDraft, scheduledDraft]), delete: vi.fn(async () => ({ id: 'draft-1', status: 'discarded', updatedAt: new Date().toISOString() })), cancelSend: vi.fn(async (id: string) => ({ id, status: 'local', updatedAt: new Date().toISOString() })), get: vi.fn(async () => scheduledDraft) },
    attachments: { open: vi.fn(async () => ({})), save: vi.fn(async () => ({ savedPath: 'C:\\saved\\report.pdf' })) },
    storage: vi.fn(async () => ({ totalBytes: 2048, freeBytes: 4096, accounts: [] })),
    savedSearches: {
      list: vi.fn(async (): Promise<MailSavedSearch[]> => []),
      save: vi.fn(async (input: any): Promise<MailSavedSearch> => ({ ...input, id: input.id ?? 'saved-new', createdAt: '2026-08-08T10:00:00Z', updatedAt: '2026-08-08T10:00:00Z' })),
      delete: vi.fn(async () => undefined)
    },
    quickActions: {
      list: vi.fn(async (): Promise<MailQuickAction[]> => []),
      save: vi.fn(async (input: any): Promise<MailQuickAction> => ({ ...input, id: input.id ?? 'quick-new', createdAt: '2026-08-08T10:00:00Z', updatedAt: '2026-08-08T10:00:00Z' })),
      delete: vi.fn(async () => undefined),
      run: vi.fn(async (): Promise<MailQuickActionRunResult> => ({ operations: [], updatedThreads: 0, failures: [] }))
    },
    onEvent: vi.fn((callback: (event: any) => void) => { emitMail = callback; return vi.fn() })
  },
  window: { openMessage: vi.fn(async () => undefined) }
}

const renderMail = (props: any = {}) => {
  const onToast = vi.fn()
  render(<ContextMenuProvider><ConnectedMailView onToast={onToast} {...props} /></ContextMenuProvider>)
  return onToast
}

beforeEach(() => {
  vi.clearAllMocks()
  delete (api.mail as any).unifiedViews
  accountsResult = [account()]
  pageResult = initialPage
  unreadCountsResult = { inbox: 2, starred: 1, important: 0, sent: 0, drafts: 0, scheduled: 0, snoozed: 0, archive: 1, spam: 0, trash: 0, all: 3 }
  accountUnreadCountsResult = { account: 2 }
  emitMail = undefined
  observerCallback = undefined
  Object.defineProperty(window, 'aerio', { configurable: true, value: api })
  Object.defineProperty(window, 'getSelection', { configurable: true, value: vi.fn(() => ({ toString: () => '' })) })
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(async () => undefined) } })
  Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, value: class {
    constructor(callback: any) { observerCallback = callback }
    observe() {}; disconnect() {}
  } })
  window.confirm = vi.fn(() => true)
  api.mail.accounts.list.mockImplementation(async () => accountsResult)
  api.mail.mail.labels.mockResolvedValue([{ accountId: 'account', id: 'project', name: 'Project', type: 'user' }])
  api.mail.accounts.disconnect.mockResolvedValue(undefined)
  api.mail.sync.progress.mockResolvedValue([])
  api.mail.sync.start.mockResolvedValue(undefined)
  api.mail.sync.pause.mockResolvedValue(undefined)
  api.mail.sync.resume.mockResolvedValue(undefined)
  api.mail.mail.list.mockImplementation(async (query: any) => query.cursor ? { items: [summary({ id: 'thread-3', subject: 'Loaded later', lastDate: '2026-08-06T10:00:00Z' })], total: 3 } : pageResult)
  api.mail.mail.unreadCounts.mockImplementation(async () => unreadCountsResult)
  api.mail.mail.accountUnreadCounts.mockImplementation(async () => accountUnreadCountsResult)
  api.mail.mail.thread.mockResolvedValue(detail)
  api.mail.mail.source.mockResolvedValue({ headers: 'Header: value', source: 'raw source' })
  api.mail.mail.action.mockImplementation(async (input: any) => ({ id: `operation-${input.action}`, accountId: input.accountId, kind: input.action, status: 'queued', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), undoUntil: new Date(Date.now() + 60_000).toISOString() }))
  api.mail.mail.undo.mockResolvedValue(true)
  api.mail.mail.snooze.mockResolvedValue([])
  api.mail.mail.unsnooze.mockResolvedValue(true)
  api.mail.drafts.list.mockResolvedValue([localDraft, scheduledDraft])
  api.mail.drafts.delete.mockResolvedValue({ id: 'draft-1', status: 'discarded', updatedAt: new Date().toISOString() })
  api.mail.drafts.cancelSend.mockImplementation(async (id: string) => ({ id, status: 'local', updatedAt: new Date().toISOString() }))
  api.mail.drafts.get.mockResolvedValue(scheduledDraft)
  api.mail.attachments.open.mockResolvedValue({})
  api.mail.attachments.save.mockResolvedValue({ savedPath: 'C:\\saved\\report.pdf' })
  api.mail.storage.mockResolvedValue({ totalBytes: 2048, freeBytes: 4096, accounts: [] })
  api.window.openMessage.mockResolvedValue(undefined)
  api.mail.savedSearches.list.mockResolvedValue([])
  api.mail.savedSearches.delete.mockResolvedValue(undefined)
  api.mail.quickActions.list.mockResolvedValue([])
})

describe('ConnectedMailView', () => {
  it('shows unread counts for every non-empty folder and scopes them to the selected account', async () => {
    const user = userEvent.setup()
    await act(async () => { renderMail() })
    expect(screen.getByRole('button', { name: 'Inbox 2 unread conversations' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Starred 1 unread conversation' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Archive 1 unread conversation' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'All mail 3 unread conversations' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'All accounts 2 unread conversations' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'me@example.test 2 unread conversations' })).toBeInTheDocument()
    expect(within(document.querySelector('.context-sidebar')!).getByRole('button', { name: 'Sent' })).not.toHaveTextContent('0')
    expect(api.mail.mail.accountUnreadCounts).toHaveBeenCalled()
    await user.click(screen.getByTitle(/me@example.test · gmail/))
    await waitFor(() => expect(api.mail.mail.unreadCounts).toHaveBeenCalledWith(['account']))
  })

  it('loads accounts, labels, grouped conversations and a selected thread, and marks unread mail read only once the user opens it', async () => {
    renderMail()
    expect(screen.getByText('Loading local mail…')).toBeInTheDocument()
    expect(await screen.findByText('Launch & plans')).toBeInTheDocument()
    expect(screen.getAllByText('Ready & waiting')).toHaveLength(2)
    expect(screen.getByRole('heading', { name: formatMailDateHeading(initialPage.items[0].lastDate) })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Launch & plans' })).toBeInTheDocument()
    expect(screen.getAllByText('Project').length).toBeGreaterThanOrEqual(1)
    // Opening the folder shows the top conversation but leaves it unread.
    const first = document.querySelector('.message-row') as HTMLElement
    expect(first).toHaveAttribute('aria-current', 'true')
    expect(api.mail.mail.action).not.toHaveBeenCalled()
    fireEvent.click(first)
    await waitFor(() => expect(api.mail.mail.action).toHaveBeenCalledWith({ accountId: 'account', threadIds: ['thread-1'], action: 'read', labelId: undefined }))
    // Clicking the conversation that is already open does not mark it read a second time.
    fireEvent.click(document.querySelector('.message-row')!)
    expect(api.mail.mail.action).toHaveBeenCalledTimes(1)
  })

  it('keeps every loaded row when the list refreshes in the background and starts over only for a new list', async () => {
    const user = userEvent.setup()
    const all = Array.from({ length: 180 }, (_, index) => summary({ id: `bulk-${index}`, subject: `Bulk ${index}`, unread: false, messageCount: 1, lastDate: '2026-08-08T10:00:00Z' }))
    api.mail.mail.list.mockImplementation(async (query: any) => {
      const start = query.cursor ? Number(query.cursor) : 0
      const end = start + query.pageSize
      return { items: all.slice(start, end), total: all.length, nextCursor: end < all.length ? String(end) : undefined }
    })
    const rows = () => document.querySelectorAll('.message-row').length
    renderMail(); await screen.findByText('Bulk 0')
    expect(rows()).toBe(50)
    await waitFor(() => expect(observerCallback).toBeDefined())
    await act(async () => { observerCallback?.([{ isIntersecting: true }]) })
    await waitFor(() => expect(rows()).toBe(100))
    await act(async () => { observerCallback?.([{ isIntersecting: true }]) })
    await waitFor(() => expect(rows()).toBe(150))
    fireEvent.click(screen.getByText('Bulk 120').closest('.message-row')!)
    await waitFor(() => expect(api.mail.mail.thread).toHaveBeenCalledWith('account', 'bulk-120'))

    api.mail.mail.list.mockClear()
    await act(async () => { emitMail?.({ type: 'mail-changed' }) })
    await waitFor(() => expect(api.mail.mail.list).toHaveBeenCalledTimes(2))
    // The IPC serves at most 100 rows a call, so the 150 loaded rows come back in two calls.
    expect(api.mail.mail.list.mock.calls.map(([query]: any[]) => [query.cursor, query.pageSize])).toEqual([[undefined, 100], ['100', 50]])
    expect(rows()).toBe(150)
    expect(screen.queryByText('Loading local mail…')).not.toBeInTheDocument()
    expect(screen.getByText('Bulk 120').closest('.message-row')).toHaveAttribute('aria-current', 'true')
    // The scroll loader continues from the refreshed depth.
    await waitFor(() => expect(document.querySelector('.mail-scroll-sentinel')).toBeInTheDocument())
    await act(async () => { observerCallback?.([{ isIntersecting: true }]) })
    await waitFor(() => expect(rows()).toBe(180))
    expect(api.mail.mail.list).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: '150', pageSize: 50 }))

    // A different folder is a new list: first page only.
    api.mail.mail.list.mockClear()
    await user.click(within(document.querySelector('.context-sidebar')!).getByRole('button', { name: /^Archive/ }))
    await waitFor(() => expect(api.mail.mail.list).toHaveBeenCalledWith(expect.objectContaining({ folder: 'archive', cursor: undefined, pageSize: 50 })))
    await waitFor(() => expect(rows()).toBe(50))
    expect(api.mail.mail.list).toHaveBeenCalledTimes(1)
  })

  it('moves to the neighbouring conversation without marking it read when the open one leaves the list', async () => {
    const user = userEvent.setup()
    const second = summary({ id: 'thread-2', subject: 'Second conversation', unread: false, messageCount: 1, labelIds: ['INBOX'] })
    const third = summary({ id: 'thread-4', subject: 'Third conversation', unread: true, messageCount: 1 })
    pageResult = { items: [summary(), second, third], total: 3 }
    const reads = () => api.mail.mail.action.mock.calls.filter(([input]: any[]) => input.action === 'read')
    renderMail(); await screen.findByText('Second conversation')
    fireEvent.click(screen.getByText('Second conversation').closest('.message-row')!)
    await waitFor(() => expect(api.mail.mail.thread).toHaveBeenCalledWith('account', 'thread-2'))

    // Archived on another device: the sync removes it from this list.
    pageResult = { items: [summary(), third], total: 2 }
    await act(async () => { emitMail?.({ type: 'mail-changed' }) })
    await waitFor(() => expect(screen.queryByText('Second conversation')).not.toBeInTheDocument())
    const thirdRow = screen.getByText('Third conversation').closest('.message-row')!
    await waitFor(() => expect(thirdRow).toHaveAttribute('aria-current', 'true'))
    await waitFor(() => expect(api.mail.mail.thread).toHaveBeenCalledWith('account', 'thread-4'))
    expect(reads()).toHaveLength(0)

    // The user's own archive also moves on to the neighbour and leaves it unread.
    pageResult = { items: [summary()], total: 1 }
    await user.click(within(document.querySelector('.reader-toolbar')!).getByRole('button', { name: 'Archive' }))
    await waitFor(() => expect(screen.queryByText('Third conversation')).not.toBeInTheDocument())
    await waitFor(() => expect(document.querySelector('.message-row')).toHaveAttribute('aria-current', 'true'))
    expect(reads()).toHaveLength(0)

    // Opening a folder selects its top conversation and still marks nothing read.
    await user.click(within(document.querySelector('.context-sidebar')!).getByRole('button', { name: /^Starred/ }))
    await waitFor(() => expect(api.mail.mail.list).toHaveBeenCalledWith(expect.objectContaining({ folder: 'starred' })))
    expect(reads()).toHaveLength(0)
    // Opening the automatically selected conversation is what marks it read.
    fireEvent.keyDown(document.querySelector('.message-row')!, { key: 'Enter' })
    await waitFor(() => expect(reads()).toEqual([[{ accountId: 'account', threadIds: ['thread-1'], action: 'read', labelId: undefined }]]))
  })

  it('debounces typed searches into one list request and applies Enter immediately', async () => {
    const user = userEvent.setup()
    renderMail(); await screen.findByText('Launch & plans')
    const input = screen.getByLabelText('Search mail')
    const searches = () => api.mail.mail.list.mock.calls.map(([query]: any[]) => query.search).filter(Boolean)
    api.mail.mail.list.mockClear()
    await user.type(input, 'launch')
    // The box follows every keystroke while the request waits for typing to settle.
    expect(input).toHaveValue('launch')
    expect(searches()).toEqual([])
    await waitFor(() => expect(searches()).toEqual(['launch']))

    fireEvent.change(input, { target: { value: 'launch plans' } })
    expect(searches()).toEqual(['launch'])
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
    expect(searches()).toEqual(['launch', 'launch plans'])
    // The pending debounce has nothing left to apply.
    await new Promise((resolve) => setTimeout(resolve, 320))
    expect(searches()).toEqual(['launch', 'launch plans'])

    // An invalid query still shows its message at once and never reaches the list.
    await user.type(input, ' AND')
    expect(await screen.findByRole('alert')).toHaveTextContent('Add a search term after AND')
    await new Promise((resolve) => setTimeout(resolve, 320))
    expect(searches()).toEqual(['launch', 'launch plans'])
    await waitFor(() => expect(document.querySelectorAll('.message-row')).toHaveLength(0))
  })

  it('drops a remote-image load that finishes after another conversation was opened', async () => {
    const user = userEvent.setup()
    let finishRemote: (value: MailThreadDetail) => void = () => undefined
    const threadFor = (id: string, text: string): MailThreadDetail => ({ ...detail, id, subject: id === 'thread-2' ? 'Second conversation' : detail.subject, messages: [{ ...detail.messages[0], id: `message-${id}`, threadId: id, text }] })
    api.mail.mail.thread.mockImplementation(((_account: string, id: string, remote?: boolean) => remote
      ? new Promise<MailThreadDetail>((resolve) => { finishRemote = resolve })
      : Promise.resolve(threadFor(id, `Body of ${id}`))) as any)
    renderMail()
    expect(await screen.findByText('Body of thread-1')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Load remote images' }))
    expect(api.mail.mail.thread).toHaveBeenCalledWith('account', 'thread-1', true)
    fireEvent.click(screen.getByText('Second conversation').closest('.message-row')!)
    expect(await screen.findByText('Body of thread-2')).toBeInTheDocument()

    await act(async () => { finishRemote(threadFor('thread-1', 'Remote body of thread-1')) })
    expect(screen.queryByText('Remote body of thread-1')).not.toBeInTheDocument()
    expect(screen.getByText('Body of thread-2')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Second conversation', level: 2 })).toBeInTheDocument()
    // The newly opened conversation still offers its own remote images.
    expect(screen.getByRole('button', { name: 'Load remote images' })).toBeInTheDocument()
  })

  it('keeps the newest draft list when an older draft load finishes late', async () => {
    const user = userEvent.setup()
    let finishFirst: (value: MailDraftRecord[]) => void = () => undefined
    api.mail.drafts.list.mockReset()
    api.mail.drafts.list.mockImplementationOnce(() => new Promise<MailDraftRecord[]>((resolve) => { finishFirst = resolve }))
    api.mail.drafts.list.mockResolvedValue([{ ...localDraft, id: 'draft-new', subject: 'Newest draft' }])
    const onToast = renderMail(); await screen.findByText('Launch & plans')
    await user.click(screen.getByRole('button', { name: 'Drafts' }))
    await waitFor(() => expect(api.mail.drafts.list).toHaveBeenCalledTimes(1))
    await act(async () => { emitMail?.({ type: 'draft-delivery', payload: { id: 'other', status: 'queued' } }) })
    expect(await screen.findByText('Newest draft')).toBeInTheDocument()
    await act(async () => { finishFirst([localDraft]) })
    expect(screen.queryByText('Local draft')).not.toBeInTheDocument()
    expect(screen.getByText('Newest draft')).toBeInTheDocument()
    expect(onToast).not.toHaveBeenCalledWith('Drafts could not be loaded')
  })

  it('reports account-refresh and undo-send failures instead of leaving them unhandled', async () => {
    const user = userEvent.setup(), onToast = renderMail()
    await screen.findByText('Launch & plans')
    await user.click(screen.getByRole('button', { name: /Add mail account/ }))
    api.mail.accounts.list.mockRejectedValueOnce(new Error('Accounts failed'))
    await user.click(screen.getByRole('button', { name: 'Finish account' }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Accounts failed'))
    api.mail.mail.labels.mockRejectedValueOnce('offline')
    await user.click(screen.getByRole('button', { name: 'Finish account' }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('The account was added, but its mail could not be loaded'))
    await user.click(screen.getByRole('button', { name: 'Close setup' }))

    await user.click(within(document.querySelector('.reader-toolbar')!).getByRole('button', { name: 'Reply all' }))
    await user.click(screen.getByRole('button', { name: 'Queue send' }))
    api.mail.drafts.get.mockRejectedValueOnce(new Error('Draft lookup failed'))
    await user.click(screen.getByRole('button', { name: 'Undo Send' }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Draft lookup failed'))
    api.mail.drafts.get.mockRejectedValueOnce('offline')
    await user.click(screen.getByRole('button', { name: 'Undo Send' }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('The send could not be undone'))
    expect(api.mail.drafts.cancelSend).not.toHaveBeenCalled()
    expect(screen.getByText('Message will send shortly')).toBeInTheDocument()
  })

  it('clears the checked conversations after moving them to an inbox tab', async () => {
    const user = userEvent.setup()
    const categories = {
      tabs: vi.fn(async () => ({ tabs: [{ id: 'primary', name: 'Primary', enabled: true, builtIn: true }, { id: 'promotions', name: 'Deals', enabled: true, builtIn: true }] })),
      saveTabs: vi.fn(), rules: vi.fn(async () => []), saveRule: vi.fn(), deleteRule: vi.fn(),
      counts: vi.fn(async () => ({ primary: { unread: 1, total: 2 }, promotions: { unread: 0, total: 0 } })),
      assign: vi.fn(async () => ({ updated: 2, providerOperations: 0 }))
    }
    ;(api.mail as any).categories = categories
    try {
      renderMail()
      await screen.findByRole('tablist', { name: 'Inbox categories' })
      await screen.findByText('Second conversation')
      await user.click(screen.getByRole('button', { name: 'Select visible conversations' }))
      expect(screen.getByText('2 selected')).toBeInTheDocument()
      await user.click(within(document.querySelector('.bulk-mail-toolbar')!).getByRole('button', { name: 'Tab' }))
      const dialog = await screen.findByRole('dialog', { name: /Move to inbox tab/ })
      // A refresh while the dialog is open must not lose track of which conversations it was opened for.
      await act(async () => { emitMail?.({ type: 'mail-changed' }) })
      await user.click(within(dialog).getByRole('radio', { name: 'Deals' }))
      await user.click(within(dialog).getByRole('button', { name: 'Move' }))
      await waitFor(() => expect(categories.assign).toHaveBeenCalledWith({ accountId: 'account', threadIds: ['thread-1', 'thread-2'], category: 'promotions' }))
      await waitFor(() => expect(document.querySelector('.bulk-mail-toolbar')).toBeNull())

      // Moving one unchecked conversation from its context menu leaves the checked ones alone.
      fireEvent.click(document.querySelector('.message-row')!, { ctrlKey: true })
      expect(screen.getByText('1 selected')).toBeInTheDocument()
      fireEvent.contextMenu(screen.getByText('Second conversation').closest('.message-row')!)
      await user.click(await screen.findByRole('menuitem', { name: 'Move to inbox tab…' }))
      const single = await screen.findByRole('dialog', { name: /Move to inbox tab/ })
      await user.click(within(single).getByRole('radio', { name: 'Deals' }))
      await user.click(within(single).getByRole('button', { name: 'Move' }))
      await waitFor(() => expect(categories.assign).toHaveBeenLastCalledWith({ accountId: 'account', threadIds: ['thread-2'], category: 'promotions' }))
      expect(screen.getByText('1 selected')).toBeInTheDocument()
    } finally {
      delete (api.mail as any).categories
    }
  })

  it('searches, applies advanced filters, selects labels and accounts, and clears them', async () => {
    const user = userEvent.setup()
    renderMail(); await screen.findByText('Launch & plans')
    await user.type(screen.getByLabelText('Search mail'), 'launch')
    await waitFor(() => expect(api.mail.mail.list).toHaveBeenCalledWith(expect.objectContaining({ search: 'launch' })))
    await user.click(screen.getByTitle('Advanced search filters')); await user.click(screen.getByRole('button', { name: 'Apply filters' }))
    await waitFor(() => expect(api.mail.mail.list).toHaveBeenCalledWith(expect.objectContaining({ filters: { subject: 'Launch' } })))
    await user.click(within(document.querySelector('.context-sidebar')!).getByRole('button', { name: 'Project' })); await waitFor(() => expect(api.mail.mail.list).toHaveBeenCalledWith(expect.objectContaining({ folder: 'all', accountIds: ['account'], labelId: 'project' })))
    await user.click(screen.getByRole('button', { name: 'Clear mail search' }))
    expect(screen.getByLabelText('Search mail')).toHaveValue('')
    await user.click(screen.getByRole('button', { name: /All accounts/ }))
  })

  it('shows query validation inline without listing, and saves, opens, and deletes saved searches', async () => {
    const user = userEvent.setup()
    const saved: MailSavedSearch = { id: 'saved-1', name: 'Unpaid invoices', query: 'invoice -paid', folder: 'all', accountId: 'account', filters: { unread: true }, createdAt: '2026-08-08T10:00:00Z', updatedAt: '2026-08-08T10:00:00Z' }
    api.mail.savedSearches.list.mockResolvedValue([saved])
    renderMail(); await screen.findByText('Launch & plans')
    const sidebar = within(document.querySelector('.context-sidebar')!)
    await user.click(await sidebar.findByRole('button', { name: 'Unpaid invoices' }))
    await waitFor(() => expect(api.mail.mail.list).toHaveBeenCalledWith(expect.objectContaining({ folder: 'all', accountIds: ['account'], search: 'invoice -paid', filters: { unread: true } })))
    expect(screen.getByLabelText('Search mail')).toHaveValue('invoice -paid')
    expect(sidebar.getByRole('button', { name: 'Unpaid invoices' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Saved as Unpaid invoices' })).toBeInTheDocument()

    api.mail.mail.list.mockClear()
    await user.type(screen.getByLabelText('Search mail'), ' AND')
    expect(await screen.findByRole('alert')).toHaveTextContent('Add a search term after AND')
    expect(api.mail.mail.list).not.toHaveBeenCalledWith(expect.objectContaining({ search: 'invoice -paid AND' }))
    expect(screen.getByRole('button', { name: 'Save search' })).toBeDisabled()
    expect(sidebar.getByRole('button', { name: 'Unpaid invoices' })).toHaveAttribute('aria-pressed', 'false')

    await user.clear(screen.getByLabelText('Search mail'))
    await user.type(screen.getByLabelText('Search mail'), 'from:ada "launch plan"')
    await user.click(screen.getByRole('button', { name: 'Save search' }))
    const dialog = await screen.findByRole('dialog', { name: /Save search/ })
    await user.clear(within(dialog).getByLabelText('Name')); await user.type(within(dialog).getByLabelText('Name'), 'Ada launch')
    await user.click(within(dialog).getByRole('button', { name: 'Save search' }))
    await waitFor(() => expect(api.mail.savedSearches.save).toHaveBeenCalledWith({ name: 'Ada launch', query: 'from:ada "launch plan"', folder: 'all', accountId: 'account', filters: { unread: true } }))
    expect(await sidebar.findByRole('button', { name: 'Ada launch' })).toHaveAttribute('aria-pressed', 'true')

    fireEvent.contextMenu(sidebar.getByRole('button', { name: 'Unpaid invoices' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Delete saved search' }))
    await waitFor(() => expect(api.mail.savedSearches.delete).toHaveBeenCalledWith('saved-1'))
    await waitFor(() => expect(sidebar.queryByRole('button', { name: 'Unpaid invoices' })).not.toBeInTheDocument())
  })

  it('selects conversations with Ctrl-click without opening them and supports range and keyboard selection', async () => {
    renderMail()
    await screen.findByText('Launch & plans')
    const first = document.querySelector('.message-row')!
    const second = screen.getByText('Second conversation').closest('.message-row')!
    expect(document.querySelector('.message-select')).toBeNull()
    const openedThreads = api.mail.mail.thread.mock.calls.length

    fireEvent.click(second, { ctrlKey: true })
    expect(second).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('1 selected')).toBeInTheDocument()
    expect(api.mail.mail.thread).toHaveBeenCalledTimes(openedThreads)
    expect(api.mail.mail.action).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'read', threadIds: ['thread-2'] }))

    fireEvent.click(first, { shiftKey: true })
    expect(screen.getByText('2 selected')).toBeInTheDocument()
    fireEvent.keyDown(first, { key: ' ', ctrlKey: true })
    expect(first).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByText('1 selected')).toBeInTheDocument()
    fireEvent.click(second, { ctrlKey: true })
    expect(document.querySelector('.bulk-mail-toolbar')).toBeNull()

    fireEvent.click(second)
    await waitFor(() => expect(api.mail.mail.thread).toHaveBeenCalledWith('account', 'thread-2'))
  })

  it('runs remappable mail shortcuts on the open or checked conversations, never while typing or in dialogs', async () => {
    const onToast = vi.fn()
    render(<KeymapProvider platform="windows" overrides={{ version: 1, bindings: { 'mail.archive': ['E'], 'mail.reply': [] } }}><ContextMenuProvider><ConnectedMailView onToast={onToast} /></ContextMenuProvider></KeymapProvider>)
    await screen.findByText('Launch & plans')
    const first = document.querySelector('.message-row') as HTMLElement
    fireEvent.click(first)
    await waitFor(() => expect(first).toHaveAttribute('aria-current', 'true'))
    const actions = (action: string) => api.mail.mail.action.mock.calls.filter(([input]: any[]) => input.action === action)
    fireEvent.keyDown(first, { key: 'Delete', code: 'Delete' })
    await waitFor(() => expect(actions('trash')).toEqual([[{ accountId: 'account', threadIds: ['thread-1'], action: 'trash', labelId: undefined }]]))
    // Plain and modified Mail shortcuts are ignored in the search field.
    const search = screen.getByLabelText('Search mail')
    fireEvent.keyDown(search, { key: 'Delete', code: 'Delete' })
    fireEvent.keyDown(search, { key: 'u', code: 'KeyU', ctrlKey: true })
    fireEvent.keyDown(search, { key: 'e', code: 'KeyE' })
    expect(actions('trash')).toHaveLength(1)
    expect(actions('unread')).toHaveLength(0)
    fireEvent.keyDown(document.body, { key: 'u', code: 'KeyU', ctrlKey: true })
    await waitFor(() => expect(actions('unread')).toHaveLength(1))
    // A remapped plain key acts on the checked conversations instead of the open one.
    fireEvent.click(screen.getByText('Second conversation').closest('.message-row')!, { ctrlKey: true })
    fireEvent.keyDown(document.body, { key: 'e', code: 'KeyE' })
    await waitFor(() => expect(actions('archive')).toEqual([[{ accountId: 'account', threadIds: ['thread-2'], action: 'archive' }]]))
    fireEvent.keyDown(document.body, { key: 'e', code: 'KeyE', ctrlKey: true, shiftKey: true })
    fireEvent.keyDown(document.body, { key: 'r', code: 'KeyR', ctrlKey: true })
    expect(screen.queryByRole('dialog', { name: 'Compose mock' })).not.toBeInTheDocument()
    fireEvent.keyDown(document.body, { key: 'R', code: 'KeyR', ctrlKey: true, shiftKey: true })
    const compose = await screen.findByRole('dialog', { name: 'Compose mock' })
    expect(compose).toHaveTextContent('Reply all')
    fireEvent.keyDown(compose, { key: 'Delete', code: 'Delete' })
    expect(actions('trash')).toHaveLength(1)
    expect(actions('archive')).toHaveLength(1)
    fireEvent.contextMenu(first)
    expect(await screen.findByRole('menuitem', { name: 'Archive' })).toHaveAttribute('aria-keyshortcuts', 'E')
    expect(screen.getByRole('menuitem', { name: 'Reply' })).not.toHaveAttribute('aria-keyshortcuts')
    expect(screen.getByRole('menuitem', { name: 'Reply all' })).toHaveAttribute('aria-keyshortcuts', 'Control+Shift+R')
  })

  it('performs bulk actions, move/label organization, snooze, and undo', async () => {
    const user = userEvent.setup(), onToast = renderMail()
    await screen.findByText('Launch & plans')
    await user.click(screen.getByRole('button', { name: 'Select visible conversations' }))
    expect(screen.getByText('2 selected')).toBeInTheDocument()
    await user.click(within(document.querySelector('.bulk-mail-toolbar')!).getByRole('button', { name: 'Archive' }))
    await waitFor(() => expect(screen.getByText(/mail change(?:s)? queued/i)).toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: 'Undo' })); expect(onToast).toHaveBeenCalledWith('Change undone')
    await user.click(screen.getByRole('button', { name: 'Select visible conversations' }))
    await user.click(screen.getByRole('button', { name: 'Move' })); await user.click(screen.getByRole('button', { name: 'Apply organize' }))
    expect(onToast).toHaveBeenCalledWith('2 conversations updated')
    await user.click(screen.getByRole('button', { name: 'Select visible conversations' }))
    await user.click(screen.getByRole('button', { name: 'Snooze' })); await user.click(screen.getByRole('button', { name: 'Apply snooze' }))
    expect(api.mail.mail.snooze).toHaveBeenCalled()
  })

  it('uses conversation context actions, inline expansion, keyboard opening, and the pop-out window', async () => {
    const user = userEvent.setup()
    renderMail(); await screen.findByText('Launch & plans')
    const row = document.querySelector('.message-row') as HTMLElement
    fireEvent.doubleClick(row); expect(api.window.openMessage).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'thread-1' }))
    fireEvent.keyDown(row, { key: 'Enter', shiftKey: true }); expect(api.window.openMessage).toHaveBeenCalledTimes(2)
    await user.click(screen.getByRole('button', { name: /Expand 2 messages/ })); expect(await screen.findByTestId('thread-preview')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Open preview window' })); expect(api.window.openMessage).toHaveBeenCalledWith(expect.objectContaining({ messageId: 'message-1' }))
    fireEvent.contextMenu(row); await user.click(screen.getByRole('menuitem', { name: 'Reply all' }))
    expect(screen.getByRole('dialog', { name: 'Compose mock' })).toHaveTextContent('Reply all')
  })

  it('handles reader tools, message source, attachments, replies, remote images, and undo-send', async () => {
    const user = userEvent.setup(), onToast = renderMail()
    await screen.findByText('report.pdf')
    await user.click(screen.getByTitle('Open')); expect(api.mail.attachments.open).toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Save as' })); expect(onToast).toHaveBeenCalledWith('Saved report.pdf')
    await user.click(screen.getByRole('button', { name: 'Load remote images' })); expect(api.mail.mail.thread).toHaveBeenCalledWith('account', 'thread-1', true)
    await user.click(screen.getByRole('button', { name: 'More message actions' })); await user.click(screen.getByRole('menuitem', { name: 'View message headers' }))
    expect(await screen.findByRole('dialog', { name: 'Source mock' })).toHaveTextContent('headers:Header: value')
    await user.click(within(document.querySelector('.reader-toolbar')!).getByRole('button', { name: 'Reply all' })); await user.click(screen.getByRole('button', { name: 'Queue send' }))
    expect(screen.getByText('Message will send shortly')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Undo Send' })); expect(api.mail.drafts.cancelSend).toHaveBeenCalled()
  })

  it('opens account, rule, setup, settings, storage, sync, pause, and disconnect workflows', async () => {
    const user = userEvent.setup(), onToast = renderMail()
    await screen.findByText('Launch & plans')
    await user.click(screen.getByRole('button', { name: /Add mail account/ })); expect(screen.getByRole('dialog', { name: 'Account setup mock' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Close setup' }))
    await user.click(screen.getByRole('button', { name: /Mail rules/ })); expect(screen.getByRole('dialog', { name: 'Rules mock' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Close rules' }))
    await user.click(screen.getByRole('button', { name: /All attachments/ })); expect(screen.getByRole('dialog', { name: 'Attachments mock' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Close attachments' })); expect(screen.queryByRole('dialog', { name: 'Attachments mock' })).not.toBeInTheDocument()
    await user.click(screen.getByTitle('Settings for me@example.test')); expect(screen.getByRole('dialog', { name: 'Account settings mock' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Close settings' }))
    await user.click(screen.getByRole('button', { name: /Offline storage/ })); expect(onToast).toHaveBeenCalledWith('2 KB stored offline · 4 KB free')
    await user.click(screen.getByRole('button', { name: 'Check for mail' })); expect(api.mail.sync.start).toHaveBeenCalledWith(undefined)
    fireEvent.contextMenu(screen.getByTitle(/me@example.test · gmail/)); await user.click(screen.getByRole('menuitem', { name: 'Disconnect account…' }))
    await waitFor(() => expect(api.mail.accounts.disconnect).toHaveBeenCalledWith('account', 'archive'))
  })

  it('renders local and scheduled drafts and can edit, cancel, and discard them', async () => {
    const user = userEvent.setup(), onToast = renderMail()
    await screen.findByText('Launch & plans')
    await user.click(screen.getByRole('button', { name: /Drafts/ }))
    expect(await screen.findByText('Local draft')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Draft · reader@example.test/ })); expect(screen.getByRole('dialog', { name: 'Compose mock' })).toHaveTextContent('Editing Local draft')
    await user.click(screen.getByRole('button', { name: 'Close compose' }))
    await user.click(screen.getByRole('button', { name: /Scheduled/ }))
    expect(await screen.findByText('Scheduled draft')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Scheduled · reader@example.test/ }))
    expect(await screen.findByRole('dialog', { name: 'Compose mock' })).toHaveTextContent('Editing Scheduled draft')
    await user.click(screen.getByRole('button', { name: 'Close compose' }))
    fireEvent.contextMenu(screen.getByRole('button', { name: /Scheduled · reader@example.test/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Cancel delivery' }))
    expect(onToast).toHaveBeenCalledWith('Scheduled delivery cancelled')
    await user.click(screen.getByRole('button', { name: /Drafts/ }))
    fireEvent.contextMenu(screen.getByRole('button', { name: /Draft · reader@example.test/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Discard draft' }))
    expect(onToast).toHaveBeenCalledWith('Draft discarded')
  })

  it('executes conversation, reader, provider-message, and attachment context actions', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    renderMail(); await screen.findByText('report.pdf')
    const summaryAction = async (name: string) => {
      fireEvent.contextMenu(document.querySelector('.message-row')!)
      await user.click(within(screen.getByRole('menu')).getByText(name))
    }

    await summaryAction('Forward')
    expect(screen.getByRole('dialog', { name: 'Compose mock' })).toHaveTextContent('Forward')
    await user.click(screen.getByRole('button', { name: 'Close compose' }))
    await summaryAction('Mark as important')
    await waitFor(() => expect(api.mail.mail.action).toHaveBeenCalledWith(expect.objectContaining({ action: 'important' })))
    await summaryAction('Remove star')
    await summaryAction('Archive')
    await summaryAction('Move to…')
    expect(screen.getByRole('dialog', { name: 'Organize mock' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Close organize' }))
    await summaryAction('Manage labels…')
    await user.click(screen.getByRole('button', { name: 'Close organize' }))
    await summaryAction('Copy subject')
    expect(writeText).toHaveBeenCalledWith('Launch &amp; plans')

    await user.click(within(screen.getByTestId('accordion-message-1')).getByRole('button', { name: 'Message options' }))
    expect(screen.getByRole('menuitem', { name: 'Snooze…' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'View message headers' })).toBeInTheDocument()
    await user.click(screen.getByRole('menuitem', { name: 'Copy sender address' }))
    expect(writeText).toHaveBeenCalledWith('ada@example.test')
    fireEvent.contextMenu(document.querySelector('.attachment-card')!)
    await user.click(screen.getByRole('menuitem', { name: 'Copy filename' }))
    expect(writeText).toHaveBeenCalledWith('report.pdf')

    await user.click(screen.getByRole('button', { name: 'More message actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Forward' }))
    expect(screen.getByRole('dialog', { name: 'Compose mock' })).toHaveTextContent('Forward')
    await user.click(screen.getByRole('button', { name: 'Close compose' }))
    await user.click(screen.getByRole('button', { name: 'More message actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Copy message ID' }))
    expect(writeText).toHaveBeenCalledWith('<message@example.test>')
  })

  it('covers range selection and the remaining bulk toolbar actions', async () => {
    const user = userEvent.setup()
    renderMail(); await screen.findByText('Launch & plans')
    const rows = document.querySelectorAll('.message-row')
    fireEvent.click(rows[0], { ctrlKey: true })
    fireEvent.click(rows[1], { shiftKey: true })
    expect(screen.getByText('2 selected')).toBeInTheDocument()
    await user.click(screen.getByTitle('Clear selection'))

    const runBulk = async (name: string, action: string) => {
      await user.click(screen.getByRole('button', { name: 'Select visible conversations' }))
      await user.click(within(document.querySelector('.bulk-mail-toolbar')!).getByRole('button', { name }))
      await waitFor(() => expect(api.mail.mail.action).toHaveBeenCalledWith(expect.objectContaining({ action })))
    }
    await runBulk('Read', 'read')
    await runBulk('Star', 'star')
    await runBulk('Trash', 'trash')
    await user.click(screen.getByRole('button', { name: 'Select visible conversations' }))
    await user.click(within(document.querySelector('.bulk-mail-toolbar')!).getByRole('button', { name: 'Labels' }))
    await user.click(screen.getByRole('button', { name: 'Apply organize' }))

    await user.click(screen.getByRole('button', { name: 'Snoozed' }))
    await screen.findByText('Launch & plans')
    await user.click(screen.getByRole('button', { name: 'Select visible conversations' }))
    await user.click(within(document.querySelector('.bulk-mail-toolbar')!).getByRole('button', { name: 'Return now' }))
    await waitFor(() => expect(api.mail.mail.unsnooze).toHaveBeenCalled())
  })

  it('shows sync progress, resumes and pauses accounts, and responds to sync events', async () => {
    const user = userEvent.setup()
    api.mail.sync.progress.mockResolvedValueOnce([{ accountId: 'account', phase: 'paused', completed: 10, total: 20, transferredBytes: 100, message: 'Paused', pausedReason: 'user', updatedAt: new Date().toISOString() }])
    renderMail()
    expect(await screen.findByText(/Paused · 10\/20/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Resume sync' }))
    expect(api.mail.sync.resume).toHaveBeenCalledWith('account')
    emitMail?.({ type: 'sync-progress', payload: { accountId: 'account', phase: 'downloading', completed: 15, total: 20, transferredBytes: 200, message: 'Downloading', updatedAt: new Date().toISOString() } })
    expect(await screen.findByText(/Downloading · 15\/20/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Pause sync' }))
    expect(api.mail.sync.pause).toHaveBeenCalledWith('account')
    emitMail?.({ type: 'sync-progress', payload: { accountId: 'account', phase: 'complete', completed: 20, total: 20, transferredBytes: 300, updatedAt: new Date().toISOString() } })
    await waitFor(() => expect(api.mail.mail.labels).toHaveBeenCalledWith())
    emitMail?.({ type: 'accounts-changed', payload: [account({ email: 'changed@example.test' })] })
    expect(await screen.findByText('changed@example.test')).toBeInTheDocument()
  })

  it('reports recoverable reader, attachment, source, window, action, storage, and sync failures', async () => {
    const user = userEvent.setup(), onToast = renderMail()
    await screen.findByText('report.pdf')
    api.mail.attachments.open.mockResolvedValueOnce({ error: 'Open failed' })
    await user.click(screen.getByTitle('Open'))
    expect(onToast).toHaveBeenCalledWith('Open failed')
    api.mail.attachments.save.mockRejectedValueOnce(new Error('Save failed'))
    await user.click(screen.getByRole('button', { name: 'Save as' }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Save failed'))

    api.mail.mail.thread.mockRejectedValueOnce(new Error('Images failed'))
    await user.click(screen.getByRole('button', { name: 'Load remote images' }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Images failed'))
    api.mail.mail.source.mockRejectedValueOnce(new Error('Source failed'))
    await user.click(screen.getByRole('button', { name: 'More message actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'View message source' }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Source failed'))

    api.window.openMessage.mockRejectedValueOnce(new Error('Window failed'))
    fireEvent.doubleClick(document.querySelector('.message-row')!)
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Window failed'))
    api.mail.mail.action.mockRejectedValueOnce(new Error('Action failed'))
    await user.click(within(document.querySelector('.reader-toolbar')!).getByRole('button', { name: 'Unstar' }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Action failed'))
    api.mail.storage.mockRejectedValueOnce(new Error('Storage failed'))
    await user.click(screen.getByRole('button', { name: /Offline storage/ }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Storage failed'))
    api.mail.sync.start.mockRejectedValueOnce(new Error('Sync failed'))
    await user.click(screen.getByRole('button', { name: 'Check for mail' }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Sync failed'))
  })

  it('offers an infinite-scroll retry and reports undo failures', async () => {
    const user = userEvent.setup(), onToast = renderMail()
    await screen.findByText('Launch & plans')
    api.mail.mail.list.mockRejectedValueOnce(new Error('More failed'))
    observerCallback?.([{ isIntersecting: true }])
    expect(await screen.findByRole('button', { name: /Couldn’t load more/ })).toBeInTheDocument()
    expect(onToast).toHaveBeenCalledWith('More failed')
    api.mail.mail.list.mockImplementation(async (query: any) => query.cursor ? { items: [], total: 2 } : pageResult)
    await user.click(screen.getByRole('button', { name: /Couldn’t load more/ }))

    api.mail.mail.undo.mockRejectedValueOnce(new Error('Undo failed'))
    api.mail.mail.action.mockResolvedValueOnce({ id: 'operation-test', accountId: 'account', kind: 'star', status: 'queued', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), undoUntil: new Date(Date.now() + 60_000).toISOString() })
    await user.click(within(document.querySelector('.reader-toolbar')!).getByRole('button', { name: 'Unstar' }))
    await screen.findByText(/Mail change queued/)
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Undo failed'))
  })

  it('loads another infinite-scroll page and reacts to provider events', async () => {
    const onToast = renderMail(); await screen.findByText('Launch & plans')
    await waitFor(() => expect(observerCallback).toBeDefined())
    observerCallback?.([{ isIntersecting: true }])
    expect(await screen.findByText('Loaded later')).toBeInTheDocument()
    emitMail?.({ type: 'connectivity', payload: { online: false } }); expect(onToast).toHaveBeenCalledWith('Offline — changes will be sent when you reconnect')
    emitMail?.({ type: 'draft-delivery', payload: { id: 'send-1', status: 'sent' } }); expect(onToast).toHaveBeenCalledWith('Message sent')
    emitMail?.({ type: 'operation', payload: { id: 'bad', status: 'failed', error: 'provider rejected' } }); expect(onToast).toHaveBeenCalledWith('provider rejected')
  })

  it('shows onboarding and reports startup, list, thread, attachment, source, and sync failures', async () => {
    const user = userEvent.setup()
    accountsResult = []
    const onboardingToast = renderMail()
    expect(await screen.findByText(/Your inboxes, together/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Add your first account/ })); expect(screen.getByRole('dialog', { name: 'Account setup mock' })).toBeInTheDocument()
    expect(onboardingToast).not.toHaveBeenCalled()
  })

  it('covers inverse conversation states and their reader and context actions', async () => {
    const user = userEvent.setup()
    pageResult = {
      items: [
        summary({ unread: false, starred: false, important: true, trashed: true, snoozedUntil: '2026-08-09T10:00:00Z', labelIds: ['TRASH'], participants: [], senderEmail: '' }),
        summary({ id: 'thread-spam', subject: 'Spam route', labelIds: ['SPAM'], unread: false, starred: false, important: false, messageCount: 1, hasAttachments: false }),
        summary({ id: 'thread-archive', subject: 'Archive route', labelIds: [], unread: false, starred: false, important: false, messageCount: 1, hasAttachments: false })
      ], total: 3
    }
    renderMail()
    await screen.findByRole('heading', { name: 'Launch & plans' })

    await user.click(within(document.querySelector('.reader-toolbar')!).getByTitle('Mark unread'))
    await user.click(within(document.querySelector('.reader-toolbar')!).getByTitle('Star'))
    await user.click(within(document.querySelector('.reader-toolbar')!).getByTitle('Restore from Trash'))
    await waitFor(() => expect(api.mail.mail.action).toHaveBeenCalledWith(expect.objectContaining({ action: 'untrash' })))

    const chooseRowAction = async (subject: string, action: string) => {
      const row = screen.getAllByText(subject).map((item) => item.closest('.message-row')).find(Boolean)!
      fireEvent.contextMenu(row)
      await user.click(within(screen.getByRole('menu')).getByText(action))
    }
    await chooseRowAction('Launch &amp; plans', 'Mark as not important')
    await chooseRowAction('Launch &amp; plans', 'Return to Inbox now')
    await chooseRowAction('Spam route', 'Move to inbox')
    expect(api.mail.mail.action).toHaveBeenCalledWith(expect.objectContaining({ action: 'move', labelId: 'INBOX' }))
    await chooseRowAction('Archive route', 'Move to inbox')
    expect(api.mail.mail.action).toHaveBeenCalledWith(expect.objectContaining({ action: 'unarchive' }))

    await user.click(screen.getByRole('button', { name: 'More message actions' }))
    await user.click(screen.getByText('Mark as not important'))
    await user.click(screen.getByRole('button', { name: 'More message actions' }))
    await user.click(screen.getByText('Return to Inbox now'))
    expect(api.mail.mail.unsnooze).toHaveBeenCalledWith('account', ['thread-1'])
  })

  it('renders queued, sending, failed, empty, and attachment-bearing draft variants', async () => {
    const user = userEvent.setup(), onToast = renderMail()
    const drafts: MailDraftRecord[] = [
      localDraft,
      scheduledDraft,
      { ...localDraft, id: 'queued-1', subject: 'Queued draft', status: 'queued', to: [], text: '', attachmentPaths: ['C:\\tmp\\file.txt'] },
      { ...localDraft, id: 'sending-1', subject: 'Sending draft', status: 'send-pending' },
      { ...localDraft, id: 'failed-1', subject: '', status: 'failed', to: [], text: '', error: 'Provider refused it', attachmentPaths: ['C:\\tmp\\failed.pdf'] }
    ]
    api.mail.drafts.list.mockResolvedValue(drafts)
    await screen.findByText('Launch & plans')
    await user.click(screen.getByRole('button', { name: /Scheduled/ }))
    expect(await screen.findByText('Queued draft')).toBeInTheDocument()
    expect(screen.getByText(/Outbox · No recipients/)).toBeInTheDocument()
    expect(screen.getByText(/Sending shortly/)).toBeInTheDocument()
    expect(screen.getByText('Waiting for connection')).toBeInTheDocument()

    fireEvent.contextMenu(screen.getByText('Queued draft').closest('.message-row')!)
    await user.click(screen.getByRole('menuitem', { name: 'Cancel delivery and edit' }))
    expect(await screen.findByRole('dialog', { name: 'Compose mock' })).toHaveTextContent('Editing Queued draft')
    expect(onToast).toHaveBeenCalledWith('Send undone — message returned to Drafts')
    await user.click(screen.getByRole('button', { name: 'Close compose' }))

    await user.click(screen.getByRole('button', { name: /Drafts/ }))
    expect(await screen.findByText('(No subject)')).toBeInTheDocument()
    expect(screen.getByText('Provider refused it')).toBeInTheDocument()
    expect(screen.getByText('Save failed')).toBeInTheDocument()
    api.mail.drafts.delete.mockResolvedValueOnce({ id: 'failed-1', status: 'discard-queued', updatedAt: new Date().toISOString() })
    fireEvent.contextMenu(screen.getByText('(No subject)').closest('.message-row')!)
    await user.click(screen.getByRole('menuitem', { name: 'Discard draft' }))
    expect(onToast).toHaveBeenCalledWith('Offline — draft will be discarded after reconnecting')
  })

  it('runs folder, label, account, list, setup, and settings context callbacks', async () => {
    const user = userEvent.setup(), onToast = renderMail()
    await screen.findByText('Launch & plans')
    const choose = async (target: Element, label: string) => {
      fireEvent.contextMenu(target)
      await user.click(within(screen.getByRole('menu')).getByText(label))
    }

    await choose(screen.getByRole('button', { name: /All accounts/ }), 'New message')
    await user.click(screen.getByRole('button', { name: 'Close compose' }))
    await choose(within(document.querySelector('.context-sidebar')!).getByRole('button', { name: 'Spam' }), 'Open Spam')
    expect(screen.getByRole('heading', { name: 'Spam' })).toBeInTheDocument()
    await choose(within(document.querySelector('.context-sidebar')!).getByRole('button', { name: 'Project' }), 'Open Project')
    await choose(within(document.querySelector('.context-sidebar')!).getByRole('button', { name: 'Project' }), 'Clear Project filter')

    await choose(document.querySelector('.message-list')!, 'Mark visible conversations as read')
    expect(onToast).toHaveBeenCalledWith('Visible conversations marked as read')
    await user.click(screen.getByRole('button', { name: /Add mail account/ }))
    await user.click(screen.getByRole('button', { name: 'Finish account' }))
    await waitFor(() => expect(api.mail.accounts.list).toHaveBeenCalledTimes(2))

    await user.click(screen.getByTitle('Settings for me@example.test'))
    await user.click(screen.getByRole('button', { name: 'Save account' }))
    expect(screen.getByRole('dialog', { name: 'Account settings mock' })).toHaveTextContent('me@example.test')
    await user.click(screen.getByRole('button', { name: 'Close settings' }))
  })

  it('covers list expansion switching, collapsing, preview selection, and fallback errors', async () => {
    const user = userEvent.setup(), onToast = renderMail()
    await screen.findByText('Launch & plans')
    const firstToggle = screen.getByRole('button', { name: /Expand 2 messages in Launch/ })
    await user.click(firstToggle)
    await user.click(await screen.findByRole('button', { name: 'Select preview message' }))
    await user.click(screen.getByRole('button', { name: /Collapse 2 messages in Launch/ }))

    pageResult = { items: [summary(), summary({ id: 'thread-2', subject: 'Second conversation', messageCount: 2 })], total: 2 }
    await user.click(screen.getByRole('button', { name: 'Check for mail' }))
    emitMail?.({ type: 'mail-changed', payload: { accountId: 'account' } })
    expect(await screen.findByRole('button', { name: /Expand 2 messages in Second conversation/ })).toBeInTheDocument()
    api.mail.mail.thread.mockRejectedValueOnce('offline')
    await user.click(screen.getByRole('button', { name: /Expand 2 messages in Second conversation/ }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Conversation replies could not be loaded'))
  })

  it('uses fallback messages for startup reads, counts, drafts, threads, and provider events', async () => {
    accountsResult = [account()]
    api.mail.mail.unreadCounts.mockRejectedValueOnce('bad counts')
    api.mail.mail.accountUnreadCounts.mockRejectedValueOnce('bad account counts')
    api.mail.mail.thread.mockRejectedValueOnce('bad thread')
    api.mail.drafts.list.mockRejectedValueOnce('bad drafts')
    const onToast = renderMail()
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Unread counts could not be loaded'))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Account unread counts could not be loaded'))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Conversation could not be opened'))
    emitMail?.({ type: 'operation', payload: { id: 'bad', status: 'failed' } })
    emitMail?.({ type: 'draft-delivery', payload: { id: 'bad', status: 'failed' } })
    expect(onToast).toHaveBeenCalledWith('The mail provider rejected the change')
    expect(onToast).toHaveBeenCalledWith('Message could not be sent')
  })

  it('renders archived and syncing account states and exercises disconnect alternatives', async () => {
    const user = userEvent.setup()
    accountsResult = [account({ archived: true, status: 'syncing' })]
    pageResult = { items: [], total: 0 }
    const onToast = renderMail()
    expect(await screen.findByText('Downloading your mailbox')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'New message' })).toBeDisabled()
    expect(screen.getByTitle(/offline archive/)).toHaveTextContent('archive')

    accountsResult = [account()]
    window.confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
    fireEvent.contextMenu(screen.getByTitle(/offline archive/))
    expect(screen.queryByRole('menuitem', { name: 'Disconnect account…' })).not.toBeInTheDocument()
    expect(onToast).not.toHaveBeenCalledWith('Account disconnected')
  })

  it.each([
    ['address and content', ['from', 'to', 'subject', 'attachmentName', 'dateFrom']],
    ['date and state', ['dateTo', 'hasAttachments', 'unread', 'starred', 'important']]
  ] as const)('applies local-draft %s search filters', async (_group, fields) => {
    const user = userEvent.setup()
    renderMail(); await screen.findByText('Launch & plans')
    await user.click(screen.getByRole('button', { name: /Drafts/ }))
    expect(await screen.findByText('Local draft')).toBeInTheDocument()
    await user.type(screen.getByLabelText('Search mail'), 'missing')
    expect(screen.queryByText('Local draft')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Clear mail search' }))
    for (const field of fields) {
      await user.click(screen.getByTitle('Advanced search filters'))
      await user.click(screen.getByRole('button', { name: `Filter draft ${field}` }))
      expect(screen.queryByText('Local draft')).not.toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Clear mail search' }))
      expect(await screen.findByText('Local draft')).toBeInTheDocument()
    }
  }, 15_000) // Five complete filter/reset interactions also run on slower native CI hosts.

  it('renders read-only conversation and menu states for archived accounts', async () => {
    const user = userEvent.setup()
    accountsResult = [account({ archived: true })]
    pageResult = { items: [summary({ draft: true, starred: false, unread: false, important: true, snoozedUntil: '2026-08-09T10:00:00Z' })], total: 1 }
    renderMail()
    await screen.findByRole('heading', { name: 'Launch & plans' })
    expect(within(document.querySelector('.reader-toolbar')!).getByRole('button', { name: 'Reply' })).toBeDisabled()
    expect(document.querySelector('.quick-actions')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reply to provider message' })).not.toBeInTheDocument()
    fireEvent.contextMenu(document.querySelector('.message-row')!)
    expect(screen.getByRole('menuitem', { name: 'Reply' })).toBeDisabled()
    expect(screen.getByRole('menuitem', { name: 'Manage labels…' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'More message actions' }))
    expect(screen.getByRole('menuitem', { name: 'Manage tags / labels…' })).toBeDisabled()
    expect(screen.getByRole('menuitem', { name: 'Return to Inbox now' })).toBeDisabled()
  })

  it('renders progress without account metadata and contains non-Error action failures', async () => {
    api.mail.sync.progress.mockResolvedValueOnce([{ accountId: 'missing', phase: 'downloading', completed: 0, total: 0, transferredBytes: 0, updatedAt: new Date().toISOString() }])
    const user = userEvent.setup(), onToast = renderMail()
    expect(await screen.findByText(/downloading · 0\/0/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Pause sync' })).toBeDisabled()
    await screen.findByText('report.pdf')

    api.window.openMessage.mockRejectedValueOnce('blocked')
    fireEvent.doubleClick(document.querySelector('.message-row')!)
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('The message window could not be opened'))
    api.mail.storage.mockRejectedValueOnce('blocked')
    await user.click(screen.getByRole('button', { name: /Offline storage/ }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Storage information is unavailable'))
    api.mail.sync.start.mockRejectedValueOnce('blocked')
    await user.click(screen.getByRole('button', { name: 'Check for mail' }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Sync could not start'))
    api.mail.mail.source.mockRejectedValueOnce('blocked')
    await user.click(screen.getByRole('button', { name: 'More message actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'View message source' }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('The original message is not available'))
    api.mail.attachments.open.mockRejectedValueOnce('blocked')
    await user.click(screen.getByTitle('Open'))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Attachment could not be opened'))
    api.mail.attachments.save.mockRejectedValueOnce('blocked')
    await user.click(screen.getByRole('button', { name: 'Save as' }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Attachment could not be saved'))
  })

  it('reports startup and initial-list failures with safe fallback messages', async () => {
    api.mail.accounts.list.mockRejectedValueOnce('accounts unavailable')
    const startupToast = renderMail()
    await waitFor(() => expect(startupToast).toHaveBeenCalledWith('Mail could not start'))
  })

  it('reports a non-Error initial mail-list failure', async () => {
    api.mail.mail.list.mockRejectedValue('mail unavailable')
    const onToast = renderMail()
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Mail could not be loaded'))
  })

  it('reports resume and pause failures using the matching action name', async () => {
    const user = userEvent.setup()
    api.mail.sync.progress.mockResolvedValueOnce([{ accountId: 'account', phase: 'paused', completed: 1, total: 2, transferredBytes: 10, updatedAt: new Date().toISOString() }])
    api.mail.sync.resume.mockRejectedValueOnce('resume unavailable')
    const onToast = renderMail()
    await user.click(await screen.findByRole('button', { name: 'Resume sync' }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Sync could not be resumed'))

    emitMail?.({ type: 'sync-progress', payload: { accountId: 'account', phase: 'downloading', completed: 1, total: 2, transferredBytes: 10, updatedAt: new Date().toISOString() } })
    api.mail.sync.pause.mockRejectedValueOnce('pause unavailable')
    await user.click(await screen.findByRole('button', { name: 'Pause sync' }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Sync could not be paused'))
  })

  it('covers delete, cancel, and failed account disconnection choices', async () => {
    const user = userEvent.setup()
    const onToast = renderMail()
    await screen.findByText('Launch & plans')
    const disconnect = async () => {
      fireEvent.contextMenu(screen.getByTitle(/me@example.test · gmail/))
      await user.click(screen.getByRole('menuitem', { name: 'Disconnect account…' }))
    }

    window.confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
    await disconnect()
    await waitFor(() => expect(api.mail.accounts.disconnect).toHaveBeenCalledWith('account', 'delete'))

    window.confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(false)
    await disconnect()
    expect(api.mail.accounts.disconnect).toHaveBeenCalledTimes(1)

    window.confirm = vi.fn(() => true)
    api.mail.accounts.disconnect.mockRejectedValueOnce('disconnect unavailable')
    await disconnect()
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('The account could not be disconnected'))
  })

  it('reports fallback failures for summary composition, bulk changes, drafts, and unsnoozing', async () => {
    const user = userEvent.setup()
    const onToast = renderMail()
    await screen.findByText('Launch & plans')

    api.mail.mail.thread.mockRejectedValueOnce('conversation unavailable')
    fireEvent.contextMenu(screen.getByText('Second conversation').closest('.message-row')!)
    await user.click(screen.getByRole('menuitem', { name: 'Forward' }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Conversation could not be opened'))

    await user.click(screen.getByRole('button', { name: 'Select visible conversations' }))
    await user.click(within(document.querySelector('.bulk-mail-toolbar')!).getByRole('button', { name: 'Move' }))
    api.mail.mail.action.mockRejectedValueOnce('bulk unavailable')
    await user.click(screen.getByRole('button', { name: 'Apply organize' }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('The bulk change could not be queued'))
    await user.click(screen.getByRole('button', { name: 'Close organize' }))

    await user.click(screen.getByRole('button', { name: /Drafts/ }))
    const draftRow = await screen.findByRole('button', { name: /Draft · reader@example.test/ })
    window.confirm = vi.fn(() => false)
    fireEvent.contextMenu(draftRow)
    await user.click(screen.getByRole('menuitem', { name: 'Discard draft' }))
    expect(api.mail.drafts.delete).not.toHaveBeenCalled()

    window.confirm = vi.fn(() => true)
    api.mail.drafts.delete.mockRejectedValueOnce('delete unavailable')
    fireEvent.contextMenu(draftRow)
    await user.click(screen.getByRole('menuitem', { name: 'Discard draft' }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Draft could not be discarded'))

    await user.click(screen.getByRole('button', { name: /Scheduled/ }))
    api.mail.drafts.cancelSend.mockRejectedValueOnce('cancel unavailable')
    fireEvent.contextMenu(await screen.findByRole('button', { name: /Scheduled · reader@example.test/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Cancel delivery' }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('The queued message could not be cancelled'))

    await user.click(screen.getByRole('button', { name: 'Snoozed' }))
    await screen.findByText('Launch & plans')
    await user.click(screen.getByRole('button', { name: 'Select visible conversations' }))
    api.mail.mail.unsnooze.mockRejectedValueOnce('restore unavailable')
    await user.click(within(document.querySelector('.bulk-mail-toolbar')!).getByRole('button', { name: 'Return now' }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('The conversations could not be restored'))
  })

  it('runs saved quick actions from the toolbar, context menu, shortcut, and palette, and undoes newest step first', async () => {
    const user = userEvent.setup()
    const quick: MailQuickAction = { id: 'quick-1', name: 'File it', accountId: 'account', steps: [{ action: 'read' }, { action: 'archive' }], shortcut: 3, showInToolbar: true, createdAt: '2026-08-08T10:00:00Z', updatedAt: '2026-08-08T10:00:00Z' }
    const operation = (id: string, kind: 'read' | 'archive') => ({ id, accountId: 'account', kind, status: 'queued' as const, undoUntil: new Date(Date.now() + 60_000).toISOString() })
    api.mail.quickActions.list.mockResolvedValue([quick])
    api.mail.quickActions.run.mockResolvedValue({ operations: [operation('step-1', 'read'), operation('step-2', 'archive')], updatedThreads: 1, failures: [] })
    const onToast = vi.fn()
    const view = (request = { id: 0, quickActionId: '' }) => <ContextMenuProvider><ConnectedMailView onToast={onToast} quickActionRequest={request} /></ContextMenuProvider>
    const { rerender } = render(view({ id: 4, quickActionId: 'quick-1' }))
    await screen.findByText('Launch & plans')

    await user.click(await screen.findByTitle('Run quick action “File it” (Ctrl+Shift+3)'))
    expect(api.mail.quickActions.run).toHaveBeenCalledTimes(1)
    expect(api.mail.quickActions.run).toHaveBeenCalledWith('quick-1', [{ accountId: 'account', threadIds: ['thread-1'] }])
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('“File it” applied to 1 conversation'))
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(api.mail.mail.undo.mock.calls.map((call) => (call as unknown[])[0])).toEqual(['step-2', 'step-1']))

    const first = document.querySelector('.message-row')!
    const second = screen.getByText('Second conversation').closest('.message-row')!
    fireEvent.click(first, { ctrlKey: true }); fireEvent.click(second, { ctrlKey: true })
    api.mail.quickActions.run.mockResolvedValueOnce({ operations: [operation('step-3', 'read')], updatedThreads: 0, failures: [{ accountId: 'account', threadCount: 2, step: 1, appliedSteps: 1, error: 'Destination missing' }] })
    fireEvent.contextMenu(second)
    await user.click(await screen.findByRole('menuitem', { name: /Quick action: File it/ }))
    await waitFor(() => expect(api.mail.quickActions.run).toHaveBeenLastCalledWith('quick-1', [{ accountId: 'account', threadIds: ['thread-1', 'thread-2'] }]))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('2 conversations in me@example.test partly updated, step 2 failed after 1 step (Undo reverts them): Destination missing'))
    await waitFor(() => expect(document.querySelector('.bulk-mail-toolbar')).toBeNull())

    fireEvent.keyDown(window, { key: '#', code: 'Digit3', ctrlKey: true, shiftKey: true })
    await waitFor(() => expect(api.mail.quickActions.run).toHaveBeenCalledTimes(3))
    fireEvent.keyDown(screen.getByLabelText('Search mail'), { key: '#', code: 'Digit3', ctrlKey: true, shiftKey: true })
    rerender(view({ id: 5, quickActionId: 'quick-1' }))
    await waitFor(() => expect(api.mail.quickActions.run).toHaveBeenCalledTimes(4))
    rerender(view({ id: 6, quickActionId: 'deleted' }))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('That quick action no longer exists'))
    expect(api.mail.quickActions.run).toHaveBeenCalledTimes(4)
  })

  it('creates a quick action with ordered, account-specific steps from the sidebar manager', async () => {
    const user = userEvent.setup()
    renderMail(); await screen.findByText('Launch & plans')
    await user.click(within(document.querySelector('.context-sidebar')!).getByRole('button', { name: 'Quick actions' }))
    const dialog = await screen.findByRole('dialog', { name: /Quick actions/ })
    await user.click(within(dialog).getByRole('button', { name: 'New quick action' }))
    await user.type(within(dialog).getByLabelText('Name'), 'Project done')
    await user.selectOptions(within(dialog).getByLabelText('Account'), 'account')
    await user.click(within(dialog).getByRole('button', { name: 'Add step' }))
    await user.selectOptions(within(dialog).getByLabelText('Step 2'), 'label')
    await user.selectOptions(within(dialog).getByLabelText('Step 2 destination'), 'project')
    await user.click(within(dialog).getByRole('button', { name: 'Move step 2 up' }))
    await user.selectOptions(within(dialog).getByLabelText('Keyboard shortcut'), '2')
    await user.click(within(dialog).getByRole('button', { name: 'Save quick action' }))
    await waitFor(() => expect(api.mail.quickActions.save).toHaveBeenCalledWith({ name: 'Project done', accountId: 'account', steps: [{ action: 'label', labelId: 'project' }, { action: 'read' }], shortcut: 2, showInToolbar: true }))
    expect(await within(dialog).findByText('Apply label: Project → Mark as read')).toBeInTheDocument()
  })

  it('splits only the Inbox into category tabs with unread counts, keyboard switching, and reassignment', async () => {
    const user = userEvent.setup()
    const tabsConfig = { tabs: [
      { id: 'primary', name: 'Primary', enabled: true, builtIn: true }, { id: 'social', name: 'Social', enabled: true, builtIn: true },
      { id: 'promotions', name: 'Deals', enabled: true, builtIn: true }, { id: 'updates', name: 'Updates', enabled: false, builtIn: true }, { id: 'forums', name: 'Forums', enabled: false, builtIn: true }
    ] }
    const categories = {
      tabs: vi.fn(async () => tabsConfig), saveTabs: vi.fn(), rules: vi.fn(async () => []), saveRule: vi.fn(), deleteRule: vi.fn(),
      counts: vi.fn(async () => ({ primary: { unread: 2, total: 3 }, social: { unread: 0, total: 1 }, promotions: { unread: 5, total: 8 } })),
      assign: vi.fn(async () => ({ updated: 1, providerOperations: 2 }))
    }
    pageResult = { items: [summary({ pinned: true, pinnedAt: '2026-08-09T00:00:00Z', category: 'primary', categorySource: 'heuristic' }), summary({ id: 'thread-2', subject: 'Second conversation', category: 'primary' })], total: 2 }
    ;(api.mail as any).categories = categories
    try {
      const onToast = renderMail()
      const tablist = await screen.findByRole('tablist', { name: 'Inbox categories' })
      expect(within(tablist).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Primary2', 'Social', 'Deals5'])
      await waitFor(() => expect(api.mail.mail.list).toHaveBeenLastCalledWith(expect.objectContaining({ folder: 'inbox', category: 'primary' })))
      expect(categories.counts).toHaveBeenCalledWith(undefined)
      expect(document.getElementById('mail-message-list')).toHaveAttribute('role', 'tabpanel')
      // Pinned conversations still lead the tab's list.
      expect(screen.getAllByRole('heading', { level: 2 })[0]).toHaveTextContent('Pinned')

      await user.click(within(tablist).getByRole('tab', { name: /Social/ }))
      await waitFor(() => expect(api.mail.mail.list).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'social' })))
      fireEvent.keyDown(window, { key: 'ArrowRight', altKey: true })
      await waitFor(() => expect(api.mail.mail.list).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'promotions' })))
      fireEvent.keyDown(within(tablist).getByRole('tab', { name: /Deals/ }), { key: 'Home' })
      await waitFor(() => expect(api.mail.mail.list).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'primary' })))

      fireEvent.contextMenu(screen.getByText('Second conversation').closest('.message-row')!)
      await user.click(await screen.findByRole('menuitem', { name: 'Move to inbox tab…' }))
      const dialog = await screen.findByRole('dialog', { name: /Move to inbox tab/ })
      await user.click(within(dialog).getByRole('radio', { name: 'Deals' }))
      categories.counts.mockClear()
      await user.click(within(dialog).getByRole('button', { name: 'Move' }))
      await waitFor(() => expect(categories.assign).toHaveBeenCalledWith({ accountId: 'account', threadIds: ['thread-2'], category: 'promotions' }))
      expect(onToast).toHaveBeenCalledWith('Moved to Deals and updated on the server')
      // Counts reload after a reassignment, and tabs disappear outside the Inbox.
      await waitFor(() => expect(categories.counts).toHaveBeenCalled())
      await user.click(screen.getByRole('button', { name: 'Starred 1 unread conversation' }))
      await waitFor(() => expect(screen.queryByRole('tablist', { name: 'Inbox categories' })).toBeNull())
      expect(api.mail.mail.list).toHaveBeenLastCalledWith(expect.objectContaining({ folder: 'starred', category: undefined }))
    } finally {
      delete (api.mail as any).categories
    }
  })

  it('pins and unpins from the context menu, bulk toolbar, reader, and palette, under a Pinned heading with undo', async () => {
    const user = userEvent.setup()
    pageResult = { items: [summary({ pinned: true, pinnedAt: '2026-08-09T00:00:00Z' }), summary({ id: 'thread-2', subject: 'Second conversation', participants: ['Grace'], lastDate: '2026-08-07T10:00:00Z', unread: false, starred: false, labelIds: ['INBOX'], messageCount: 1 })], total: 2 }
    api.mail.mail.action.mockImplementation(async (input: any) => ({ id: `operation-${input.action}`, accountId: input.accountId, kind: input.action, status: input.action === 'pin' || input.action === 'unpin' ? 'succeeded' : 'queued', createdAt: '', updatedAt: '', undoUntil: new Date(Date.now() + 60_000).toISOString() }))
    const onToast = vi.fn()
    const view = (request = { id: 0, action: 'pin' as 'pin' | 'unpin' }) => <ContextMenuProvider><ConnectedMailView onToast={onToast} pinRequest={request} /></ContextMenuProvider>
    const { rerender } = render(view({ id: 3, action: 'pin' }))
    await screen.findByText('Launch & plans')
    // A request issued before mounting is not replayed.
    expect(api.mail.mail.action).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'pin' }))
    const headings = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent?.trim())
    expect(headings.slice(0, 2)).toEqual(['Pinned', formatMailDateHeading('2026-08-07T10:00:00Z')])
    const first = document.querySelector('.message-row')!
    expect(first).toHaveClass('pinned')

    fireEvent.contextMenu(first)
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Unpin conversation' }))
    expect(api.mail.mail.action).toHaveBeenCalledWith({ accountId: 'account', threadIds: ['thread-1'], action: 'unpin' })
    // Pins succeed immediately; the success event must not withdraw the undo offer.
    act(() => emitMail?.({ type: 'operation', payload: { id: 'operation-unpin', accountId: 'account', kind: 'unpin', status: 'succeeded' } }))
    expect(screen.getByText('Unpinned')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    expect(api.mail.mail.undo).toHaveBeenCalledWith('operation-unpin')

    fireEvent.contextMenu(screen.getByText('Second conversation').closest('.message-row')!)
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Pin to top' }))
    expect(api.mail.mail.action).toHaveBeenCalledWith({ accountId: 'account', threadIds: ['thread-2'], action: 'pin' })
    expect(await screen.findByText('Pinned to the top of the list')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Select visible conversations' }))
    await user.click(within(document.querySelector('.bulk-mail-toolbar')!).getByRole('button', { name: 'Pin' }))
    expect(api.mail.mail.action).toHaveBeenCalledWith({ accountId: 'account', threadIds: ['thread-1', 'thread-2'], action: 'pin' })
    await waitFor(() => expect(document.querySelector('.bulk-mail-toolbar')).toBeNull())

    await user.click(await screen.findByTitle('Unpin conversation'))
    expect(api.mail.mail.action).toHaveBeenLastCalledWith({ accountId: 'account', threadIds: ['thread-1'], action: 'unpin' })
    api.mail.mail.action.mockClear()
    rerender(view({ id: 4, action: 'pin' }))
    await waitFor(() => expect(api.mail.mail.action).toHaveBeenCalledWith({ accountId: 'account', threadIds: ['thread-1'], action: 'pin' }))
  })

  it('adds folders to Favorites from the folder context menu and opens, reorders, and removes them without deleting folders', async () => {
    const user = userEvent.setup()
    accountsResult = [account(), account({ id: 'imap', provider: 'imap', email: 'me@imap.test' })]
    api.mail.mail.labels.mockResolvedValue([
      { accountId: 'account', id: 'project', name: 'Project', type: 'user' },
      ...Array.from({ length: 13 }, (_, index) => ({ accountId: 'imap', id: `folder:Project/${index + 1}`, name: `Project/${index + 1}`, type: 'user' as const, parentId: 'folder:Project' })),
      { accountId: 'imap', id: 'folder:Project', name: 'Project', type: 'user' }
    ] as any)
    let preferences: any = { favorites: [], appearance: [] }
    const folderPreferences = {
      get: vi.fn(async () => preferences),
      addFavorite: vi.fn(async (accountId: string, labelId: string) => {
        preferences = { ...preferences, favorites: [...preferences.favorites, { accountId, labelId, position: preferences.favorites.length, lastKnownName: labelId, addedAt: '2026-10-01T00:00:00Z' }] }
        return preferences
      }),
      removeFavorite: vi.fn(async (accountId: string, labelId: string) => {
        preferences = { ...preferences, favorites: preferences.favorites.filter((item: any) => item.accountId !== accountId || item.labelId !== labelId) }
        return preferences
      }),
      reorderFavorites: vi.fn(async (order: any[]) => {
        preferences = { ...preferences, favorites: order.map((item, position) => ({ ...preferences.favorites.find((other: any) => other.accountId === item.accountId && other.labelId === item.labelId), position })) }
        return preferences
      }),
      setFavoriteAlias: vi.fn(async () => preferences),
      setAppearance: vi.fn(async () => preferences)
    }
    Object.defineProperty(window, 'aerio', { configurable: true, value: { ...api, mail: { ...api.mail, folderPreferences } } })
    renderMail(); await screen.findByText('Launch & plans')
    const sidebar = within(document.querySelector('.context-sidebar')!)
    // The full tree, not just the first twelve labels, with a filter for large trees.
    expect(await sidebar.findByRole('button', { name: '13' })).toBeInTheDocument()
    expect(sidebar.getByLabelText('Filter folders')).toBeInTheDocument()

    const choose = async (target: Element, label: string) => {
      fireEvent.contextMenu(target)
      await user.click(within(screen.getByRole('menu')).getByText(label))
    }
    const gmailTree = within(sidebar.getByRole('tree', { name: 'Folders in me@example.test' }))
    const imapTree = within(sidebar.getByRole('tree', { name: 'Folders in me@imap.test' }))
    await choose(gmailTree.getByRole('button', { name: 'Project' }), 'Add to Favorites')
    await choose(imapTree.getByRole('button', { name: 'Project' }), 'Add to Favorites')
    expect(folderPreferences.addFavorite).toHaveBeenCalledWith('account', 'project')
    expect(folderPreferences.addFavorite).toHaveBeenCalledWith('imap', 'folder:Project')
    const favorites = within(await sidebar.findByRole('group', { name: 'Favorites' }))
    await waitFor(() => expect(favorites.getAllByRole('button').map((button) => button.textContent)).toEqual(['Project me@example.test', 'Project me@imap.test']))

    await user.click(favorites.getAllByRole('button')[1])
    await waitFor(() => expect(api.mail.mail.list).toHaveBeenCalledWith(expect.objectContaining({ accountIds: ['imap'], labelId: 'folder:Project' })))
    await choose(favorites.getAllByRole('button')[1], 'Move up')
    expect(folderPreferences.reorderFavorites).toHaveBeenCalledWith([{ accountId: 'imap', labelId: 'folder:Project' }, { accountId: 'account', labelId: 'project' }])
    await waitFor(() => expect(favorites.getAllByRole('button')[0]).toHaveTextContent('me@imap.test'))
    await choose(favorites.getAllByRole('button')[0], 'Remove from Favorites')
    expect(folderPreferences.removeFavorite).toHaveBeenCalledWith('imap', 'folder:Project')
    await waitFor(() => expect(favorites.getAllByRole('button')).toHaveLength(1))
    expect(imapTree.getByRole('button', { name: 'Project' })).toBeInTheDocument()
  })
  it('loads a persisted unified view before querying and keeps search, pagination, drafts and actions inside its accounts', async () => {
    const user = userEvent.setup()
    accountsResult = [account(), account({ id: 'other', email: 'other@example.test' })]
    pageResult = { ...initialPage, items: [...initialPage.items, summary({ accountId: 'other', id: 'foreign', subject: 'Excluded account message' })] }
    let resolveSnapshot!: (snapshot: any) => void
    const snapshot = { selectedId: 'work', views: [{ id: 'work', name: 'Work accounts', accountIds: ['account'], folderAccountIds: { sent: [] } }] }
    const unifiedViews = { snapshot: vi.fn(() => new Promise((resolve) => { resolveSnapshot = resolve })), onChanged: vi.fn(() => () => {}), select: vi.fn(async (id?: string) => ({ ...snapshot, selectedId: id })), save: vi.fn(), remove: vi.fn() }
    ;(api.mail as any).unifiedViews = unifiedViews
    renderMail()
    await waitFor(() => expect(api.mail.accounts.list).toHaveBeenCalled())
    expect(api.mail.mail.list).not.toHaveBeenCalled()
    await act(async () => resolveSnapshot(snapshot))
    await screen.findByRole('heading', { name: 'Inbox · Work accounts' })
    await screen.findByText('Launch & plans')
    expect(screen.queryByText('Excluded account message')).not.toBeInTheDocument()
    expect(api.mail.mail.list.mock.calls.every(([query]) => JSON.stringify(query.accountIds) === '["account"]')).toBe(true)
    await user.click(within(document.querySelector('.context-sidebar')!).getByRole('button', { name: 'Drafts' }))
    await waitFor(() => expect(api.mail.drafts.list).toHaveBeenCalledWith(['account']))
    await user.click(within(document.querySelector('.context-sidebar')!).getByRole('button', { name: /Inbox/ }))
    expect(api.mail.mail.unreadCounts).toHaveBeenCalledWith([])
    await user.type(screen.getByLabelText('Search mail'), 'launch')
    await waitFor(() => expect(api.mail.mail.list).toHaveBeenCalledWith(expect.objectContaining({ accountIds: ['account'], search: 'launch' })))
    await act(async () => observerCallback?.([{ isIntersecting: true }]))
    await waitFor(() => expect(api.mail.mail.list).toHaveBeenCalledWith(expect.objectContaining({ accountIds: ['account'], search: 'launch', cursor: 'next' })))
    expect(api.mail.mail.action.mock.calls.every(([input]) => input.accountId === 'account')).toBe(true)
    await user.click(within(document.querySelector('.context-sidebar')!).getByRole('button', { name: 'Sent' }))
    await waitFor(() => expect(api.mail.mail.list).toHaveBeenCalledWith(expect.objectContaining({ folder: 'sent', accountIds: [] })))
    expect(document.querySelectorAll('.message-row')).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: /All accounts/ }))
    await waitFor(() => expect(unifiedViews.select).toHaveBeenCalledWith(undefined))
    await waitFor(() => expect(api.mail.mail.list).toHaveBeenCalledWith(expect.objectContaining({ accountIds: undefined })))
  })

  it('shows the verified provider pin scope without conflating it with stars', async () => {
    const reason = 'Pins sync between Aerio installations using the IMAP $AerioPinned keyword. Other mail clients may not recognize it.'
    pageResult = { items: [summary({ pinned: true, starred: false, pinSync: { mode: 'imap-keyword', reason } })], total: 1 }
    renderMail()
    expect(await screen.findByText(reason)).toBeInTheDocument()
    expect(screen.getByTitle('Unpin conversation')).toBeInTheDocument()
  })

})

describe('ConnectedMailView composer host and keep-mounted contract', () => {
  it('renders the composer and Undo Send into the host, reports when it must stay mounted, and turns shortcuts off while inactive', async () => {
    const user = userEvent.setup()
    const host = document.createElement('div')
    document.body.append(host)
    const keep = vi.fn()
    const onToast = vi.fn()
    const ui = (active: boolean) => <ContextMenuProvider><ConnectedMailView onToast={onToast} active={active} composerHost={host} onKeepMountedChange={keep} /></ContextMenuProvider>
    const view = render(ui(true))
    await screen.findByText('Launch & plans')
    await waitFor(() => expect(document.querySelector('.message-row')).toHaveAttribute('aria-current', 'true'))
    expect(keep).toHaveBeenLastCalledWith(false)

    await user.click(screen.getByRole('button', { name: 'New message' }))
    const compose = await screen.findByRole('dialog', { name: 'Compose mock' })
    expect(host).toContainElement(compose)
    expect(document.querySelector('.mail-workspace')).not.toContainElement(compose)
    expect(keep).toHaveBeenLastCalledWith(true)

    // Hidden behind another module: the same composer stays where it is and Mail shortcuts do nothing.
    view.rerender(ui(false))
    expect(screen.getByRole('dialog', { name: 'Compose mock' })).toBe(compose)
    const trashed = () => api.mail.mail.action.mock.calls.filter(([input]: any[]) => input.action === 'trash').length
    fireEvent.keyDown(document.body, { key: 'Delete', code: 'Delete' })
    await act(async () => { await Promise.resolve() })
    expect(trashed()).toBe(0)

    // A send queued from there offers Undo Send next to the composer, and still counts as a reason to stay mounted.
    await user.click(screen.getByRole('button', { name: 'Queue send' }))
    expect(within(host).getByText('Message will send shortly')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Close compose' }))
    expect(screen.queryByRole('dialog', { name: 'Compose mock' })).not.toBeInTheDocument()
    expect(keep).toHaveBeenLastCalledWith(true)
    await user.click(within(host).getByRole('button', { name: 'Dismiss' }))
    expect(keep).toHaveBeenLastCalledWith(false)

    // Active again: shortcuts work, and Undo Send is back inside the view.
    view.rerender(ui(true))
    fireEvent.keyDown(document.body, { key: 'Delete', code: 'Delete' })
    await waitFor(() => expect(trashed()).toBe(1))
    keep.mockClear()
    view.unmount()
    expect(keep).toHaveBeenCalledWith(false)
    host.remove()
  })
})

describe('ConnectedMailView conversation list windowing', () => {
  const ROW = 64
  const HEADING = 32
  // Ten conversations a day, so the list has a date heading every ten rows.
  const bulk = (count: number, perDay = 10) => Array.from({ length: count }, (_, index) => summary({ id: `bulk-${index}`, subject: `Bulk ${index}`, unread: false, messageCount: 1, lastDate: new Date(Date.UTC(2026, 6, 30 - Math.floor(index / perDay), 12)).toISOString() }))
  const serveAll = (items: any[]) => api.mail.mail.list.mockImplementation(async () => ({ items, total: items.length }))
  const rows = () => [...document.querySelectorAll<HTMLElement>('.message-row')]
  const subjects = () => rows().map((row) => row.querySelector('.message-subject')!.textContent)
  const row = (index: number) => screen.queryByText(`Bulk ${index}`, { selector: '.message-subject' })?.closest<HTMLElement>('.message-row') ?? null
  const spacerHeight = () => [...document.querySelectorAll<HTMLElement>('.message-list-spacer')].reduce((total, spacer) => total + Number.parseFloat(spacer.style.height), 0)
  const list = () => document.querySelector<HTMLElement>('.message-list')!
  const scrollTo = (top: number) => act(() => { list().scrollTop = top; fireEvent.scroll(list()) })
  /** Offset of conversation `index` in a list where nothing has been measured: rows and headings at their estimates. */
  const offsetOf = (index: number) => index * ROW + (Math.floor(index / 10) + 1) * HEADING
  let restore: Array<() => void> = []

  /** jsdom has no layout: give the list a viewport, and place the rows container according to the list's scrollTop. */
  const stubLayout = (viewport: number) => {
    const height = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) { return this.classList.contains('message-list') ? viewport : 0 })
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const top = this.classList.contains('message-list-rows') ? -(this.parentElement?.scrollTop ?? 0) : 0
      return { top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top, toJSON: () => ({}) } as DOMRect
    })
    restore.push(() => height.mockRestore(), () => rect.mockRestore())
  }

  afterEach(() => { for (const undo of restore) undo(); restore = [] })

  it('renders every loaded row when the viewport cannot be measured', async () => {
    serveAll(bulk(120))
    renderMail(); await screen.findByText('Bulk 0')
    expect(rows()).toHaveLength(120)
    expect(document.querySelector('.message-list-spacer')).toBeNull()
    expect(document.querySelectorAll('.mail-date-group')).toHaveLength(12)
  })

  it('mounts only the rows around the viewport and keeps the scroll height with spacers', async () => {
    stubLayout(640)
    serveAll(bulk(300))
    renderMail(); await screen.findByText('Bulk 0')
    // 640px shows the first heading and ten 64px rows; ten more entries (rows and headings) are kept ready below.
    await waitFor(() => expect(rows().length).toBeLessThan(40))
    expect(rows()).toHaveLength(19)
    expect(document.querySelectorAll('.mail-date-group')).toHaveLength(2)
    expect(subjects()[0]).toBe('Bulk 0')
    expect(row(200)).toBeNull()
    // Mounted rows are a contiguous run from the top, in order.
    expect(subjects()).toEqual(rows().map((_, index) => `Bulk ${index}`))
    // The spacer stands in for exactly the rows and headings that are not mounted.
    const headings = document.querySelectorAll('.mail-date-group').length
    expect(spacerHeight()).toBe(300 * ROW + 30 * HEADING - rows().length * ROW - headings * HEADING)
    // Rows say where they are in the whole list, because their neighbours may not exist in the DOM.
    const listbox = screen.getByRole('list', { name: 'Conversations' })
    const items = within(listbox).getAllByRole('listitem')
    expect(items).toHaveLength(rows().length)
    expect(items[0]).toHaveAttribute('aria-setsize', '300')
    expect(items[0]).toHaveAttribute('aria-posinset', '1')
    expect(items.at(-1)).toHaveAttribute('aria-posinset', String(rows().length))
  })

  it('moves the window when the list scrolls, keeping the open conversation and the current date heading mounted', async () => {
    stubLayout(640)
    const items = bulk(300)
    serveAll(items)
    renderMail(); await screen.findByText('Bulk 0')
    await waitFor(() => expect(rows().length).toBeLessThan(40))
    await waitFor(() => expect(row(0)).toHaveAttribute('aria-current', 'true'))

    scrollTo(offsetOf(150))
    expect(row(150)).not.toBeNull()
    expect(row(155)).not.toBeNull()
    expect(row(141)).not.toBeNull()
    expect(row(20)).toBeNull()
    expect(row(190)).toBeNull()
    expect(rows().length).toBeLessThan(40)
    expect(row(150)!.closest('[role="listitem"]')).toHaveAttribute('aria-posinset', '151')
    // The open conversation is far above the window but still in the DOM, in order, and still marked current.
    expect(row(0)).toHaveAttribute('aria-current', 'true')
    expect(subjects()[0]).toBe('Bulk 0')
    // The heading of the group at the top of the viewport exists so it can stay stuck there.
    expect(screen.getByText(formatMailDateHeading(items[150].lastDate), { selector: '.mail-date-group span' })).toBeInTheDocument()
    // Scroll height is unchanged: spacers cover everything that is not mounted.
    const headings = document.querySelectorAll('.mail-date-group').length
    expect(spacerHeight()).toBe(300 * ROW + 30 * HEADING - rows().length * ROW - headings * HEADING)

    // Opening a conversation in the new window makes that one the pinned row instead.
    fireEvent.click(row(152)!)
    await waitFor(() => expect(row(152)).toHaveAttribute('aria-current', 'true'))
    expect(row(0)).toBeNull()
    scrollTo(0)
    expect(row(5)).not.toBeNull()
    expect(row(150)).toBeNull()
    expect(row(152)).toHaveAttribute('aria-current', 'true')
    expect(subjects().at(-1)).toBe('Bulk 152')
  })

  it('keeps the heading of a long date group mounted while its conversations are on screen', async () => {
    stubLayout(640)
    // Forty conversations a day: deep inside a group, its heading is far outside the window.
    const items = bulk(200, 40)
    serveAll(items)
    renderMail(); await screen.findByText('Bulk 0')
    await waitFor(() => expect(rows().length).toBeLessThan(40))
    // Conversation 110 is the 31st of the third day; three headings precede it.
    scrollTo(110 * ROW + 3 * HEADING)
    expect(row(110)).not.toBeNull()
    expect(row(99)).toBeNull()
    const heading = screen.getByText(formatMailDateHeading(items[110].lastDate), { selector: '.mail-date-group span' }).closest('.mail-date-group')!
    // It sits at its real position: a spacer for the earlier days above it, a spacer for the rest of its day below.
    expect(heading.previousElementSibling).toHaveClass('message-list-spacer')
    expect(heading.nextElementSibling).toHaveClass('message-list-spacer')
    // Above it: conversations 1-79 and the second day's heading (conversation 0 is open, so it is mounted too).
    expect((heading.previousElementSibling as HTMLElement).style.height).toBe(`${79 * ROW + HEADING}px`)
    expect((heading.nextElementSibling as HTMLElement).style.height).toBe(`${(110 - 80 - 10) * ROW}px`)
    // Headings of days that are not on screen are not kept.
    expect(screen.queryByText(formatMailDateHeading(items[50].lastDate), { selector: '.mail-date-group span' })).toBeNull()
  })

  it('never unmounts the row that has keyboard focus', async () => {
    stubLayout(640)
    serveAll(bulk(300))
    renderMail(); await screen.findByText('Bulk 0')
    await waitFor(() => expect(rows().length).toBeLessThan(40))
    const focused = row(7)!
    act(() => focused.focus())
    expect(document.activeElement).toBe(focused)

    scrollTo(offsetOf(200))
    expect(row(200)).not.toBeNull()
    expect(row(12)).toBeNull()
    expect(row(7)).toBe(focused)
    expect(document.activeElement).toBe(focused)
    // Its keyboard commands still work from there.
    fireEvent.keyDown(focused, { key: 'Enter' })
    await waitFor(() => expect(focused).toHaveAttribute('aria-current', 'true'))

    // Once focus leaves the list and another conversation is open, the row is released like any other.
    act(() => screen.getByLabelText('Search mail').focus())
    fireEvent.click(row(201)!)
    await waitFor(() => expect(row(201)).toHaveAttribute('aria-current', 'true'))
    scrollTo(offsetOf(210))
    expect(row(7)).toBeNull()
  })

  it('selects a range across rows that are not mounted, and opens context menus on windowed rows', async () => {
    stubLayout(640)
    serveAll(bulk(300))
    renderMail(); await screen.findByText('Bulk 0')
    await waitFor(() => expect(rows().length).toBeLessThan(40))
    fireEvent.click(row(2)!, { ctrlKey: true })
    expect(row(2)).toHaveAttribute('aria-pressed', 'true')
    scrollTo(offsetOf(150))
    expect(row(2)).toBeNull()
    fireEvent.click(row(151)!, { shiftKey: true })
    expect(await screen.findByText('150 selected')).toBeInTheDocument()
    expect(row(145)).toHaveAttribute('aria-pressed', 'true')
    expect(row(152)).toHaveAttribute('aria-pressed', 'false')
    fireEvent.contextMenu(row(151)!)
    expect(await screen.findByRole('menuitem', { name: 'Open conversation' })).toBeInTheDocument()
  })

  it('keeps loading further pages from the sentinel after the windowed rows', async () => {
    stubLayout(640)
    const all = bulk(120)
    api.mail.mail.list.mockImplementation(async (query: any) => {
      const start = query.cursor ? Number(query.cursor) : 0
      const end = start + query.pageSize
      return { items: all.slice(start, end), total: all.length, nextCursor: end < all.length ? String(end) : undefined }
    })
    renderMail(); await screen.findByText('Bulk 0')
    await waitFor(() => expect(rows().length).toBeLessThan(40))
    const sentinel = document.querySelector('.mail-scroll-sentinel')!
    // The sentinel follows the rows container (and its bottom spacer), so it is reached only at the true end.
    expect(sentinel.previousElementSibling).toHaveClass('message-list-rows')
    await waitFor(() => expect(observerCallback).toBeDefined())
    await act(async () => { observerCallback?.([{ isIntersecting: true }]) })
    await waitFor(() => expect(api.mail.mail.list).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: '50', pageSize: 50 })))
    // The new page lengthened the list without mounting it.
    await waitFor(() => expect(spacerHeight()).toBeGreaterThan(60 * ROW))
    expect(rows().length).toBeLessThan(40)
    scrollTo(offsetOf(95))
    expect(row(95)).not.toBeNull()
  })

  it('replaces height estimates with measured heights', async () => {
    stubLayout(640)
    const observers: Array<{ callback: (entries: any[]) => void; targets: Set<Element> }> = []
    Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: class {
      private readonly record: { callback: (entries: any[]) => void; targets: Set<Element> }
      constructor(callback: (entries: any[]) => void) { this.record = { callback, targets: new Set() }; observers.push(this.record) }
      observe(target: Element) { this.record.targets.add(target) }
      unobserve(target: Element) { this.record.targets.delete(target) }
      disconnect() { this.record.targets.clear() }
    } })
    restore.push(() => { delete (globalThis as any).ResizeObserver })
    serveAll(bulk(300))
    renderMail(); await screen.findByText('Bulk 0')
    await waitFor(() => expect(rows().length).toBeLessThan(40))
    const before = rows().length
    const estimated = spacerHeight()
    // Every mounted row turns out to be twice as tall as the estimate.
    act(() => {
      for (const observer of observers) {
        const entries = [...observer.targets].filter((target) => target.classList.contains('message-thread-stack')).map((target) => ({ target, borderBoxSize: [{ blockSize: 2 * ROW }] }))
        if (entries.length) observer.callback(entries)
      }
    })
    // Fewer rows fit the viewport, and unmeasured rows are now assumed to be as tall as the measured ones.
    expect(rows().length).toBeLessThan(before)
    expect(rows().length).toBeGreaterThanOrEqual(10)
    const headings = document.querySelectorAll('.mail-date-group').length
    expect(spacerHeight()).toBe((300 - rows().length) * 2 * ROW + (30 - headings) * HEADING)
    expect(spacerHeight()).toBeGreaterThan(estimated)
  })
})

describe('ConnectedMailView memoized rows', () => {
  it('does not re-render conversation rows for search typing or an unrelated parent render, and re-renders only the row that changed', async () => {
    const onToast = vi.fn()
    const ui = () => <ContextMenuProvider><ConnectedMailView onToast={onToast} /></ContextMenuProvider>
    pageResult = { items: Array.from({ length: 30 }, (_, index) => summary({ id: `bulk-${index}`, subject: `Bulk ${index}`, unread: false, messageCount: 1 })), total: 30 }
    const view = render(ui())
    await screen.findByText('Bulk 0')
    await screen.findByText('report.pdf')
    await act(async () => { await Promise.resolve() })
    const rendered = avatarRenders.count
    expect(rendered).toBeGreaterThanOrEqual(30)

    // Typing re-renders the view on every keystroke; the debounced query has not fired yet.
    fireEvent.change(screen.getByLabelText('Search mail'), { target: { value: 'b' } })
    fireEvent.change(screen.getByLabelText('Search mail'), { target: { value: 'bu' } })
    expect(avatarRenders.count).toBe(rendered)
    fireEvent.change(screen.getByLabelText('Search mail'), { target: { value: '' } })
    // The host re-rendering (a toast, for instance) passes the same props.
    view.rerender(ui())
    expect(avatarRenders.count).toBe(rendered)
    // Checking one conversation re-renders that row only.
    fireEvent.click(screen.getByText('Bulk 12').closest('.message-row')!, { ctrlKey: true })
    expect(screen.getByText('Bulk 12').closest('.message-row')).toHaveAttribute('aria-pressed', 'true')
    expect(avatarRenders.count).toBe(rendered + 1)
  })
})
