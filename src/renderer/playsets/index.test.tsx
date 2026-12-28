import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PlaySetPlan, PlaySetsState } from '../../shared/corebundle.ts'
import { PLAY_SETS_COPY } from '../../shared/copy/playsets.ts'
import { sampleScan } from '../../shared/testing/sample.ts'
import { ApiProvider } from '../api.tsx'
import { NavProvider, useNav } from '../nav.tsx'
import { SessionProvider, useSession } from '../session.tsx'
import { fakeApi } from '../testing/fake-api.ts'
import { PlaySetsBanner, PlaySetsHomeCard, PlaySetsScreen } from './index.tsx'

afterEach(() => {
  cleanup()
})

const scannedPath = sampleScan().folder.path

function makeState(overrides: Partial<PlaySetsState> = {}): PlaySetsState {
  return {
    ready: true,
    folderPath: scannedPath,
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

function renderWithProviders(
  ui: React.ReactNode,
  api = fakeApi(),
  initialScan: ReturnType<typeof sampleScan> | null = sampleScan({ id: 'scan-1' })
) {
  return render(
    <ApiProvider value={api}>
      <SessionProvider initialScan={initialScan}>
        <NavProvider initial={{ screen: 'play-sets' }}>{ui}</NavProvider>
      </SessionProvider>
    </ApiProvider>
  )
}

function Destination() {
  const { route } = useNav()
  const { scan } = useSession()
  return <span>{route.screen} / {scan?.id ?? 'no scan'}</span>
}

const useFolderLabel = 'Use this folder for Play sets'
const noFolder = makeState({ folderPath: null, sets: [] })
const unsaved = { welcome: 'seen', folderPath: null } as const

describe('Play sets folder recovery', () => {
  it.each(['Save', 'Turn mods off'])('reveals the folder with its focused button after early %s', async (action) => {
    const user = userEvent.setup()
    const api = fakeApi({ 'playsets:state': noFolder })
    renderWithProviders(<PlaySetsScreen enabled />, api)
    const confirm = await screen.findByRole('button', { name: useFolderLabel })
    const card = screen.getByRole('status')
    // In the compact window, native focus reveals the button but clips the path above it.
    card.getBoundingClientRect = () => new DOMRect(12, -108, 476, 179)
    const reveal = vi.fn(() => document.activeElement)
    card.scrollIntoView = reveal

    if (action === 'Save') await user.type(screen.getByLabelText('Play set name'), 'Cabin{Enter}')
    else await user.click(screen.getByRole('button', { name: PLAY_SETS_COPY.playWithoutModsButton }))

    expect(reveal).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    expect(reveal).toHaveReturnedWith(confirm)
    expect(confirm).toHaveFocus()
    expect(api.calls.map((c) => c.channel)).toEqual(['playsets:state'])
  })

  it('keeps focus on the button without scrolling a taller-than-viewport folder card over it', async () => {
    const user = userEvent.setup()
    renderWithProviders(<PlaySetsScreen enabled />, fakeApi({ 'playsets:state': noFolder }))
    const confirm = await screen.findByRole('button', { name: useFolderLabel })
    const card = screen.getByRole('status')
    card.getBoundingClientRect = () => new DOMRect(12, -108, 476, window.innerHeight + 100)
    card.scrollIntoView = vi.fn()

    await user.type(screen.getByLabelText('Play set name'), 'Cabin{Enter}')
    expect(confirm).toHaveFocus()
    expect(card.scrollIntoView).not.toHaveBeenCalled()
  })

  it('keeps an early name, confirms the scanned folder explicitly, then waits for Save', async () => {
    const user = userEvent.setup()
    let current = noFolder
    const api = fakeApi({
      'playsets:state': () => current,
      'settings:get': unsaved,
      'settings:update': () => {
        current = makeState({ sets: [] })
        return { ...unsaved, folderPath: scannedPath }
      },
      'playsets:save': ({ name }) => {
        const set = { ...makeState().sets[0]!, name }
        return { ok: true, value: makeState({ sets: [set] }) }
      }
    })
    renderWithProviders(<PlaySetsScreen enabled />, api)

    const main = screen.getByRole('main')
    const name = within(main).getByRole('textbox', { name: 'Play set name' })
    const save = within(main).getByRole('button', { name: PLAY_SETS_COPY.saveSetButton })
    await user.type(name, 'Cabin{Enter}')
    expect(within(main).getByText(scannedPath)).toBeInTheDocument()
    const confirm = screen.getByRole('button', { name: useFolderLabel })
    expect(confirm).toHaveFocus()
    expect(confirm).toHaveAccessibleDescription(expect.stringContaining(scannedPath))
    expect(api.calls.map((c) => c.channel)).toEqual(['playsets:state'])

    await user.keyboard('{Enter}')
    await waitFor(() => expect(save).toHaveFocus())
    expect(name).toHaveValue('Cabin')
    expect(api.calls.map((c) => c.channel)).toEqual(['playsets:state', 'settings:get', 'settings:update', 'playsets:state'])
    expect(api.calls[2]?.req).toEqual({ folderPath: scannedPath })
    await user.click(save)
    expect(api.calls.at(-1)).toEqual({ channel: 'playsets:save', req: { name: 'Cabin', scanId: 'scan-1' } })
    expect(name).toHaveValue('')
    expect(screen.getByText('Cabin')).toBeInTheDocument()
  })

  it('requires a separate mods-off confirmation after the folder is saved', async () => {
    const user = userEvent.setup()
    let current = noFolder
    const api = fakeApi({
      'playsets:state': () => current,
      'settings:get': unsaved,
      'settings:update': () => {
        current = makeState({ folderPath: scannedPath.toUpperCase().replaceAll('\\', '/') + '/' })
        return { ...unsaved, folderPath: current.folderPath }
      }
    })
    renderWithProviders(<PlaySetsScreen enabled />, api)
    const start = screen.getByRole('button', { name: PLAY_SETS_COPY.playWithoutModsButton })
    await user.click(start)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: useFolderLabel }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.click(start)
    expect(api.calls.some((c) => c.channel === 'playsets:mods-off')).toBe(false)
    await user.click(screen.getByRole('button', { name: PLAY_SETS_COPY.playWithoutModsConfirmAction }))
    expect(api.calls.at(-1)).toEqual({ channel: 'playsets:mods-off', req: { scanId: 'scan-1' } })
  })

  it('uses the existing picker without saving the scanned folder', async () => {
    const user = userEvent.setup()
    const api = fakeApi({ 'playsets:state': noFolder })
    renderWithProviders(<><PlaySetsScreen enabled /><Destination /></>, api)
    await user.click(await screen.findByRole('button', { name: 'Choose another folder' }))
    expect(screen.getByText('pick-folder / scan-1')).toBeInTheDocument()
    expect(api.calls.map((c) => c.channel)).toEqual(['playsets:state'])
  })

  it('leaves an already saved matching choice alone and retries only the failed state read', async () => {
    const user = userEvent.setup()
    const state = vi.fn()
      .mockResolvedValueOnce(noFolder)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(makeState())
    const api = fakeApi({
      'playsets:state': state,
      'settings:get': { ...unsaved, folderPath: scannedPath }
    })
    renderWithProviders(<PlaySetsScreen enabled />, api)
    await user.type(screen.getByLabelText('Play set name'), 'Cabin')
    await user.click(screen.getByRole('button', { name: useFolderLabel }))
    const save = screen.getByRole('button', { name: PLAY_SETS_COPY.saveSetButton })
    expect(save).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(save).toHaveFocus()
    expect(screen.getByLabelText('Play set name')).toHaveValue('Cabin')
    expect(api.calls.map((c) => c.channel)).toEqual(['playsets:state', 'settings:get', 'playsets:state', 'playsets:state'])
  })

  it('ignores a late folder read from the previous screen', async () => {
    let answer!: (state: PlaySetsState) => void
    const state = vi.fn()
      .mockImplementationOnce(() => new Promise<PlaySetsState>((resolve) => (answer = resolve)))
      .mockResolvedValue(noFolder)
    const api = fakeApi({ 'playsets:state': state })
    const { unmount } = renderWithProviders(<PlaySetsHomeCard enabled />, api)
    unmount()
    renderWithProviders(<PlaySetsScreen enabled />, api)
    const confirm = await screen.findByRole('button', { name: useFolderLabel })
    await act(async () => answer(makeState()))
    expect(confirm).toBeInTheDocument()
    expect(screen.queryByText('Cozy Build')).not.toBeInTheDocument()
  })

  it('refuses a changed saved choice even when the screen still reports no folder', async () => {
    const user = userEvent.setup()
    const api = fakeApi({
      'playsets:state': noFolder,
      'settings:get': { ...unsaved, folderPath: '/different' }
    })
    renderWithProviders(<><PlaySetsScreen enabled /><Destination /></>, api)
    await user.click(await screen.findByRole('button', { name: useFolderLabel }))
    expect(screen.queryByRole('button', { name: useFolderLabel })).not.toBeInTheDocument()
    expect(api.calls.some((c) => c.channel === 'settings:update')).toBe(false)
    await user.click(screen.getByRole('button', { name: 'Switch Sims 4 folder' }))
    expect(screen.getByText('pick-folder / scan-1')).toBeInTheDocument()
  })

  it('offers a fresh Check-up for a different saved folder without submitting a set', async () => {
    const user = userEvent.setup()
    const api = fakeApi({ 'playsets:state': makeState({ folderPath: '/different' }) })
    renderWithProviders(<><PlaySetsScreen enabled /><Destination /></>, api)
    await user.type(screen.getByLabelText('Play set name'), 'Cabin{Enter}')
    expect(screen.getByText(/different folder/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: useFolderLabel })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Go to Check-up' }))
    expect(screen.getByText('check-up / no scan')).toBeInTheDocument()
    expect(api.calls.map((c) => c.channel)).toEqual(['playsets:state'])
  })

  it('offers both routes without a scan and never persists a folder on navigation', async () => {
    const user = userEvent.setup()
    const api = fakeApi({ 'playsets:state': noFolder })
    renderWithProviders(<><PlaySetsScreen enabled /><Destination /></>, api, null)
    expect(await screen.findByRole('button', { name: 'Go to Check-up' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Choose your game folder' }))
    expect(screen.getByText('pick-folder / no scan')).toBeInTheDocument()
    expect(api.calls.map((c) => c.channel)).toEqual(['playsets:state'])
  })

  it.each(['settings:get', 'settings:update'] as const)('can retry a failed %s without losing the name', async (channel) => {
    const user = userEvent.setup()
    const api = fakeApi({
      'playsets:state': noFolder,
      'settings:get': unsaved,
      [channel]: () => Promise.reject(new Error('private detail'))
    })
    renderWithProviders(<PlaySetsScreen enabled />, api)
    await user.type(screen.getByLabelText('Play set name'), 'Cabin')
    await user.click(screen.getByRole('button', { name: useFolderLabel }))
    expect(screen.getByText(/try again/i)).toBeInTheDocument()
    expect(screen.queryByText(/private detail/)).not.toBeInTheDocument()
    expect(screen.getByLabelText('Play set name')).toHaveValue('Cabin')
    expect(screen.getByRole('button', { name: useFolderLabel })).toBeEnabled()
    expect(api.calls.at(-1)?.channel).toBe(channel)
  })

  it('does not use cached sets or a cached folder if the new state read fails', async () => {
    const user = userEvent.setup()
    const state = vi.fn()
      .mockResolvedValueOnce(makeState())
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(noFolder)
    const api = fakeApi({ 'playsets:state': state })
    const { unmount } = renderWithProviders(<PlaySetsHomeCard enabled />, api)
    await screen.findByText(/1 saved play set ready/)
    unmount()
    renderWithProviders(<PlaySetsScreen enabled />, api)
    expect(screen.queryByText('Cozy Build')).not.toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('button', { name: useFolderLabel })).toBeEnabled()
    expect(api.calls.map((c) => c.channel)).toEqual(['playsets:state', 'playsets:state', 'playsets:state'])
  })

  it('drops a pending confirmation if the scan changes during settings:get', async () => {
    const user = userEvent.setup()
    let resolveSettings!: (settings: typeof unsaved) => void
    const api = fakeApi({
      'playsets:state': noFolder,
      'settings:get': () => new Promise<typeof unsaved>((resolve) => (resolveSettings = resolve))
    })
    function ClearScan() {
      const { setScan } = useSession()
      return <button onClick={() => setScan(null)}>Clear scan</button>
    }
    renderWithProviders(<><PlaySetsScreen enabled /><ClearScan /></>, api)
    const confirm = await screen.findByRole('button', { name: useFolderLabel })
    await user.dblClick(confirm)
    await user.click(screen.getByText('Clear scan'))
    await act(async () => resolveSettings(unsaved))
    expect(api.calls.map((c) => c.channel)).toEqual(['playsets:state', 'settings:get'])
    expect(screen.getByRole('button', { name: 'Go to Check-up' })).toBeEnabled()
  })

  it('re-reads a stale refusal and recovers a missing choice without replaying Save', async () => {
    const user = userEvent.setup()
    let current = makeState()
    const api = fakeApi({
      'playsets:state': () => current,
      'playsets:save': { ok: false, refusal: { why: 'stale' } }
    })
    renderWithProviders(<PlaySetsScreen enabled />, api)
    await screen.findByText('Cozy Build')
    current = noFolder
    await user.type(screen.getByLabelText('Play set name'), 'Cabin{Enter}')
    expect(screen.getByRole('button', { name: useFolderLabel })).toHaveFocus()
    expect(screen.getByLabelText('Play set name')).toHaveValue('Cabin')
    expect(api.calls.map((c) => c.channel)).toEqual(['playsets:state', 'playsets:save', 'playsets:state'])
    expect(screen.queryByText(/Run a fresh Check-up/)).not.toBeInTheDocument()
  })

  it.each(['banner', 'screen'])('clears rejected scan for an actionable Check-up from the %s', async (source) => {
    const user = userEvent.setup()
    const api = fakeApi({
      'playsets:state': makeState({ modsOff: { at: new Date(), entryId: 'e1' } }),
      'playsets:mods-on': { ok: false, refusal: { why: 'stale' } }
    })
    renderWithProviders(
      <>
        {source === 'banner' ? <PlaySetsBanner enabled /> : <PlaySetsScreen enabled />}
        <Destination />
      </>,
      api
    )
    await user.click(await screen.findByRole('button', { name: PLAY_SETS_COPY.turnModsBackOnButton }))
    await user.click(screen.getByRole('button', { name: 'Go to Check-up' }))
    expect(screen.getByText('check-up / no scan')).toBeInTheDocument()
    expect(api.calls.filter((c) => c.channel === 'playsets:mods-on')).toHaveLength(1)
  })
})

describe('PlaySets renderer components', () => {
  it('renders nothing when enabled is false', () => {
    const api = fakeApi({ 'playsets:state': makeState({ modsOff: { at: new Date(), entryId: 'e1' } }) })
    const { container } = renderWithProviders(
      <>
        <PlaySetsScreen enabled={false} />
        <PlaySetsBanner enabled={false} />
        <PlaySetsHomeCard enabled={false} />
      </>,
      api
    )
    expect(container.innerHTML).toBe('')
    expect(api.calls).toEqual([])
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

  it('syncs PlaySetsBanner and PlaySetsScreen when mods-off and mods-on run from either component', async () => {
    const user = userEvent.setup()
    const modsOffState = makeState({ modsOff: { at: new Date('2026-12-05T00:00:00.000Z'), entryId: 'e-off' } })
    const modsOnState = makeState({ modsOff: null })
    const emptyPlan: PlaySetPlan = {
      setId: '',
      toSetAside: [],
      toPutBack: [],
      leftAlone: [],
      missing: [],
      newSince: [],
      reinstalled: []
    }
    const api = fakeApi({
      'playsets:state': makeState({ modsOff: null }),
      'playsets:mods-off': vi.fn().mockResolvedValue({
        ok: true,
        switchId: 'sw-off',
        moves: [],
        plan: emptyPlan,
        state: modsOffState
      }),
      'playsets:mods-on': vi.fn().mockResolvedValue({
        ok: true,
        switchId: 'sw-on',
        moves: [],
        plan: emptyPlan,
        state: modsOnState
      })
    })

    function RefreshScanButton() {
      const { setScan } = useSession()
      return (
        <button type="button" onClick={() => setScan(sampleScan({ id: 'scan-2' }))}>
          Load fresh scan
        </button>
      )
    }

    renderWithProviders(
      <>
        <PlaySetsBanner enabled />
        <PlaySetsScreen enabled />
        <RefreshScanButton />
      </>,
      api,
      sampleScan({ id: 'scan-1' })
    )

    // Initially mods are on: PlaySetsBanner shows nothing.
    await screen.findByRole('button', { name: PLAY_SETS_COPY.playWithoutModsButton })
    expect(screen.queryByRole('status', { name: 'Mods switched off' })).not.toBeInTheDocument()

    // Turning mods off on PlaySetsScreen immediately surfaces PlaySetsBanner.
    await user.click(screen.getByRole('button', { name: PLAY_SETS_COPY.playWithoutModsButton }))
    await user.click(await screen.findByRole('button', { name: PLAY_SETS_COPY.playWithoutModsConfirmAction }))
    expect(await screen.findByRole('status', { name: 'Mods switched off' })).toBeInTheDocument()

    // Load a fresh scan without remounting either component, then click "Turn mods back on" in the banner.
    await user.click(screen.getByRole('button', { name: 'Load fresh scan' }))
    const banner = await screen.findByRole('status', { name: 'Mods switched off' })
    const bannerButton = banner.querySelector('button')!
    await user.click(bannerButton)

    // Banner disappears AND PlaySetsScreen underneath immediately returns to mods-on state.
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: 'Mods switched off' })).not.toBeInTheDocument()
    })
    expect(await screen.findByRole('button', { name: PLAY_SETS_COPY.playWithoutModsButton })).toBeInTheDocument()
  })

  it('keeps newer state from an action when an older playsets:state reply lands later', async () => {
    const user = userEvent.setup()
    let answerState: (state: PlaySetsState) => void = () => {}
    const modsOffState = makeState({ modsOff: { at: new Date('2026-12-05T00:00:00.000Z'), entryId: 'e-off' } })
    const api = fakeApi({
      'playsets:state': vi.fn().mockResolvedValueOnce(modsOffState).mockImplementation(
        () => new Promise<PlaySetsState>((resolve) => (answerState = resolve))
      ),
      'playsets:mods-on': vi.fn().mockResolvedValue({
        ok: true,
        switchId: 'sw-on',
        moves: [],
        plan: { setId: '', toSetAside: [], toPutBack: [], leftAlone: [], missing: [], newSince: [], reinstalled: [] },
        state: makeState({ modsOff: null })
      })
    })
    // The banner is already live when opening the screen starts another state read.
    const banner = renderWithProviders(<PlaySetsBanner enabled />, api)
    const turnOn = await within(banner.container).findByRole('button', { name: PLAY_SETS_COPY.turnModsBackOnButton })
    renderWithProviders(<PlaySetsScreen enabled />, api)
    expect(api.calls.filter((c) => c.channel === 'playsets:state')).toHaveLength(2)
    await user.click(turnOn)
    expect(await screen.findByRole('button', { name: PLAY_SETS_COPY.playWithoutModsButton })).toBeInTheDocument()

    await act(async () => answerState(modsOffState))
    expect(screen.getByRole('button', { name: PLAY_SETS_COPY.playWithoutModsButton })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: PLAY_SETS_COPY.turnModsBackOnButton })).not.toBeInTheDocument()
  })

  it('re-reads playsets:state when Play sets opens, even with cached state', async () => {
    let current = makeState({ modsOff: { at: new Date('2026-12-05T00:00:00.000Z'), entryId: 'e-off' } })
    const api = fakeApi({ 'playsets:state': () => current })
    const stateCalls = () => api.calls.filter((c) => c.channel === 'playsets:state').length

    const { unmount } = renderWithProviders(<PlaySetsHomeCard enabled />, api)
    await screen.findByText(/Mods are switched off/)
    expect(stateCalls()).toBe(1)
    unmount()

    // A History undo of turn-mods-off happened elsewhere.
    current = makeState({ modsOff: null })
    renderWithProviders(<PlaySetsScreen enabled />, api)
    expect(await screen.findByRole('button', { name: PLAY_SETS_COPY.playWithoutModsButton })).toBeInTheDocument()
    expect(stateCalls()).toBe(2)
  })

  it('shows the shared plain words when a play sets call fails', async () => {
    const user = userEvent.setup()
    const api = fakeApi({
      'playsets:state': makeState(),
      'playsets:mods-off': () => Promise.reject(new Error('boom'))
    })
    renderWithProviders(<PlaySetsScreen enabled />, api)

    await user.click(await screen.findByRole('button', { name: PLAY_SETS_COPY.playWithoutModsButton }))
    await user.click(await screen.findByRole('button', { name: PLAY_SETS_COPY.playWithoutModsConfirmAction }))
    expect(await screen.findByText(PLAY_SETS_COPY.modsOffFailed)).toBeInTheDocument()
  })

  it('shares a synchronous busy guard between PlaySetsBanner and PlaySetsScreen so Turn mods back on cannot double-fire', async () => {
    let resolveModsOn!: (value: { ok: false; refusal: { why: 'stale' } }) => void
    const offState = makeState({ modsOff: { at: new Date('2026-12-05T00:00:00.000Z'), entryId: 'e-off' } })
    const api = fakeApi({
      'playsets:state': offState,
      'playsets:mods-on': () =>
        new Promise((resolve) => {
          resolveModsOn = resolve
        })
    })

    renderWithProviders(
      <>
        <PlaySetsBanner enabled />
        <PlaySetsScreen enabled />
      </>,
      api
    )

    const buttons = await screen.findAllByRole('button', { name: PLAY_SETS_COPY.turnModsBackOnButton })
    expect(buttons).toHaveLength(2)

    buttons[0]!.click()
    buttons[1]!.click()
    expect(api.calls.filter((c) => c.channel === 'playsets:mods-on')).toHaveLength(1)

    resolveModsOn({ ok: false, refusal: { why: 'stale' } })
  })
})
