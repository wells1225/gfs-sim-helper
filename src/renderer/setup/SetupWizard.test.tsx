import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LocateView, PlanState, Scan, Settings, StartupRecovery, Studio3dAddonStatus } from '../../shared/model.ts'
import { sampleScan } from '../../shared/testing/sample.ts'
import { ApiProvider } from '../api.tsx'
import { App } from '../App.tsx'
import { NavProvider, useNav, type Route } from '../nav.tsx'
import { SessionProvider, useSession } from '../session.tsx'
import { fakeApi, sampleStudio3dPcCheck, type FakeApiAnswers } from '../testing/fake-api.ts'
import { SetupWizard, type SetupWizardProps } from './SetupWizard.tsx'
import { resetWizardStateForTests, saveWizardProgress, SETUP_WIZARD_STORAGE_KEY } from './wizard-state.ts'

const SIMS_FOLDER = 'C:\\Users\\Lila\\Documents\\Electronic Arts\\The Sims 4'
const ONEDRIVE_FOLDER = 'C:\\Users\\Lila\\OneDrive\\Documents\\Electronic Arts\\The Sims 4'

beforeEach(() => {
  window.localStorage.removeItem(SETUP_WIZARD_STORAGE_KEY)
  resetWizardStateForTests()
})

afterEach(() => {
  vi.restoreAllMocks()
  window.localStorage.removeItem(SETUP_WIZARD_STORAGE_KEY)
  resetWizardStateForTests()
  cleanup()
})

function SessionProbe() {
  const { scan } = useSession()
  return <output data-testid="session-scan-folder">{scan ? scan.folder.path : 'none'}</output>
}

function WizardHarness({ props, unmountOnLeave }: { props?: SetupWizardProps; unmountOnLeave?: boolean }) {
  const { route, go } = useNav()
  const onWizardRoute = route.screen === 'welcome' || route.screen === 'setup-wizard'
  return (
    <div>
      {!unmountOnLeave || onWizardRoute ? <SetupWizard {...props} /> : null}
      {unmountOnLeave && (
        <button type="button" onClick={() => go({ screen: 'about' })}>
          Leave for About
        </button>
      )}
      <output data-testid="current-route">{route.screen}</output>
      <SessionProbe />
    </div>
  )
}

function scanOf(folderPath: string): Scan {
  return sampleScan({ folder: { path: folderPath, inOneDrive: false, newestFileAt: new Date('2026-12-01T00:00:00.000Z') } })
}

/** A settings:update answer that waits until the test resolves or rejects it. */
function deferredSettingsUpdate() {
  const pending: Array<{ req: Partial<Settings>; resolve: (value: Settings) => void; reject: (err: Error) => void }> = []
  const answer = (req: Partial<Settings>) =>
    new Promise<Settings>((resolve, reject) => {
      pending.push({ req, resolve, reject })
    })
  return { pending, answer }
}

function renderWizard(
  answers: FakeApiAnswers = {},
  props?: SetupWizardProps,
  initialRoute: Route = { screen: 'welcome' },
  initialScan: Scan | null = null,
  unmountOnLeave = false
) {
  const api = fakeApi({
    'settings:get': { welcome: 'not-seen', folderPath: null },
    'settings:update': (req) => ({ welcome: 'seen', folderPath: null, ...req }),
    'assist:status': { key: 'not-set', offer: 'hide', plan: 'disconnected' },
    ...answers
  })
  const view = render(
    <ApiProvider value={api}>
      <SessionProvider initialScan={initialScan}>
        <NavProvider initial={initialRoute}>
          <WizardHarness props={props} unmountOnLeave={unmountOnLeave} />
        </NavProvider>
      </SessionProvider>
    </ApiProvider>
  )
  return { api, ...view }
}

function tightLocalAddonStatus(): Studio3dAddonStatus {
  return {
    ready: true,
    tier: 'tight-local',
    components: [
      { id: 'blender', name: 'Portable Blender', version: '5.2.5', installedVersion: null, state: 'not-installed', downloadBytes: 405_726_688, detail: null },
      { id: 'autoremesher', name: 'Mesh Smoother', version: '1.2.0', installedVersion: null, state: 'not-installed', downloadBytes: 21_529_937, detail: null },
      { id: 'python', name: '3D Helper Runtime', version: '3.11.9', installedVersion: null, state: 'not-installed', downloadBytes: 2_849_251_853, detail: null },
      { id: 'triposr', name: 'Lightweight 3D Builder', version: '1', installedVersion: null, state: 'not-installed', downloadBytes: 1_677_334_336, detail: null },
      { id: 'sd-turbo', name: 'Local Picture Maker', version: '1', installedVersion: null, state: 'not-installed', downloadBytes: 5_247_226_934, detail: null }
    ],
    totalDownloadBytes: 4_953_842_814,
    freeDiskBytes: 120_000_000_000,
    enoughDisk: true,
    interrupted: false,
    busy: false
  }
}

describe('First-run setup wizard', () => {
  const twoFolders: LocateView = {
    folders: [
      { path: SIMS_FOLDER, inOneDrive: false, newestFileAt: new Date('2026-12-01T00:00:00.000Z') },
      { path: ONEDRIVE_FOLDER, inOneDrive: true, newestFileAt: new Date('2026-11-01T00:00:00.000Z') }
    ],
    game: null,
    gameRunning: 'not-running'
  }

  it('opens on fresh install ONLY after startup recovery resolves and never interrupts existing users', async () => {
    let resolveRecovery!: (value: StartupRecovery) => void
    const freshApi = fakeApi({
      'journal:recovery': () =>
        new Promise<StartupRecovery>((resolve) => {
          resolveRecovery = resolve
        }),
      'settings:get': { welcome: 'not-seen', folderPath: null },
      'fifty:get': null
    })

    const first = render(
      <ApiProvider value={freshApi}>
        <App />
      </ApiProvider>
    )

    expect(screen.queryByTestId('setup-wizard')).toBeNull()
    expect(freshApi.calls.map((c) => c.channel)).toEqual(['journal:recovery'])

    await act(async () => {
      resolveRecovery({ status: 'finished', touched: [] })
    })

    expect(await screen.findByTestId('setup-wizard')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Welcome to Sims Helper' })).toBeInTheDocument()
    expect(freshApi.calls.some((c) => c.channel === 'locate:run' || c.channel === 'studio3d:pc-check')).toBe(false)
    first.unmount()

    // Existing upgraded user (welcome already seen): must go straight to check-up without showing wizard
    const upgradeApi = fakeApi({
      'settings:get': { welcome: 'seen', folderPath: SIMS_FOLDER },
      'fifty:get': null
    })
    render(
      <ApiProvider value={upgradeApi}>
        <App />
      </ApiProvider>
    )

    expect(await screen.findByRole('heading', { name: /what happened/i })).toBeInTheDocument()
    expect(screen.queryByTestId('setup-wizard')).toBeNull()
  })

  it.each([
    ['first-run', 1, 'what-happened'],
    ['first-run', 2, 'pick-folder'],
    ['reopen', 1, 'what-happened'],
    ['reopen', 2, 'pick-folder']
  ] as const)('opens Check-up once from %s with %i folder(s), without saving a folder', async (mode, count, destination) => {
    const { api } = renderWizard(
      { 'locate:run': { ...twoFolders, folders: twoFolders.folders.slice(0, count) } },
      { mode },
      { screen: mode === 'reopen' ? 'setup-wizard' : 'welcome' }
    )
    const look = screen.getByRole('button', { name: "Let's take a look" })
    await act(async () => {
      look.click()
      look.click()
    })
    expect(screen.getByTestId('current-route')).toHaveTextContent(destination)
    expect(api.calls.map((call) => call.channel)).toEqual(
      mode === 'first-run' ? ['settings:update', 'settings:get', 'locate:run'] : ['settings:get', 'locate:run']
    )
    if (mode === 'first-run') expect(api.calls[0]!.req).toEqual({ welcome: 'seen' })
  })

  it.each(["Let's take a look", 'Go to Check-up'])('keeps the saved folder on reopen via %s without a PC check', async (name) => {
    const user = userEvent.setup()
    const { api } = renderWizard(
      { 'settings:get': { welcome: 'seen', folderPath: ONEDRIVE_FOLDER }, 'locate:run': twoFolders },
      { mode: 'reopen' },
      { screen: 'setup-wizard' },
      scanOf(ONEDRIVE_FOLDER)
    )
    if (name === 'Go to Check-up') await user.click(screen.getByRole('button', { name: /first object/i }))
    screen.getByRole('button', { name }).focus()
    await user.keyboard('{Enter}')
    expect(screen.getByTestId('current-route')).toHaveTextContent('what-happened')
    expect(screen.getByTestId('session-scan-folder')).toHaveTextContent(ONEDRIVE_FOLDER)
    expect(api.calls.map((c) => c.channel)).toEqual(['settings:get'])
  })

  it('asks which folder to use when settings are unavailable, without saving either one', async () => {
    const user = userEvent.setup()
    const { api } = renderWizard(
      { 'settings:get': () => Promise.reject(new Error('permission denied')), 'locate:run': twoFolders },
      { mode: 'reopen' },
      { screen: 'setup-wizard' }
    )
    screen.getByRole('button', { name: "Let's take a look" }).focus()
    await user.keyboard('{Enter}')
    expect(screen.getByTestId('current-route')).toHaveTextContent('pick-folder')
    expect(api.calls.map((c) => c.channel)).toEqual(['settings:get', 'locate:run'])
  })

  it('keeps a rapid second pointer click on the shortcut from reaching the next screen', async () => {
    const user = userEvent.setup()
    const { api } = renderWizard({ 'locate:run': { folders: [], game: null, gameRunning: 'not-running' } })
    await user.dblClick(screen.getByRole('button', { name: "Let's take a look" }))
    expect(screen.getByTestId('current-route')).toHaveTextContent('welcome')
    await waitFor(() => expect(screen.getByTestId('current-route')).toHaveTextContent('what-happened'))
    expect(api.calls.map((c) => c.channel)).toEqual(['settings:update', 'settings:get', 'locate:run'])
  })

  it('does not start a folder lookup or navigate again after leaving during the welcome save', async () => {
    const user = userEvent.setup()
    const save = deferredSettingsUpdate()
    const { api } = renderWizard({ 'settings:update': save.answer }, {}, { screen: 'welcome' }, null, true)
    await user.click(screen.getByRole('button', { name: "Let's take a look" }))
    await user.click(screen.getByRole('button', { name: 'Leave for About' }))
    await act(async () => save.pending[0]!.reject(new Error('unavailable')))
    expect(api.calls.map((c) => c.channel)).toEqual(['settings:update'])
    expect(screen.getByTestId('current-route')).toHaveTextContent('about')
  })

  it('returns to About on Close, then opens Check-up by keyboard even if folder lookup fails', async () => {
    const user = userEvent.setup()
    const api = fakeApi({
      'settings:get': { welcome: 'seen', folderPath: null },
      'locate:run': () => Promise.reject(new Error('unavailable'))
    })
    render(
      <ApiProvider value={api}>
        <App initialRoute={{ screen: 'about' }} />
      </ApiProvider>
    )
    await user.click(await screen.findByRole('button', { name: /open setup guide/i }))
    await user.click(screen.getByRole('button', { name: /close setup guide/i }))
    expect(api.calls.some((c) => c.channel === 'locate:run')).toBe(false)
    await user.click(await screen.findByRole('button', { name: /open setup guide/i }))
    screen.getByRole('button', { name: "Let's take a look" }).focus()
    await user.keyboard('{Enter}')
    expect(api.calls.filter((c) => c.channel === 'locate:run')).toHaveLength(1)
    expect(await screen.findByRole('heading', { name: /what happened/i })).toBeInTheDocument()
    expect(api.calls.some((c) => c.channel === 'settings:update' || c.channel === 'scan:run')).toBe(false)
  })

  it('tabs through the welcome choices before the step links without starting any checks', async () => {
    const user = userEvent.setup()
    const { api } = renderWizard()
    for (const name of ['Start guided setup', "Let's take a look", 'Skip setup for now', 'Welcome']) {
      await user.tab()
      expect(screen.getByRole('button', { name })).toHaveFocus()
    }
    expect(screen.getByRole('button', { name: 'Start guided setup' })).toHaveAccessibleDescription(
      /setup is optional.*no sign-in/i
    )
    expect(api.calls).toEqual([])
  })

  it('never automatically scans, checks hardware, downloads, or signs in while walking through steps', async () => {
    const user = userEvent.setup()
    const { api } = renderWizard()
    expect(screen.getByTestId('wizard-step-welcome')).toHaveTextContent(/Check-up.*Modular Builder.*free.*no sign-in/i)

    // Step 1 -> Step 2 -> Step 3 -> Step 4 with zero detections or sign-ins
    await user.click(screen.getByRole('button', { name: /start guided setup/i }))
    expect(screen.getByTestId('wizard-step-pc')).toBeInTheDocument()
    expect(api.calls).toEqual([])

    await user.click(screen.getByRole('button', { name: /skip check & continue/i }))
    expect(screen.getByTestId('wizard-step-ai')).toBeInTheDocument()
    expect(screen.getByTestId('wizard-step-ai')).toHaveTextContent(/Claude API.*bills.*separately.*ChatGPT/i)
    await waitFor(() => expect(api.calls.map((c) => c.channel)).toEqual(['assist:status']))

    await user.click(screen.getByRole('button', { name: /continue without signing in/i }))
    expect(screen.getByTestId('wizard-step-first-object')).toBeInTheDocument()

    // Only read-only assist:status was ever called
    expect(api.calls.map((c) => c.channel)).toEqual(['assist:status'])
    expect(api.calls.some((c) => c.channel === 'studio3d:addon-install')).toBe(false)
    expect(api.calls.some((c) => c.channel === 'assist:plan')).toBe(false)
    expect(api.calls.some((c) => c.channel === 'scan:run')).toBe(false)
  })

  it('runs user-triggered detection, displays accurate model and download sizes, and supports folder selection', async () => {
    const user = userEvent.setup()
    const { api } = renderWizard({
      'locate:run': {
        folders: [
          { path: SIMS_FOLDER, inOneDrive: false, newestFileAt: new Date('2026-12-01T00:00:00.000Z') },
          { path: ONEDRIVE_FOLDER, inOneDrive: true, newestFileAt: new Date('2026-11-01T00:00:00.000Z') }
        ],
        game: { path: 'C:\\Program Files\\EA Games\\The Sims 4', version: '1.129.39.1030', packs: ['EP01', 'GP02'] },
        gameRunning: 'not-running'
      },
      'studio3d:pc-check': sampleStudio3dPcCheck({ tier: 'tight-local', freeDiskGB: 120 }),
      'studio3d:addon-status': tightLocalAddonStatus()
    })

    await user.click(screen.getByRole('button', { name: /start guided setup/i }))
    expect(api.calls).toEqual([])

    await user.click(screen.getByRole('button', { name: /check my sims folder & pc/i }))

    const results = await screen.findByTestId('wizard-pc-results')
    expect(within(results).getByText('2 folders found')).toBeInTheDocument()
    expect(within(results).getByText('Lightweight 3D Builder (TripoSR)')).toBeInTheDocument()
    expect(within(results).getByText('5.0 GB download')).toBeInTheDocument()
    expect(within(results).getAllByText('5.2 GB').length).toBeGreaterThanOrEqual(1)
    expect(within(results).getByText('0 MB · Ready now')).toBeInTheDocument()
    expect(api.calls.some((c) => c.channel === 'studio3d:addon-install')).toBe(false)
    expect(api.calls.some((c) => c.channel === 'scan:run')).toBe(false)

    // User clicks one of the detected folders to save her preference
    await user.click(within(results).getByRole('button', { name: new RegExp(SIMS_FOLDER.replace(/\\/g, '\\\\')) }))
    await waitFor(() =>
      expect(api.calls.find((c) => c.channel === 'settings:update')?.req).toEqual({ folderPath: SIMS_FOLDER })
    )
    expect(within(results).getByText('Selected')).toBeInTheDocument()
  })

  it('handles disabled 3D tools and unavailable/failing hardware or AI status calmly without blocking', async () => {
    const user = userEvent.setup()
    const { api } = renderWizard(
      {
        'locate:run': () => Promise.reject(new Error('permission denied')),
        'assist:status': { key: 'encryption-unavailable', offer: 'hide', plan: 'unavailable' }
      },
      { studio3dEnabled: false }
    )

    await user.click(screen.getByRole('button', { name: /start guided setup/i }))
    await user.click(screen.getByRole('button', { name: /check my sims folder & pc/i }))

    const results = await screen.findByTestId('wizard-pc-results')
    expect(within(results).getByText("Couldn't check")).toBeInTheDocument()
    expect(within(results).getByText('3D tools off')).toBeInTheDocument()
    expect(api.calls.some((c) => c.channel === 'studio3d:pc-check')).toBe(false)

    await user.click(screen.getByRole('button', { name: /next: ai helpers/i }))
    expect(await screen.findByText('ChatGPT sign-in is unavailable in this installation')).toBeInTheDocument()
    expect(screen.queryByAltText('Sign in with ChatGPT')).toBeNull()

    await user.click(screen.getByRole('button', { name: /continue without signing in/i }))
    expect(screen.getByText('Make furniture is currently off')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /open make furniture/i })).toBeNull()
    expect(screen.getByRole('button', { name: /go to check-up/i })).toBeInTheDocument()
  })

  it('supports optional ChatGPT two-step consent flow (connect -> allow plan usage -> ready)', async () => {
    const user = userEvent.setup()
    let currentPlan: PlanState = 'disconnected'
    const { api } = renderWizard({
      'assist:status': () => ({ key: 'not-set', offer: 'hide', plan: currentPlan }),
      'assist:plan': (action) => {
        if (action === 'connect') {
          currentPlan = 'permission'
          return 'permission'
        }
        if (action === 'enable') {
          currentPlan = 'ready'
          return 'ready'
        }
        return currentPlan
      }
    })

    await user.click(screen.getByRole('button', { name: /ai helpers/i }))
    const signInBtn = await screen.findByRole('button', { name: 'Sign in with ChatGPT' })
    await user.click(signInBtn)

    const allowBtn = await screen.findByRole('button', { name: 'Allow plan usage' })
    await user.click(allowBtn)

    expect(await screen.findByText('Connected · Plan usage enabled')).toBeInTheDocument()
    expect(api.calls.filter((c) => c.channel === 'assist:plan').map((c) => c.req)).toEqual(['connect', 'enable'])
  })

  it('allows cancelling while connect is unresolved, ignores stale connect resolution, and supports retry', async () => {
    const user = userEvent.setup()
    let resolveFirstConnect!: (value: PlanState) => void
    let resolveCancel!: (value: PlanState) => void
    let connectCount = 0

    const { api } = renderWizard({
      'assist:status': { key: 'not-set', offer: 'hide', plan: 'disconnected' },
      'assist:plan': (action) => {
        if (action === 'connect') {
          connectCount += 1
          if (connectCount === 1) {
            return new Promise<PlanState>((resolve) => {
              resolveFirstConnect = resolve
            })
          }
          return 'permission'
        }
        if (action === 'cancel') {
          return new Promise<PlanState>((resolve) => {
            resolveCancel = resolve
          })
        }
        return 'disconnected'
      }
    })

    await user.click(screen.getByRole('button', { name: /ai helpers/i }))
    const signInBtn = await screen.findByRole('button', { name: 'Sign in with ChatGPT' })
    // Same-tick double click must only fire one connect call
    signInBtn.click()
    signInBtn.click()
    expect(api.calls.filter((c) => c.channel === 'assist:plan').map((c) => c.req)).toEqual(['connect'])

    // Cancel must work while connect is still unresolved
    const cancelBtn = await screen.findByRole('button', { name: 'Cancel sign-in' })
    expect(cancelBtn).toBeEnabled()
    await user.click(cancelBtn)
    expect(api.calls.filter((c) => c.channel === 'assist:plan').map((c) => c.req)).toEqual(['connect', 'cancel'])

    // While cancel is pending, button stays in Cancelling… state and ignores duplicate cancel clicks
    const cancellingBtn = await screen.findByRole('button', { name: 'Cancelling…' })
    expect(cancellingBtn).toBeDisabled()

    await act(async () => {
      resolveCancel('disconnected')
    })

    expect(await screen.findByText(/sign-in cancelled/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sign in with ChatGPT' })).toBeEnabled()

    // Late/stale resolution from the cancelled first connect must be ignored
    await act(async () => {
      resolveFirstConnect('permission')
    })
    expect(screen.queryByRole('button', { name: 'Allow plan usage' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Sign in with ChatGPT' })).toBeEnabled()

    // Retrying connect after cancel works cleanly
    await user.click(screen.getByRole('button', { name: 'Sign in with ChatGPT' }))
    expect(await screen.findByRole('button', { name: 'Allow plan usage' })).toBeInTheDocument()
    expect(api.calls.filter((c) => c.channel === 'assist:plan').map((c) => c.req)).toEqual(['connect', 'cancel', 'connect'])
  })

  it('allows cancelling while enable is unresolved and ignores stale rejection or post-unmount settlement', async () => {
    const user = userEvent.setup()
    let rejectEnable!: (err: Error) => void

    const { api, unmount } = renderWizard({
      'assist:status': { key: 'not-set', offer: 'hide', plan: 'permission' },
      'assist:plan': (action) => {
        if (action === 'enable') {
          return new Promise<PlanState>((_resolve, reject) => {
            rejectEnable = reject
          })
        }
        if (action === 'cancel') return 'disconnected'
        return new Promise<PlanState>(() => {})
      }
    })

    await user.click(screen.getByRole('button', { name: /ai helpers/i }))
    await user.click(await screen.findByRole('button', { name: 'Allow plan usage' }))

    const cancelBtn = await screen.findByRole('button', { name: 'Cancel sign-in' })
    await user.click(cancelBtn)
    expect(await screen.findByText(/sign-in cancelled/i)).toBeInTheDocument()
    expect(api.calls.filter((c) => c.channel === 'assist:plan').map((c) => c.req)).toEqual(['enable', 'cancel'])

    // Stale rejection from the cancelled enable must not surface an error alert
    await act(async () => {
      rejectEnable(new Error('cancelled'))
    })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button', { name: 'Sign in with ChatGPT' })).toBeEnabled()

    // Start a pending connect and unmount cleanly without state updates
    let resolvePending!: (value: PlanState) => void
    const pendingApi = fakeApi({
      'assist:status': { key: 'not-set', offer: 'hide', plan: 'disconnected' },
      'assist:plan': () =>
        new Promise<PlanState>((resolve) => {
          resolvePending = resolve
        })
    })
    unmount()
    const second = render(
      <ApiProvider value={pendingApi}>
        <SessionProvider>
          <NavProvider initial={{ screen: 'welcome' }}>
            <WizardHarness />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )
    await user.click(screen.getByRole('button', { name: /ai helpers/i }))
    await user.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
    second.unmount()
    await act(async () => {
      resolvePending('permission')
    })
  })

  it('persists confirmed single detected folder via settings:update before leaving Step 2 and survives restart to Make furniture', async () => {
    const user = userEvent.setup()
    let storedSettings: { welcome: 'seen' | 'not-seen'; folderPath: string | null } = {
      welcome: 'not-seen',
      folderPath: null
    }
    const singleLocate: LocateView = {
      folders: [{ path: SIMS_FOLDER, inOneDrive: false, newestFileAt: new Date('2026-12-01T00:00:00.000Z') }],
      game: { path: 'C:\\Program Files\\EA Games\\The Sims 4', version: '1.129.39.1030', packs: ['EP01'] },
      gameRunning: 'not-running'
    }

    const makeStatefulAnswers = (): FakeApiAnswers => ({
      'settings:get': () => ({ ...storedSettings }),
      'settings:update': (req) => {
        storedSettings = { ...storedSettings, ...req }
        return { ...storedSettings }
      },
      'locate:run': singleLocate,
      'studio3d:pc-check': sampleStudio3dPcCheck({ tier: 'tight-local', freeDiskGB: 120 }),
      'studio3d:addon-status': tightLocalAddonStatus(),
      'assist:status': { key: 'not-set', offer: 'hide', plan: 'disconnected' }
    })

    const first = renderWizard(makeStatefulAnswers())
    await user.click(screen.getByRole('button', { name: /start guided setup/i }))
    await user.click(screen.getByRole('button', { name: /check my sims folder & pc/i }))
    await screen.findByTestId('wizard-pc-results')

    // Detection itself must never write settings.json (the PC check keeps its own state in app data)
    expect(first.api.calls.filter((c) => c.channel === 'settings:update')).toEqual([])
    expect(storedSettings.folderPath).toBeNull()

    // Explicit user action leaving Step 2 confirms and persists the single detected folder
    await user.click(screen.getByRole('button', { name: /next: ai helpers/i }))
    expect(await screen.findByTestId('wizard-step-ai')).toBeInTheDocument()
    expect(first.api.calls.filter((c) => c.channel === 'settings:update').map((c) => c.req)).toEqual([
      { folderPath: SIMS_FOLDER }
    ])
    expect(storedSettings.folderPath).toBe(SIMS_FOLDER)
    first.unmount()

    // Simulate app restart after pause: resumes at Step 3, finishes via Open Make furniture with folderPath preserved
    const restarted = renderWizard(makeStatefulAnswers())
    expect(screen.getByTestId('wizard-step-ai')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /continue without signing in/i }))
    await user.click(screen.getByRole('button', { name: /open make furniture/i }))
    expect(await screen.findByTestId('current-route')).toHaveTextContent('studio3d')
    expect(storedSettings).toEqual({ welcome: 'seen', folderPath: SIMS_FOLDER })
    restarted.unmount()
  })

  it('respects existing saved folder preference, refuses auto-save on ambiguity, and surfaces save errors', async () => {
    const user = userEvent.setup()

    // 1. Existing preference (ONEDRIVE_FOLDER) is preserved when single different folder is detected unless explicitly switched
    const existing = renderWizard({
      'settings:get': { welcome: 'seen', folderPath: ONEDRIVE_FOLDER },
      'locate:run': {
        folders: [{ path: SIMS_FOLDER, inOneDrive: false, newestFileAt: new Date('2026-12-01T00:00:00.000Z') }],
        game: null,
        gameRunning: 'not-running'
      },
      'studio3d:pc-check': sampleStudio3dPcCheck({ tier: 'procedural-only', freeDiskGB: 80 }),
      'studio3d:addon-status': tightLocalAddonStatus()
    })
    await user.click(screen.getByRole('button', { name: /start guided setup/i }))
    await user.click(screen.getByRole('button', { name: /check my sims folder & pc/i }))
    await screen.findByTestId('wizard-pc-results')
    await user.click(screen.getByRole('button', { name: /next: ai helpers/i }))
    expect(await screen.findByTestId('wizard-step-ai')).toBeInTheDocument()
    expect(existing.api.calls.filter((c) => c.channel === 'settings:update')).toEqual([])
    existing.unmount()

    // 2. Ambiguous multi-folder detection never auto-saves on Next without explicit folder pick
    window.localStorage.removeItem(SETUP_WIZARD_STORAGE_KEY)
    resetWizardStateForTests()
    const ambiguous = renderWizard({
      'settings:get': { welcome: 'not-seen', folderPath: null },
      'locate:run': {
        folders: [
          { path: SIMS_FOLDER, inOneDrive: false, newestFileAt: new Date('2026-12-01T00:00:00.000Z') },
          { path: ONEDRIVE_FOLDER, inOneDrive: true, newestFileAt: new Date('2026-11-01T00:00:00.000Z') }
        ],
        game: null,
        gameRunning: 'not-running'
      },
      'studio3d:pc-check': sampleStudio3dPcCheck({ tier: 'procedural-only', freeDiskGB: 80 }),
      'studio3d:addon-status': tightLocalAddonStatus()
    })
    await user.click(screen.getByRole('button', { name: /start guided setup/i }))
    await user.click(screen.getByRole('button', { name: /check my sims folder & pc/i }))
    await screen.findByTestId('wizard-pc-results')
    await user.click(screen.getByRole('button', { name: /next: ai helpers/i }))
    expect(await screen.findByTestId('wizard-step-ai')).toBeInTheDocument()
    expect(ambiguous.api.calls.filter((c) => c.channel === 'settings:update')).toEqual([])
    ambiguous.unmount()

    // 3. Save failure surfaces alert on Step 2 and lets her continue without saving
    window.localStorage.removeItem(SETUP_WIZARD_STORAGE_KEY)
    resetWizardStateForTests()
    const failing = renderWizard({
      'settings:get': { welcome: 'not-seen', folderPath: null },
      'settings:update': () => Promise.reject(new Error('disk full')),
      'locate:run': {
        folders: [{ path: SIMS_FOLDER, inOneDrive: false, newestFileAt: new Date('2026-12-01T00:00:00.000Z') }],
        game: null,
        gameRunning: 'not-running'
      },
      'studio3d:pc-check': sampleStudio3dPcCheck({ tier: 'procedural-only', freeDiskGB: 80 }),
      'studio3d:addon-status': tightLocalAddonStatus()
    })
    await user.click(screen.getByRole('button', { name: /start guided setup/i }))
    await user.click(screen.getByRole('button', { name: /check my sims folder & pc/i }))
    await screen.findByTestId('wizard-pc-results')
    await user.click(screen.getByRole('button', { name: /next: ai helpers/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn't save/i)
    expect(screen.getByTestId('wizard-step-pc')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /continue without saving/i }))
    expect(await screen.findByTestId('wizard-step-ai')).toBeInTheDocument()
    failing.unmount()

    // 4. Explicit 'Use this folder' button saves immediately without duplicating on Next
    window.localStorage.removeItem(SETUP_WIZARD_STORAGE_KEY)
    resetWizardStateForTests()
    const explicit = renderWizard({
      'settings:get': { welcome: 'seen', folderPath: ONEDRIVE_FOLDER },
      'locate:run': {
        folders: [{ path: SIMS_FOLDER, inOneDrive: false, newestFileAt: new Date('2026-12-01T00:00:00.000Z') }],
        game: null,
        gameRunning: 'not-running'
      },
      'studio3d:pc-check': sampleStudio3dPcCheck({ tier: 'procedural-only', freeDiskGB: 80 }),
      'studio3d:addon-status': tightLocalAddonStatus()
    })
    await user.click(screen.getByRole('button', { name: /start guided setup/i }))
    await user.click(screen.getByRole('button', { name: /check my sims folder & pc/i }))
    await screen.findByTestId('wizard-pc-results')
    await user.click(screen.getByRole('button', { name: /use this folder/i }))
    expect(await screen.findByText('Saved for Check-up and Make furniture.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /next: ai helpers/i }))
    expect(await screen.findByTestId('wizard-step-ai')).toBeInTheDocument()
    expect(explicit.api.calls.filter((c) => c.channel === 'settings:update').map((c) => c.req)).toEqual([
      { folderPath: SIMS_FOLDER }
    ])
    explicit.unmount()
  })

  it('persists only minimal local flags, supports Back, Resume, Reopen via About, and completes to Make furniture', async () => {
    const user = userEvent.setup()
    const first = renderWizard()

    await user.click(screen.getByRole('button', { name: /start guided setup/i }))
    await user.click(screen.getByRole('button', { name: /skip check & continue/i }))

    const storedRaw = window.localStorage.getItem(SETUP_WIZARD_STORAGE_KEY)
    expect(storedRaw).toBe(JSON.stringify({ status: 'in-progress', step: 'ai' }))
    first.unmount()

    // Reopen fresh instance: resumes at Step 3 (ai) with resumed banner, and Back goes to Step 2
    const resumed = renderWizard()
    expect(screen.getByTestId('wizard-step-ai')).toBeInTheDocument()
    expect(screen.getByTestId('wizard-resumed-banner')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^back$/i }))
    expect(screen.getByTestId('wizard-step-pc')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /first object/i }))
    await user.click(screen.getByRole('button', { name: /open make furniture/i }))
    expect(await screen.findByTestId('current-route')).toHaveTextContent('studio3d')
    expect(window.localStorage.getItem(SETUP_WIZARD_STORAGE_KEY)).toBe(
      JSON.stringify({ status: 'done', step: 'first-object' })
    )
    resumed.unmount()

    // Reopen from About works for existing/completed users too
    const aboutApi = fakeApi({
      'settings:get': { welcome: 'seen', folderPath: SIMS_FOLDER },
      'assist:status': { key: 'not-set', offer: 'hide', plan: 'disconnected' }
    })
    render(
      <ApiProvider value={aboutApi}>
        <App initialRoute={{ screen: 'about' }} />
      </ApiProvider>
    )
    const openGuideBtn = await screen.findByRole('button', { name: /open setup guide/i })
    await user.click(openGuideBtn)
    expect(await screen.findByTestId('setup-wizard')).toBeInTheDocument()
    expect(screen.getByTestId('wizard-step-welcome')).toBeInTheDocument()
  })

  it('shows Resume setup guide in About when paused mid-wizard and survives blocked localStorage', async () => {
    const user = userEvent.setup()
    saveWizardProgress('pc')

    const api = fakeApi({
      'settings:get': { welcome: 'seen', folderPath: SIMS_FOLDER }
    })
    const view = render(
      <ApiProvider value={api}>
        <App initialRoute={{ screen: 'about' }} />
      </ApiProvider>
    )

    const resumeBtn = await screen.findByRole('button', { name: /resume setup guide/i })
    await user.click(resumeBtn)
    expect(await screen.findByTestId('wizard-step-pc')).toBeInTheDocument()
    view.unmount()

    // Blocked storage still allows full in-memory navigation without throwing
    window.localStorage.removeItem(SETUP_WIZARD_STORAGE_KEY)
    resetWizardStateForTests()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    renderWizard()
    await user.click(screen.getByRole('button', { name: /start guided setup/i }))
    expect(screen.getByTestId('wizard-step-pc')).toBeInTheDocument()
  })

  describe('regressions found in review (PR 134)', () => {
    const oneFolder: LocateView = {
      folders: [{ path: SIMS_FOLDER, inOneDrive: false, newestFileAt: new Date('2026-12-01T00:00:00.000Z') }],
      game: null,
      gameRunning: 'not-running'
    }
    const pathButton = (folder: string) => new RegExp(folder.replace(/\\/g, '\\\\'))

    it('drops the check-up of the old folder when she reopens setup and chooses the other folder', async () => {
      const user = userEvent.setup()
      renderWizard(
        {
          'settings:get': { welcome: 'seen', folderPath: SIMS_FOLDER },
          'locate:run': twoFolders,
          'studio3d:pc-check': sampleStudio3dPcCheck({ tier: 'procedural-only', freeDiskGB: 80 }),
          'studio3d:addon-status': tightLocalAddonStatus()
        },
        { mode: 'reopen' },
        { screen: 'setup-wizard' },
        scanOf(SIMS_FOLDER)
      )
      expect(screen.getByTestId('session-scan-folder')).toHaveTextContent(SIMS_FOLDER)

      await user.click(screen.getByRole('button', { name: /start guided setup/i }))
      await user.click(screen.getByRole('button', { name: /check my sims folder & pc/i }))
      const results = await screen.findByTestId('wizard-pc-results')

      // Choosing the folder the check-up already covers keeps it.
      await user.click(within(results).getByRole('button', { name: pathButton(SIMS_FOLDER) }))
      await waitFor(() => expect(within(results).getByText('Selected')).toBeInTheDocument())
      expect(screen.getByTestId('session-scan-folder')).toHaveTextContent(SIMS_FOLDER)

      // Choosing the OneDrive folder means nothing may act on the local folder's check-up any more.
      await user.click(within(results).getByRole('button', { name: pathButton(ONEDRIVE_FOLDER) }))
      await waitFor(() => expect(screen.getByTestId('session-scan-folder')).toHaveTextContent('none'))
    })

    it('drops the old check-up even when the folder save finishes after she has left setup', async () => {
      const user = userEvent.setup()
      const save = deferredSettingsUpdate()
      renderWizard(
        {
          'settings:get': { welcome: 'seen', folderPath: SIMS_FOLDER },
          'settings:update': save.answer,
          'locate:run': twoFolders,
          'studio3d:pc-check': sampleStudio3dPcCheck({ tier: 'procedural-only', freeDiskGB: 80 }),
          'studio3d:addon-status': tightLocalAddonStatus()
        },
        { mode: 'reopen' },
        { screen: 'setup-wizard' },
        scanOf(SIMS_FOLDER),
        true
      )
      await user.click(screen.getByRole('button', { name: /start guided setup/i }))
      await user.click(screen.getByRole('button', { name: /check my sims folder & pc/i }))
      const results = await screen.findByTestId('wizard-pc-results')
      await user.click(within(results).getByRole('button', { name: pathButton(ONEDRIVE_FOLDER) }))
      await waitFor(() => expect(save.pending).toHaveLength(1))

      // She leaves through the app's own navigation, so setup is gone before the save answers.
      await user.click(screen.getByRole('button', { name: /leave for about/i }))
      expect(screen.getByTestId('current-route')).toHaveTextContent('about')
      expect(screen.queryByTestId('setup-wizard')).toBeNull()
      expect(screen.getByTestId('session-scan-folder')).toHaveTextContent(SIMS_FOLDER)
      await act(async () => {
        save.pending[0]!.resolve({ welcome: 'seen', folderPath: ONEDRIVE_FOLDER })
      })
      await waitFor(() => expect(screen.getByTestId('session-scan-folder')).toHaveTextContent('none'))
    })

    it('a step link clicked while the folder save is pending wins, and the late save never pulls her forward', async () => {
      const user = userEvent.setup()
      const save = deferredSettingsUpdate()
      renderWizard({
        'settings:update': save.answer,
        'locate:run': oneFolder,
        'studio3d:pc-check': sampleStudio3dPcCheck({ tier: 'procedural-only', freeDiskGB: 80 }),
        'studio3d:addon-status': tightLocalAddonStatus()
      })
      await user.click(screen.getByRole('button', { name: /start guided setup/i }))
      await user.click(screen.getByRole('button', { name: /check my sims folder & pc/i }))
      await screen.findByTestId('wizard-pc-results')
      await user.click(screen.getByRole('button', { name: /next: ai helpers/i }))
      await waitFor(() => expect(save.pending).toHaveLength(1))

      await user.click(within(screen.getByRole('navigation', { name: /setup steps/i })).getByRole('button', { name: /welcome/i }))
      expect(screen.getByTestId('wizard-step-welcome')).toBeInTheDocument()

      await act(async () => {
        save.pending[0]!.resolve({ welcome: 'not-seen', folderPath: SIMS_FOLDER })
      })
      expect(screen.getByTestId('wizard-step-welcome')).toBeInTheDocument()
      expect(window.localStorage.getItem(SETUP_WIZARD_STORAGE_KEY)).toBe(
        JSON.stringify({ status: 'in-progress', step: 'welcome' })
      )
    })

    it('a step link forward while the save is pending waits for it, and stays on Step 2 when it fails', async () => {
      const user = userEvent.setup()
      const save = deferredSettingsUpdate()
      renderWizard({
        'settings:update': save.answer,
        'locate:run': oneFolder,
        'studio3d:pc-check': sampleStudio3dPcCheck({ tier: 'procedural-only', freeDiskGB: 80 }),
        'studio3d:addon-status': tightLocalAddonStatus()
      })
      await user.click(screen.getByRole('button', { name: /start guided setup/i }))
      await user.click(screen.getByRole('button', { name: /check my sims folder & pc/i }))
      await screen.findByTestId('wizard-pc-results')
      await user.click(screen.getByRole('button', { name: /next: ai helpers/i }))
      await waitFor(() => expect(save.pending).toHaveLength(1))

      const steps = within(screen.getByRole('navigation', { name: /setup steps/i }))
      await user.click(steps.getByRole('button', { name: /first object/i }))
      expect(screen.getByTestId('wizard-step-pc')).toBeInTheDocument()

      await act(async () => {
        save.pending[0]!.reject(new Error('disk full'))
      })
      expect(await screen.findByRole('alert')).toHaveTextContent(/couldn't save/i)
      expect(screen.getByTestId('wizard-step-pc')).toBeInTheDocument()
      expect(save.pending).toHaveLength(1)
    })

    it('Skip while the folder save is pending stays skipped and sends welcome=seen without waiting for the folder', async () => {
      const user = userEvent.setup()
      const save = deferredSettingsUpdate()
      const { api } = renderWizard({
        'settings:update': save.answer,
        'locate:run': oneFolder,
        'studio3d:pc-check': sampleStudio3dPcCheck({ tier: 'procedural-only', freeDiskGB: 80 }),
        'studio3d:addon-status': tightLocalAddonStatus()
      })
      await user.click(screen.getByRole('button', { name: /start guided setup/i }))
      await user.click(screen.getByRole('button', { name: /check my sims folder & pc/i }))
      await screen.findByTestId('wizard-pc-results')
      await user.click(screen.getByRole('button', { name: /next: ai helpers/i }))
      await waitFor(() => expect(save.pending).toHaveLength(1))

      await user.click(screen.getByRole('button', { name: /skip setup/i }))
      // welcome=seen goes out at once, so closing the app now still never reopens first run.
      await waitFor(() => expect(save.pending).toHaveLength(2))
      expect(screen.getByTestId('current-route')).toHaveTextContent('welcome')
      await act(async () => {
        save.pending[1]!.resolve({ welcome: 'seen', folderPath: null })
      })
      await act(async () => {
        save.pending[0]!.resolve({ welcome: 'seen', folderPath: SIMS_FOLDER })
      })
      await waitFor(() => expect(screen.getByTestId('current-route')).toHaveTextContent('what-happened'))

      expect(api.calls.filter((c) => c.channel === 'settings:update').map((c) => c.req)).toEqual([
        { folderPath: SIMS_FOLDER },
        { welcome: 'seen' }
      ])
      expect(window.localStorage.getItem(SETUP_WIZARD_STORAGE_KEY)).toBe(
        JSON.stringify({ status: 'skipped', step: 'pc' })
      )
    })

    it('says before the click that the PC check is saved and may send Tyler a short PC summary', async () => {
      const user = userEvent.setup()
      const { api } = renderWizard()
      await user.click(screen.getByRole('button', { name: /start guided setup/i }))

      const step = screen.getByTestId('wizard-step-pc')
      expect(api.calls.some((c) => c.channel === 'studio3d:pc-check')).toBe(false)
      const notice = within(step).getByTestId('wizard-pc-report-notice')
      expect(within(step).getByRole('button', { name: /check my Sims folder/i })).toHaveAccessibleDescription(
        /Sims Helper Mods.*Tyler/i
      )
      expect(notice).toHaveTextContent(/saves the result on this PC/i)
      expect(notice).toHaveTextContent(/Sims Helper Mods/i)
      expect(notice).toHaveTextContent(/Tyler/i)
      expect(notice).toHaveTextContent(/anyone.*access.*Tyler may get it by email/i)
      expect(notice).toHaveTextContent(/never your name, files, mods or saves/i)

      // Nothing on Step 2 promises the check is read-only or changes nothing.
      expect(within(step).queryByText(/read-only/i)).toBeNull()
      expect(within(step).queryByText(/nothing is downloaded or changed/i)).toBeNull()
      expect(within(step).queryByText(/only reads/i)).toBeNull()
    })

    it('does not mention a PC report when the 3D tools (and so the PC check) are off', async () => {
      const user = userEvent.setup()
      renderWizard({}, { studio3dEnabled: false })
      await user.click(screen.getByRole('button', { name: /start guided setup/i }))
      expect(screen.queryByTestId('wizard-pc-report-notice')).toBeNull()
    })
  })
})
