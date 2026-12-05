import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { sampleScan } from '../../shared/testing/sample.ts'
import { ApiProvider } from '../api.tsx'
import { SessionProvider } from '../session.tsx'
import { fakeApi } from '../testing/fake-api.ts'
import { EaErrorLookup, SaveSafetyControls } from './index.tsx'

afterEach(() => {
  cleanup()
})

describe('EaErrorLookup', () => {
  it('renders nothing when enabled is false', () => {
    const { container } = render(<EaErrorLookup scan={sampleScan()} enabled={false} />)
    expect(container.innerHTML).toBe('')
  })

  it('matches 85262c58 locally and shows a calm note for unknown codes', async () => {
    const user = userEvent.setup()
    render(<EaErrorLookup scan={sampleScan()} enabled />)

    const input = screen.getByLabelText('Game error code')
    await user.type(input, '85262c58:29f00e76')
    await user.click(screen.getByRole('button', { name: 'Check code' }))

    expect(screen.getByTestId('ea-error-match')).toBeTruthy()
    expect(screen.getByText(/comes from the game itself, not from your mods/i)).toBeTruthy()

    await user.clear(input)
    await user.type(input, '99999999')
    await user.click(screen.getByRole('button', { name: 'Check code' }))
    expect(screen.getByTestId('ea-error-unknown')).toBeTruthy()
  })
})

describe('SaveSafetyControls', () => {
  it('renders nothing when enabled is false', () => {
    const api = fakeApi()
    const { container } = render(
      <ApiProvider value={api}>
        <SessionProvider initialScan={null}>
          <SaveSafetyControls enabled={false} />
        </SessionProvider>
      </ApiProvider>
    )
    expect(container.innerHTML).toBe('')
  })

  it('loads before-play setting, toggles via IPC, shows last outcome and .ver awareness line', async () => {
    const user = userEvent.setup()
    const api = fakeApi({
      'savesafety:settings': {
        beforePlayCopy: 'on',
        last: { at: new Date('2026-12-05T12:00:00.000Z'), outcome: { kind: 'not-made', why: 'disk-full' } }
      },
      'savesafety:set-before-play': {
        beforePlayCopy: 'off',
        last: { at: new Date('2026-12-05T12:00:00.000Z'), outcome: { kind: 'not-made', why: 'disk-full' } }
      }
    })
    const scan = {
      ...sampleScan(),
      saveSafety: {
        status: 'done' as const,
        cloud: { status: 'not-checked' as const, why: 'not-in-onedrive' as const },
        ver: { slots: 3, slotsWithBackups: 2, newestBackupAt: new Date('2026-12-04T18:00:00.000Z') },
        eaErrors: []
      }
    }

    render(
      <ApiProvider value={api}>
        <SessionProvider initialScan={scan}>
          <SaveSafetyControls enabled />
        </SessionProvider>
      </ApiProvider>
    )

    const toggle = screen.getByRole('switch', { name: 'Save a copy before Play' })
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'))
    expect(screen.getByTestId('before-play-last-notice').textContent).toContain('low disk space')
    expect(screen.getByTestId('ver-backups-note').textContent).toBe(
      'The game also keeps up to 5 older versions of each save. 2 of your 3 saves have them.'
    )

    await user.click(toggle)
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'))
    expect(api.calls.some((c) => c.channel === 'savesafety:set-before-play')).toBe(true)
  })
})
