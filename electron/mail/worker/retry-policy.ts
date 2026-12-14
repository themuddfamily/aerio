/**
 * Failure classification and backoff for the mail worker's durable operation queue and its
 * background account polling. Pure: errors are inspected by shape, never by class identity.
 *
 * Shapes the provider clients actually throw:
 * - GmailApiError / MicrosoftGraphError / EwsHttpError: numeric `status` (plus Gmail `reason`, Graph `code`).
 * - EwsAuthError: `status` 401. EwsNetworkError / EwsUnsupportedError: recognized by `name`.
 * - EwsError: an EWS response `code` such as ErrorServerBusy or ErrorItemNotFound.
 * - fetch (undici): TypeError "fetch failed" whose `cause` carries the socket `code`.
 * - ImapFlow: `authenticationFailed`, `serverResponseCode`, and `code` (NoConnection, ETIMEOUT, ETHROTTLE…).
 * - Credential requests answered by the main process: a plain Error with only a message.
 */

export type ProviderFailureKind = 'transient' | 'auth' | 'permanent'

export interface ProviderFailure {
  kind: ProviderFailureKind
  /** The provider reported that the addressed item no longer exists (HTTP 404/410 or ErrorItemNotFound). */
  gone: boolean
  /** A wait the provider asked for, when the error exposes one. */
  retryAfterMs?: number
}

export const OPERATION_RETRY_BASE_MS = 2_000
export const OPERATION_RETRY_CAP_MS = 5 * 60_000
/** A provider-requested wait is honoured up to this long. */
export const RETRY_AFTER_CAP_MS = 60 * 60_000
/** Attempts a permanently failing operation gets before the local change is restored. */
export const PERMANENT_OPERATION_ATTEMPTS = 5
export const SYNC_BACKOFF_BASE_MS = 30_000
export const SYNC_BACKOFF_CAP_MS = 15 * 60_000

const NETWORK_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'ENETUNREACH', 'ENETDOWN',
  'EHOSTUNREACH', 'EHOSTDOWN', 'EADDRNOTAVAIL', 'ERR_SOCKET_CONNECTION_TIMEOUT', 'ERR_NETWORK', 'ERR_INTERNET_DISCONNECTED',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_CLOSED', 'UND_ERR_DESTROYED',
  // ImapFlow connection failures and throttling.
  'NoConnection', 'EConnectionClosed', 'ClosedAfterConnectTLS', 'ClosedAfterConnectText', 'ETIMEOUT', 'CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT', 'ETHROTTLE',
  // EWS response codes the server documents as temporary (the same set EwsClient treats as transient).
  'ErrorServerBusy', 'ErrorTimeoutExpired', 'ErrorInternalServerTransientError', 'ErrorMailboxStoreUnavailable', 'ErrorConnectionFailed', 'ErrorMailboxMoveInProgress'
])
/** Gmail reports quota and backend trouble as 403 with one of these reasons. */
const RATE_LIMIT_REASONS = new Set(['ratelimitexceeded', 'userratelimitexceeded', 'dailylimitexceeded', 'quotaexceeded', 'backenderror', 'toomanyrequests', 'activitylimitreached', 'applicationthrottled'])
const IMAP_AUTH_RESPONSES = new Set(['AUTHENTICATIONFAILED', 'AUTHORIZATIONFAILED', 'EXPIRED'])
const IMAP_TRANSIENT_RESPONSES = new Set(['UNAVAILABLE', 'INUSE'])
const TRANSIENT_NAMES = new Set(['AbortError', 'TimeoutError'])

const AUTH_MESSAGE = /invalid_grant|connect(ed)? again|reconnect (this|the|your) account|unauthori[sz]ed|authentication failed|invalid credentials|login failed|password entered again|token (has )?(been )?(expired|revoked)/i
const NETWORK_MESSAGE = /fetch failed|network (error|request failed|is unreachable|connection)|socket (hang up|closed|disconnected|timeout)|connection (closed|reset|lost|ended|timed out|timeout|refused|not available|was aborted)|\btimed out\b|unexpected close|could not be reached|getaddrinfo|\b(ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|ENETUNREACH|EHOSTUNREACH)\b|temporarily unavailable|try again later|aerio is offline/i

type Shape = Record<string, unknown>

const isObject = (value: unknown): value is Shape => typeof value === 'object' && value !== null
const text = (value: unknown) => typeof value === 'string' ? value : ''

/** The error, its `cause` chain, and the members of an AggregateError (Node's dual-stack connect failures). */
function chain(error: unknown) {
  const seen: Shape[] = []
  const visit = (value: unknown, depth: number) => {
    if (!isObject(value) || depth > 4 || seen.includes(value)) return
    seen.push(value)
    visit(value.cause, depth + 1)
    if (Array.isArray(value.errors)) for (const item of value.errors.slice(0, 8)) visit(item, depth + 1)
  }
  visit(error, 0)
  return seen
}

function httpStatus(error: Shape) {
  for (const key of ['status', 'statusCode']) {
    const value = error[key]
    if (typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599) return value
  }
  return undefined
}

function retryAfterMs(error: Shape, now: number) {
  for (const key of ['retryAfterMs', 'throttleReset', 'backOffMs']) {
    const value = error[key]
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  }
  const header = error.retryAfter
  if (typeof header === 'number' && Number.isFinite(header) && header > 0) return header * 1_000
  if (typeof header === 'string' && header.trim()) {
    const seconds = Number(header)
    if (Number.isFinite(seconds)) return seconds > 0 ? seconds * 1_000 : undefined
    const until = Date.parse(header) - now
    if (until > 0) return until
  }
  return undefined
}

function classifyStatus(status: number, error: Shape): ProviderFailureKind {
  if (status === 401) return 'auth'
  if (status === 408 || status === 425 || status === 429) return 'transient'
  if (status >= 500) return status === 501 || status === 505 ? 'permanent' : 'transient'
  if (status === 403 && (RATE_LIMIT_REASONS.has(text(error.reason).toLowerCase()) || RATE_LIMIT_REASONS.has(text(error.code).toLowerCase()))) return 'transient'
  return 'permanent'
}

/**
 * Sorts a provider failure into "retry until it works" (transient), "wait for the account to be
 * reconnected" (auth), or "will not succeed as asked" (permanent). Unknown errors are permanent
 * unless they look like a network failure.
 */
export function classifyProviderFailure(error: unknown, now = Date.now()): ProviderFailure {
  const errors = chain(error)
  const top = errors[0]
  const message = top ? text(top.message) : String(error)
  const wait = errors.map((item) => retryAfterMs(item, now)).find((value) => value !== undefined)
  const failure = (kind: ProviderFailureKind, gone = false): ProviderFailure => ({ kind, gone, ...(kind === 'transient' && wait !== undefined ? { retryAfterMs: wait } : {}) })

  const status = top ? httpStatus(top) : undefined
  if (top && status !== undefined) {
    // EwsHttpError 404 means the EWS endpoint is wrong, not that a message is missing.
    return failure(classifyStatus(status, top), (status === 404 || status === 410) && text(top.name) !== 'EwsHttpError')
  }
  if (errors.some((item) => item.authenticationFailed === true || text(item.name) === 'EwsAuthError' || IMAP_AUTH_RESPONSES.has(text(item.serverResponseCode).toUpperCase()))) return failure('auth')
  if (top && text(top.name) === 'EwsUnsupportedError') return failure('permanent')
  if (top && text(top.name) === 'EwsNetworkError') return failure(/too large/i.test(message) ? 'permanent' : 'transient')
  if (errors.some((item) => NETWORK_CODES.has(text(item.code)) || TRANSIENT_NAMES.has(text(item.name)) || IMAP_TRANSIENT_RESPONSES.has(text(item.serverResponseCode).toUpperCase()))) return failure('transient')
  if (top && text(top.code) === 'ErrorItemNotFound') return failure('permanent', true)
  if (AUTH_MESSAGE.test(message)) return failure('auth')
  if (errors.some((item) => NETWORK_MESSAGE.test(text(item.message))) || (!top && NETWORK_MESSAGE.test(message))) return failure('transient')
  return failure('permanent')
}

/**
 * Delay before retrying a transient failure: exponential in the stored attempt count, capped at
 * five minutes, with jitter so queued changes do not retry in lockstep. A provider-requested wait
 * is a floor.
 */
export function transientRetryDelayMs(attempts: number, requestedMs?: number, random: () => number = Math.random) {
  const exponent = Math.min(Math.max(Math.trunc(attempts) || 0, 0), 20)
  const capped = Math.min(OPERATION_RETRY_CAP_MS, OPERATION_RETRY_BASE_MS * 2 ** exponent)
  const jittered = Math.round(capped * (0.75 + 0.25 * random()))
  const requested = requestedMs !== undefined && Number.isFinite(requestedMs) && requestedMs > 0 ? Math.min(RETRY_AFTER_CAP_MS, Math.ceil(requestedMs)) : 0
  return Math.max(jittered, requested)
}

/** Delay between the limited attempts of a permanent failure (unchanged from the original queue: 2 s doubling). */
export function permanentRetryDelayMs(attempts: number) {
  return Math.min(OPERATION_RETRY_CAP_MS, (2 ** Math.max(attempts, 0)) * OPERATION_RETRY_BASE_MS)
}

/**
 * Wait before an account whose synchronization keeps failing is polled again: 30 s doubling per
 * consecutive failure, capped at 15 minutes, with jitter. Zero for a healthy account.
 */
export function syncFailureBackoffMs(consecutiveFailures: number, random: () => number = Math.random) {
  if (!(consecutiveFailures > 0)) return 0
  const capped = Math.min(SYNC_BACKOFF_CAP_MS, SYNC_BACKOFF_BASE_MS * 2 ** Math.min(Math.trunc(consecutiveFailures) - 1, 20))
  return Math.round(capped * (0.75 + 0.25 * random()))
}
