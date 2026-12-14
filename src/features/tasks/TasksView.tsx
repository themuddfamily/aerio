import {
  CalendarClock, Check, CheckCircle2, ChevronDown, Circle, Copy, Edit3, GripVertical, ListTodo,
  Plus, Repeat2, Search, Trash2
} from 'lucide-react'
import { addDays, addMonths, addWeeks, format, isBefore, isToday, parseISO } from 'date-fns'
import { useEffect, useMemo, useRef, useState } from 'react'
import Modal from '@/ui/Modal'
import { uid } from '@shared/util/domain'
import type { AppState, Task } from '@shared/types/types'
import { copyText, useContextMenu, type ContextMenuItem } from '@/ui/ContextMenu'
import { DelegateTaskButton, TaskDelegationPanel } from './components/TaskDelegation'
import ProviderTasksPanel from './components/ProviderTasksPanel'
import ProviderTaskLists from './components/ProviderTaskLists'
import type { TaskEntity, TaskSnapshot } from '@shared/types/task-provider-types'
import type { MailAccountSummary } from '@shared/types/mail-types'
import TaskFieldsEditor from './components/TaskFieldsEditor'
import TaskFieldChips from './components/TaskFieldChips'
import TaskRemindersBar from './components/TaskRemindersBar'
import { TASK_FIELD_CAPABILITIES, type TaskExtendedFields, type TaskReminder } from '@shared/types/task-fields-types'
import { advanceExtendedFields, compactExtendedFields, localTaskExtendedFields } from '@shared/tasks/task-schedule'
import { localTimeZone } from '@shared/calendar/time-zones'
import { taskAccountLabel, taskProviderName, taskProviderShortName } from './lib/task-providers'
import TaskIcsImportModal from './components/TaskIcsImportModal'
import type { TaskIcsPreview } from '@shared/types/task-interchange-types'

interface TasksViewProps {
  state: AppState
  query: string
  onChange(next: AppState): void
  onToast(message: string): void
  accounts?: MailAccountSummary[]
}

const builtInLists = ['Today', 'This week', 'Someday']
// Sidebar entries that are views, not lists; a list may not reuse their names.
const reservedListNames = ['All tasks', 'Delegated tasks']
const LIST_NAME_LIMIT = 80

export function taskListNameError(name: string, lists: string[]): string | undefined {
  const trimmed = name.trim()
  if (!trimmed) return 'Enter a name for the list'
  if (trimmed.length > LIST_NAME_LIMIT) return `Use ${LIST_NAME_LIMIT} characters or fewer`
  const key = trimmed.toLowerCase()
  if ([...lists, ...reservedListNames].some((item) => item.trim().toLowerCase() === key)) return `A list named “${trimmed}” already exists`
  return undefined
}

function nextOccurrence(task: Task, now = new Date()) {
  const base = task.due ? parseISO(task.due) : now
  if (Number.isNaN(base.getTime())) return undefined
  if (task.recurrence === 'daily') return addDays(base, 1).toISOString()
  if (task.recurrence === 'weekly') return addWeeks(base, 1).toISOString()
  if (task.recurrence === 'monthly') return addMonths(base, 1).toISOString()
  return undefined
}

const withoutExtended = (task: Task): Task => {
  const { start: _start, startTimeZone: _zone, reminder: _reminder, percentComplete: _percent, categories: _categories, attachments: _attachments, ...rest } = task
  return rest
}

export function toggleTaskWithRecurrence(task: Task, now = new Date()): Task[] {
  if (task.completed) return [{ ...task, completed: false }]
  // Completing a task with tracked progress records it as fully done.
  const completed = { ...task, completed: true, ...(task.percentComplete !== undefined ? { percentComplete: 100 } : {}) }
  if (!task.recurrence || task.recurrence === 'none') return [completed]
  const due = nextOccurrence(task, now)
  // The next occurrence's start advances in its own zone and its reminder keeps the same wall-clock
  // offset from the due time in this computer's zone, so daylight-saving changes do not shift it.
  const extended = advanceExtendedFields(localTaskExtendedFields(task), {
    repeat: task.recurrence,
    anchor: task.due ? Date.parse(task.due) : undefined,
    nextAnchor: task.due && due ? Date.parse(due) : undefined,
    zone: localTimeZone()
  })
  return [completed, {
    ...withoutExtended(task),
    ...compactExtendedFields(extended),
    id: uid('task'),
    completed: false,
    due,
    subtasks: task.subtasks.map((subtask) => ({ ...subtask, id: uid('subtask'), completed: false }))
  }]
}

export default function TasksView({ state, query, onChange, onToast, accounts = [] }: TasksViewProps) {
  const { showContextMenu } = useContextMenu()
  const [list, setLocalList] = useState('Today')
  const [providerListId, setProviderListId] = useState<string>()
  const [providerEditing, setProviderEditing] = useState<TaskEntity | 'new' | null>(null)
  const [provider, setProvider] = useState<TaskSnapshot>({ lists: [], tasks: [], remoteTasks: [], operations: [], accounts: [] })
  const [reconnecting, setReconnecting] = useState<string>()
  const [backupBusy, setBackupBusy] = useState(false)
  const [managingLists, setManagingLists] = useState<string>()
  const [icsPreview, setIcsPreview] = useState<TaskIcsPreview>()
  const [icsBusy, setIcsBusy] = useState(false)
  const setList = (value: string) => { setLocalList(value); setProviderListId(undefined); setProviderEditing(null) }
  useEffect(() => {
    const api = window.aerio?.tasks
    if (!api) return
    let active = true
    let changed = false
    void api.snapshot().then((snapshot) => { if (active && !changed) setProvider(snapshot) }).catch(() => { if (active && !changed) onToast('Connected tasks could not be loaded') })
    const unsubscribe = api.onChanged((snapshot) => { changed = true; if (active) setProvider(snapshot) })
    return () => { active = false; unsubscribe() }
  }, [onToast])
  const reconnect = async (accountId: string) => {
    if (reconnecting) return
    setReconnecting(accountId)
    try {
      await window.aerio.mail.accounts.reconnect(accountId)
      setProvider(await window.aerio.tasks.sync(accountId))
      onToast(`${taskProviderName(provider.accounts.find((account) => account.accountId === accountId)?.provider)} connected`)
    } catch (error) { onToast(error instanceof Error ? error.message : 'Connected tasks could not be connected') }
    finally { setReconnecting(undefined) }
  }
  const backupTasks = async (restore = false) => {
    if (backupBusy) return
    if (restore && !window.confirm('Replace connected-task caches, settings, and saved changes with this backup? Restored pending changes will require review before sending. Local Tasks, Notes, and Contacts will stay as they are.')) return
    setBackupBusy(true)
    try {
      if (restore) {
        const restored = await window.aerio.tasks.importData()
        if (restored) { setProvider(restored); setProviderEditing(null); onToast('Connected tasks restored. Pending changes require review.') }
      } else {
        const result = await window.aerio.tasks.exportData()
        if (result.savedPath) onToast('Connected tasks backup saved')
      }
    } catch (error) { onToast(error instanceof Error ? error.message : 'Connected task backup failed') }
    finally { setBackupBusy(false) }
  }
  // .ics task files (E45): preview before importing; export the open local or connected list.
  const chooseTaskFile = async () => {
    if (icsBusy || !window.aerio?.tasks?.ics) return
    setIcsBusy(true)
    try { const preview = await window.aerio.tasks.ics.choose(); if (preview) setIcsPreview(preview) }
    catch (error) { onToast(error instanceof Error ? error.message : 'That task file could not be read') }
    finally { setIcsBusy(false) }
  }
  const exportTaskFile = async () => {
    if (icsBusy || !window.aerio?.tasks?.ics) return
    setIcsBusy(true)
    try {
      const result = await window.aerio.tasks.ics.exportList(providerListId ? { kind: 'connected', listId: providerListId } : { kind: 'local', listId: list })
      if (result.savedPath) onToast(`${result.count ?? 0} task${result.count === 1 ? '' : 's'} exported`)
    } catch (error) { onToast(error instanceof Error ? error.message : 'The tasks could not be exported') }
    finally { setIcsBusy(false) }
  }
  const [showCompleted, setShowCompleted] = useState(true)
  const [editing, setEditing] = useState<Task | 'new' | null>(null)
  const [newTaskList, setNewTaskList] = useState<string>()
  const [namingList, setNamingList] = useState(false)
  const lists = useMemo(() => [...builtInLists, ...Array.from(new Set(state.tasks
    .map((task) => task.listId.trim())
    .filter((item) => item && !builtInLists.includes(item))))].sort((a, b) => {
      const aBuiltIn = builtInLists.indexOf(a)
      const bBuiltIn = builtInLists.indexOf(b)
      if (aBuiltIn >= 0 || bBuiltIn >= 0) return aBuiltIn >= 0 && bBuiltIn >= 0 ? aBuiltIn - bBuiltIn : aBuiltIn >= 0 ? -1 : 1
      return a.localeCompare(b)
    }), [state.tasks])
  const completedPercent = state.tasks.length ? Math.round(state.tasks.filter((task) => task.completed).length / state.tasks.length * 100) : 0
  const tasks = useMemo(() => state.tasks
    .filter((task) => list === 'All tasks' || task.listId === list)
    .filter((task) => showCompleted || !task.completed)
    .filter((task) => !query || `${task.title} ${task.notes ?? ''} ${(task.categories ?? []).join(' ')} ${(task.attachments ?? []).map((attachment) => attachment.name).join(' ')}`.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => Number(a.completed) - Number(b.completed) || (a.due ?? '9999').localeCompare(b.due ?? '9999')),
  [list, query, showCompleted, state.tasks])

  const toggleTask = (id: string) => {
    const task = state.tasks.find((item) => item.id === id)
    if (!task) return
    onChange({ ...state, tasks: state.tasks.flatMap((item) => item.id === id ? toggleTaskWithRecurrence(item) : [item]) })
    if (!task.completed && task.recurrence && task.recurrence !== 'none') onToast('Task completed and the next occurrence was scheduled')
  }

  const changeTask = (task: Task, updates: Partial<Task>) => onChange({
    ...state,
    tasks: state.tasks.map((item) => item.id === task.id ? { ...item, ...updates } : item)
  })

  const duplicateTask = (task: Task) => {
    const duplicate = { ...task, id: uid('task'), title: `${task.title} (copy)`, completed: false, subtasks: task.subtasks.map((item) => ({ ...item, id: uid('subtask') })) }
    onChange({ ...state, tasks: [duplicate, ...state.tasks] })
    onToast('Task duplicated')
  }

  const deleteTask = (task: Task) => {
    if (!window.confirm(`Delete “${task.title}”?`)) return
    onChange({ ...state, tasks: state.tasks.filter((item) => item.id !== task.id) })
    onToast('Task deleted')
  }

  const taskMenu = (task: Task): ContextMenuItem[] => [
    { label: 'Edit task', icon: Edit3, action: () => setEditing(task) },
    { label: task.completed ? 'Reopen task' : 'Complete task', icon: CheckCircle2, checked: task.completed, action: () => toggleTask(task.id) },
    ...(['high', 'normal', 'low'] as Task['priority'][]).map((priority, index) => ({
      label: `${priority[0].toUpperCase()}${priority.slice(1)} priority`, icon: Circle,
      separatorBefore: index === 0, checked: task.priority === priority, action: () => changeTask(task, { priority })
    })),
    ...lists.map((target, index) => ({
      label: `Move to ${target}`, icon: ListTodo, separatorBefore: index === 0, checked: task.listId === target, action: () => changeTask(task, { listId: target })
    })),
    { label: 'Duplicate task', icon: Copy, separatorBefore: true, action: () => duplicateTask(task) },
    { label: 'Copy task title', icon: Copy, action: () => copyText(task.title) },
    { label: 'Delete task', icon: Trash2, separatorBefore: true, danger: true, action: () => deleteTask(task) }
  ]

  const showListMenu = (event: React.MouseEvent, target: string) => {
    const open = state.tasks.filter((task) => (target === 'All tasks' || task.listId === target) && !task.completed).length
    showContextMenu(event, [
      { label: `Open ${target}`, icon: ListTodo, action: () => setList(target) },
      { label: `New task in ${target === 'All tasks' ? 'Today' : target}`, icon: Plus, separatorBefore: true, action: () => { setList(target === 'All tasks' ? 'Today' : target); setEditing('new') } },
      { label: `Complete all open tasks${open ? ` (${open})` : ''}`, icon: CheckCircle2, disabled: open === 0, action: () => {
        onChange({ ...state, tasks: state.tasks.flatMap((task) => (target === 'All tasks' || task.listId === target) && !task.completed ? toggleTaskWithRecurrence(task) : [task]) })
        onToast(`${target} completed`)
      } }
    ], target)
  }

  const moveTask = (dragId: string, targetId: string) => {
    const source = state.tasks.findIndex((task) => task.id === dragId)
    const target = state.tasks.findIndex((task) => task.id === targetId)
    if (source < 0 || target < 0 || source === target) return
    const next = [...state.tasks]
    const [item] = next.splice(source, 1)
    next.splice(target, 0, item)
    onChange({ ...state, tasks: next })
  }

  const openReminder = (reminder: TaskReminder) => {
    if (reminder.source === 'local') {
      const task = state.tasks.find((item) => item.id === reminder.taskId)
      if (!task) return onToast('That task is no longer available')
      setLocalList(task.listId); setProviderListId(undefined); setProviderEditing(null); setEditing(task)
      return
    }
    const entity = provider.tasks.find((item) => item.id === reminder.taskId)
    if (!entity) return onToast('That task is no longer available')
    setProviderListId(entity.listId); setEditing(null); setProviderEditing(entity)
  }
  const reminders = <TaskRemindersBar onOpen={openReminder} onToast={onToast} />

  return (
    <div className="workspace">
      <aside className="context-sidebar">
        <button className="compose-button" disabled={list === 'Delegated tasks' || Boolean(providerListId && (!provider.lists.find((item) => item.id === providerListId) || provider.lists.find((item) => item.id === providerListId)?.readOnly))} onClick={() => providerListId ? setProviderEditing('new') : setEditing('new')}><Plus size={18} /> New task</button>
        <div className="sidebar-group">
          <span className="sidebar-label">Smart lists</span>
          {window.aerio?.taskDelegations && <button className={`sidebar-item ${list === 'Delegated tasks' ? 'active' : ''}`} onClick={() => setList('Delegated tasks')}><ListTodo size={17} /><span>Delegated tasks</span></button>}
          <button className={`sidebar-item ${list === 'All tasks' ? 'active' : ''}`} onClick={() => setList('All tasks')} onContextMenu={(event) => showListMenu(event, 'All tasks')}><ListTodo size={17} /><span>All tasks</span><em>{state.tasks.filter((task) => !task.completed).length}</em></button>
          {lists.map((item) => (
            <button className={`sidebar-item ${list === item ? 'active' : ''}`} key={item} onClick={() => setList(item)} onContextMenu={(event) => showListMenu(event, item)}>
              {item === 'Today' ? <CalendarClock size={17} /> : item === 'This week' ? <CheckCircle2 size={17} /> : <Circle size={17} />}
              <span>{item}</span><em>{state.tasks.filter((task) => task.listId === item && !task.completed).length}</em>
            </button>
          ))}
          <button className="sidebar-item" onClick={() => setNamingList(true)}><Plus size={17} /><span>New list</span></button>
        </div>
        {provider.accounts.length > 0 && <div className="sidebar-group"><span className="sidebar-label">{provider.accounts.some((account) => account.provider !== 'gmail') ? 'Connected tasks' : 'Google Tasks'}</span>
          {provider.accounts.map((account) => <div key={`${account.provider}:${account.accountId}`} className="provider-task-account"><span className="sidebar-label">{accounts.find((item) => item.id === account.accountId)?.email ?? account.name ?? taskAccountLabel(account.provider, account.recovered)}{account.archived && !account.recovered ? ' · Archived' : ''}</span>
            {provider.lists.filter((item) => item.accountId === account.accountId).map((item) => <button key={item.id} className={`sidebar-item ${providerListId === item.id ? 'active' : ''}`} onClick={() => { setProviderListId(item.id); setProviderEditing(null); setEditing(null) }}><ListTodo size={17} /><span>{item.title}</span><em>{provider.tasks.filter((task) => task.listId === item.id && !task.fields.completed).length}</em></button>)}
            {!account.archived && account.syncEnabled === false && <span className="sidebar-label">Synchronization paused</span>}
            <button className="button ghost small" aria-label={`Manage ${taskProviderShortName(account.provider)} lists for ${accounts.find((item) => item.id === account.accountId)?.email ?? account.name ?? taskAccountLabel(account.provider)}`} onClick={() => setManagingLists(account.accountId)}>Manage lists</button>
            {account.provider !== 'dav' && !account.archived && account.syncEnabled !== false && (!account.canRead || !account.canWrite || account.error === 'needs-consent') && <button className="button ghost small" disabled={Boolean(reconnecting)} onClick={() => void reconnect(account.accountId)}>{reconnecting === account.accountId ? 'Connecting…' : account.provider === 'microsoft' ? 'Connect Microsoft To Do' : 'Connect Google Tasks'}</button>}
          </div>)}
        </div>}
        {window.aerio?.tasks?.ics && <div className="sidebar-group"><span className="sidebar-label">Task files (.ics)</span><button className="button ghost small" disabled={icsBusy} onClick={() => void chooseTaskFile()}>Import tasks</button><button className="button ghost small" disabled={icsBusy} aria-label={`Export this list (${providerListId ? provider.lists.find((item) => item.id === providerListId)?.title ?? 'list' : list}) as .ics`} onClick={() => void exportTaskFile()}>Export this list</button></div>}
        {window.aerio?.tasks && <div className="sidebar-group"><span className="sidebar-label">Connected task backups</span><button className="button ghost small" disabled={backupBusy} onClick={() => void backupTasks()}>Back up connected tasks</button><button className="button ghost small" disabled={backupBusy} onClick={() => void backupTasks(true)}>Restore connected tasks</button></div>}
        <div className="task-progress-card">
          <div className="progress-ring" style={{ '--progress': `${completedPercent}%` } as React.CSSProperties}>
            <span>{completedPercent}%</span>
          </div>
          <div><strong>Nice rhythm</strong><p>{state.tasks.filter((task) => task.completed).length} of {state.tasks.length} tasks complete</p></div>
        </div>
      </aside>
      {list === 'Delegated tasks' && !providerListId ? <TaskDelegationPanel onOpenSource={(source) => {
        if (source.kind === 'local') { const task = state.tasks.find((item) => item.id === source.id); if (task) { setList(task.listId); setEditing(task) } else onToast('The original task is no longer available') }
        else { const task = provider.tasks.find((item) => item.id === source.id); if (task) { setProviderListId(task.listId); setProviderEditing(task) } else onToast('The original connected task is no longer available') }
      }} /> : providerListId ? <ProviderTasksPanel key={providerListId} reminders={reminders} snapshot={provider} listId={providerListId} query={query} showCompleted={showCompleted} setShowCompleted={setShowCompleted} editing={providerEditing} setEditing={setProviderEditing} onSnapshot={setProvider} onToast={onToast} /> : <section className="module-panel tasks-panel">
        <header className="module-header">
          <div><h1>{list}</h1><p>{tasks.filter((task) => !task.completed).length} still open</p></div>
          <label className="check-label"><input type="checkbox" checked={showCompleted} onChange={(event) => setShowCompleted(event.target.checked)} /> Show completed</label>
        </header>
        {reminders}
        <div className="tasks-date-banner">
          <div><span>{format(new Date(), 'EEEE')}</span><strong>{format(new Date(), 'd')}</strong></div>
          <p><strong>{format(new Date(), 'MMMM yyyy')}</strong><span>Make a little space for what matters.</span></p>
        </div>
        <div className="task-list" onContextMenu={(event) => showListMenu(event, list)}>
          {tasks.map((task) => {
            const overdue = task.due && isBefore(parseISO(task.due), new Date()) && !isToday(parseISO(task.due)) && !task.completed
            return (
              <div className={`task-row ${task.completed ? 'completed' : ''}`} key={task.id} draggable onContextMenu={(event) => showContextMenu(event, taskMenu(task), task.title)} onDragStart={(event) => event.dataTransfer.setData('text/task', task.id)} onDragOver={(event) => event.preventDefault()} onDrop={(event) => moveTask(event.dataTransfer.getData('text/task'), task.id)}>
                <GripVertical className="drag-handle" size={16} />
                <button className={`task-check ${task.completed ? 'checked' : ''}`} aria-label={task.completed ? `Reopen ${task.title}` : `Complete ${task.title}`} onClick={() => toggleTask(task.id)}>{task.completed && <Check size={15} />}</button>
                <button className="task-main" onClick={() => setEditing(task)}>
                  <span><strong>{task.title}</strong>{task.notes && <small>{task.notes}</small>}</span>
                  <span className="task-meta">
                    {task.due && <em className={overdue ? 'overdue' : ''}><CalendarClock size={13} /> {isToday(parseISO(task.due)) ? format(parseISO(task.due), 'HH:mm') : format(parseISO(task.due), 'd MMM')}</em>}
                    {task.recurrence && task.recurrence !== 'none' && <em><Repeat2 size={13} /> {task.recurrence}</em>}
                    {task.subtasks.length > 0 && <em>{task.subtasks.filter((item) => item.completed).length}/{task.subtasks.length} subtasks</em>}
                    <TaskFieldChips fields={task} completed={task.completed} />
                  </span>
                </button>
                <DelegateTaskButton title={task.title} notes={task.notes} due={task.due} source={{ kind: 'local', id: task.id }} />
                <span className={`priority-dot ${task.priority}`} title={`${task.priority} priority`} />
              </div>
            )
          })}
          {tasks.length === 0 && <div className="empty-state grow"><Search size={30} /><h3>Nothing on this list</h3><p>A small pocket of calm.</p></div>}
        </div>
      </section>}
      {editing && (
        <TaskEditor
          task={editing === 'new' ? undefined : editing}
          defaultList={newTaskList ?? (list === 'All tasks' ? 'Today' : list)}
          lists={lists}
          onClose={() => { setNewTaskList(undefined); setEditing(null) }}
          onSave={(task) => {
            const exists = state.tasks.some((item) => item.id === task.id)
            onChange({ ...state, tasks: exists ? state.tasks.map((item) => item.id === task.id ? task : item) : [task, ...state.tasks] })
            setNewTaskList(undefined)
            setEditing(null)
            onToast(exists ? 'Task updated' : 'Task created')
          }}
          onDelete={editing === 'new' ? undefined : () => {
            onChange({ ...state, tasks: state.tasks.filter((task) => task.id !== editing.id) })
            setEditing(null)
            onToast('Task deleted')
          }}
        />
      )}
      {namingList && <NewTaskListDialog lists={lists} onClose={() => setNamingList(false)} onCreate={(name) => {
        setNamingList(false)
        setList(name)
        setNewTaskList(name)
        setEditing('new')
      }} />}
      {icsPreview && <TaskIcsImportModal preview={icsPreview} localLists={lists} connectedLists={provider.lists.filter((item) => !item.readOnly)} defaultTarget={providerListId && provider.lists.some((item) => item.id === providerListId && !item.readOnly) ? `connected:${providerListId}` : `local:${list === 'All tasks' ? 'Today' : list}`} localTasks={state.tasks} newId={() => uid('task')} onLocalImport={(tasks) => onChange({ ...state, tasks })} onConnectedImport={setProvider} onToast={onToast} onClose={() => setIcsPreview(undefined)} />}
      {managingLists && <ProviderTaskLists snapshot={provider} accountId={managingLists} onSnapshot={setProvider} onToast={onToast} onClose={() => setManagingLists(undefined)} />}
    </div>
  )
}

// A local list exists once a task is filed in it, so naming a list leads straight into its first task.
function NewTaskListDialog({ lists, onClose, onCreate }: { lists: string[]; onClose(): void; onCreate(name: string): void }) {
  const [name, setName] = useState('')
  const [attempted, setAttempted] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const problem = taskListNameError(name, lists)
  // An empty field is only called out after a failed attempt; a clash is shown as soon as it is typed.
  const error = problem && (attempted || name.trim()) ? problem : undefined
  return (
    <Modal title="New list" subtitle="The list appears once its first task is saved." width="small" onClose={onClose}>
      <form className="form-stack" noValidate onSubmit={(event) => {
        event.preventDefault()
        if (problem) { setAttempted(true); inputRef.current?.focus(); return }
        onCreate(name.trim())
      }}>
        <label className="field-label">List name<input ref={inputRef} autoFocus value={name} maxLength={LIST_NAME_LIMIT} aria-invalid={Boolean(error)} aria-describedby={error ? 'new-task-list-error' : undefined} onChange={(event) => setName(event.target.value)} placeholder="e.g. Errands" /></label>
        {error && <p id="new-task-list-error" role="alert" className="provider-task-error">{error}</p>}
        <footer className="modal-footer">
          <span className="spacer" /><button type="button" className="button ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="button primary">Create list</button>
        </footer>
      </form>
    </Modal>
  )
}

function TaskEditor({ task, defaultList, lists, onClose, onSave, onDelete }: { task?: Task; defaultList: string; lists: string[]; onClose(): void; onSave(task: Task): void; onDelete?(): void }) {
  const [title, setTitle] = useState(task?.title ?? '')
  const [notes, setNotes] = useState(task?.notes ?? '')
  const [listId, setListId] = useState(task?.listId ?? defaultList)
  const [due, setDue] = useState(task?.due ? format(parseISO(task.due), "yyyy-MM-dd'T'HH:mm") : '')
  const [priority, setPriority] = useState<Task['priority']>(task?.priority ?? 'normal')
  const [recurrence, setRecurrence] = useState<Task['recurrence']>(task?.recurrence ?? 'none')
  const [subtasks, setSubtasks] = useState(task?.subtasks ?? [])
  const [newSubtask, setNewSubtask] = useState('')
  const [extended, setExtended] = useState<TaskExtendedFields>(() => task ? localTaskExtendedFields(task) : {})
  const [fieldError, setFieldError] = useState('')
  return (
    <Modal title={task ? 'Edit task' : 'New task'} onClose={onClose}>
      <div className="form-stack">
        <label className="field-label">Task<input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What needs doing?" /></label>
        <div className="form-grid-2">
          <label className="field-label">List<select value={listId} onChange={(e) => setListId(e.target.value)}>{Array.from(new Set([...lists, listId])).map((item) => <option key={item}>{item}</option>)}</select></label>
          <label className="field-label">Due<input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} /></label>
          <label className="field-label">Priority<select value={priority} onChange={(e) => setPriority(e.target.value as Task['priority'])}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></select></label>
          <label className="field-label">Repeat<select value={recurrence} onChange={(e) => setRecurrence(e.target.value as Task['recurrence'])}><option value="none">Never</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></label>
        </div>
        <label className="field-label">Notes<textarea value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
        {fieldError && <p role="alert" className="provider-task-error">{fieldError}</p>}
        <TaskFieldsEditor value={extended} onChange={setExtended} support={TASK_FIELD_CAPABILITIES.local} onError={setFieldError} />
        <div className="subtask-editor">
          <span className="field-label">Subtasks</span>
          {subtasks.map((subtask) => <label key={subtask.id}><input type="checkbox" checked={subtask.completed} onChange={() => setSubtasks((items) => items.map((item) => item.id === subtask.id ? { ...item, completed: !item.completed } : item))} /><span>{subtask.title}</span><button aria-label={`Remove ${subtask.title}`} onClick={() => setSubtasks((items) => items.filter((item) => item.id !== subtask.id))}><Trash2 size={14} /></button></label>)}
          <div><input value={newSubtask} onChange={(e) => setNewSubtask(e.target.value)} placeholder="Add a subtask" onKeyDown={(e) => {
            if (e.key === 'Enter' && newSubtask.trim()) {
              setSubtasks((items) => [...items, { id: uid('subtask'), title: newSubtask.trim(), completed: false }])
              setNewSubtask('')
            }
          }} /><button className="button ghost small" onClick={() => { if (newSubtask.trim()) { setSubtasks((items) => [...items, { id: uid('subtask'), title: newSubtask.trim(), completed: false }]); setNewSubtask('') } }}>Add</button></div>
        </div>
        <footer className="modal-footer">
          {onDelete && <button className="button danger-subtle" onClick={onDelete}><Trash2 size={16} /> Delete</button>}
          <span className="spacer" /><button className="button ghost" onClick={onClose}>Cancel</button>
          <button className="button primary" disabled={!title.trim()} onClick={() => onSave({
            id: task?.id ?? uid('task'), listId, title: title.trim(), notes,
            due: due ? new Date(due).toISOString() : undefined, priority, completed: task?.completed ?? false, subtasks, recurrence,
            ...compactExtendedFields(extended), ...(task?.icalendar ? { icalendar: task.icalendar } : {})
          })}>Save task</button>
        </footer>
      </div>
    </Modal>
  )
}
