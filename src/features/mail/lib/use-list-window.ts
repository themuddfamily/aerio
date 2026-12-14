import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, type RefObject } from 'react'
import { estimatedSize, itemOffsets, recordSize, sameRange, visibleRange, windowSegments, type ListWindowRange, type ListWindowSegment, type SizeEstimator } from './list-window'

interface ListWindowOptions {
  /** The scrolling element. The windowed items live in the element given `contentRef`, somewhere inside it. */
  containerRef: RefObject<HTMLElement | null>
  /** One stable key per item, in display order. */
  keys: readonly string[]
  /** Groups items whose heights are alike (rows, headings); unmeasured items use their kind's average. */
  kindOf(index: number): string
  /** Height assumed for a kind before any item of it has been measured. */
  fallbackSize(kind: string): number
  /** Items to keep mounted even outside the window, given the window about to be rendered. */
  pinned?(range: ListWindowRange): Iterable<number>
  /** Extra items mounted before and after the visible ones. */
  overscan?: number
}

export interface ListWindow {
  contentRef: RefObject<HTMLDivElement | null>
  /** What to render, top to bottom: runs of items and spacers for the items left out. */
  segments: ListWindowSegment[]
  /** Ref target for each mounted item's outermost element, so its real height replaces the estimate. Stable. */
  measure(key: string, element: HTMLElement | null): void
}

const DEFAULT_OVERSCAN = 10

/**
 * Renders only the part of a long list that is on screen. Item heights are measured with ResizeObserver and cached
 * by key; items not yet measured use the running average of their kind. Without a measurable viewport (jsdom, or a
 * pane that has never been laid out) it falls back to rendering everything.
 */
export function useListWindow({ containerRef, keys, kindOf, fallbackSize, pinned, overscan = DEFAULT_OVERSCAN }: ListWindowOptions): ListWindow {
  const contentRef = useRef<HTMLDivElement>(null)
  const [, rerender] = useReducer((tick: number) => tick + 1, 0)
  // Scroll position of the viewport relative to the start of the items, and the viewport height. Kept in a ref and
  // read while rendering, so scrolling re-renders only when the window actually changes.
  const metrics = useRef({ scrollOffset: 0, viewportHeight: 0 })
  const sizes = useRef(new Map<string, { size: number; kind: string }>())
  const estimators = useRef(new Map<string, SizeEstimator>())
  const kinds = useRef(new Map<string, string>())
  const elements = useRef(new Map<string, HTMLElement>())
  const elementKeys = useRef(new WeakMap<Element, string>())
  const observer = useRef<ResizeObserver | undefined>(undefined)
  const layout = useRef<{ offsets: number[]; range: ListWindowRange; overscan: number }>({ offsets: [0], range: { start: 0, end: 0, firstVisible: 0, lastVisible: -1 }, overscan })

  // Heights of conversations that left the list are dropped once they clearly outnumber the ones still in it.
  if (sizes.current.size > keys.length * 2 + 500) {
    const current = new Set(keys)
    for (const [key, entry] of sizes.current) {
      if (current.has(key)) continue
      sizes.current.delete(key)
      const estimator = estimators.current.get(entry.kind)
      if (estimator) estimators.current.set(entry.kind, { total: estimator.total - entry.size, samples: estimator.samples - 1 })
    }
  }

  kinds.current = new Map()
  const itemSizes = keys.map((key, index) => {
    const kind = kindOf(index)
    kinds.current.set(key, kind)
    return sizes.current.get(key)?.size ?? estimatedSize(estimators.current.get(kind) ?? { total: 0, samples: 0 }, fallbackSize(kind))
  })
  const offsets = itemOffsets(itemSizes)
  const range = visibleRange(offsets, metrics.current.scrollOffset, metrics.current.viewportHeight, overscan)
  layout.current = { offsets, range, overscan }
  const segments = windowSegments(offsets, range, pinned?.(range))

  const record = useCallback((key: string, size: number) => {
    const kind = kinds.current.get(key)
    // A height of zero means the element is not laid out (hidden pane); the cached height stays valid.
    if (kind === undefined || !(size > 0)) return false
    const previous = sizes.current.get(key)
    if (previous && Math.abs(previous.size - size) < 0.5) return false
    estimators.current.set(kind, recordSize(estimators.current.get(kind) ?? { total: 0, samples: 0 }, previous?.size, size))
    sizes.current.set(key, { size, kind })
    return true
  }, [])

  const measure = useCallback((key: string, element: HTMLElement | null) => {
    if (typeof ResizeObserver !== 'undefined') {
      observer.current ??= new ResizeObserver((entries) => {
        let changed = false
        for (const entry of entries) {
          const entryKey = elementKeys.current.get(entry.target)
          if (entryKey === undefined || elements.current.get(entryKey) !== entry.target) continue
          const size = entry.borderBoxSize?.[0]?.blockSize ?? entry.target.getBoundingClientRect().height
          if (record(entryKey, size)) changed = true
        }
        if (changed) rerender()
      })
    }
    const previous = elements.current.get(key)
    if (previous && previous !== element) {
      observer.current?.unobserve(previous)
      elements.current.delete(key)
    }
    if (element && previous !== element) {
      elements.current.set(key, element)
      elementKeys.current.set(element, key)
      observer.current?.observe(element)
    }
  }, [record])

  /** Reads the scroll position and viewport height from the DOM; re-renders if that moves the window. */
  const sync = useCallback(() => {
    const container = containerRef.current
    // No height means no layout (jsdom, or the pane is hidden): keep what was last measured, so hiding the pane
    // neither mounts the whole list nor moves the window.
    if (!container || !(container.clientHeight > 0)) return
    // Known even while the list is empty, so the first page that arrives is windowed from its first render.
    metrics.current.viewportHeight = container.clientHeight
    const content = contentRef.current
    if (!content) return
    // How far the first item's top edge is above the viewport's top edge (negative while content before the items shows).
    metrics.current.scrollOffset = container.getBoundingClientRect().top + container.clientTop - content.getBoundingClientRect().top
    const next = visibleRange(layout.current.offsets, metrics.current.scrollOffset, metrics.current.viewportHeight, layout.current.overscan)
    if (!sameRange(next, layout.current.range)) rerender()
  }, [containerRef])

  // After every render: content before the items may have changed height, or the list may have been replaced.
  useLayoutEffect(() => { sync() })

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    container.addEventListener('scroll', sync, { passive: true })
    window.addEventListener('resize', sync)
    const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : undefined
    resize?.observe(container)
    return () => {
      container.removeEventListener('scroll', sync)
      window.removeEventListener('resize', sync)
      resize?.disconnect()
    }
  }, [containerRef, sync])

  useEffect(() => () => {
    observer.current?.disconnect()
    observer.current = undefined
    elements.current.clear()
  }, [])

  return { contentRef, segments, measure }
}
