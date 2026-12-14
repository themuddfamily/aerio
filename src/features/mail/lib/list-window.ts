/**
 * Windowing math for a vertical list whose items have different heights (conversation rows, date headings).
 * Pure: the caller supplies sizes and scroll metrics, and renders the segments it gets back.
 */

/** The items to mount: `[start, end)` includes overscan, `[firstVisible, lastVisible]` is what the viewport shows. */
export interface ListWindowRange {
  start: number
  end: number
  firstVisible: number
  lastVisible: number
}

/** A run of mounted items `[from, to)`, or a spacer standing in for the unmounted items `[from, to)`. */
export type ListWindowSegment =
  | { kind: 'items'; from: number; to: number }
  | { kind: 'spacer'; from: number; to: number; height: number }

/** Prefix sums of `sizes`: `offsets[i]` is where item `i` starts and `offsets[sizes.length]` is the total height. */
export function itemOffsets(sizes: readonly number[]): number[] {
  const offsets = new Array<number>(sizes.length + 1)
  offsets[0] = 0
  for (let index = 0; index < sizes.length; index += 1) offsets[index + 1] = offsets[index] + Math.max(0, sizes[index])
  return offsets
}

/** Index of the item covering `offset`, clamped to the first and last item. Returns -1 for an empty list. */
export function indexAtOffset(offsets: readonly number[], offset: number): number {
  const count = offsets.length - 1
  if (count <= 0) return -1
  let low = 0
  let high = count - 1
  while (low < high) {
    const middle = (low + high) >> 1
    if (offsets[middle + 1] <= offset) low = middle + 1
    else high = middle
  }
  return low
}

/**
 * The window for a viewport `viewportHeight` tall whose top edge is `scrollOffset` below the start of the list
 * (negative while content above the list is still on screen). An unknown or zero viewport height means there is no
 * layout to measure against (jsdom, a hidden pane), so every item is in the window.
 */
export function visibleRange(offsets: readonly number[], scrollOffset: number, viewportHeight: number, overscan: number): ListWindowRange {
  const count = offsets.length - 1
  if (count <= 0) return { start: 0, end: 0, firstVisible: 0, lastVisible: -1 }
  if (!(viewportHeight > 0) || !Number.isFinite(scrollOffset)) return { start: 0, end: count, firstVisible: 0, lastVisible: count - 1 }
  const top = Math.max(0, scrollOffset)
  const bottom = Math.max(top, scrollOffset + viewportHeight)
  const firstVisible = indexAtOffset(offsets, top)
  // The viewport's bottom edge is exclusive: an item that starts exactly there is not visible yet.
  const lastVisible = Math.max(firstVisible, indexAtOffset(offsets, bottom > top ? bottom - 0.5 : bottom))
  const extra = Math.max(0, Math.floor(overscan))
  return { start: Math.max(0, firstVisible - extra), end: Math.min(count, lastVisible + 1 + extra), firstVisible, lastVisible }
}

export const sameRange = (left: ListWindowRange, right: ListWindowRange) =>
  left.start === right.start && left.end === right.end && left.firstVisible === right.firstVisible && left.lastVisible === right.lastVisible

/**
 * What to render, top to bottom: the window, any `pinned` items outside it (the focused row, the open conversation,
 * the heading that is stuck to the top), and spacers exactly as tall as the items left out, so every mounted item
 * sits at its true offset and the scroll height never changes.
 */
export function windowSegments(offsets: readonly number[], range: Pick<ListWindowRange, 'start' | 'end'>, pinned: Iterable<number> = []): ListWindowSegment[] {
  const count = offsets.length - 1
  if (count <= 0) return []
  const start = Math.max(0, Math.min(range.start, count))
  const end = Math.max(start, Math.min(range.end, count))
  const outside = [...new Set(pinned)].filter((index) => Number.isInteger(index) && index >= 0 && index < count && (index < start || index >= end)).sort((left, right) => left - right)
  const runs: [number, number][] = []
  const add = (from: number, to: number) => {
    const last = runs.at(-1)
    if (last && last[1] === from) last[1] = to
    else runs.push([from, to])
  }
  for (const index of outside) if (index < start) add(index, index + 1)
  if (end > start) add(start, end)
  for (const index of outside) if (index >= end) add(index, index + 1)
  const segments: ListWindowSegment[] = []
  let cursor = 0
  const gap = (to: number) => {
    if (to > cursor) segments.push({ kind: 'spacer', from: cursor, to, height: offsets[to] - offsets[cursor] })
  }
  for (const [from, to] of runs) {
    gap(from)
    segments.push({ kind: 'items', from, to })
    cursor = to
  }
  gap(count)
  return segments
}

/** Running average of measured heights, used to estimate items that have not been rendered yet. */
export interface SizeEstimator {
  total: number
  samples: number
}

export const estimatedSize = (estimator: SizeEstimator, fallback: number) => estimator.samples > 0 ? estimator.total / estimator.samples : fallback

/** Replaces `previous` (if the item was measured before) with `next` in the running average. */
export function recordSize(estimator: SizeEstimator, previous: number | undefined, next: number): SizeEstimator {
  if (previous === undefined) return { total: estimator.total + next, samples: estimator.samples + 1 }
  return { total: estimator.total - previous + next, samples: estimator.samples }
}
