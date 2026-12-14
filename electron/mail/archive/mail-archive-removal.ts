import type { MailProviderId } from '@shared/types/mail-types'
import type { MailArchiveRemoval } from '@shared/types/mail-archive-types'
import { mailArchiveDeleteUnavailable, mailArchiveTrashUnavailable } from '@shared/mail/mail-archive'

/** Providers reached over IMAP; every other provider needs its own branch in removeArchivedMessages. */
const IMAP_PROVIDERS: ReadonlySet<MailProviderId> = new Set<MailProviderId>(['imap', 'icloud', 'yahoo', 'fastmail', 'proton-bridge'])

export interface ArchiveRemovalRequest {
  accountId: string
  mode: MailArchiveRemoval
  messages: { id: string; remoteFolderId?: string; remoteUid?: string }[]
}

export interface ArchiveRemovalClients {
  provider: MailProviderId
  gmail(): { trashMessages(ids: string[]): Promise<unknown> }
  microsoft(): {
    applyAction(ids: string[], action: 'trash', folderId?: string): Promise<unknown>
    permanentDeleteMessages(ids: string[]): Promise<unknown>
  }
  imap(): Promise<{
    applyAction(messages: { folder: string; uid: number }[], action: 'trash'): Promise<unknown>
    deleteMessages(messages: { folder: string; uid: number }[]): Promise<unknown>
  }>
  /** Exchange Web Services; results are per item, with an error object for each item the server refused. */
  exchange?(): Promise<{ deleteItems(itemIds: string[], deleteType: 'MoveToDeletedItems' | 'HardDelete'): Promise<unknown[]> }>
  /** POP3: removes the server copies of exactly these downloaded messages (DELE, counted only after a confirmed QUIT). */
  pop3?(): { removeFromServer(messageIds: string[]): Promise<unknown> }
  /** Microsoft's Deleted Items folder id, from the synchronized special folders. */
  microsoftDeletedItems?: string
}

const EXCHANGE_BATCH = 100

/**
 * Removes exactly the archived messages from the server: never whole
 * conversations, so newer or excluded messages of the same thread stay put.
 * Messages no longer in the local cache were already moved or deleted by a
 * synchronization and are skipped. Returning normally means the provider
 * confirmed the removal (or the server copy was already gone); a provider
 * without a branch here throws, so a removal is never reported that did not
 * happen.
 */
export async function removeArchivedMessages(clients: ArchiveRemovalClients, request: ArchiveRemovalRequest) {
  if (!request.messages.length) return
  const ids = request.messages.map((message) => message.id)
  if (clients.provider === 'gmail') {
    if (request.mode === 'delete') throw new Error(mailArchiveDeleteUnavailable('gmail'))
    await clients.gmail().trashMessages(ids)
    return
  }
  if (clients.provider === 'microsoft') {
    if (request.mode === 'delete') await clients.microsoft().permanentDeleteMessages(ids)
    else {
      if (!clients.microsoftDeletedItems) throw new Error('Microsoft did not expose the Deleted Items folder')
      await clients.microsoft().applyAction(ids, 'trash', clients.microsoftDeletedItems)
    }
    return
  }
  if (clients.provider === 'exchange') {
    if (!clients.exchange) throw new Error('No Exchange connection is available to remove archived messages; the server copies were kept')
    // Exchange keeps the EWS ItemId in remoteUid. A cached message without one cannot be addressed.
    const itemIds = request.messages.flatMap((message) => message.remoteUid ? [message.remoteUid] : [])
    if (itemIds.length !== request.messages.length) throw new Error('Exchange did not report an item id for an archived message, so its server copy could not be removed')
    const client = await clients.exchange()
    for (let start = 0; start < itemIds.length; start += EXCHANGE_BATCH) {
      const batch = itemIds.slice(start, start + EXCHANGE_BATCH)
      const results = await client.deleteItems(batch, request.mode === 'delete' ? 'HardDelete' : 'MoveToDeletedItems')
      if (results.length !== batch.length) throw new Error('Exchange did not confirm the removal of every archived message')
      // An item already moved or deleted elsewhere is gone from its folder, which is the outcome wanted.
      const failure = results.find((result) => result instanceof Error && (result as { code?: string }).code !== 'ErrorItemNotFound')
      if (failure) throw failure
    }
    return
  }
  if (clients.provider === 'pop3') {
    // POP3 has no Trash: the only server removal is a permanent DELE.
    if (request.mode !== 'delete') throw new Error(mailArchiveTrashUnavailable('pop3'))
    if (!clients.pop3) throw new Error('No POP3 connection is available to remove archived messages; the server copies were kept')
    await clients.pop3().removeFromServer(ids)
    return
  }
  if (!IMAP_PROVIDERS.has(clients.provider)) {
    // Never report a removal for a provider this function has no server call for.
    throw new Error(`Automatic archiving cannot remove messages from the server of a “${clients.provider}” account. The server copies were kept.`)
  }
  const located = request.messages.flatMap((message) => message.remoteFolderId && message.remoteUid && Number.isSafeInteger(Number(message.remoteUid))
    ? [{ folder: message.remoteFolderId, uid: Number(message.remoteUid) }] : [])
  if (!located.length) return
  const client = await clients.imap()
  if (request.mode === 'delete') await client.deleteMessages(located)
  else await client.applyAction(located, 'trash')
}
