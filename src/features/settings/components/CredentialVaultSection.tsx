import { useEffect, useState } from 'react'
import { KeyRound } from 'lucide-react'
import type { CredentialVaultResetResult } from '@shared/types/mail-types'

/**
 * Shown only when Aerio could not read its saved sign-ins and passwords (for example after the profile was
 * copied from another computer). Resetting is confirmed in a native dialog by the main process.
 */
export default function CredentialVaultSection() {
  const credentials = window.aerio.mail?.credentials
  const [unreadable, setUnreadable] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<CredentialVaultResetResult>()
  const [error, setError] = useState('')

  useEffect(() => {
    if (!credentials?.vaultStatus) return
    let live = true
    // A failed status read (for example while Aerio is locked) simply leaves the section hidden.
    void credentials.vaultStatus().then((status) => { if (live) setUnreadable(Boolean(status?.unreadable)) }).catch(() => {})
    return () => { live = false }
  }, [credentials])

  if (!credentials?.resetVault || (!unreadable && !result?.reset)) return null

  const reset = async () => {
    setBusy(true)
    setError('')
    try {
      const next = await credentials.resetVault!()
      if (!next.reset) return
      setResult(next)
      setUnreadable(false)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Saved credentials could not be reset.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="settings-section" aria-labelledby="credential-vault-title">
      <div className="settings-icon"><KeyRound size={18} /></div>
      <div className="settings-content">
        {result?.reset ? <>
          <h3 id="credential-vault-title">Saved credentials were reset</h3>
          <p>Sign in to each account again to resume syncing. Your mail, drafts and settings were not changed.</p>
          <small className="diagnostic-result" role="status">
            {result.preservedPath ? <>The old credential file was kept at <code>{result.preservedPath}</code>.</> : 'There was no old credential file left to keep.'}
          </small>
        </> : <>
          <h3 id="credential-vault-title">Saved credentials can’t be read</h3>
          <p>Aerio couldn’t read its saved sign-ins and passwords, so accounts can’t sync or send and new sign-ins can’t be saved. This usually happens after a profile is copied from another computer or the system keychain changes. Restart Aerio first; if that doesn’t help, reset the saved credentials.</p>
          <p>Resetting signs every account out — you will need to sign in to each one again. Mail, drafts and settings stay on this computer, and a copy of the old credential file is kept.</p>
          <div className="settings-actions">
            <button type="button" className="button danger-subtle" disabled={busy} onClick={() => void reset()}>{busy ? 'Waiting for confirmation…' : 'Reset saved credentials…'}</button>
          </div>
          {error && <small className="diagnostic-error" role="alert">{error}</small>}
        </>}
      </div>
    </section>
  )
}
