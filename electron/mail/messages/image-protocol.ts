import { nativeImage, protocol } from 'electron'
import { lookup } from 'node:dns/promises'
import { senderDomainFromEmail } from '@shared/mail/sender-avatar'
import { fetchWithNetworkProxy } from '../../network-proxy/network-proxy'
import { isPrivateAddress } from '../../network/private-address'
import { faviconDomainCandidates } from './favicon-domains'
import { fetchRemoteImage } from './remote-image-fetch'

/**
 * The `aerio-image:` protocol: user-approved remote message images (`aerio-image://fetch/<base64url>`), fetched
 * through the network proxy with every hop checked against private addresses, and sender icons
 * (`aerio-image://favicon/<domain>`). The scheme itself is registered as privileged in main.ts before the app is ready.
 */

const senderFaviconCache = new Map<string, { image: Buffer | null; expiresAt: number }>()
const senderFaviconCandidateRequests = new Map<string, Promise<Buffer | null>>()
const senderFaviconResolutionRequests = new Map<string, Promise<Buffer | null>>()

function cacheSenderFavicon(domain: string, image: Buffer | null) {
  if (senderFaviconCache.size >= 512) senderFaviconCache.delete(senderFaviconCache.keys().next().value as string)
  senderFaviconCache.set(domain, {
    image,
    expiresAt: Date.now() + (image ? 7 * 24 * 60 * 60_000 : 10 * 60_000)
  })
  return image
}

async function loadSenderFaviconCandidate(domain: string) {
  const cached = senderFaviconCache.get(domain)
  if (cached && cached.expiresAt > Date.now()) return cached.image
  senderFaviconCache.delete(domain)
  const existing = senderFaviconCandidateRequests.get(domain)
  if (existing) return existing
  const request = (async () => {
    try {
      const target = new URL('https://www.google.com/s2/favicons')
      target.searchParams.set('domain_url', `https://${domain}`)
      target.searchParams.set('sz', '64')
      const response = await fetchWithNetworkProxy(target.toString(), {
        credentials: 'omit',
        headers: { 'User-Agent': 'Aerio sender icon resolver', Accept: 'image/png,image/x-icon,image/*' }
      })
      const declaredSize = Number(response.headers.get('content-length') ?? 0)
      if (!response.ok || declaredSize > 512 * 1024) return cacheSenderFavicon(domain, null)
      const encoded = Buffer.from(await response.arrayBuffer())
      if (!encoded.length || encoded.length > 512 * 1024) return cacheSenderFavicon(domain, null)
      const image = nativeImage.createFromBuffer(encoded)
      if (image.isEmpty()) return cacheSenderFavicon(domain, null)
      const normalized = image.resize({ width: 64, height: 64, quality: 'best' }).toPNG()
      return cacheSenderFavicon(domain, normalized.length ? normalized : null)
    } catch {
      return cacheSenderFavicon(domain, null)
    }
  })()
  senderFaviconCandidateRequests.set(domain, request)
  try {
    return await request
  } finally {
    senderFaviconCandidateRequests.delete(domain)
  }
}

async function loadSenderFavicon(domain: string) {
  const cached = senderFaviconCache.get(domain)
  if (cached?.image && cached.expiresAt > Date.now()) return cached.image
  const existing = senderFaviconResolutionRequests.get(domain)
  if (existing) return existing
  const request = (async () => {
    for (const candidate of faviconDomainCandidates(domain)) {
      const image = await loadSenderFaviconCandidate(candidate)
      if (image) return cacheSenderFavicon(domain, image)
    }
    return cacheSenderFavicon(domain, null)
  })()
  senderFaviconResolutionRequests.set(domain, request)
  try {
    return await request
  } finally {
    senderFaviconResolutionRequests.delete(domain)
  }
}

export function registerRemoteImageProtocol() {
  protocol.handle('aerio-image', async (request) => {
    try {
      const url = new URL(request.url)
      if (url.hostname === 'favicon') {
        const requestedDomain = decodeURIComponent(url.pathname.replace(/^\//, '')).toLowerCase()
        const domain = senderDomainFromEmail(`sender@${requestedDomain}`)
        if (!domain || domain !== requestedDomain) return new Response('Blocked', { status: 403 })
        const image = await loadSenderFavicon(domain)
        return image
          ? new Response(Uint8Array.from(image), { headers: { 'Cache-Control': 'public, max-age=604800, immutable', 'Content-Type': 'image/png' } })
          : new Response('No sender icon', { status: 404 })
      }
      if (url.hostname !== 'fetch') return new Response('Not found', { status: 404 })
      const encoded = url.pathname.replace(/^\//, '')
      const remote = Buffer.from(encoded, 'base64url').toString('utf8')
      return await fetchRemoteImage(remote, {
        lookup: (hostname) => lookup(hostname, { all: true }),
        isPrivateAddress,
        fetch: (target, init) => fetchWithNetworkProxy(target, init)
      })
    } catch {
      return new Response('Invalid image URL', { status: 400 })
    }
  })
}
