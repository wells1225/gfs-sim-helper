import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Studio3dAddonStatus, Studio3dComponentStatus } from '../../shared/model.ts'
import { ApiProvider } from '../api.tsx'
import { resetPreferencesForTests } from '../lib/preferences.ts'
import { ModMakerScreen } from '../maker/ModMakerScreen.tsx'
import { NavProvider, useNav } from '../nav.tsx'
import { SessionProvider } from '../session.tsx'
import { Studio3dScreen } from '../studio3d/Studio3dScreen.tsx'
import { AddonSetup } from '../studio3d/setup/AddonSetup.tsx'
import {
  fakeApi,
  sampleMakerBuildPreview,
  sampleMakerProject,
  sampleMakerStatus,
  sampleStudio3dPcCheck,
  type FakeApiAnswers
} from '../testing/fake-api.ts'
import { areLocal3dToolsInstalled, resolveCreateRouting, shouldOfferLocal3dPopup, tailoredPopupTools } from './routing.ts'

const FORBIDDEN_HER_JARGON =
  /\b(?:VRAM|CUDA|sm_120|Blackwell|MiB|PyTorch|nvidia-smi|SF3D|GGUF|DBPF|FNV|IPC|JSON|SHA-256|traceback|zip|manifest|hash|mesh|LOD|UV|texture|package|donor|archetype|placeholder|EXIF|WebGL|three)\b/i

function expectPlainWords() {
  const text = document.body.textContent ?? ''
  expect(text).not.toMatch(FORBIDDEN_HER_JARGON)
  expect(text).not.toMatch(/[—–]/)
}

function comp(overrides: Partial<Studio3dComponentStatus> & Pick<Studio3dComponentStatus, 'id' | 'name'>): Studio3dComponentStatus {
  return {
    version: '1',
    installedVersion: null,
    state: 'not-installed',
    downloadBytes: 0,
    detail: null,
    ...overrides
  }
}

function midLocalAddon(installed = false): Studio3dAddonStatus {
  const components: Studio3dComponentStatus[] = [
    comp({
      id: 'blender',
      name: 'Portable Blender',
      downloadBytes: 405_726_688,
      installedVersion: installed ? '1' : null,
      state: installed ? 'installed' : 'not-installed'
    }),
    comp({
      id: 'autoremesher',
      name: 'Mesh Smoother',
      downloadBytes: 21_529_937,
      installedVersion: installed ? '1' : null,
      state: installed ? 'installed' : 'not-installed'
    }),
    comp({
      id: 'trellis-cpp',
      name: '3D Model Builder',
      downloadBytes: 715_040_905,
      installedVersion: installed ? '1' : null,
      state: installed ? 'installed' : 'not-installed'
    }),
    comp({
      id: 'trellis2-q4',
      name: 'Model Builder know-how (lighter)',
      downloadBytes: 6_546_263_488,
      installedVersion: installed ? '1' : null,
      state: installed ? 'installed' : 'not-installed'
    })
  ]
  return {
    ready: true,
    tier: 'mid-local',
    components,
    totalDownloadBytes: installed ? 0 : 7_688_561_018,
    freeDiskBytes: 142_000_000_000,
    enoughDisk: true,
    interrupted: false,
    busy: false
  }
}

function RouteSpy() {
  const { route } = useNav()
  return <output data-testid="route">{JSON.stringify(route)}</output>
}

beforeEach(() => {
  window.localStorage.clear()
  resetPreferencesForTests()
})

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  resetPreferencesForTests()
})

describe('create smart routing domain model', () => {
  it('distinguishes capable GPU tiers, installed tools, popup eligibility, and procedural-only routing', () => {
    const midPc = sampleStudio3dPcCheck({ tier: 'mid-local' })
    const notInstalled = midLocalAddon(false)
    const installed = midLocalAddon(true)

    expect(areLocal3dToolsInstalled(notInstalled)).toBe(false)
    expect(areLocal3dToolsInstalled(installed)).toBe(true)
    expect(shouldOfferLocal3dPopup({ pcCheck: midPc, addon: notInstalled, dismissed: false })).toBe(true)
    expect(shouldOfferLocal3dPopup({ pcCheck: midPc, addon: notInstalled, dismissed: true })).toBe(false)
    expect(shouldOfferLocal3dPopup({ pcCheck: midPc, addon: installed, dismissed: false })).toBe(false)

    const tools = tailoredPopupTools('mid-local', notInstalled)
    expect(tools.totalSizeLabel).toBe('7.7 GB')
    expect(tools.items.map((i) => i.id)).toEqual(['blender', 'autoremesher', 'trellis-cpp', 'trellis2-q4'])

    const localRoute = resolveCreateRouting({
      surface: 'furniture',
      pcCheck: midPc,
      addon: installed,
      chatgptReady: true,
      claudeKeyReady: false
    })
    expect(localRoute.route).toBe('local-gpu')

    const procPc = sampleStudio3dPcCheck({ tier: 'procedural-only' })
    expect(shouldOfferLocal3dPopup({ pcCheck: procPc, addon: notInstalled, dismissed: false })).toBe(false)
    const procRoute = resolveCreateRouting({
      surface: 'furniture',
      pcCheck: procPc,
      addon: null,
      chatgptReady: false,
      claudeKeyReady: false
    })
    expect(procRoute.route).toBe('frontier-cloud')
    expect(procRoute.capableGpu).toBe(false)
    expect(procRoute.needsCloudSetup).toBe(true)
  })
})

describe('Smart Create popup, inline PC check, and ChatGPT subscription UI', () => {
  it('opens the tailored local-3D popup on Make furniture and starts installing when she clicks Yes', async () => {
    const user = userEvent.setup()
    const api = fakeApi({
      'studio3d:pc-status': { lastCheck: sampleStudio3dPcCheck({ tier: 'mid-local' }) },
      'studio3d:addon-status': midLocalAddon(false),
      'studio3d:addon-install': { status: 'done', addon: midLocalAddon(true) },
      'assist:status': { key: 'not-set', plan: 'disconnected', offer: 'hide' }
    })

    render(
      <ApiProvider value={api}>
        <SessionProvider>
          <NavProvider initial={{ screen: 'studio3d' }}>
            <Studio3dScreen />
            <RouteSpy />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )

    const dialog = await screen.findByTestId('create-local3d-dialog')
    expect(dialog).toHaveTextContent(/Your PC can render 3D items right on your PC/)
    expect(dialog).toHaveTextContent('7.7 GB')
    expect(within(dialog).getByTestId('create-local3d-tool-list')).toHaveTextContent('3D Model Builder')
    expect(dialog).toHaveTextContent(/Local 3D rendering on your PC is free/)

    await user.click(within(dialog).getByRole('button', { name: /Yes, download/i }))
    await waitFor(() => {
      expect(api.calls.some((c) => c.channel === 'studio3d:addon-install')).toBe(true)
    })
    expect(api.calls.find((c) => c.channel === 'studio3d:addon-install')?.req).toEqual({ by: 'install-all' })
    expect(screen.queryByTestId('create-local3d-dialog')).toBeNull()
  })

  it('shows ChatGPT and API key alternatives after clicking No and persists dismissal across remounts', async () => {
    const user = userEvent.setup()
    const answers: FakeApiAnswers = {
      'studio3d:pc-status': { lastCheck: sampleStudio3dPcCheck({ tier: 'mid-local' }) },
      'studio3d:addon-status': midLocalAddon(false),
      'assist:status': { key: 'not-set', plan: 'disconnected', offer: 'hide' }
    }
    const api = fakeApi(answers)

    const first = render(
      <ApiProvider value={api}>
        <SessionProvider>
          <NavProvider initial={{ screen: 'studio3d' }}>
            <Studio3dScreen />
            <RouteSpy />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )

    const dialog = await screen.findByTestId('create-local3d-dialog')
    await user.click(within(dialog).getByRole('button', { name: 'No' }))
    expect(dialog).toHaveTextContent(/ChatGPT subscription/)
    expect(dialog).toHaveTextContent(/API key/)
    await user.click(within(dialog).getByRole('button', { name: 'Sign in with ChatGPT' }))
    expect(screen.getByTestId('route')).toHaveTextContent('"screen":"ai-helpers"')
    first.unmount()

    // Re-entering Make furniture does not nag again, while 3D tools remain installable in AddonSetup.
    render(
      <ApiProvider value={fakeApi(answers)}>
        <SessionProvider>
          <NavProvider initial={{ screen: 'studio3d' }}>
            <Studio3dScreen />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )
    expect(await screen.findByTestId('create-routing-furniture')).toBeInTheDocument()
    expect(screen.queryByTestId('create-local3d-dialog')).toBeNull()
    expect(screen.getByRole('button', { name: /Install all/ })).toBeEnabled()
  })

  it('never opens local download popup on procedural-only PCs and explains online AI routing + free local modes', async () => {
    const api = fakeApi({
      'studio3d:pc-status': { lastCheck: sampleStudio3dPcCheck({ tier: 'procedural-only' }) },
      'studio3d:addon-status': {
        ready: true,
        tier: 'procedural-only',
        components: [comp({ id: 'blender', name: 'Portable Blender', downloadBytes: 405_726_688 })],
        totalDownloadBytes: 405_726_688,
        freeDiskBytes: 80_000_000_000,
        enoughDisk: true,
        interrupted: false,
        busy: false
      },
      'assist:status': { key: 'not-set', plan: 'disconnected', offer: 'hide' }
    })

    render(
      <ApiProvider value={api}>
        <SessionProvider>
          <NavProvider initial={{ screen: 'studio3d' }}>
            <Studio3dScreen />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )

    const banner = await screen.findByTestId('create-routing-furniture')
    expect(banner).toHaveTextContent(/does not meet the requirements for local 3D rendering unless it is upgraded/i)
    expect(banner).toHaveTextContent(/Build your own and Picture mode are still completely free/i)
    expect(screen.getByTestId('create-quality-disclaimer')).toBeInTheDocument()
    expect(screen.queryByTestId('create-local3d-dialog')).toBeNull()
    expectPlainWords()
  })

  it('provides inline Check my PC and Re-check PC buttons directly on the 3D tools card (local-only)', async () => {
    const user = userEvent.setup()
    let checked = false
    const api = fakeApi({
      'studio3d:addon-status': () =>
        checked
          ? midLocalAddon(false)
          : {
              ready: false,
              tier: null,
              components: [],
              totalDownloadBytes: 0,
              freeDiskBytes: null,
              enoughDisk: false,
              interrupted: false,
              busy: false
            },
      'studio3d:pc-check': () => {
        checked = true
        return sampleStudio3dPcCheck({ tier: 'mid-local' })
      }
    })

    render(
      <ApiProvider value={api}>
        <AddonSetup />
      </ApiProvider>
    )

    const checkBtn = await screen.findByRole('button', { name: 'Check my PC' })
    await user.click(checkBtn)

    expect(await screen.findByRole('button', { name: /Install all/ })).toBeEnabled()
    expect(api.calls.find((c) => c.channel === 'studio3d:pc-check')?.req).toEqual({ localOnly: true })

    await user.click(screen.getByTestId('studio3d-recheck-pc'))
    expect(api.calls.filter((c) => c.channel === 'studio3d:pc-check')).toHaveLength(2)
  })

  it('hides all dollar cost estimates and spend bars in Make a mod and Describe it when using ChatGPT subscription', async () => {
    const user = userEvent.setup()
    const modApi = fakeApi({
      'maker:status': sampleMakerStatus({
        keyStatus: 'set',
        planStatus: 'ready',
        defaultProvider: 'chatgpt',
        canBuild: true
      }),
      'maker:list': [sampleMakerProject({ spentCents: 0 })],
      'maker:preview': sampleMakerBuildPreview({
        provider: 'chatgpt',
        isSubscription: true,
        estimatedMaxCents: 0
      }),
      'studio3d:pc-status': { lastCheck: sampleStudio3dPcCheck({ tier: 'procedural-only' }) }
    })

    const first = render(
      <ApiProvider value={modApi}>
        <SessionProvider>
          <NavProvider initial={{ screen: 'mod-maker' }}>
            <ModMakerScreen />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )

    expect(await screen.findByTestId('maker-provider-card')).toHaveTextContent(/ChatGPT subscription/)
    // Dollar budget bar and per-mod spend caps are hidden for subscription plans!
    expect(screen.queryByRole('progressbar', { name: 'Monthly budget used' })).toBeNull()
    expect(screen.queryByText(/left this month/i)).toBeNull()
    expect(screen.queryByText(/Up to \$4\.00 per mod/i)).toBeNull()
    expect(screen.queryByText(/\$0\.00 \/ \$4\.00/)).toBeNull()

    await user.type(screen.getByLabelText('Describe the mod you want'), 'Make gardening twice as fast')
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    expect(await screen.findByText('Here is exactly what will be sent')).toBeInTheDocument()
    expect(screen.queryByText(/Up to \$/)).toBeNull()
    expect(screen.getAllByText('ChatGPT subscription').length).toBeGreaterThan(0)
    expect(modApi.calls.find((c) => c.channel === 'maker:preview')?.req).toMatchObject({ provider: 'chatgpt' })
    first.unmount()

    // Describe it with ChatGPT subscription also hides dollar cost estimates
    const describeApi = fakeApi({
      'studio3d:pc-status': { lastCheck: sampleStudio3dPcCheck({ tier: 'procedural-only' }) },
      'studio3d:addon-status': {
        ready: true,
        tier: 'procedural-only',
        components: [],
        totalDownloadBytes: 0,
        freeDiskBytes: 80_000_000_000,
        enoughDisk: true,
        interrupted: false,
        busy: false
      },
      'assist:status': { key: 'not-set', plan: 'ready', offer: 'hide' },
      'studio3d:create-preview': {
        id: 's3d-chatgpt-1',
        projectId: 's3-20261229-120000-aaaa',
        text: 'A cozy ceramic mug',
        sendsToClaude: true,
        provider: 'chatgpt',
        isSubscription: true,
        eligibility: { kind: 'ok' },
        estimatedMaxCents: 0
      }
    })

    render(
      <ApiProvider value={describeApi}>
        <SessionProvider>
          <NavProvider initial={{ screen: 'studio3d' }}>
            <Studio3dScreen />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )

    await user.type(await screen.findByLabelText('2. Describe it'), 'A cozy ceramic mug')
    await user.click(screen.getByRole('button', { name: 'See what will be sent' }))
    const previewBox = await screen.findByTestId('describe-preview')
    expect(previewBox).toHaveTextContent('What ChatGPT can receive')
    expect(previewBox).toHaveTextContent(/Uses your ChatGPT subscription allowance/i)
    expect(previewBox).toHaveTextContent(/repair/i)
    expect(previewBox).toHaveTextContent(/four-view/i)
    expect(previewBox).not.toHaveTextContent(/\$\d/)
    expect(previewBox).not.toHaveTextContent(/Anthropic bills/i)
    expectPlainWords()
  })

  it('handles Opus review edge cases: ChatGPT failure copy, fix preview reset on provider switch, non-blocking PC status, update-only popup skip, and disk-warning procedural copy', async () => {
    const user = userEvent.setup()

    // m8: tools already installed that only need an update must NOT re-trigger the first-time download popup
    const updateOnly: Studio3dAddonStatus = {
      ...midLocalAddon(true),
      components: midLocalAddon(true).components.map((item) =>
        item.id === 'blender' ? { ...item, state: 'needs-update', downloadBytes: 405_726_688 } : item
      ),
      totalDownloadBytes: 405_726_688
    }
    expect(
      shouldOfferLocal3dPopup({
        pcCheck: sampleStudio3dPcCheck({ tier: 'mid-local' }),
        addon: updateOnly,
        dismissed: false
      })
    ).toBe(false)

    // m6 + M3: procedural-only due to low disk must NOT claim hardware upgrade is required, and mentions Portable Blender
    const lowDiskPc = sampleStudio3dPcCheck({
      tier: 'procedural-only',
      freeDiskGB: 8,
      tip: 'Freeing up a little more storage space later can unlock even more detailed 3D items.'
    })
    const lowDiskRoute = resolveCreateRouting({
      surface: 'furniture',
      pcCheck: lowDiskPc,
      addon: null,
      chatgptReady: true,
      claudeKeyReady: false
    })
    expect(lowDiskRoute.detail).not.toMatch(/unless it is upgraded/i)
    expect(lowDiskRoute.detail).toMatch(/Portable Blender/i)
    expect(lowDiskRoute.canInstallLocal).toBe(true)

    // m3 + M2 + M4 + m1: ModMakerScreen does not block on studio3d:pc-status, shows ChatGPT failure copy,
    // keeps Claude key intact on ChatGPT sign-out, and clears fix preview on provider switch.
    const installedMod = sampleMakerProject({ status: 'installed', installedFolder: 'Sims Helper - Fast Homework' })
    const api = fakeApi({
      'maker:status': sampleMakerStatus({
        keyStatus: 'set',
        planStatus: 'ready',
        defaultProvider: 'chatgpt',
        canBuild: true
      }),
      'maker:list': [installedMod],
      'maker:preview': sampleMakerBuildPreview({
        provider: 'chatgpt',
        isSubscription: true,
        estimatedMaxCents: 0
      }),
      'maker:build': {
        status: 'failed',
        projectId: null,
        why: 'limit-reached',
        detail: 'Your ChatGPT plan reached its usage limit for now.',
        budget: sampleMakerStatus().budget
      },
      'maker:fix-preview': {
        id: 'fix-claude-1',
        projectId: installedMod.id,
        logFile: 'lastException.txt',
        text: 'Fix preview text',
        provider: 'claude',
        isSubscription: false,
        eligibility: { kind: 'ok' },
        estimatedMaxCents: 80
      },
      'studio3d:pc-status': () => new Promise(() => {}),
      'studio3d:addon-status': () => new Promise(() => {})
    })

    render(
      <ApiProvider value={api}>
        <SessionProvider>
          <NavProvider initial={{ screen: 'mod-maker' }}>
            <ModMakerScreen />
            <RouteSpy />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )

    // Renders immediately even while studio3d:pc-status never resolves (m3)
    expect(await screen.findByTestId('maker-provider-card')).toBeInTheDocument()

    // Switch to Claude, open fix preview, then switch back to ChatGPT -> fix preview clears (M4)
    await user.click(screen.getByRole('combobox', { name: 'AI helper for Make a mod' }))
    await user.click(screen.getByRole('option', { name: /Claude/i }))
    await user.click(screen.getByRole('button', { name: /Fix this mod/i }))
    expect(await screen.findByRole('button', { name: 'Send to fix' })).toBeInTheDocument()
    await user.click(screen.getByRole('combobox', { name: 'AI helper for Make a mod' }))
    await user.click(screen.getByRole('option', { name: /ChatGPT/i }))
    expect(screen.queryByRole('button', { name: 'Send to fix' })).toBeNull()

    // ChatGPT limit failure shows ChatGPT wording and NOT monthly mod-making limit (M2)
    await user.type(screen.getByLabelText('Describe the mod you want'), 'Faster gardening')
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    await user.click(await screen.findByRole('button', { name: 'Build my mod' }))
    expect(await screen.findByText(/ChatGPT usage limit reached/i)).toBeInTheDocument()
    expect(screen.queryByText(/This month's mod-making limit/i)).toBeNull()
    expect(screen.getByRole('button', { name: /Open AI helpers/i })).toBeInTheDocument()
  })

  it('passes autoInstall3d route signal when accepting the popup from Make a mod and never restarts install on Back (m4)', async () => {
    const user = userEvent.setup()
    const api = fakeApi({
      'maker:status': sampleMakerStatus({
        keyStatus: 'not-set',
        planStatus: 'disconnected',
        defaultProvider: 'claude',
        canBuild: false
      }),
      'maker:list': [],
      'studio3d:pc-status': { lastCheck: sampleStudio3dPcCheck({ tier: 'mid-local' }) },
      'studio3d:addon-status': midLocalAddon(false),
      'studio3d:addon-install': { status: 'cancelled', addon: midLocalAddon(false) }
    })

    function MiniShell() {
      const { route, go, back } = useNav()
      return (
        <div>
          <button type="button" onClick={() => go({ screen: 'about' })}>
            Go away
          </button>
          <button type="button" onClick={() => back()}>
            Go back
          </button>
          {route.screen === 'mod-maker' && <ModMakerScreen />}
          {route.screen === 'studio3d' && (
            <Studio3dScreen initialPrompt={route.initialPrompt} autoInstall3d={route.autoInstall3d} />
          )}
          <RouteSpy />
        </div>
      )
    }

    render(
      <ApiProvider value={api}>
        <SessionProvider>
          <NavProvider initial={{ screen: 'mod-maker' }}>
            <MiniShell />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )

    const dialog = await screen.findByTestId('create-local3d-dialog')
    await user.click(within(dialog).getByRole('button', { name: /Yes, download/i }))

    await waitFor(() => {
      expect(api.calls.filter((c) => c.channel === 'studio3d:addon-install')).toHaveLength(1)
    })
    // Route must have stripped autoInstall3d after consuming it so Back never restarts the download.
    expect(screen.getByTestId('route')).not.toHaveTextContent('autoInstall3d')

    await user.click(screen.getByRole('button', { name: 'Go away' }))
    await user.click(screen.getByRole('button', { name: 'Go back' }))
    await screen.findByTestId('studio3d-addon-setup')
    expect(api.calls.filter((c) => c.channel === 'studio3d:addon-install')).toHaveLength(1)
  })

  it('keeps sending provider chatgpt on preview and fix-preview when default ChatGPT disconnects on Refresh', async () => {
    const user = userEvent.setup()
    let planConnected = true
    const installedMod = sampleMakerProject({ status: 'installed', installedFolder: 'Sims Helper - Fast Homework' })
    const api = fakeApi({
      'maker:status': () =>
        sampleMakerStatus({
          keyStatus: 'set',
          planStatus: planConnected ? 'ready' : 'disconnected',
          defaultProvider: planConnected ? 'chatgpt' : 'claude',
          canBuild: true
        }),
      'maker:list': [installedMod],
      'maker:preview': sampleMakerBuildPreview({
        provider: 'chatgpt',
        isSubscription: true,
        estimatedMaxCents: 0,
        eligibility: { kind: 'ask-tyler', why: 'no-key', message: 'Sign in with ChatGPT again.' }
      }),
      'maker:fix-preview': {
        id: 'fix-chatgpt-1',
        projectId: installedMod.id,
        logFile: 'lastException.txt',
        text: 'Fix preview text',
        provider: 'chatgpt',
        isSubscription: true,
        eligibility: { kind: 'ask-tyler', why: 'no-key', message: 'Sign in with ChatGPT again.' },
        estimatedMaxCents: 0
      },
      'studio3d:pc-status': { lastCheck: sampleStudio3dPcCheck({ tier: 'procedural-only' }) }
    })

    render(
      <ApiProvider value={api}>
        <SessionProvider>
          <NavProvider initial={{ screen: 'mod-maker' }}>
            <ModMakerScreen />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )

    expect(await screen.findByTestId('maker-provider-card')).toHaveTextContent(/ChatGPT subscription/)

    // Session drops while ChatGPT was the default (she never touched the picker), then she refreshes.
    planConnected = false
    await user.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(await screen.findByText(/ChatGPT needs to be signed in again/i)).toBeInTheDocument()

    // Both build preview and fix preview must still send provider: 'chatgpt' so main never falls back to Claude.
    await user.type(screen.getByLabelText('Describe the mod you want'), 'Faster gardening')
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    await waitFor(() => {
      expect(api.calls.some((c) => c.channel === 'maker:preview')).toBe(true)
    })
    expect(api.calls.find((c) => c.channel === 'maker:preview')?.req).toMatchObject({ provider: 'chatgpt' })

    await user.click(screen.getByRole('button', { name: /Fix this mod/i }))
    await waitFor(() => {
      expect(api.calls.some((c) => c.channel === 'maker:fix-preview')).toBe(true)
    })
    expect(api.calls.find((c) => c.channel === 'maker:fix-preview')?.req).toMatchObject({ provider: 'chatgpt' })
  })
})
