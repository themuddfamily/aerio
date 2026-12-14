import type { MailLabel, MailActionKind, MailSendOptions } from '@shared/types/mail-types'
import { normalizeSendOptions } from '@shared/mail/mail-send-options'
import { MICROSOFT_FOCUSED_LABEL, MICROSOFT_OTHER_LABEL } from '@shared/mail/mail-categories'

interface GraphPage<T> {
  value: T[]
  '@odata.nextLink'?: string
  '@odata.deltaLink'?: string
}

export interface GraphFolder {
  id: string
  displayName: string
  parentMailFolderId?: string
  childFolderCount?: number
  specialUse?: string
}

export interface GraphMessage {
  id: string
  changeKey?: string
  conversationId?: string
  parentFolderId?: string
  receivedDateTime?: string
  sentDateTime?: string
  isRead?: boolean
  importance?: string
  flag?: { flagStatus?: string }
  isDraft?: boolean
  categories?: string[]
  /** Focused Inbox classification; only meaningful for Inbox messages. */
  inferenceClassification?: 'focused' | 'other'
  '@removed'?: { reason?: string }
}

export const GRAPH_HEADER_FIELDS = 'id,conversationId,parentFolderId,subject,from,toRecipients,ccRecipients,internetMessageId,internetMessageHeaders,receivedDateTime,sentDateTime,bodyPreview,hasAttachments,isRead,importance,flag,isDraft,categories,inferenceClassification'

export interface GraphRecipient {
  emailAddress?: { name?: string; address?: string }
}

export interface GraphMessageFields extends GraphMessage {
  subject?: string
  from?: GraphRecipient
  toRecipients?: GraphRecipient[]
  ccRecipients?: GraphRecipient[]
  internetMessageId?: string
  internetMessageHeaders?: { name: string; value: string }[]
  bodyPreview?: string
  hasAttachments?: boolean
  body?: { contentType?: 'text' | 'html'; content?: string }
}

export interface GraphAttachmentInfo {
  id: string
  name?: string
  contentType?: string
  size?: number
  isInline?: boolean
}

export function microsoftMessageLabels(folder: GraphFolder, message: GraphMessage) {
  const value = folder.displayName.toLowerCase()
  const special = folder.specialUse
  const labels = ['folder:' + folder.id]
  if (special === 'inbox' || value === 'inbox') {
    labels.push('INBOX')
    // Recorded as Aerio-only labels so the inbox tabs can map Focused/Other (E33).
    if (message.inferenceClassification === 'focused') labels.push(MICROSOFT_FOCUSED_LABEL)
    if (message.inferenceClassification === 'other') labels.push(MICROSOFT_OTHER_LABEL)
  }
  if (special === 'sentitems' || value.includes('sent')) labels.push('SENT')
  if (special === 'drafts' || value.includes('draft') || message.isDraft) labels.push('DRAFT')
  if (special === 'junkemail' || value.includes('junk') || value.includes('spam')) labels.push('SPAM')
  if (special === 'deleteditems' || value.includes('deleted') || value.includes('trash')) labels.push('TRASH')
  if (special === 'archive' || value.includes('archive')) labels.push('ARCHIVE')
  if (!message.isRead) labels.push('UNREAD')
  if (message.flag?.flagStatus === 'flagged') labels.push('STARRED')
  if (message.importance === 'high') labels.push('IMPORTANT')
  for (const category of message.categories ?? []) if (category.trim()) labels.push('category:' + category.trim())
  return [...new Set(labels)]
}

export interface GraphDateTimeTimeZone {
  dateTime: string
  timeZone: string
}

export interface GraphAutomaticRepliesSetting {
  status?: 'disabled' | 'alwaysEnabled' | 'scheduled'
  externalAudience?: 'none' | 'contactsOnly' | 'all'
  internalReplyMessage?: string
  externalReplyMessage?: string
  scheduledStartDateTime?: GraphDateTimeTimeZone
  scheduledEndDateTime?: GraphDateTimeTimeZone
}

export interface GraphCalendar {
  id: string
  name: string
  canEdit?: boolean
  isDefaultCalendar?: boolean
  owner?: { name?: string; address?: string }
}

export class MicrosoftGraphError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message)
    this.name = 'MicrosoftGraphError'
  }
}

export class MicrosoftGraphClient {
  /**
   * `mailbox` addresses another user's or a shared mailbox (/users/{address}) for the folder and
   * message operations (E40); without it they use the signed-in mailbox (/me).
   */
  constructor(private readonly token: () => Promise<string>, private readonly options: { mailbox?: string } = {}) {}

  private get base() { return this.options.mailbox ? `/users/${encodeURIComponent(this.options.mailbox)}` : '/me' }

  private async response(path: string, init: RequestInit = {}, attempt = 0): Promise<Response> {
    const response = await fetch(path.startsWith('https://') ? path : `https://graph.microsoft.com/v1.0${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${await this.token()}`,
        Accept: 'application/json',
        Prefer: 'IdType="ImmutableId"',
        ...init.headers
      }
    })
    if (!response.ok && (response.status === 429 || response.status >= 500) && attempt < 6) {
      const retryHeader = response.headers.get('retry-after')
      const retrySeconds = Number(retryHeader)
      const retryDate = retryHeader && !Number.isFinite(retrySeconds) ? Date.parse(retryHeader) - Date.now() : 0
      const delay = Number.isFinite(retrySeconds) && retrySeconds > 0
        ? retrySeconds * 1_000
        : retryDate > 0 ? retryDate : Math.min(64_000, (2 ** attempt) * 1_000 + Math.floor(Math.random() * 1_000))
      await new Promise((resolve) => setTimeout(resolve, delay))
      return this.response(path, init, attempt + 1)
    }
    return response
  }

  private async request<T>(path: string, init: RequestInit = {}) {
    const response = await this.response(path, init)
    if (!response.ok) {
      const value = await response.json().catch(() => ({})) as { error?: { message?: string; code?: string } }
      throw new MicrosoftGraphError(value.error?.message ?? `Microsoft Graph request failed (${response.status})`, response.status, value.error?.code)
    }
    if (response.status === 204 || response.status === 202 || response.headers.get('content-length') === '0') return undefined as T
    const text = await response.text()
    return text ? JSON.parse(text) as T : undefined as T
  }

  async listFolders() {
    const all: GraphFolder[] = []
    let next: string | undefined = `${this.base}/mailFolders?$top=100&includeHiddenFolders=true&$select=id,displayName,parentMailFolderId,childFolderCount`
    while (next) {
      const page: GraphPage<GraphFolder> = await this.request(next)
      all.push(...page.value)
      next = page['@odata.nextLink']
    }
    for (let index = 0; index < all.length; index += 1) {
      const parent = all[index]
      if (!parent.childFolderCount) continue
      let childrenNext: string | undefined = `${this.base}/mailFolders/${encodeURIComponent(parent.id)}/childFolders?$top=100&includeHiddenFolders=true&$select=id,displayName,parentMailFolderId,childFolderCount`
      while (childrenNext) {
        const page: GraphPage<GraphFolder> = await this.request(childrenNext)
        for (const child of page.value) if (!all.some((item) => item.id === child.id)) all.push(child)
        childrenNext = page['@odata.nextLink']
      }
    }
    const wellKnown = ['inbox', 'sentitems', 'drafts', 'deleteditems', 'archive', 'junkemail']
    const special = await Promise.all(wellKnown.map(async (name) => {
      try { return { ...(await this.request<GraphFolder>(`${this.base}/mailFolders/${name}?$select=id,displayName,parentMailFolderId,childFolderCount`)), specialUse: name } }
      catch { return undefined }
    }))
    for (const folder of special) {
      if (!folder) continue
      const index = all.findIndex((item) => item.id === folder.id)
      if (index >= 0) all[index] = folder
      else all.push(folder)
    }
    return all
  }

  /** `since` limits a new delta to the sync window (E36); an existing delta link keeps the filter it was created with. */
  async delta(folderId: string, deltaLink?: string, since?: Date) {
    const messages: GraphMessage[] = []
    const filter = since ? `&$filter=${encodeURIComponent(`receivedDateTime ge ${since.toISOString()}`)}` : ''
    let next: string | undefined = deltaLink ?? `${this.base}/mailFolders/${encodeURIComponent(folderId)}/messages/delta?$select=id,conversationId,parentFolderId,receivedDateTime,sentDateTime,isRead,importance,flag,isDraft,categories,inferenceClassification${filter}&$top=100`
    let checkpoint: string | undefined
    while (next) {
      const page: GraphPage<GraphMessage> = await this.request(next)
      messages.push(...page.value)
      next = page['@odata.nextLink']
      checkpoint = page['@odata.deltaLink'] ?? checkpoint
    }
    return { messages, deltaLink: checkpoint }
  }

  /** Header fields only, or headers plus the text/HTML body; never the MIME original or attachment bytes (E36). */
  messageFields(id: string, withBody: boolean) {
    return this.request<GraphMessageFields>(`/me/messages/${encodeURIComponent(id)}?$select=${GRAPH_HEADER_FIELDS}${withBody ? ',body' : ''}`)
  }

  /** Attachment names and sizes without their content. */
  async attachmentList(id: string) {
    const all: GraphAttachmentInfo[] = []
    let next: string | undefined = `/me/messages/${encodeURIComponent(id)}/attachments?$select=id,name,contentType,size,isInline`
    while (next) {
      const page: GraphPage<GraphAttachmentInfo> = await this.request(next)
      all.push(...page.value)
      next = page['@odata.nextLink']
    }
    return all
  }

  /** Server-side search across the whole mailbox; returns at most `limit` matches. */
  async search(query: string, limit = 250) {
    const results: GraphMessage[] = []
    let next: string | undefined = `/me/messages?$search=${encodeURIComponent(`"${query.replaceAll('"', '')}"`)}&$select=id,conversationId,parentFolderId,receivedDateTime,sentDateTime,isRead,importance,flag,isDraft,categories,inferenceClassification&$top=50`
    while (next && results.length < limit) {
      const page: GraphPage<GraphMessage> = await this.request(next)
      results.push(...page.value)
      next = page['@odata.nextLink']
    }
    return results.slice(0, limit)
  }

  async rawMessage(id: string) {
    const response = await this.response(`${this.base}/messages/${encodeURIComponent(id)}/$value`, { headers: { Accept: 'message/rfc822' } })
    if (!response.ok) throw new MicrosoftGraphError(`Microsoft could not download a message (${response.status})`, response.status)
    return response.arrayBuffer()
  }

  async messageRaw(id: string) {
    const response = await this.response(`${this.base}/messages/${encodeURIComponent(id)}/$value`, { headers: { Accept: 'message/rfc822' } })
    if (!response.ok) throw new MicrosoftGraphError(`Microsoft could not download a message (${response.status})`, response.status)
    return Buffer.from(await response.arrayBuffer())
  }

  /** Read/flag/importance/category state of one message (for downloads resumed without a delta page). */
  messageState(id: string) {
    return this.request<GraphMessage>(`${this.base}/messages/${encodeURIComponent(id)}?$select=id,changeKey,conversationId,parentFolderId,receivedDateTime,isRead,importance,flag,categories`)
  }

  async copyMessage(id: string, destinationId: string) {
    await this.request(`${this.base}/messages/${encodeURIComponent(id)}/copy`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ destinationId }) })
  }

  async applyAction(ids: string[], action: MailActionKind, folderId?: string) {
    for (const id of ids) {
      if (action === 'trash' || action === 'archive' || action === 'untrash' || action === 'unarchive' || action === 'label' || action === 'move') {
        if (!folderId) throw new Error('Microsoft did not expose the destination mail folder')
        await this.request(`${this.base}/messages/${encodeURIComponent(id)}/move`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ destinationId: folderId }) })
      } else {
        const body = action === 'read' ? { isRead: true }
          : action === 'unread' ? { isRead: false }
            : action === 'star' ? { flag: { flagStatus: 'flagged' } }
              : action === 'unstar' ? { flag: { flagStatus: 'notFlagged' } }
                : action === 'important' ? { importance: 'high' }
                  : action === 'unimportant' ? { importance: 'normal' } : undefined
        if (body) await this.request(`${this.base}/messages/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      }
    }
  }

  /** Permanently deletes individual messages (not moved to Deleted Items). Already-missing messages count as deleted. */
  async permanentDeleteMessages(ids: string[]) {
    for (const id of ids) {
      try {
        await this.request(`${this.base}/messages/${encodeURIComponent(id)}/permanentDelete`, { method: 'POST' })
      } catch (error) {
        if (!(error instanceof MicrosoftGraphError && error.status === 404)) throw error
      }
    }
  }

  /** Moves Inbox messages between Focused (Primary tab) and Other (every other tab). */
  async setInferenceClassification(ids: string[], label: string) {
    const inferenceClassification = label === MICROSOFT_OTHER_LABEL ? 'other' : 'focused'
    for (const id of ids) {
      await this.request(`/me/messages/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ inferenceClassification }) })
    }
  }

  async saveDraft(raw: Buffer, existingId?: string, options?: MailSendOptions) {
    if (existingId) await this.request(`/me/messages/${encodeURIComponent(existingId)}`, { method: 'DELETE' }).catch(() => undefined)
    const result = await this.request<{ id?: string; changeKey?: string }>('/me/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: raw.toString('base64')
    })
    if (!result?.id) throw new Error('Microsoft could not save the draft')
    const patched = await this.applySendOptions(result.id, options)
    return { id: result.id, revision: patched?.changeKey ?? result.changeKey }
  }

  // MIME import does not reliably map receipt headers, so the Graph message
  // properties are set explicitly whenever the user chose non-default options.
  async applySendOptions(id: string, value?: MailSendOptions) {
    const options = normalizeSendOptions(value)
    if (!options) return undefined
    return this.request<{ changeKey?: string }>(`/me/messages/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(graphSendOptions(options))
    })
  }

  async draftRevision(id: string) {
    const result = await this.request<Pick<GraphMessage, 'id' | 'changeKey' | 'isDraft'>>(`/me/messages/${encodeURIComponent(id)}?$select=id,changeKey,isDraft`)
    if (!result.isDraft || !result.changeKey) throw new Error('The Microsoft draft is no longer available for editing')
    return result.changeKey
  }

  async send(raw: Buffer, draftId?: string, options?: MailSendOptions) {
    if (draftId) {
      await this.applySendOptions(draftId, options)
      await this.request(`/me/messages/${encodeURIComponent(draftId)}/send`, { method: 'POST' })
      return
    }
    if (normalizeSendOptions(options)) {
      // sendMail with MIME cannot carry Graph properties; stage a draft first.
      const staged = await this.saveDraft(raw, undefined, options)
      await this.request(`/me/messages/${encodeURIComponent(staged.id)}/send`, { method: 'POST' })
      return
    }
    await this.request<void>('/me/sendMail', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: raw.toString('base64')
    })
  }

  deleteDraft(id: string) {
    return this.request<void>(`/me/messages/${encodeURIComponent(id)}`, { method: 'DELETE' })
  }

  /** The mailbox's SMTP proxy addresses (aliases), readable with User.Read. */
  senderAddresses() {
    return this.request<import('../compose/sender-identity').MicrosoftUserAddresses>('/me?$select=mail,proxyAddresses')
  }

  folder(id: string) {
    return this.request<GraphFolder & { totalItemCount?: number }>(`${this.base}/mailFolders/${encodeURIComponent(id)}?$select=id,displayName,parentMailFolderId,childFolderCount,totalItemCount`)
  }

  createFolder(displayName: string, parentId?: string) {
    const path = parentId ? `${this.base}/mailFolders/${encodeURIComponent(parentId)}/childFolders` : `${this.base}/mailFolders`
    return this.request<GraphFolder>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ displayName, isHidden: false }) })
  }

  renameFolder(id: string, displayName: string) {
    return this.request<GraphFolder>(`${this.base}/mailFolders/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ displayName }) })
  }

  // Graph moves folders with an action; "msgfolderroot" is the top level.
  moveFolder(id: string, parentId?: string) {
    return this.request<GraphFolder>(`/me/mailFolders/${encodeURIComponent(id)}/move`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ destinationId: parentId ?? 'msgfolderroot' }) })
  }

  deleteFolder(id: string) {
    return this.request<void>(`${this.base}/mailFolders/${encodeURIComponent(id)}`, { method: 'DELETE' })
  }

  /** Calendars of this mailbox with whether the signed-in user may edit them (shared mailboxes, E40). */
  async listCalendars() {
    const all: GraphCalendar[] = []
    let next: string | undefined = `${this.base}/calendars?$top=100&$select=id,name,canEdit,owner,isDefaultCalendar`
    while (next) {
      const page: GraphPage<GraphCalendar> = await this.request(next)
      all.push(...page.value)
      next = page['@odata.nextLink']
    }
    return all
  }

  /** Sets From (and Sender for send on behalf) on a staged draft of the signed-in user. */
  async setMessageSender(id: string, from: string, sender?: string) {
    await this.request(`/me/messages/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: { emailAddress: { address: from } }, ...(sender ? { sender: { emailAddress: { address: sender } } } : {}) })
    })
  }

  sendDraft(id: string) {
    return this.request<void>(`/me/messages/${encodeURIComponent(id)}/send`, { method: 'POST' })
  }

  /** Needs MailboxSettings.Read or MailboxSettings.ReadWrite. */
  mailboxAutomaticReplies() {
    return this.request<{ automaticRepliesSetting?: GraphAutomaticRepliesSetting; timeZone?: string }>('/me/mailboxSettings?$select=automaticRepliesSetting,timeZone')
  }

  /** Needs MailboxSettings.ReadWrite. */
  async updateAutomaticReplies(setting: GraphAutomaticRepliesSetting) {
    await this.request('/me/mailboxSettings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ automaticRepliesSetting: setting })
    })
  }
}

export function graphSendOptions(options: MailSendOptions) {
  return {
    importance: options.importance ?? 'normal',
    isReadReceiptRequested: Boolean(options.requestReadReceipt),
    isDeliveryReceiptRequested: Boolean(options.requestDeliveryReceipt)
  }
}

export function microsoftLabels(accountId: string, folders: GraphFolder[]): MailLabel[] {
  const ids = new Set(folders.map((folder) => folder.id))
  return folders.map((folder) => ({
    accountId,
    id: `folder:${folder.id}`,
    name: folder.displayName,
    type: folder.specialUse ? 'system' : 'user',
    ...(folder.parentMailFolderId && ids.has(folder.parentMailFolderId) ? { parentId: `folder:${folder.parentMailFolderId}` } : {})
  }))
}
