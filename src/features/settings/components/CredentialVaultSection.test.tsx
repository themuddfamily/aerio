// @vitest-environment jsdom

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CredentialVaultResetResult } from '@shared/types/mail-types'
import CredentialVaultSection from './CredentialVaultSection'

const credentials = {
  vaultStatus: vi.fn(async () => ({ unreadable: true })),
  resetVault: vi.fn(async (): Promise<CredentialVaultResetResult> => ({ reset: true, preservedPath: 'C:\\Aerio\\oauth-vault.dat.unreadable-1765700000000' }))
}
const expose = (value: unknown) => Object.defineProperty(window, 'aerio', { configurable: true, value })

beforeEach(() => {
  vi.clearAllMocks()
  credentials.vaultStatus.mockResolvedValue({ unreadable: true })
  credentials.resetVault.mockResolvedValue({ reset: true, preservedPath: 'C:\\Aerio\\oauth-vault.dat.unreadable-1765700000000' })
  expose({ mail: { credentials } })
})

describe('CredentialVaultSection', () => {
  it('stays hidden while the saved credentials are readable, unavailable, or cannot be checked', async () => {
    credentials.vaultStatus.mockResolvedValue({ unreadable: false })
    const readable = render(<CredentialVaultSection />)
    await waitFor(() => expect(credentials.vaultStatus).toHaveBeenCalledOnce())
    expect(readable.container).toBeEmptyDOMElement()
    readable.unmount()

    // Locked: the status channel rejects.
    credentials.vaultStatus.mockRejectedValue(new Error('Unlock Aerio to continue'))
    const locked = render(<CredentialVaultSection />)
    await waitFor(() => expect(credentials.vaultStatus).toHaveBeenCalledTimes(2))
    expect(locked.container).toBeEmptyDOMElement()
    locked.unmount()

    // An older bridge without the channels, and a bridge without mail at all.
    expose({ mail: { credentials: {} } })
    expect(render(<CredentialVaultSection />).container).toBeEmptyDOMElement()
    expose({})
    expect(render(<CredentialVaultSection />).container).toBeEmptyDOMElement()
  })

  it('explains the consequence, resets after the native confirmation, and shows where the old file was kept', async () => {
    const user = userEvent.setup()
    render(<CredentialVaultSection />)
    expect(await screen.findByRole('heading', { name: 'Saved credentials can’t be read' })).toBeInTheDocument()
    expect(screen.getByText(/you will need to sign in to each one again/)).toBeInTheDocument()
    expect(screen.getByText(/a copy of the old credential file is kept/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reset saved credentials…' }))
    expect(credentials.resetVault).toHaveBeenCalledOnce()
    expect(await screen.findByRole('heading', { name: 'Saved credentials were reset' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('The old credential file was kept at C:\\Aerio\\oauth-vault.dat.unreadable-1765700000000.')
    expect(screen.queryByRole('button', { name: /Reset saved credentials/ })).not.toBeInTheDocument()
  })

  it('keeps the warning when the confirmation is cancelled and reports a failed reset', async () => {
    const user = userEvent.setup()
    credentials.resetVault.mockResolvedValueOnce({ reset: false })
    render(<CredentialVaultSection />)
    const button = await screen.findByRole('button', { name: 'Reset saved credentials…' })
    await user.click(button)
    await waitFor(() => expect(button).toBeEnabled())
    expect(screen.getByRole('heading', { name: 'Saved credentials can’t be read' })).toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    credentials.resetVault.mockRejectedValueOnce(new Error('The credential file is in use'))
    await user.click(button)
    expect(await screen.findByRole('alert')).toHaveTextContent('The credential file is in use')
    expect(screen.getByRole('heading', { name: 'Saved credentials can’t be read' })).toBeInTheDocument()
  })

  it('reports a reset that had no file left to keep', async () => {
    const user = userEvent.setup()
    credentials.resetVault.mockResolvedValueOnce({ reset: true })
    render(<CredentialVaultSection />)
    await user.click(await screen.findByRole('button', { name: 'Reset saved credentials…' }))
    expect(await screen.findByRole('status')).toHaveTextContent('There was no old credential file left to keep.')
  })
})
