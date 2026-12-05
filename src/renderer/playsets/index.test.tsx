import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PlaySetPlan, PlaySetsState } from '../../shared/corebundle.ts'
import { PLAY_SETS_COPY } from '../../shared/copy/playsets.ts'
import { sampleScan } from '../../shared/testing/sample.ts'
import { ApiProvider } from '../api.tsx'
import { NavProvider } from '../nav.tsx'
import { SessionProvider } from '../session.tsx'
import { fakeApi } from '../testing/fake-api.ts'
import { PlaySetsBanner, PlaySetsHomeCard, PlaySetsScreen } from './index.tsx'

afterEach(() => {
  cleanup()
})

function makeState(overrides: Partial<PlaySetsState> = {}): PlaySetsState {
  return {
    ready: true,
    folderPath: '/fake/Sims 4',
    sets: [
      {
        id: 'set-1',
        name: 'Cozy Build',
        createdAt: new Date('2026-12-01T00:00:00.000Z'),
        updatedAt: new Date('2026-12-01T00:00:00.000Z'),
        on: [{ groupId: 'dir:a', label: 'Alpha' }],
        off: [{ groupId: 'dir:b', label: 'Beta' }]
      }
    ],
    activeSetId: null,
    matchesActive: false,
    modsOff: null,
    interrupted: null,
    heldByPlaySets: 0,
    ...overrides
  }
}

function renderWithProviders(ui: React.ReactNode, api = fakeApi(), initialScan = sampleScan({ id: 'scan-1' })) {
  return render(
    <ApiProvider value={api}>
      <SessionProvider initialScan={initialScan}>
        <NavProvider initial={{ screen: 'play-sets' }}>{ui}</NavProvider>
      </SessionProvider>
    </ApiProvider>
  )
}

describe('PlaySets renderer components', () => {
  it('renders nothing when PLAY_SETS_READY is false and enabled is not passed', () => {
    const api = fakeApi({ 'playsets:state': makeState({ modsOff: { at: new Date(), entryId: 'e1' } }) })
    const { container } = renderWithProviders(
      <>
        <PlaySetsScreen />
        <PlaySetsBanner />
        <PlaySetsHomeCard />
      </>,
      api
    )
    expect(container.innerHTML).toBe('')
  })

  it('shows PlaySetsBanner when mods are switched off and calls playsets:mods-on on click', async () => {
    const user = userEvent.setup()
    const modsOn = vi.fn().mockResolvedValue({
      ok: true,
      switchId: 'sw-1',
      moves: [],
      plan: { setId: '', toSetAside: [], toPutBack: [], leftAlone: [], missing: [], newSince: [], reinstalled: [] },
      state: makeState({ modsOff: null })
    })
    const api = fakeApi({
      'playsets:state': makeState({ modsOff: { at: new Date('2026-12-05T00:00:00.000Z'), entryId: 'e1' } }),
      'playsets:mods-on': modsOn
    })

    renderWithProviders(<PlaySetsBanner enabled />, api)

    expect(await screen.findByText(PLAY_SETS_COPY.modsOffBannerTitle)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: PLAY_SETS_COPY.turnModsBackOnButton }))
    await waitFor(() => {
      expect(modsOn).toHaveBeenCalledWith({ scanId: 'scan-1' })
    })
  })

  it('renders PlaySetsHomeCard summary when enabled', async () => {
    const api = fakeApi({ 'playsets:state': makeState({ activeSetId: 'set-1', matchesActive: true, heldByPlaySets: 1 }) })
    renderWithProviders(<PlaySetsHomeCard enabled />, api)

    expect(await screen.findByText(/Using "Cozy Build"/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: PLAY_SETS_COPY.homeCardOpenButton })).toBeInTheDocument()
  })

  it('shows required mods-off confirmation warning before calling playsets:mods-off', async () => {
    const user = userEvent.setup()
    const modsOff = vi.fn().mockResolvedValue({
      ok: true,
      switchId: 'sw-off',
      moves: [],
      plan: { setId: '', toSetAside: [], toPutBack: [], leftAlone: [], missing: [], newSince: [], reinstalled: [] },
      state: makeState({ modsOff: { at: new Date('2026-12-05T00:00:00.000Z'), entryId: 'e-off' } })
    })
    const api = fakeApi({
      'playsets:state': makeState(),
      'playsets:mods-off': modsOff
    })

    renderWithProviders(<PlaySetsScreen enabled />, api)

    await user.click(await screen.findByRole('button', { name: PLAY_SETS_COPY.playWithoutModsButton }))
    expect(
      await screen.findByText(
        /If you load a save that uses mods and then save it, things from those mods can be lost\. We keep a copy of your saves first\./
      )
    ).toBeInTheDocument()
    expect(modsOff).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: PLAY_SETS_COPY.playWithoutModsConfirmAction }))
    await waitFor(() => {
      expect(modsOff).toHaveBeenCalledWith({ scanId: 'scan-1' })
    })
  })

  it('opens preview dialog with all plan sections and switches on confirm', async () => {
    const user = userEvent.setup()
    const plan: PlaySetPlan = {
      setId: 'set-1',
      toSetAside: [{ groupId: 'dir:b', label: 'Beta' }],
      toPutBack: [{ groupId: 'dir:a', label: 'Alpha' }],
      leftAlone: [{ groupId: 'dir:c', label: 'Charlie' }],
      missing: [{ groupId: 'dir:d', label: 'Delta' }],
      newSince: [{ groupId: 'dir:e', label: 'Echo' }],
      reinstalled: [{ groupId: 'dir:f', label: 'Foxtrot' }]
    }
    const switchFn = vi.fn().mockResolvedValue({
      ok: true,
      switchId: 'sw-1',
      moves: [],
      plan,
      state: makeState({ activeSetId: 'set-1', matchesActive: true, heldByPlaySets: 1 })
    })
    const api = fakeApi({
      'playsets:state': makeState(),
      'playsets:preview': { ok: true, value: plan },
      'playsets:switch': switchFn
    })

    renderWithProviders(<PlaySetsScreen enabled />, api)

    await user.click(await screen.findByRole('button', { name: PLAY_SETS_COPY.switchButton }))
    expect(await screen.findByText(/Before we switch your mods: Cozy Build/)).toBeInTheDocument()
    expect(screen.getByText('Beta')).toBeInTheDocument()
    expect(screen.getByText('Charlie')).toBeInTheDocument()
    expect(screen.getByText('Foxtrot')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: PLAY_SETS_COPY.previewConfirmButton }))
    await waitFor(() => {
      expect(switchFn).toHaveBeenCalledWith({ scanId: 'scan-1', setId: 'set-1' })
    })
  })

  it('shows Finish switching and Restore all buttons when state has interrupted switch', async () => {
    const api = fakeApi({
      'playsets:state': makeState({ interrupted: { switchId: 'sw-cut', setId: 'set-1' } })
    })
    renderWithProviders(<PlaySetsScreen enabled />, api)

    expect(await screen.findByText(PLAY_SETS_COPY.interruptedTitle)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: PLAY_SETS_COPY.finishSwitchingButton })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: PLAY_SETS_COPY.restoreAllButton })).toBeInTheDocument()
  })
})
