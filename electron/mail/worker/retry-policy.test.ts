import { describe, expect, it } from 'vitest'
import { classifyProviderFailure, permanentRetryDelayMs, syncFailureBackoffMs, transientRetryDelayMs } from './retry-policy'

const httpError = (name: string, status: number, extra: Record<string, unknown> = {}) => Object.assign(new Error(`${name} ${status}`), { name, status, ...extra })
const kind = (error: unknown) => classifyProviderFailure(error).kind

describe('classifyProviderFailure', () => {
  it('treats network failures as transient, including fetch causes and aggregate connect errors', () => {
    for (const code of ['ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT']) {
      expect(kind(Object.assign(new Error('boom'), { code }))).toBe('transient')
      expect(kind(Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('inner'), { code }) }))).toBe('transient')
    }
    expect(kind(new TypeError('fetch failed'))).toBe('transient')
    expect(kind(Object.assign(new Error('opaque'), { cause: Object.assign(new Error('all failed'), { errors: [Object.assign(new Error('v6'), { code: 'ENETUNREACH' })] }) }))).toBe('transient')
    expect(kind(new Error('socket hang up'))).toBe('transient')
    expect(kind(new Error('Socket closed unexpectedly'))).toBe('transient')
    expect(kind(new Error('getaddrinfo ENOTFOUND imap.example.test'))).toBe('transient')
    expect(kind(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }))).toBe('transient')
    expect(kind('fetch failed')).toBe('transient')
  })

  it('treats HTTP 408, 425, 429, and 5xx as transient and Gmail quota 403s too', () => {
    for (const status of [408, 425, 429, 500, 502, 503, 504]) {
      expect(kind(httpError('GmailApiError', status))).toBe('transient')
      expect(kind(httpError('MicrosoftGraphError', status))).toBe('transient')
      expect(kind(httpError('EwsHttpError', status))).toBe('transient')
    }
    expect(kind(httpError('GmailApiError', 403, { reason: 'userRateLimitExceeded' }))).toBe('transient')
    expect(kind(httpError('GmailApiError', 403, { reason: 'rateLimitExceeded' }))).toBe('transient')
    expect(kind(httpError('MicrosoftGraphError', 501))).toBe('permanent')
  })

  it('recognizes IMAP connection drops, throttling, and EWS transient responses', () => {
    for (const code of ['NoConnection', 'EConnectionClosed', 'ETIMEOUT', 'ClosedAfterConnectTLS', 'GREETING_TIMEOUT']) expect(kind(Object.assign(new Error('Connection not available'), { code }))).toBe('transient')
    expect(classifyProviderFailure(Object.assign(new Error('Throttled'), { code: 'ETHROTTLE', throttleReset: 45_000 }))).toEqual({ kind: 'transient', gone: false, retryAfterMs: 45_000 })
    expect(kind(Object.assign(new Error('Command failed'), { responseStatus: 'NO', serverResponseCode: 'UNAVAILABLE' }))).toBe('transient')
    expect(kind(Object.assign(new Error('The server is busy'), { name: 'EwsError', code: 'ErrorServerBusy' }))).toBe('transient')
    expect(kind(Object.assign(new Error('The Exchange server could not be reached: connect ETIMEDOUT'), { name: 'EwsNetworkError' }))).toBe('transient')
    expect(kind(Object.assign(new Error('The Exchange response is too large'), { name: 'EwsNetworkError' }))).toBe('permanent')
  })

  it('treats sign-in failures as auth', () => {
    expect(kind(httpError('GmailApiError', 401))).toBe('auth')
    expect(kind(httpError('MicrosoftGraphError', 401, { code: 'InvalidAuthenticationToken' }))).toBe('auth')
    expect(kind(httpError('EwsAuthError', 401))).toBe('auth')
    expect(kind(Object.assign(new Error('Command failed'), { authenticationFailed: true, serverResponseCode: 'AUTHENTICATIONFAILED' }))).toBe('auth')
    for (const message of ['invalid_grant', 'This account needs to be connected again', 'This Microsoft account needs to be connected again', 'Authentication failed: this POP3 account needs its password entered again', 'Invalid credentials (Failure)', 'Token has been expired or revoked.']) {
      expect(kind(new Error(message))).toBe('auth')
    }
  })

  it('treats other 4xx and unknown errors as permanent, flagging missing items', () => {
    for (const status of [400, 403, 409, 412, 422]) expect(classifyProviderFailure(httpError('GmailApiError', status))).toEqual({ kind: 'permanent', gone: false })
    expect(classifyProviderFailure(httpError('GmailApiError', 404))).toEqual({ kind: 'permanent', gone: true })
    expect(classifyProviderFailure(httpError('MicrosoftGraphError', 410))).toEqual({ kind: 'permanent', gone: true })
    // An EWS endpoint that answers 404 is a wrong URL, not a missing message.
    expect(classifyProviderFailure(httpError('EwsHttpError', 404))).toEqual({ kind: 'permanent', gone: false })
    expect(classifyProviderFailure(Object.assign(new Error('The specified object was not found in the store.'), { name: 'EwsError', code: 'ErrorItemNotFound' }))).toEqual({ kind: 'permanent', gone: true })
    expect(kind(Object.assign(new Error('unsupported'), { name: 'EwsUnsupportedError' }))).toBe('permanent')
    for (const message of ['temporary provider failure', 'The mail server does not expose a destination folder for archive', 'Message UID 7 is no longer available in INBOX', 'Microsoft did not expose the destination mail folder']) {
      expect(kind(new Error(message))).toBe('permanent')
    }
    expect(kind(undefined)).toBe('permanent')
    expect(kind({})).toBe('permanent')
  })

  it('reads a provider-requested wait from the shapes that carry one', () => {
    const now = Date.parse('2026-12-14T10:00:00Z')
    expect(classifyProviderFailure(httpError('GmailApiError', 429, { retryAfterMs: 90_000 })).retryAfterMs).toBe(90_000)
    expect(classifyProviderFailure(httpError('GmailApiError', 429, { retryAfter: 120 })).retryAfterMs).toBe(120_000)
    expect(classifyProviderFailure(httpError('GmailApiError', 503, { retryAfter: '30' })).retryAfterMs).toBe(30_000)
    expect(classifyProviderFailure(httpError('GmailApiError', 503, { retryAfter: 'Mon, 14 Dec 2026 10:01:00 GMT' }), now).retryAfterMs).toBe(60_000)
    expect(classifyProviderFailure(Object.assign(new Error('busy'), { code: 'ErrorServerBusy', backOffMs: 7_000 })).retryAfterMs).toBe(7_000)
    expect(classifyProviderFailure(httpError('GmailApiError', 429)).retryAfterMs).toBeUndefined()
    // Only a retry uses the wait.
    expect(classifyProviderFailure(httpError('GmailApiError', 400, { retryAfterMs: 90_000 })).retryAfterMs).toBeUndefined()
  })
})

describe('retry delays', () => {
  it('backs transient retries off exponentially to a five-minute cap with jitter and never stops', () => {
    expect(transientRetryDelayMs(1, undefined, () => 1)).toBe(4_000)
    expect(transientRetryDelayMs(1, undefined, () => 0)).toBe(3_000)
    expect(transientRetryDelayMs(4, undefined, () => 1)).toBe(32_000)
    for (const attempts of [8, 9, 50, 5_000]) {
      expect(transientRetryDelayMs(attempts, undefined, () => 1)).toBe(5 * 60_000)
      expect(transientRetryDelayMs(attempts, undefined, () => 0)).toBe(225_000)
    }
    expect(transientRetryDelayMs(Number.NaN, undefined, () => 1)).toBe(2_000)
  })

  it('honours a provider-requested wait as a floor, bounded to an hour', () => {
    expect(transientRetryDelayMs(1, 90_000, () => 1)).toBe(90_000)
    expect(transientRetryDelayMs(8, 1_000, () => 1)).toBe(5 * 60_000)
    expect(transientRetryDelayMs(1, 24 * 60 * 60_000, () => 1)).toBe(60 * 60_000)
  })

  it('keeps the original schedule for permanent failures', () => {
    expect([0, 1, 2, 3, 4].map(permanentRetryDelayMs)).toEqual([2_000, 4_000, 8_000, 16_000, 32_000])
  })

  it('backs failing accounts off from 30 seconds to a 15-minute cap and leaves healthy accounts alone', () => {
    expect(syncFailureBackoffMs(0)).toBe(0)
    expect([1, 2, 3, 4, 5, 6, 7, 100].map((count) => syncFailureBackoffMs(count, () => 1))).toEqual([30_000, 60_000, 120_000, 240_000, 480_000, 900_000, 900_000, 900_000])
    expect(syncFailureBackoffMs(1, () => 0)).toBe(22_500)
  })
})
