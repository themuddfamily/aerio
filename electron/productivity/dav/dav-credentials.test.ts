import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DavCredentialVault } from './dav-credentials'
import { fakeSecureStorage } from './dav-test-harness'

const directories: string[] = []
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })
const vaultPath = () => { const directory = mkdtempSync(join(tmpdir(), 'aerio-dav-vault-')); directories.push(directory); return join(directory, 'dav-credentials.dat') }

describe('DAV credential vault', () => {
  it('encrypts passwords, survives reopening, and deletes the file when empty', () => {
    const path = vaultPath()
    const vault = new DavCredentialVault(path, fakeSecureStorage())
    vault.save('a', 'secret-a')
    vault.save('b', 'secret-b')
    expect(readFileSync(path, 'utf8')).not.toContain('secret')
    const reopened = new DavCredentialVault(path, fakeSecureStorage())
    expect([reopened.password('a'), reopened.has('b'), reopened.has('c')]).toEqual(['secret-a', true, false])
    reopened.remove('a')
    reopened.remove('missing')
    expect(new DavCredentialVault(path, fakeSecureStorage()).password('a')).toBeUndefined()
    reopened.remove('b')
    expect(existsSync(path)).toBe(false)
  })

  it('refuses to save without OS encryption and treats an unreadable file as empty', () => {
    const path = vaultPath()
    const insecure = { ...fakeSecureStorage(), isEncryptionAvailable: () => false }
    expect(() => new DavCredentialVault(path, insecure).save('a', 'secret')).toThrow(/Secure credential storage is unavailable/)
    expect(existsSync(path)).toBe(false)
    writeFileSync(path, 'not-base64-ciphertext')
    expect(new DavCredentialVault(path, { ...fakeSecureStorage(), decryptString: () => { throw new Error('bad') } }).password('a')).toBeUndefined()
  })

  it('keeps a copy of an unreadable file instead of overwriting it', () => {
    const path = vaultPath()
    const first = new DavCredentialVault(path, fakeSecureStorage())
    first.save('a', 'secret-a')
    first.save('b', 'secret-b')
    const original = readFileSync(path, 'utf8')
    const storage = fakeSecureStorage()
    let failing = true
    const vault = new DavCredentialVault(path, { ...storage, decryptString: (value) => { if (failing) throw new Error('keyring locked'); return storage.decryptString(value) } })
    expect(vault.has('a')).toBe(false)
    // Reading alone changes nothing on disk.
    expect(readFileSync(path, 'utf8')).toBe(original)
    vault.save('c', 'secret-c')
    failing = false
    const copies = readdirSync(dirname(path)).filter((name) => /^dav-credentials\.dat\.unreadable-\d+$/.test(name))
    expect(copies).toHaveLength(1)
    expect(readFileSync(join(dirname(path), copies[0]), 'utf8')).toBe(original)
    expect(new DavCredentialVault(path, fakeSecureStorage()).password('c')).toBe('secret-c')
    // The copy is taken once; later saves replace Aerio's own file as usual.
    vault.save('d', 'secret-d')
    expect(readdirSync(dirname(path)).filter((name) => name.includes('.unreadable-'))).toHaveLength(1)
  })
})
