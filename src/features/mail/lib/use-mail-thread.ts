import { useEffect, useRef, useState } from 'react'
import type { MailMessageDetail, MailThreadDetail, MailThreadSummary } from '@shared/types/mail-types'
import { useThreadExpansion } from './use-thread-expansion'

interface MailThreadOptions {
  /** The open conversation's list row, if it is still in the list. */
  selected: MailThreadSummary | undefined
  selectedKey: string
  setSelectedKey(key: string): void
  /** Marks a conversation the user opened as read. */
  onMarkRead(item: MailThreadSummary): void
  onToast(message: string): void
}

/**
 * The open conversation of the mail view: loads the selected thread, tracks which message is expanded, loads remote
 * images on request, and holds the conversations expanded inline in the list.
 */
export function useMailThread({ selected, selectedKey, setSelectedKey, onMarkRead, onToast }: MailThreadOptions) {
  const [thread, setThread] = useState<MailThreadDetail>()
  const [expandedMessageId, setExpandedMessageId] = useState<string>()
  const expansion = useThreadExpansion(thread, expandedMessageId, setExpandedMessageId)
  const [threadLoading, setThreadLoading] = useState(false)
  const [expandedListThreadKey, setExpandedListThreadKey] = useState<string>()
  const [listThreadDetails, setListThreadDetails] = useState<Record<string, MailThreadDetail>>({})
  const [listThreadLoadingKey, setListThreadLoadingKey] = useState<string>()
  const [remoteImages, setRemoteImages] = useState(false)
  const requestedMessage = useRef<{ threadKey: string; messageId: string } | undefined>(undefined)
  // The conversation the user opened themselves; any other selection was made automatically by a list load.
  const userOpenedKey = useRef('')
  const threadRequest = useRef(0)

  useEffect(() => {
    // Invalidates a remote-image load still running for the previous conversation.
    threadRequest.current += 1
    // A selection the list made on its own forgets the last user-opened conversation, so clicking it later counts as opening.
    if (userOpenedKey.current !== selectedKey) userOpenedKey.current = ''
    if (!selected) {
      setThread(undefined)
      setExpandedMessageId(undefined)
      setThreadLoading(false)
      return
    }
    let cancelled = false
    setRemoteImages(false)
    setThread(undefined)
    setThreadLoading(true)
    void window.aerio.mail.mail.thread(selected.accountId, selected.id).then((detail) => {
      if (cancelled) return
      const threadKey = `${selected.accountId}:${selected.id}`
      const preferred = requestedMessage.current?.threadKey === threadKey && detail.messages.some((message) => message.id === requestedMessage.current?.messageId)
        ? requestedMessage.current.messageId
        : detail.messages.at(-1)?.id
      setThread(detail)
      setListThreadDetails((current) => ({ ...current, [threadKey]: detail }))
      setExpandedMessageId(preferred)
      if (requestedMessage.current?.threadKey === threadKey) requestedMessage.current = undefined
    }).catch((error) => {
      if (!cancelled) onToast(error instanceof Error ? error.message : 'Conversation could not be opened')
    }).finally(() => {
      if (!cancelled) setThreadLoading(false)
    })
    return () => { cancelled = true }
    // Opening the thread follows the selection only; marking it read is left to openSummary (a selection the user made).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedKey])

  const loadRemoteImages = async () => {
    if (!selected) return
    // The selection effect bumps threadRequest, so a load that outlives its conversation is dropped.
    const request = ++threadRequest.current
    try {
      setRemoteImages(true)
      const detail = await window.aerio.mail.mail.thread(selected.accountId, selected.id, true)
      if (request === threadRequest.current) setThread(detail)
    } catch (error) {
      if (request !== threadRequest.current) return
      setRemoteImages(false)
      onToast(error instanceof Error ? error.message : 'Remote images could not be loaded')
    }
  }

  const openSummary = (item: MailThreadSummary, messageId?: string) => {
    const threadKey = `${item.accountId}:${item.id}`
    requestedMessage.current = messageId ? { threadKey, messageId } : undefined
    // Only a conversation the user opens is marked read; one a list load selected stays unread until they open it.
    const opening = threadKey !== selectedKey || userOpenedKey.current !== threadKey
    userOpenedKey.current = threadKey
    if (opening && item.unread) onMarkRead(item)
    if (threadKey === selectedKey && messageId && thread?.messages.some((message) => message.id === messageId)) {
      expansion.focus(messageId)
      return
    }
    setSelectedKey(threadKey)
  }

  const toggleListThread = async (item: MailThreadSummary) => {
    const threadKey = `${item.accountId}:${item.id}`
    if (expandedListThreadKey === threadKey) {
      setExpandedListThreadKey(undefined)
      setListThreadDetails((current) => {
        const next = { ...current }
        delete next[threadKey]
        return next
      })
      return
    }
    if (expandedListThreadKey) {
      setListThreadDetails((current) => {
        const next = { ...current }
        delete next[expandedListThreadKey]
        return next
      })
    }
    setExpandedListThreadKey(threadKey)
    if (listThreadDetails[threadKey]) return
    if (selectedKey === threadKey && thread) {
      setListThreadDetails((current) => ({ ...current, [threadKey]: thread }))
      return
    }
    setListThreadLoadingKey(threadKey)
    try {
      const detail = await window.aerio.mail.mail.thread(item.accountId, item.id)
      setListThreadDetails((current) => ({ ...current, [threadKey]: detail }))
    } catch (error) {
      setExpandedListThreadKey((current) => current === threadKey ? undefined : current)
      onToast(error instanceof Error ? error.message : 'Conversation replies could not be loaded')
    } finally {
      setListThreadLoadingKey((current) => current === threadKey ? undefined : current)
    }
  }

  /** The conversation up to and including `message`, which is what a reply to that message quotes. */
  const replyThreadFor = (message: MailMessageDetail) => {
    const index = thread?.messages.findIndex((item) => item.id === message.id) ?? -1
    return thread && index >= 0 ? { ...thread, messages: thread.messages.slice(0, index + 1) } : thread
  }

  return {
    thread, setThread, expandedMessageId, expansion, threadLoading, remoteImages, loadRemoteImages, openSummary, replyThreadFor,
    expandedListThreadKey, listThreadDetails, listThreadLoadingKey, toggleListThread
  }
}

export type MailThreadState = ReturnType<typeof useMailThread>
