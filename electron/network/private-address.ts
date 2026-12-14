import { isIP } from 'node:net'

/**
 * One definition of "an address Aerio must not fetch from on behalf of message content":
 * loopback, private (RFC 1918), carrier-grade NAT, link-local, unique-local, multicast, reserved and
 * unspecified addresses, in IPv4, IPv6 and IPv4-mapped IPv6 form. Anything that is not an IP address is
 * treated as private, so a caller that passes something unexpected fails closed.
 */

function privateIpv4(address: string) {
  const [a, b] = address.split('.').map(Number)
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224
}

/** Expands an IPv6 address (already validated by `isIP`) to its eight 16-bit groups. */
function ipv6Groups(address: string) {
  let value = address
  // A dotted IPv4 tail occupies the last two groups.
  const tail = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(value)
  if (tail) {
    const [a, b, c, d] = tail.slice(2).map(Number)
    value = `${tail[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const [head, rest] = value.split('::')
  const left = head ? head.split(':') : []
  const right = rest ? rest.split(':') : []
  const middle = rest === undefined ? [] : new Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0')
  return [...left, ...middle, ...right].map((group) => Number.parseInt(group, 16))
}

export function isPrivateAddress(address: string) {
  if (typeof address !== 'string') return true
  // Tolerate the bracketed URL form and drop a zone identifier (fe80::1%eth0).
  const value = address.trim().replace(/^\[|\]$/g, '').replace(/%.*$/, '').toLowerCase()
  if (isIP(value) === 4) return privateIpv4(value)
  if (isIP(value) !== 6) return true
  const groups = ipv6Groups(value)
  if (groups.length !== 8 || groups.some((group) => !Number.isInteger(group))) return true
  const embeddedIpv4 = () => `${groups[6] >> 8}.${groups[6] & 0xff}.${groups[7] >> 8}.${groups[7] & 0xff}`
  // ::/128 (unspecified), ::1 (loopback) and the deprecated IPv4-compatible ::a.b.c.d form.
  if (groups.slice(0, 6).every((group) => group === 0)) return groups[6] === 0 && groups[7] <= 1 ? true : privateIpv4(embeddedIpv4())
  // ::ffff:a.b.c.d — IPv4-mapped; judged by the IPv4 address it carries.
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) return privateIpv4(embeddedIpv4())
  const first = groups[0]
  return (first & 0xfe00) === 0xfc00 || // fc00::/7 unique local
    (first & 0xffc0) === 0xfe80 || // fe80::/10 link-local
    (first & 0xff00) === 0xff00 // ff00::/8 multicast
}
