import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ResumeBanner } from '../fiftyfifty/ResumeBanner.tsx'
import { RecoveryNotice } from '../fixes/RecoveryNotice.tsx'
import { PatchGuardBanner } from '../patchguard/PatchGuardBanner.tsx'
import { PlayButton } from '../patchguard/PlayButton.tsx'
import { PlaySetsBanner } from '../playsets/index.tsx'
import { ShareBanner } from '../share/ShareBanner.tsx'
import { fakeApi } from '../testing/fake-api.ts'
import { UpdateBanner } from '../update/UpdateBanner.tsx'
import { renderHubShell } from './test-utils.tsx'

afterEach(() => {
  cleanup()
})

describe('BannerSlot with the six real banner components', () => {
  it('leaves every banner frame with no element child when the API is idle', async () => {
    const api = fakeApi({
      'journal:list': [],
      'fifty:get': null
    })

    const { container } = renderHubShell(render, {
      initialRoute: { screen: 'what-happened' },
      api,
      banners: {
        recovery: <RecoveryNotice recovery={{ status: 'finished', touched: [] }} />,
        'playsets-interrupted': <PlaySetsBanner />,
        fifty: <ResumeBanner />,
        'play-notice': <PatchGuardBanner hubsReady />,
        'app-update': <UpdateBanner />,
        share: <ShareBanner />
      }
    })

    await waitFor(() => {
      expect(api.calls.some((c) => c.channel === 'patchguard:watch')).toBe(true)
    })

    for (const id of ['recovery', 'playsets-interrupted', 'fifty', 'play-notice', 'app-update', 'share'] as const) {
      const frame = container.querySelector<HTMLElement>(`[data-banner="${id}"]`)!
      expect(frame, id).not.toBeNull()
      expect(frame.firstElementChild, id).toBeNull()
    }
    expect(screen.queryByRole('button', { name: /Show .* more/ })).toBeNull()
  })

  it('pins PatchGuardBanner Play status selector [aria-label="Play status"] so reply detection stays intact', async () => {
    const api = fakeApi({
      'journal:list': [],
      'fifty:get': null,
      'patchguard:play': { kind: 'refused', why: 'already-running' }
    })

    const { container } = renderHubShell(render, {
      initialRoute: { screen: 'what-happened' },
      api,
      playButton: <PlayButton />,
      banners: {
        'play-notice': <PatchGuardBanner hubsReady />
      }
    })

    const playBtn = await screen.findByRole('button', { name: 'Play' })
    playBtn.click()

    await waitFor(() => {
      const frame = container.querySelector<HTMLElement>('[data-banner="play-notice"]')!
      expect(frame.querySelector('[aria-label="Play status"]')).not.toBeNull()
      expect(frame).not.toHaveAttribute('hidden')
    })
  })

  it('mounts RecoveryNotice first and never folds it when startup recovery failed', async () => {
    const api = fakeApi({
      'journal:list': [],
      'fifty:get': null,
      'patchguard:watch': {
        current: '1.131.15.1020',
        lastSeen: '1.130.60.1030',
        changed: true,
        seenAt: '2026-12-01T00:00:00.000Z'
      },
      'update:get': { state: 'available', current: '0.10.0', next: '0.11.0' },
      'update:check': { state: 'available', current: '0.10.0', next: '0.11.0' }
    })

    const { container } = renderHubShell(render, {
      initialRoute: { screen: 'about' },
      api,
      banners: {
        recovery: <RecoveryNotice recovery={{ status: 'failed' }} />,
        'play-notice': <PatchGuardBanner hubsReady />,
        'app-update': <UpdateBanner />
      }
    })

    expect(await screen.findByText('We could not check for a cut-off change')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Open Patch Day' })).toBeInTheDocument()

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Show 1 more notice' })).toBeInTheDocument()
    })
    expect(container.querySelector('[data-banner="recovery"]')).not.toHaveAttribute('hidden')
    expect(container.querySelector('[data-banner="play-notice"]')).not.toHaveAttribute('hidden')
    expect(container.querySelector('[data-banner="app-update"]')).toHaveAttribute('hidden')
  })
})
