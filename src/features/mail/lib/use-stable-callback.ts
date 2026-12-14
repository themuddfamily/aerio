import { useCallback, useRef } from 'react'

/**
 * Returns a function whose identity never changes but which always runs the latest `callback`.
 * Lets memoized children (the conversation rows) take handlers that close over fresh state without re-rendering.
 */
export function useStableCallback<Args extends unknown[], Result>(callback: (...args: Args) => Result): (...args: Args) => Result {
  const latest = useRef(callback)
  latest.current = callback
  return useCallback((...args: Args) => latest.current(...args), [])
}
