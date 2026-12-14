import { useEffect, useRef, type RefObject } from 'react'

const focusableSelector = [
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[contenteditable="true"]',
  '[href]',
  '[tabindex]:not([tabindex="-1"])'
].join(',')

/** Keys pressed inside these are handled by the element itself (context menus, inline editors). */
const localKeySelector = '[role="menu"], [data-local-escape]'
/** An open context menu is portaled outside the dialog and always closes before the dialog does. */
const openContextMenuSelector = '.context-menu[role="menu"]'
const RECENT_FOCUS_LIMIT = 12

interface DialogEntry {
  /** The dialog element when it was registered; used only to order nested dialogs. */
  element: HTMLElement | null
  dialogRef: RefObject<HTMLElement | null>
  onCloseRef: RefObject<() => void>
  closeEnabledRef: RefObject<boolean>
}

/**
 * Open dialogs of one document, bottom to top. Only the last entry reacts to
 * Escape and traps Tab, so a dialog opened from another dialog closes alone.
 * Each window (the main one and every pop-out) has its own stack.
 */
interface DocumentDialogs {
  stack: DialogEntry[]
  /** Recently focused elements, oldest first: where focus was before a dialog took it. */
  recentFocus: HTMLElement[]
  onKeyDown(event: KeyboardEvent): void
  onFocusIn(event: FocusEvent): void
}

const dialogsByDocument = new WeakMap<Document, DocumentDialogs>()

const isElement = (value: unknown): value is HTMLElement =>
  Boolean(value) && typeof value === 'object' && (value as Node).nodeType === 1

function handleKeyDown(state: DocumentDialogs, targetDocument: Document, event: KeyboardEvent) {
  const entry = state.stack.at(-1)
  const dialog = entry?.dialogRef.current
  if (!entry || !dialog) return
  if (isElement(event.target) && event.target.closest(localKeySelector)) return
  if (targetDocument.querySelector(openContextMenuSelector)) return
  if (event.key === 'Escape' && entry.closeEnabledRef.current) {
    event.preventDefault()
    event.stopPropagation()
    entry.onCloseRef.current()
    return
  }
  if (event.key !== 'Tab') return
  const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(focusableSelector))
    .filter((element) => element.getClientRects().length > 0 && element.getAttribute('aria-hidden') !== 'true')
  if (!focusable.length) {
    event.preventDefault()
    dialog.focus()
    return
  }
  const first = focusable[0]
  const last = focusable.at(-1)!
  if (event.shiftKey && (targetDocument.activeElement === first || !dialog.contains(targetDocument.activeElement))) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && (targetDocument.activeElement === last || !dialog.contains(targetDocument.activeElement))) {
    event.preventDefault()
    first.focus()
  }
}

function documentDialogs(targetDocument: Document): DocumentDialogs {
  const known = dialogsByDocument.get(targetDocument)
  if (known) return known
  const state: DocumentDialogs = {
    stack: [],
    recentFocus: [],
    onKeyDown: (event) => handleKeyDown(state, targetDocument, event),
    onFocusIn: (event) => {
      const target = event.target
      if (!isElement(target) || target === targetDocument.body) return
      const existing = state.recentFocus.indexOf(target)
      if (existing >= 0) state.recentFocus.splice(existing, 1)
      state.recentFocus.push(target)
      if (state.recentFocus.length > RECENT_FOCUS_LIMIT) state.recentFocus.shift()
    }
  }
  targetDocument.addEventListener('focusin', state.onFocusIn, true)
  dialogsByDocument.set(targetDocument, state)
  return state
}

// React moves focus to an `autoFocus` field before effects run, so the control that
// opened a dialog can only be known by having watched focus before the dialog existed.
if (typeof document !== 'undefined') documentDialogs(document)

function pushDialog(state: DocumentDialogs, targetDocument: Document, entry: DialogEntry) {
  // Effects of a dialog nested in another run first when both mount together:
  // an enclosing dialog always goes below the dialogs it contains.
  const element = entry.element
  const below = element
    ? state.stack.findIndex((other) => other.element !== null && other.element !== element && element.contains(other.element))
    : -1
  if (below >= 0) state.stack.splice(below, 0, entry)
  else state.stack.push(entry)
  if (state.stack.length === 1) targetDocument.addEventListener('keydown', state.onKeyDown, true)
}

function removeDialog(state: DocumentDialogs, targetDocument: Document, entry: DialogEntry) {
  const index = state.stack.indexOf(entry)
  if (index >= 0) state.stack.splice(index, 1)
  if (state.stack.length) return
  targetDocument.removeEventListener('keydown', state.onKeyDown, true)
  // A pop-out document goes away with its window; only the main document is watched permanently.
  if (typeof document !== 'undefined' && targetDocument === document) return
  targetDocument.removeEventListener('focusin', state.onFocusIn, true)
  dialogsByDocument.delete(targetDocument)
}

/** The control focus should return to: whatever had focus just before it moved into `dialog`. */
function findOpener(state: DocumentDialogs, targetDocument: Document, dialog: HTMLElement | null) {
  const outside = (element: Element | null): element is HTMLElement =>
    isElement(element) && element !== targetDocument.body && element.isConnected && !dialog?.contains(element)
  const active = targetDocument.activeElement
  if (outside(active)) return active
  for (let index = state.recentFocus.length - 1; index >= 0; index -= 1) {
    if (outside(state.recentFocus[index])) return state.recentFocus[index]
  }
  return undefined
}

const canFocus = (element: HTMLElement | undefined): element is HTMLElement =>
  Boolean(element?.isConnected) && typeof element!.focus === 'function' && !element!.matches(':disabled') && !element!.closest('[inert]')

/** True when focus was left behind in a closed dialog, rather than moved somewhere on purpose. */
function focusWasLost(targetDocument: Document, dialog: HTMLElement | null) {
  const active = targetDocument.activeElement
  return !active || active === targetDocument.body || !active.isConnected || Boolean(dialog?.contains(active))
}

/**
 * Focus management for a modal dialog: moves focus in on open, traps Tab, closes
 * on Escape, and returns focus to the control that opened it. Dialogs stack:
 * while another dialog is open on top, this one ignores Escape and Tab.
 */
export function useDialogFocus<T extends HTMLElement>(onClose: () => void, active = true, closeEnabled = true, ownerDocument?: Document): RefObject<T | null> {
  const dialogRef = useRef<T>(null)
  const onCloseRef = useRef(onClose)
  const closeEnabledRef = useRef(closeEnabled)
  const openerRef = useRef<HTMLElement | undefined>(undefined)
  const registrationRef = useRef(0)

  useEffect(() => { onCloseRef.current = onClose }, [onClose])
  useEffect(() => { closeEnabledRef.current = closeEnabled }, [closeEnabled])

  useEffect(() => {
    if (!active) return
    const dialog = dialogRef.current
    // A dialog rendered inside a popped-out dialog lives in that window's document.
    const targetDocument = dialog?.ownerDocument ?? ownerDocument ?? document
    const targetWindow = targetDocument.defaultView ?? window
    const state = documentDialogs(targetDocument)
    const registration = registrationRef.current + 1
    registrationRef.current = registration
    // Kept while the dialog only moves between windows, so docking does not forget the opener.
    if (!openerRef.current?.isConnected) openerRef.current = findOpener(state, targetDocument, dialog)
    const entry: DialogEntry = { element: dialog, dialogRef, onCloseRef, closeEnabledRef }
    pushDialog(state, targetDocument, entry)

    let cancelled = false
    const focusDialog = () => {
      if (cancelled || state.stack.at(-1) !== entry) return
      const dialog = dialogRef.current
      if (!dialog || dialog.contains(targetDocument.activeElement)) return
      dialog.querySelector<HTMLElement>('[autofocus]')?.focus()
      if (!dialog.contains(targetDocument.activeElement)) dialog.querySelector<HTMLElement>(focusableSelector)?.focus()
      if (!dialog.contains(targetDocument.activeElement)) dialog.focus()
    }
    queueMicrotask(focusDialog)
    const animationFrame = targetWindow.requestAnimationFrame(focusDialog)

    return () => {
      cancelled = true
      targetWindow.cancelAnimationFrame(animationFrame)
      removeDialog(state, targetDocument, entry)
      const below = state.stack.at(-1)
      queueMicrotask(() => {
        // Registered again already: the dialog moved to another window and is still open.
        if (registrationRef.current !== registration) return
        const opener = openerRef.current
        openerRef.current = undefined
        if (canFocus(opener)) {
          if (focusWasLost(opener.ownerDocument, dialog)) opener.focus()
          return
        }
        // The opener is gone: hand focus to the dialog underneath, which traps Tab again.
        // A dialog opened in the meantime takes focus itself.
        const next = below && state.stack.at(-1) === below ? below.dialogRef.current : null
        if (next && focusWasLost(targetDocument, dialog) && !next.contains(targetDocument.activeElement)) next.focus()
      })
    }
  }, [active, ownerDocument])

  return dialogRef
}
