// A tiny bridge that lets code outside the React tree (for example the global error handlers installed by
// main.tsx) surface a message through the application's toast.

type NoticeListener = (message: string) => void

const listeners = new Set<NoticeListener>()

export function subscribeNotices(listener: NoticeListener) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Delivers a message to the mounted application. Returns false when nothing is listening. */
export function publishNotice(message: string) {
  if (!listeners.size) return false
  for (const listener of [...listeners]) {
    try { listener(message) } catch { /* A failing listener must not stop the others. */ }
  }
  return true
}
