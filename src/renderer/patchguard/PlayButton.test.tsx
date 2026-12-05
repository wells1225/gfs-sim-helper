import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiProvider } from '../api.tsx'
import { NavProvider, useNav } from '../nav.tsx'
import { fakeApi, type FakeApiAnswers } from '../testing/fake-api.ts'
import { PatchGuardBanner } from './PatchGuardBanner.tsx'
import type { RiskyScript } from '../../shared/corebundle.ts'
import type { PlayAnswer } from '../../shared/model.ts'
import { PlayButton } from './PlayButton.tsx'
import { getPatchGuardStore } from './store.ts'

afterEach(() => {
  vi.useRealTimers()
  cleanup()
})

function Route() {
  const { route } = useNav()
  return <output data-testid="route">{route.screen}</output>
}

const SAMPLE_RISKY: RiskyScript = {
  relPath: 'SuspiciousMod/loader_sample.ts4script',
  groupId: 'dir:suspiciousmod',
  indicators: ['download-and-run'],
  entry: 'loader_sample/__init__.py'
}

function renderPlay(
  answers: FakeApiAnswers = {},
  withBanner = true,
  flags: { saveSafetyEnabled?: boolean; scriptSafetyEnabled?: boolean } = {}
) {
  const api = fakeApi(answers)
  render(
    <ApiProvider value={api}>
      <NavProvider initial={{ screen: 'what-happened' }}>
        <PlayButton {...flags} />
        {withBanner && <PatchGuardBanner />}
        <Route />
      </NavProvider>
    </ApiProvider>
  )
  return api
}

describe('PlayButton', () => {
  it('navigates to patch-day when play stops because the game updated', async () => {
    const user = userEvent.setup()
    const api = renderPlay({
      'patchguard:play': {
        kind: 'stopped',
        why: 'game-updated',
        watch: {
          current: '1.130.12.1020',
          lastSeen: '1.129.39.1030',
          changed: true,
          seenAt: '2026-11-20T10:00:00.000Z'
        }
      }
    })

    await user.click(screen.getByRole('button', { name: 'Play' }))
    expect(api.calls.find((c) => c.channel === 'patchguard:play')?.req).toEqual({ ignoreUpdate: false })
    expect(screen.getByTestId('route')).toHaveTextContent('patch-day')
  })

  it('shows plain-language messages when play is refused (already-running, no-install, error)', async () => {
    const user = userEvent.setup()
    renderPlay({
      'patchguard:play': { kind: 'refused', why: 'already-running' }
    })

    await user.click(screen.getByRole('button', { name: 'Play' }))
    expect(await screen.findByText(/The Sims 4 is already open/i)).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/[\u2014\u2013]/)
    cleanup()

    renderPlay({
      'patchguard:play': { kind: 'refused', why: 'no-install' }
    })
    await user.click(screen.getByRole('button', { name: 'Play' }))
    expect(await screen.findByText(/couldn't find The Sims 4/i)).toBeInTheDocument()
    cleanup()

    renderPlay({
      'patchguard:play': { kind: 'refused', why: 'error' }
    })
    await user.click(screen.getByRole('button', { name: 'Play' }))
    expect(await screen.findByText(/open the EA app, then press Play again/i)).toBeInTheDocument()
    cleanup()

    renderPlay({
      'patchguard:play': { kind: 'refused', why: 'gpu-job-running' }
    })
    await user.click(screen.getByRole('button', { name: 'Play' }))
    expect(await screen.findByText(/your 3D creation is still being made/i)).toBeInTheDocument()
  })

  it('checks game:check 60 seconds after started and shows the EA app hint when still not running', async () => {
    vi.useFakeTimers()
    const api = renderPlay({
      'patchguard:play': { kind: 'started' },
      'game:check': 'not-running'
    })

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Play' }))
      await Promise.resolve()
    })
    expect(screen.queryByText("If the game didn't open, open the EA app, then press Play again.")).not.toBeInTheDocument()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })

    expect(api.calls.filter((c) => c.channel === 'game:check')).toHaveLength(1)
    expect(screen.getByText("If the game didn't open, open the EA app, then press Play again.")).toBeInTheDocument()
  })

  it('stays quiet after 60 seconds when game:check reports running', async () => {
    vi.useFakeTimers()
    const api = renderPlay({
      'patchguard:play': { kind: 'started' },
      'game:check': 'running'
    })

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Play' }))
      await Promise.resolve()
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })

    expect(api.calls.filter((c) => c.channel === 'game:check')).toHaveLength(1)
    expect(screen.queryByText("If the game didn't open, open the EA app, then press Play again.")).not.toBeInTheDocument()
  })

  it('keeps ignoreUpdate when she clicks Play anyway after a risk stop that followed the game-updated override', async () => {
    const user = userEvent.setup()
    const answers: PlayAnswer[] = [
      { kind: 'stopped', why: 'risky-script', risky: [SAMPLE_RISKY] },
      { kind: 'started' }
    ]
    const api = renderPlay({ 'patchguard:play': () => answers.shift() ?? { kind: 'started' } }, true, {
      scriptSafetyEnabled: true
    })

    // Patch day's "Play anyway" after an update calls play(true).
    await act(async () => {
      await getPatchGuardStore(api).play(true)
    })
    await user.click(await screen.findByRole('button', { name: 'Play anyway' }))

    const plays = api.calls.filter((c) => c.channel === 'patchguard:play').map((c) => c.req)
    expect(plays).toEqual([{ ignoreUpdate: true }, { ignoreUpdate: true, ignoreRisk: true }])
  })

  it('does not add ignoreUpdate on Play anyway when the first Play did not override the update stop', async () => {
    const user = userEvent.setup()
    const answers: PlayAnswer[] = [
      { kind: 'stopped', why: 'risky-script', risky: [SAMPLE_RISKY] },
      { kind: 'started' }
    ]
    const api = renderPlay({ 'patchguard:play': () => answers.shift() ?? { kind: 'started' } }, true, {
      scriptSafetyEnabled: true
    })

    await user.click(screen.getByRole('button', { name: 'Play' }))
    await user.click(await screen.findByRole('button', { name: 'Play anyway' }))

    const plays = api.calls.filter((c) => c.channel === 'patchguard:play').map((c) => c.req)
    expect(plays).toEqual([{ ignoreUpdate: false }, { ignoreUpdate: false, ignoreRisk: true }])
  })

  it('reads "Saving a copy of your saves first…" while Play runs only when save safety is on', async () => {
    const user = userEvent.setup()
    let finish: (answer: PlayAnswer) => void = () => {}
    renderPlay(
      { 'patchguard:play': () => new Promise<PlayAnswer>((resolve) => (finish = resolve)) },
      true,
      { saveSafetyEnabled: true }
    )
    await user.click(screen.getByRole('button', { name: 'Play' }))
    expect(screen.getByRole('button', { name: 'Saving a copy of your saves first…' })).toBeDisabled()
    await act(async () => finish({ kind: 'started' }))
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument()
    cleanup()

    renderPlay({ 'patchguard:play': () => new Promise<PlayAnswer>((resolve) => (finish = resolve)) }, true, {
      saveSafetyEnabled: false
    })
    await user.click(screen.getByRole('button', { name: 'Play' }))
    expect(screen.getByRole('button', { name: 'Starting…' })).toBeDisabled()
    expect(screen.queryByText('Saving a copy of your saves first…')).toBeNull()
    await act(async () => finish({ kind: 'started' }))
  })

  it('shows a calm notice beside Play when the game started without a save copy', async () => {
    const user = userEvent.setup()
    renderPlay(
      { 'patchguard:play': { kind: 'started', saveCopy: { kind: 'not-made', why: 'disk-full' } } },
      false,
      { saveSafetyEnabled: true }
    )
    await user.click(screen.getByRole('button', { name: 'Play' }))
    const notice = await screen.findByRole('status', { name: 'Save copy before Play' })
    expect(notice).toHaveTextContent('The game is starting, but a save copy could not be made')
    expect(notice).toHaveTextContent('Not enough free disk space for a before-play copy.')
    await user.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('status', { name: 'Save copy before Play' })).toBeNull()
  })

  it('shows no save copy notice when save safety is off, or when the copy was made or not needed', async () => {
    const user = userEvent.setup()
    const cases: Array<{ answer: PlayAnswer; saveSafetyEnabled: boolean }> = [
      { answer: { kind: 'started', saveCopy: { kind: 'not-made', why: 'error' } }, saveSafetyEnabled: false },
      { answer: { kind: 'started', saveCopy: { kind: 'made', copyId: 'c1' } }, saveSafetyEnabled: true },
      { answer: { kind: 'started', saveCopy: { kind: 'not-needed', why: 'nothing-changed' } }, saveSafetyEnabled: true }
    ]
    for (const c of cases) {
      renderPlay({ 'patchguard:play': c.answer }, true, { saveSafetyEnabled: c.saveSafetyEnabled })
      await user.click(screen.getByRole('button', { name: 'Play' }))
      await screen.findByRole('button', { name: 'Play' })
      expect(screen.queryByRole('status', { name: 'Save copy before Play' })).toBeNull()
      expect(screen.queryByText(/save copy could not be made/i)).toBeNull()
      cleanup()
    }
  })
})
