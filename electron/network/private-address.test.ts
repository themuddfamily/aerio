import { describe, expect, it } from 'vitest'
import { isPrivateAddress } from './private-address'

describe('isPrivateAddress', () => {
  it.each([
    // Loopback and unspecified.
    '127.0.0.1', '127.255.255.254', '0.0.0.0', '0.1.2.3', '::1', '::', '0:0:0:0:0:0:0:1', '0:0:0:0:0:0:0:0',
    // RFC 1918.
    '10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.255', '192.168.0.1', '192.168.255.255',
    // Link-local and carrier-grade NAT (100.64.0.0/10).
    '169.254.0.1', '169.254.169.254', '100.64.0.1', '100.100.100.100', '100.127.255.255',
    // Multicast and reserved.
    '224.0.0.1', '239.255.255.250', '240.0.0.1', '255.255.255.255',
    // IPv4-mapped IPv6, dotted and hexadecimal.
    '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:192.168.1.1', '::ffff:169.254.169.254', '::ffff:100.64.0.1', '::ffff:0.0.0.0',
    '::ffff:7f00:1', '::FFFF:7F00:0001', '::ffff:a00:1', '::ffff:c0a8:101', '0:0:0:0:0:ffff:7f00:1',
    // IPv4-compatible form of a private address.
    '::127.0.0.1', '::10.0.0.1',
    // Unique local fc00::/7.
    'fc00::1', 'fd00::1', 'fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'FD12:3456:789a::1',
    // Link-local fe80::/10.
    'fe80::1', 'fe90::1', 'fea0::1', 'febf::1', 'fe80::1%eth0',
    // Multicast ff00::/8.
    'ff00::1', 'ff02::1', 'ff05::2', 'ffff::1',
    // Bracketed URL form.
    '[::1]', '[fe80::1]', '[::ffff:127.0.0.1]'
  ])('treats %s as private', (address) => {
    expect(isPrivateAddress(address)).toBe(true)
  })

  it.each([
    '1.1.1.1', '8.8.8.8', '93.184.216.34', '9.255.255.255', '11.0.0.1', '100.63.255.255', '100.128.0.1',
    '126.255.255.255', '128.0.0.1', '169.253.255.255', '169.255.0.1', '172.15.255.255', '172.32.0.1',
    '192.167.255.255', '192.169.0.1', '223.255.255.255',
    '2606:4700:4700::1111', '2001:4860:4860::8888', '2a00:1450:4001:81b::200e', '[2606:4700:4700::1111]',
    '::ffff:8.8.8.8', '::ffff:808:808', '::ffff:93.184.216.34',
    // Just outside each IPv6 range.
    'fbff::1', 'fe00::1', 'fe7f::1', 'fec0::1', 'feff::1', '2001:db8:fc00::1', '2001:db8::ffff:7f00:1'
  ])('treats %s as public', (address) => {
    expect(isPrivateAddress(address)).toBe(false)
  })

  it.each(['', 'localhost', 'example.com', '999.1.1.1', '1.2.3', '::ffff:999.0.0.1', 'gggg::1', '1:2:3:4:5:6:7:8:9', '127.0.0.1:80'])('fails closed for %j, which is not an IP address', (value) => {
    expect(isPrivateAddress(value)).toBe(true)
  })

  it('fails closed for values that are not strings', () => {
    expect(isPrivateAddress(undefined as unknown as string)).toBe(true)
    expect(isPrivateAddress(null as unknown as string)).toBe(true)
  })
})
