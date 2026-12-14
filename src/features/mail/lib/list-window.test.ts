import { describe, expect, it } from 'vitest'
import { estimatedSize, indexAtOffset, itemOffsets, recordSize, sameRange, visibleRange, windowSegments, type ListWindowSegment } from './list-window'

const uniform = (count: number, size: number) => itemOffsets(Array.from({ length: count }, () => size))
/** Total height a list of segments occupies, given the offsets they were built from. */
const heightOf = (segments: ListWindowSegment[], offsets: number[]) => segments.reduce((total, segment) => total + (segment.kind === 'spacer' ? segment.height : offsets[segment.to] - offsets[segment.from]), 0)

describe('itemOffsets and indexAtOffset', () => {
  it('builds prefix sums and treats negative sizes as empty', () => {
    expect(itemOffsets([])).toEqual([0])
    expect(itemOffsets([10, 20, 30])).toEqual([0, 10, 30, 60])
    expect(itemOffsets([10, -5, 30])).toEqual([0, 10, 10, 40])
  })

  it('finds the item covering an offset and clamps outside the list', () => {
    const offsets = itemOffsets([10, 20, 30])
    expect(indexAtOffset(offsets, -50)).toBe(0)
    expect(indexAtOffset(offsets, 0)).toBe(0)
    expect(indexAtOffset(offsets, 9.9)).toBe(0)
    // An offset on a boundary belongs to the item that starts there.
    expect(indexAtOffset(offsets, 10)).toBe(1)
    expect(indexAtOffset(offsets, 29)).toBe(1)
    expect(indexAtOffset(offsets, 30)).toBe(2)
    expect(indexAtOffset(offsets, 5000)).toBe(2)
    expect(indexAtOffset(itemOffsets([]), 0)).toBe(-1)
  })
})

describe('visibleRange', () => {
  it('returns every item when the viewport height is unknown, zero, or not a number', () => {
    const offsets = uniform(200, 50)
    const all = { start: 0, end: 200, firstVisible: 0, lastVisible: 199 }
    expect(visibleRange(offsets, 0, 0, 10)).toEqual(all)
    expect(visibleRange(offsets, 4000, 0, 10)).toEqual(all)
    expect(visibleRange(offsets, 0, Number.NaN, 10)).toEqual(all)
    expect(visibleRange(offsets, Number.NaN, 600, 10)).toEqual(all)
  })

  it('returns an empty window for an empty list', () => {
    expect(visibleRange(itemOffsets([]), 0, 600, 10)).toEqual({ start: 0, end: 0, firstVisible: 0, lastVisible: -1 })
  })

  it('windows the rows that intersect the viewport, plus overscan on both sides', () => {
    const offsets = uniform(200, 50)
    // 600px of 50px rows from the top: rows 0-11 are visible.
    expect(visibleRange(offsets, 0, 600, 10)).toEqual({ start: 0, end: 22, firstVisible: 0, lastVisible: 11 })
    // Scrolled to 5000px: rows 100-111 visible, 90-121 mounted.
    expect(visibleRange(offsets, 5000, 600, 10)).toEqual({ start: 90, end: 122, firstVisible: 100, lastVisible: 111 })
    // A partly scrolled row at each edge still counts as visible.
    expect(visibleRange(offsets, 5025, 600, 0)).toEqual({ start: 100, end: 113, firstVisible: 100, lastVisible: 112 })
    // At the very end the window stops at the last row.
    expect(visibleRange(offsets, 200 * 50 - 600, 600, 10)).toEqual({ start: 178, end: 200, firstVisible: 188, lastVisible: 199 })
  })

  it('handles content above the list and scroll positions outside it', () => {
    const offsets = uniform(100, 50)
    // 200px of other content is still on screen above the list: only 400px of the viewport shows rows.
    expect(visibleRange(offsets, -200, 600, 2)).toEqual({ start: 0, end: 10, firstVisible: 0, lastVisible: 7 })
    // The list has not been reached yet.
    expect(visibleRange(offsets, -900, 600, 2)).toEqual({ start: 0, end: 3, firstVisible: 0, lastVisible: 0 })
    // Scrolled past the end (a footer below the list fills the viewport).
    expect(visibleRange(offsets, 9000, 600, 2)).toEqual({ start: 97, end: 100, firstVisible: 99, lastVisible: 99 })
  })

  it('uses real heights, so tall rows put fewer items in the window', () => {
    const offsets = itemOffsets([30, 60, 200, 60, 300, 60, 60])
    expect(visibleRange(offsets, 100, 250, 0)).toEqual({ start: 2, end: 4, firstVisible: 2, lastVisible: 3 })
    expect(visibleRange(offsets, 100, 250, 1)).toEqual({ start: 1, end: 5, firstVisible: 2, lastVisible: 3 })
  })

  it('compares ranges by value', () => {
    const offsets = uniform(50, 40)
    expect(sameRange(visibleRange(offsets, 0, 400, 5), visibleRange(offsets, 10, 400, 5))).toBe(false)
    expect(sameRange(visibleRange(offsets, 0, 400, 5), visibleRange(offsets, 0, 400, 5))).toBe(true)
  })
})

describe('windowSegments', () => {
  it('surrounds the window with spacers as tall as the items left out', () => {
    const offsets = uniform(200, 50)
    const segments = windowSegments(offsets, { start: 90, end: 122 })
    expect(segments).toEqual([
      { kind: 'spacer', from: 0, to: 90, height: 4500 },
      { kind: 'items', from: 90, to: 122 },
      { kind: 'spacer', from: 122, to: 200, height: 3900 }
    ])
    expect(heightOf(segments, offsets)).toBe(offsets[200])
  })

  it('emits no spacer at an edge the window reaches, and one run for the whole list', () => {
    const offsets = uniform(20, 50)
    expect(windowSegments(offsets, { start: 0, end: 20 })).toEqual([{ kind: 'items', from: 0, to: 20 }])
    expect(windowSegments(offsets, { start: 0, end: 5 })).toEqual([{ kind: 'items', from: 0, to: 5 }, { kind: 'spacer', from: 5, to: 20, height: 750 }])
    expect(windowSegments(offsets, { start: 15, end: 20 })).toEqual([{ kind: 'spacer', from: 0, to: 15, height: 750 }, { kind: 'items', from: 15, to: 20 }])
    expect(windowSegments(itemOffsets([]), { start: 0, end: 0 })).toEqual([])
  })

  it('keeps pinned items mounted at their true offsets on either side of the window', () => {
    const offsets = itemOffsets(Array.from({ length: 100 }, (_, index) => index % 10 === 0 ? 30 : 60))
    const segments = windowSegments(offsets, { start: 40, end: 60 }, [3, 80, 45, 3])
    expect(segments).toEqual([
      { kind: 'spacer', from: 0, to: 3, height: offsets[3] },
      { kind: 'items', from: 3, to: 4 },
      { kind: 'spacer', from: 4, to: 40, height: offsets[40] - offsets[4] },
      { kind: 'items', from: 40, to: 60 },
      { kind: 'spacer', from: 60, to: 80, height: offsets[80] - offsets[60] },
      { kind: 'items', from: 80, to: 81 },
      { kind: 'spacer', from: 81, to: 100, height: offsets[100] - offsets[81] }
    ])
    // Whatever is pinned, the scroll height is exactly the height of the full list.
    expect(heightOf(segments, offsets)).toBe(offsets[100])
  })

  it('merges pinned items that touch the window or each other, and ignores invalid ones', () => {
    const offsets = uniform(50, 40)
    expect(windowSegments(offsets, { start: 10, end: 20 }, [9, 20, 21, -1, 50, 2.5])).toEqual([
      { kind: 'spacer', from: 0, to: 9, height: 360 },
      { kind: 'items', from: 9, to: 22 },
      { kind: 'spacer', from: 22, to: 50, height: 1120 }
    ])
    expect(windowSegments(offsets, { start: 10, end: 20 }, [0, 1])[0]).toEqual({ kind: 'items', from: 0, to: 2 })
  })
})

describe('size estimates', () => {
  it('averages measured heights and falls back until something is measured', () => {
    let estimator = { total: 0, samples: 0 }
    expect(estimatedSize(estimator, 64)).toBe(64)
    estimator = recordSize(estimator, undefined, 70)
    estimator = recordSize(estimator, undefined, 90)
    expect(estimatedSize(estimator, 64)).toBe(80)
    // Re-measuring an item replaces its earlier height instead of counting it twice.
    estimator = recordSize(estimator, 90, 110)
    expect(estimator).toEqual({ total: 180, samples: 2 })
    expect(estimatedSize(estimator, 64)).toBe(90)
  })
})
