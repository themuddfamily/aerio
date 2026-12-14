// @vitest-environment jsdom

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ContextMenuProvider } from '@/ui/ContextMenu'
import type { AppState, Task } from '@shared/types/types'
import TasksView, { taskListNameError } from './TasksView'

const task = (overrides: Partial<Task> = {}): Task => ({
  id: 'task-1', listId: 'Today', title: 'Water plants', priority: 'normal', completed: false, subtasks: [], recurrence: 'none', ...overrides
})

let current: AppState
function Harness({ tasks, onToast }: { tasks: Task[]; onToast(message: string): void }) {
  const [state, setState] = useState<AppState>({ accounts: [], events: [], contacts: [], notes: [], tasks })
  current = state
  return <ContextMenuProvider><TasksView state={state} query="" onChange={setState} onToast={onToast} /></ContextMenuProvider>
}
const renderTasks = (tasks: Task[] = [task(), task({ id: 'task-2', listId: 'Errands', title: 'Post parcel' })]) => {
  const onToast = vi.fn()
  render(<Harness tasks={tasks} onToast={onToast} />)
  return { onToast }
}
const newListButton = () => screen.getByRole('button', { name: 'New list' })
const openDialog = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(newListButton())
  const dialog = within(screen.getByRole('dialog', { name: 'New list' }))
  return { dialog, input: dialog.getByLabelText('List name') as HTMLInputElement }
}

beforeEach(() => {
  vi.clearAllMocks()
  // Electron has no window.prompt; the view must never reach for it.
  window.prompt = vi.fn(() => { throw new Error('window.prompt is not available') })
  Object.defineProperty(window, 'aerio', { configurable: true, value: {} })
})

describe('taskListNameError', () => {
  it('rejects empty, duplicate, reserved, and over-long names', () => {
    const lists = ['Today', 'This week', 'Someday', 'Errands']
    expect(taskListNameError('   ', lists)).toBe('Enter a name for the list')
    expect(taskListNameError(' errands ', lists)).toBe('A list named “errands” already exists')
    expect(taskListNameError('TODAY', lists)).toMatch(/already exists/)
    expect(taskListNameError('All tasks', lists)).toMatch(/already exists/)
    expect(taskListNameError('Delegated tasks', lists)).toMatch(/already exists/)
    expect(taskListNameError('x'.repeat(81), lists)).toMatch(/80 characters/)
    expect(taskListNameError(' Garden ', lists)).toBeUndefined()
  })
})

describe('TasksView new list', () => {
  it('names a list in an in-app dialog and files the first task in it', async () => {
    const user = userEvent.setup()
    const { onToast } = renderTasks()
    const { input } = await openDialog(user)
    await waitFor(() => expect(input).toHaveFocus())
    await user.type(input, '  Garden  {Enter}')
    expect(window.prompt).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: 'New list' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Garden' })).toBeInTheDocument()
    const editor = within(await screen.findByRole('dialog', { name: 'New task' }))
    await waitFor(() => expect(editor.getByLabelText('Task')).toHaveFocus())
    expect(editor.getByLabelText('List')).toHaveValue('Garden')
    await user.type(editor.getByLabelText('Task'), 'Prune roses')
    await user.click(editor.getByRole('button', { name: 'Save task' }))
    expect(current.tasks[0]).toMatchObject({ title: 'Prune roses', listId: 'Garden' })
    expect(onToast).toHaveBeenCalledWith('Task created')
    expect(screen.getByRole('button', { name: /^Garden/ })).toHaveClass('sidebar-item', 'active')
  })

  it('confirms with the Create list button', async () => {
    const user = userEvent.setup()
    renderTasks()
    const { dialog, input } = await openDialog(user)
    await user.type(input, 'Garden')
    await user.click(dialog.getByRole('button', { name: 'Create list' }))
    expect(await screen.findByRole('dialog', { name: 'New task' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Garden' })).toBeInTheDocument()
  })

  it('refuses an empty name and keeps the dialog open', async () => {
    const user = userEvent.setup()
    renderTasks()
    const { dialog, input } = await openDialog(user)
    expect(dialog.queryByRole('alert')).not.toBeInTheDocument()
    await user.type(input, '   {Enter}')
    expect(dialog.getByRole('alert')).toHaveTextContent('Enter a name for the list')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveFocus()
    expect(screen.queryByRole('dialog', { name: 'New task' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Today' })).toBeInTheDocument()
  })

  it('refuses a duplicate list name regardless of case and spacing', async () => {
    const user = userEvent.setup()
    renderTasks()
    const { dialog, input } = await openDialog(user)
    await user.type(input, ' errands ')
    expect(dialog.getByRole('alert')).toHaveTextContent('A list named “errands” already exists')
    await user.keyboard('{Enter}')
    expect(screen.getByRole('dialog', { name: 'New list' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'New task' })).not.toBeInTheDocument()
    await user.clear(input)
    await user.type(input, 'Errands 2')
    expect(dialog.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('cancels with Escape or Cancel and returns focus to the New list button', async () => {
    const user = userEvent.setup()
    renderTasks()
    const { input } = await openDialog(user)
    await user.type(input, 'Garden')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await waitFor(() => expect(newListButton()).toHaveFocus())
    expect(screen.getByRole('heading', { name: 'Today' })).toBeInTheDocument()

    const reopened = await openDialog(user)
    expect(reopened.input).toHaveValue('')
    await user.click(reopened.dialog.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(current.tasks).toHaveLength(2)
  })
})
