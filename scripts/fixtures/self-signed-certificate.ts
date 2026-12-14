import { generateKeyPair } from 'node:crypto'
import { promisify } from 'node:util'
import forge from 'node-forge'

/**
 * Self-signed TLS certificates for loopback test servers. Test fixtures only:
 * nothing in the shipped application imports this.
 */
export interface CertificateAttribute { name: string; value: string }
export interface CertificateExtension { name: string; [option: string]: unknown }
export interface SelfSignedOptions {
  keySize?: number
  /** Signature digest. */
  algorithm?: 'sha256' | 'sha384' | 'sha512'
  /** Validity in days. */
  days?: number
  /** X.509 extensions in node-forge's shape. Defaults to a loopback CA-capable server certificate. */
  extensions?: CertificateExtension[]
}
export interface SelfSignedCertificate { private: string; public: string; cert: string }

const generateKeyPairAsync = promisify(generateKeyPair)

const loopbackExtensions: CertificateExtension[] = [
  { name: 'basicConstraints', cA: true },
  { name: 'keyUsage', keyCertSign: true, digitalSignature: true, keyEncipherment: true },
  { name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' }] }
]

export async function generate(attributes: CertificateAttribute[], options: SelfSignedOptions = {}): Promise<SelfSignedCertificate> {
  const keys = await generateKeyPairAsync('rsa', {
    modulusLength: options.keySize ?? 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  })
  const certificate = forge.pki.createCertificate()
  certificate.publicKey = forge.pki.publicKeyFromPem(keys.publicKey)
  // A positive, random serial number: the leading byte keeps the high bit clear.
  certificate.serialNumber = `01${forge.util.bytesToHex(forge.random.getBytesSync(15))}`
  const notBefore = new Date(Date.now() - 60_000)
  certificate.validity.notBefore = notBefore
  certificate.validity.notAfter = new Date(notBefore.getTime() + (options.days ?? 365) * 86_400_000)
  certificate.setSubject(attributes)
  certificate.setIssuer(attributes)
  certificate.setExtensions(options.extensions ?? loopbackExtensions)
  certificate.sign(forge.pki.privateKeyFromPem(keys.privateKey), forge.md[options.algorithm ?? 'sha256'].create())
  return { private: keys.privateKey, public: keys.publicKey, cert: forge.pki.certificateToPem(certificate) }
}
