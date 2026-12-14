import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { mailSearchQueryError } from '@shared/mail/mail-search-query'
import type { MailCategoryId } from '@shared/types/mail-category-types'
import type { MailPage, MailSearchFilters, MailThreadSummary } from '@shared/types/mail-types'
import { emptyPage, MAIL_PAGE_SIZE, MAIL_PAGE_SIZE_MAX, SEARCH_DEBOUNCE_MS, threadKeyOf, type MailFolderId } from './mail-view-model'

interface MailListOptions {
  /** Number of connected accounts; nothing is listed until there is one. */
  accountCount: number
  /** False until the unified views are known, so no list is requested for the wrong scope. */
  unifiedLoaded: boolean
  /** Identifies the account scope; covers everything `includesAccount` and `scopeAccountIds` read. */
  scopeKey: string
  scopeAccountIds: string[] | undefined
  includesAccount(id: string): boolean
  folder: MailFolderId
  labelId: string | undefined
  inboxTabsShown: boolean
  activeInboxTab: MailCategoryId
  onToast(message: string): void
}

/**
 * The conversation list of the mail view: the loaded page and its depth-preserving refresh, infinite scroll,
 * the search box (debounced into the list query), filters, the open conversation and the checked ones.
 */
export function useMailList({ accountCount, unifiedLoaded, scopeKey, scopeAccountIds, includesAccount, folder, labelId, inboxTabsShown, activeInboxTab, onToast }: MailListOptions) {
  const [rawPage, setPage] = useState<MailPage>(emptyPage)
  const [pageScopeKey, setPageScopeKey] = useState('')
  // Offline scope (E36): the active server search.
  const [serverSearch, setServerSearch] = useState<{ id: string; matched: number }>()
  // Memoized so page.items keeps its identity between renders; scopeKey covers everything includesAccount reads.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const page = useMemo(() => pageScopeKey === scopeKey ? { ...rawPage, items: rawPage.items.filter((item) => includesAccount(item.accountId)) } : emptyPage, [rawPage, pageScopeKey, scopeKey])
  // `search` is the text in the search box; `searchQuery` trails it (debounced) and is what the list request uses.
  const [search, setSearch] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const applySearch = useCallback((value: string) => { setSearch(value); setSearchQuery(value) }, [])
  const [searchFilters, setSearchFilters] = useState<MailSearchFilters>({})
  const [selectedKey, setSelectedKey] = useState('')
  const [loading, setLoading] = useState(true)
  // True while `loading` is a same-list refresh, which keeps its rows and shows no spinner.
  const [backgroundRefresh, setBackgroundRefresh] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreError, setLoadMoreError] = useState(false)
  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(new Set())
  const pageRequest = useRef(0)
  // The list currently loaded: its view key and rows, read by loadPage to refresh to the same depth.
  const loadedViewKey = useRef<string | undefined>(undefined)
  const loadedItems = useRef<MailThreadSummary[]>([])
  const loadingMoreRef = useRef(false)
  const messageListRef = useRef<HTMLDivElement>(null)
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null)
  const selected = page.items.find((item) => `${item.accountId}:${item.id}` === selectedKey)
  const checkedItems = useMemo(() => page.items.filter((item) => checkedKeys.has(`${item.accountId}:${item.id}`)), [checkedKeys, page.items])
  const activeSearchFilterCount = Object.values(searchFilters).filter((value) => value !== undefined && value !== '').length
  const searchError = useMemo(() => mailSearchQueryError(search), [search])
  const searchQueryError = useMemo(() => mailSearchQueryError(searchQuery), [searchQuery])
  // Identifies the list being shown. A reload under the same key is a background refresh; a new key starts from the first page.
  const viewKey = JSON.stringify([scopeKey, folder, labelId ?? null, searchQuery.trim(), searchFilters, inboxTabsShown ? activeInboxTab : null, serverSearch?.id ?? null])

  // Typing settles for a moment before the list is queried; Enter, Clear and programmatic searches apply at once.
  useEffect(() => {
    if (search === searchQuery) return
    const timer = setTimeout(() => setSearchQuery(search), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [search, searchQuery])

  const requestMailPage = useCallback((cursor?: string, pageSize = MAIL_PAGE_SIZE) => window.aerio.mail.mail.list(serverSearch ? {
    // Server matches span the whole mailbox and may be header rows the local index cannot match.
    folder: 'all',
    accountIds: scopeAccountIds,
    serverSearchId: serverSearch.id,
    cursor,
    pageSize
  } : {
    folder,
    accountIds: scopeAccountIds,
    labelId,
    search: searchQuery.trim() || undefined,
    filters: activeSearchFilterCount ? searchFilters : undefined,
    category: inboxTabsShown ? activeInboxTab : undefined,
    cursor,
    pageSize
  }), [scopeKey, folder, labelId, searchQuery, searchFilters, activeSearchFilterCount, inboxTabsShown, activeInboxTab, serverSearch])

  const loadPage = useCallback(async () => {
    const request = ++pageRequest.current
    loadingMoreRef.current = false
    setLoadingMore(false)
    setLoadMoreError(false)
    // An invalid search shows its validation message instead of stale or unfiltered results.
    if (!accountCount || !unifiedLoaded || searchQueryError) {
      loadedViewKey.current = undefined
      setPage(emptyPage)
      if (searchQueryError) setLoading(false)
      return
    }
    // The same list reloading (mail-changed, after an action) keeps every row already loaded; a new list starts at page one.
    const background = loadedViewKey.current === viewKey
    const previousKeys = background ? loadedItems.current.map(threadKeyOf) : []
    const wanted = Math.max(previousKeys.length, 1)
    setBackgroundRefresh(background)
    setLoading(true)
    try {
      let next = await requestMailPage(undefined, Math.min(MAIL_PAGE_SIZE_MAX, Math.max(MAIL_PAGE_SIZE, wanted)))
      // The list IPC caps a page, so a deeper list is refreshed page by page up to the depth already on screen.
      while (request === pageRequest.current && next.nextCursor && next.items.length < wanted) {
        const more = await requestMailPage(next.nextCursor, Math.min(MAIL_PAGE_SIZE_MAX, wanted - next.items.length))
        const seen = new Set(next.items.map(threadKeyOf))
        const added = more.items.filter((item) => !seen.has(threadKeyOf(item)))
        // A page that adds nothing would loop forever; keep its cursor for the scroll loader instead.
        next = { items: [...next.items, ...added], total: more.total, nextCursor: more.nextCursor }
        if (!added.length) break
      }
      if (request !== pageRequest.current) return
      loadedViewKey.current = viewKey
      loadedItems.current = next.items
      setPage(next)
      setPageScopeKey(scopeKey)
      const keys = next.items.map(threadKeyOf)
      // Selection made here is automatic and never marks mail read (only openSummary does). When the open conversation
      // left a refreshed list, the row that took its place is opened; a newly shown list opens its first row.
      setSelectedKey((current) => {
        if (current && keys.includes(current)) return current
        const index = current ? previousKeys.indexOf(current) : -1
        return (index >= 0 ? keys[Math.min(index, keys.length - 1)] : keys[0]) ?? ''
      })
    } catch (error) {
      if (request === pageRequest.current) onToast(error instanceof Error ? error.message : 'Mail could not be loaded')
    } finally {
      if (request === pageRequest.current) setLoading(false)
    }
  }, [accountCount, onToast, requestMailPage, searchQueryError, scopeKey, viewKey])

  const loadMore = useCallback(async () => {
    const cursor = page.nextCursor
    if (!cursor || loading || loadingMoreRef.current) return
    const request = pageRequest.current
    loadingMoreRef.current = true
    setLoadingMore(true)
    setLoadMoreError(false)
    try {
      const next = await requestMailPage(cursor)
      if (request !== pageRequest.current) return
      setPage((current) => {
        if (current.nextCursor !== cursor) return current
        const existing = new Set(current.items.map((item) => `${item.accountId}:${item.id}`))
        const items = [...current.items, ...next.items.filter((item) => !existing.has(`${item.accountId}:${item.id}`))]
        loadedItems.current = items
        return { items, total: next.total, nextCursor: next.nextCursor }
      })
    } catch (error) {
      if (request === pageRequest.current) {
        setLoadMoreError(true)
        onToast(error instanceof Error ? error.message : 'More mail could not be loaded')
      }
    } finally {
      if (request === pageRequest.current) {
        loadingMoreRef.current = false
        setLoadingMore(false)
      }
    }
  }, [loading, onToast, page.nextCursor, requestMailPage])

  useEffect(() => setCheckedKeys(new Set()), [scopeKey, folder, labelId, searchQuery, searchFilters, activeInboxTab])
  useEffect(() => setServerSearch(undefined), [scopeKey, folder, labelId, searchQuery, searchFilters, activeInboxTab])

  useEffect(() => { void loadPage() }, [loadPage])

  useEffect(() => {
    const root = messageListRef.current
    const target = loadMoreSentinelRef.current
    if (!root || !target || !page.nextCursor || loading || loadingMore || loadMoreError) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadMore()
    }, { root, rootMargin: '240px 0px' })
    observer.observe(target)
    return () => observer.disconnect()
  }, [loadMore, loading, loadingMore, loadMoreError, page.nextCursor])

  const toggleChecked = (item: MailThreadSummary, index: number, range: boolean) => {
    const key = `${item.accountId}:${item.id}`
    setCheckedKeys((current) => {
      const next = new Set(current)
      if (range && current.size) {
        const lastIndex = Math.max(...page.items.map((entry, itemIndex) => current.has(`${entry.accountId}:${entry.id}`) ? itemIndex : -1))
        const [start, end] = [Math.min(lastIndex, index), Math.max(lastIndex, index)]
        for (const entry of page.items.slice(start, end + 1)) next.add(`${entry.accountId}:${entry.id}`)
      } else if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const toggleAllVisible = () => setCheckedKeys((current) => {
    const visible = page.items.map((item) => `${item.accountId}:${item.id}`)
    const all = visible.length > 0 && visible.every((key) => current.has(key))
    const next = new Set(current)
    for (const key of visible) all ? next.delete(key) : next.add(key)
    return next
  })

  return {
    page, selected, selectedKey, setSelectedKey, checkedKeys, setCheckedKeys, checkedItems, toggleChecked, toggleAllVisible,
    search, setSearch, searchQuery, setSearchQuery, applySearch, searchFilters, setSearchFilters, activeSearchFilterCount, searchError,
    serverSearch, setServerSearch, loading, setLoading, backgroundRefresh, loadingMore, loadMoreError, loadPage, loadMore,
    messageListRef, loadMoreSentinelRef
  }
}

export type MailListState = ReturnType<typeof useMailList>
