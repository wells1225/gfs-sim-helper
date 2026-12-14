import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import type { Studio3dAddonResult, Studio3dAddonStatus, Studio3dComponentStatus } from '../../../shared/model.ts'
import { ApiProvider } from '../../api.tsx'
import { fakeApi, type FakeApiAnswers } from '../../testing/fake-api.ts'
import { AddonSetup } from './AddonSetup.tsx'
import { formatSize } from './words.ts'

afterEach(() => {
  cleanup()
})

const FORBIDDEN_HER_JARGON =
  /\b(?:VRAM|CUDA|sm_120|Blackwell|MiB|PyTorch|nvidia-smi|SF3D|GGUF|DBPF|FNV|IPC|JSON|SHA-256|traceback|zip|manifest|hash)\b/i

function item(overrides: Partial<Studio3dComponentStatus> & Pick<Studio3dComponentStatus, 'id' | 'name'>): Studio3dComponentStatus {
  return { version: '1', installedVersion: null, state: 'not-installed', downloadBytes: 0, detail: null, ...overrides }
}

const BLENDER = item({ id: 'blender', name: 'Portable Blender', downloadBytes: 405_726_688 })
const SKILLS = item({ id: 'blender-skills', name: 'Blender building tips', detail: 'Not ready to download yet. It comes in a later update of Sims Helper.' })
const REMESHER = item({ id: 'autoremesher', name: 'Mesh Smoother', downloadBytes: 21_529_937 })

function status(overrides: Partial<Studio3dAddonStatus> = {}): Studio3dAddonStatus {
  return {
    ready: true,
    tier: 'tight-local',
    components: [BLENDER, SKILLS, REMESHER],
    totalDownloadBytes: 405_726_688 + 21_529_937,
    freeDiskBytes: 142e9,
    enoughDisk: true,
    interrupted: false,
    busy: false,
    ...overrides
  }
}

const INSTALLED = status({
  components: [
    { ...BLENDER, installedVersion: '1', state: 'installed' },
    SKILLS,
    { ...REMESHER, installedVersion: '1', state: 'installed' }
  ],
  totalDownloadBytes: 0
})

function renderSetup(answers: FakeApiAnswers) {
  const api = fakeApi(answers)
  const utils = render(
    <ApiProvider value={api}>
      <AddonSetup />
    </ApiProvider>
  )
  return { api, ...utils }
}

function expectPlainWords() {
  const text = document.body.textContent ?? ''
  expect(text).not.toMatch(FORBIDDEN_HER_JARGON)
  expect(text).not.toMatch(/[—–]/)
}

describe('AddonSetup', () => {
  it('asks her to check her PC first when no tier is known', async () => {
    renderSetup({ 'studio3d:addon-status': status({ ready: false, tier: null, components: [], totalDownloadBytes: 0 }) })
    expect(await screen.findByText(/Check your PC first/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Install all/ })).not.toBeInTheDocument()
  })

  it('lists each tool with its purpose and real size, and offers one Install all button for the total', async () => {
    renderSetup({ 'studio3d:addon-status': status() })
    const list = await screen.findByTestId('studio3d-addon-items')
    const blender = within(list).getByTestId('studio3d-addon-item-blender')
    expect(blender).toHaveTextContent('Portable Blender')
    expect(blender).toHaveTextContent('Cleans up 3D shapes')
    expect(blender).toHaveTextContent('406 MB')
    expect(within(list).getByTestId('studio3d-addon-item-autoremesher')).toHaveTextContent('22 MB')
    const skills = within(list).getByTestId('studio3d-addon-item-blender-skills')
    expect(skills).toHaveTextContent('Size soon')
    expect(skills).toHaveTextContent('later update')
    expect(screen.getByRole('button', { name: 'Install all (427 MB)' })).toBeEnabled()
    expect(screen.queryByTestId('studio3d-addon-remove')).not.toBeInTheDocument()
    expectPlainWords()
  })

  it('Install all shows per-tool progress with Cancel, and Cancel asks the app to stop', async () => {
    const user = userEvent.setup()
    let finish: (result: Studio3dAddonResult) => void = () => {}
    let running = false
    const downloading = status({ components: [{ ...BLENDER, state: 'downloading' }, SKILLS, REMESHER], busy: true })
    const { api } = renderSetup({
      'studio3d:addon-status': () => (running ? downloading : status()),
      'studio3d:addon-install': () => {
        running = true
        return new Promise<Studio3dAddonResult>((resolve) => {
          finish = resolve
        })
      },
      'studio3d:addon-cancel': () => {
        running = false
        finish({ status: 'cancelled', addon: status() })
        return { status: 'cancelled', addon: status() }
      }
    })
    await user.click(await screen.findByRole('button', { name: 'Install all (427 MB)' }))
    expect(api.calls.find((call) => call.channel === 'studio3d:addon-install')?.req).toEqual({ by: 'install-all' })
    expect(await screen.findByTestId('studio3d-addon-progress')).toBeInTheDocument()
    act(() => {
      api.emitProgress({ task: 'studio3d-addon', stage: 'downloading', done: 200_000_000, total: 405_726_688 })
    })
    expect(await screen.findByText('Downloading 200 MB of 406 MB')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Installing…' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(api.calls.some((call) => call.channel === 'studio3d:addon-cancel')).toBe(true)
    expect(await screen.findByRole('button', { name: 'Install all (427 MB)' })).toBeEnabled()
    expect(screen.queryByTestId('studio3d-addon-progress')).not.toBeInTheDocument()
  })

  it('shows the Setup didn’t finish card with Continue and Remove after a cut-off install', async () => {
    const user = userEvent.setup()
    const cutOff = status({
      components: [{ ...BLENDER, installedVersion: '1', state: 'installed' }, SKILLS, { ...REMESHER, state: 'interrupted' }],
      totalDownloadBytes: 21_529_937,
      interrupted: true
    })
    const { api } = renderSetup({
      'studio3d:addon-status': cutOff,
      'studio3d:addon-install': { status: 'done', addon: INSTALLED },
      'studio3d:addon-remove': { status: 'done', addon: status() }
    })
    const card = await screen.findByTestId('studio3d-addon-interrupted')
    expect(card).toHaveTextContent("Setup didn't finish")
    expect(within(card).getByRole('button', { name: 'Remove' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: /Install all/ })).not.toBeInTheDocument()
    expect(screen.getByTestId('studio3d-addon-item-autoremesher')).toHaveTextContent('Not finished')
    await user.click(within(card).getByRole('button', { name: 'Continue' }))
    expect(api.calls.find((call) => call.channel === 'studio3d:addon-install')?.req).toEqual({ by: 'continue' })
    expect(await screen.findByText('Your 3D tools are ready.')).toBeInTheDocument()
    expect(screen.queryByTestId('studio3d-addon-interrupted')).not.toBeInTheDocument()
  })

  it('Remove on the cut-off card asks the app to remove', async () => {
    const user = userEvent.setup()
    const { api } = renderSetup({
      'studio3d:addon-status': status({ interrupted: true }),
      'studio3d:addon-remove': { status: 'done', addon: status() }
    })
    const card = await screen.findByTestId('studio3d-addon-interrupted')
    await user.click(within(card).getByRole('button', { name: 'Remove' }))
    expect(api.calls.some((call) => call.channel === 'studio3d:addon-remove')).toBe(true)
    expect(await screen.findByRole('button', { name: 'Install all (427 MB)' })).toBeInTheDocument()
  })

  it('when installed, says the tools are ready and offers Remove with the space it frees', async () => {
    const user = userEvent.setup()
    const { api } = renderSetup({
      'studio3d:addon-status': INSTALLED,
      'studio3d:addon-remove': { status: 'done', addon: status() }
    })
    expect(await screen.findByText('Your 3D tools are ready.')).toBeInTheDocument()
    const remove = screen.getByTestId('studio3d-addon-remove')
    expect(remove).toHaveTextContent(`Remove 3D Add-on (free ${formatSize(945_123_791 + 54_805_072)})`)
    expect(remove).toHaveTextContent('Remove 3D Add-on (free 1.0 GB)')
    expect(screen.getByText(/never deletes the furniture and decor you made/)).toBeInTheDocument()
    await user.click(remove)
    expect(api.calls.some((call) => call.channel === 'studio3d:addon-remove')).toBe(true)
    expectPlainWords()
  })

  it('shows the smoke test note under an installed tool that did not start, with the Remove it names still on screen', async () => {
    // The same words as SMOKE_FAILED_DETAIL in main/studio3d/addon/smoke-test.ts.
    const detail =
      "This tool was set up, but it didn't start on this PC. Click Remove 3D Add-on, then Install all to set it up again. If it still won't start, tell Tyler."
    renderSetup({
      'studio3d:addon-status': status({
        components: [{ ...BLENDER, installedVersion: '1', state: 'installed', detail }, SKILLS, { ...REMESHER, installedVersion: '1', state: 'installed' }],
        totalDownloadBytes: 0
      })
    })
    expect(await screen.findByTestId('studio3d-addon-item-blender')).toHaveTextContent(detail)
    expect(screen.getByTestId('studio3d-addon-remove')).toHaveTextContent('Remove 3D Add-on')
    // A tool that did not start is not "ready".
    expect(screen.queryByText('Your 3D tools are ready.')).not.toBeInTheDocument()
    expectPlainWords()
  })

  it('offers an update when a newer version is pinned', async () => {
    const user = userEvent.setup()
    const { api } = renderSetup({
      'studio3d:addon-status': status({
        components: [{ ...BLENDER, installedVersion: '0.9', state: 'needs-update' }, SKILLS, { ...REMESHER, installedVersion: '1', state: 'installed' }],
        totalDownloadBytes: 405_726_688
      }),
      'studio3d:addon-install': { status: 'done', addon: INSTALLED }
    })
    const update = await screen.findByRole('button', { name: 'Update 3D tools (406 MB)' })
    expect(screen.getByTestId('studio3d-addon-item-blender')).toHaveTextContent('Update ready')
    await user.click(update)
    expect(api.calls.find((call) => call.channel === 'studio3d:addon-install')?.req).toEqual({ by: 'update' })
    expect(await screen.findByText('Your 3D tools are ready.')).toBeInTheDocument()
  })

  it('shows sizes in plain decimal units, never as 1000 MB', () => {
    expect(formatSize(405_726_688)).toBe('406 MB')
    expect(formatSize(999_928_863)).toBe('1.0 GB')
    expect(formatSize(11_100_000_000)).toBe('11.1 GB')
    expect(formatSize(10)).toBe('1 MB')
    expect(formatSize(0)).toBe('0 MB')
  })

  it('coming back to the screen while an install runs shows its progress and Cancel, not a cut-off card', async () => {
    const user = userEvent.setup()
    const { api } = renderSetup({
      'studio3d:addon-status': status({ components: [{ ...BLENDER, state: 'downloading' }, SKILLS, REMESHER], busy: true }),
      'studio3d:addon-cancel': { status: 'cancelled', addon: status() }
    })
    expect(await screen.findByTestId('studio3d-addon-progress')).toBeInTheDocument()
    expect(screen.queryByTestId('studio3d-addon-interrupted')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Install all/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(api.calls.some((call) => call.channel === 'studio3d:addon-cancel')).toBe(true)
  })

  it('the cut-off card is the only place to Continue or Remove, and Continue waits for enough space', async () => {
    renderSetup({
      'studio3d:addon-status': status({
        components: [{ ...BLENDER, installedVersion: '0.9', state: 'needs-update' }, SKILLS, { ...REMESHER, state: 'interrupted' }],
        interrupted: true,
        enoughDisk: false
      })
    })
    const card = await screen.findByTestId('studio3d-addon-interrupted')
    expect(within(card).getByRole('button', { name: 'Continue' })).toBeDisabled()
    expect(screen.getAllByRole('button', { name: /Remove/ })).toHaveLength(1)
    expect(screen.queryByRole('button', { name: /Update 3D tools/ })).not.toBeInTheDocument()
  })

  it('Cancel on an install this screen did not start shows the result straight away', async () => {
    const user = userEvent.setup()
    let running = true
    renderSetup({
      'studio3d:addon-status': () =>
        running ? status({ components: [{ ...BLENDER, state: 'downloading' }, SKILLS, REMESHER], busy: true }) : status(),
      'studio3d:addon-cancel': () => {
        running = false
        return { status: 'cancelled', addon: status() }
      }
    })
    await user.click(await screen.findByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Install all (427 MB)' })).toBeEnabled(), { timeout: 500 })
  })

  it('coming back while a Remove runs keeps looking until it ends', async () => {
    let answers = 0
    renderSetup({ 'studio3d:addon-status': () => (++answers === 1 ? status({ busy: true }) : status()) })
    expect(await screen.findByRole('button', { name: 'Install all (427 MB)' })).toBeDisabled()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Install all (427 MB)' })).toBeEnabled(), { timeout: 3000 })
  })

  it('points Update at the space note when there is not enough space', async () => {
    renderSetup({
      'studio3d:addon-status': status({
        components: [{ ...BLENDER, installedVersion: '0.9', state: 'needs-update' }, SKILLS, REMESHER],
        enoughDisk: false
      })
    })
    expect(await screen.findByRole('button', { name: /Update 3D tools/ })).toHaveAttribute('aria-describedby', 'studio3d-addon-disk-note')
  })

  it('points Install all at the space note only when the note is shown', async () => {
    renderSetup({ 'studio3d:addon-status': status() })
    expect(await screen.findByRole('button', { name: 'Install all (427 MB)' })).not.toHaveAttribute('aria-describedby')
  })

  it('turns Install all off and says why when the disk is too full', async () => {
    renderSetup({ 'studio3d:addon-status': status({ enoughDisk: false, freeDiskBytes: 3.2e9 }) })
    expect(await screen.findByRole('button', { name: 'Install all (427 MB)' })).toBeDisabled()
    expect(screen.getByText(/not enough free space.*3\.2 GB free/)).toBeInTheDocument()
  })

  it('shows the driver note beside a tool that needs a newer graphics driver', async () => {
    const detail = 'Needs a newer NVIDIA graphics driver (version 580 or newer) before it can run. This PC has 576.57.'
    renderSetup({
      'studio3d:addon-status': status({
        tier: 'mid-local',
        components: [BLENDER, item({ id: 'trellis-cpp', name: '3D Model Builder', downloadBytes: 715_040_905, detail })]
      })
    })
    expect(await screen.findByTestId('studio3d-addon-item-trellis-cpp')).toHaveTextContent(detail)
    expectPlainWords()
  })

  it('shows the plain refusal message when an install is refused', async () => {
    const user = userEvent.setup()
    const message = 'Sims Helper could not reach the download site. Check that the internet is working, then click Continue.'
    renderSetup({
      'studio3d:addon-status': status(),
      'studio3d:addon-install': { status: 'refused', why: 'offline', message, addon: status({ interrupted: true }) }
    })
    await user.click(await screen.findByRole('button', { name: 'Install all (427 MB)' }))
    expect(await screen.findByText(message)).toBeInTheDocument()
    expect(screen.getByTestId('studio3d-addon-interrupted')).toBeInTheDocument()
  })

  it('shows tight-local 3D Helper Runtime and Lightweight 3D Builder in plain words with real download and installed sizes', async () => {
    const py = item({ id: 'python', name: '3D Helper Runtime', version: '3.11.9', downloadBytes: 2_849_251_853 })
    const triposr = item({
      id: 'triposr',
      name: 'Lightweight 3D Builder',
      version: '107cefdc244c39106fa830359024f6a2f1c78871',
      downloadBytes: 1_677_334_336
    })
    const tightBefore = status({
      tier: 'tight-local',
      components: [BLENDER, SKILLS, REMESHER, py, triposr],
      totalDownloadBytes: 405_726_688 + 21_529_937 + 2_849_251_853 + 1_677_334_336
    })
    const { unmount } = renderSetup({ 'studio3d:addon-status': tightBefore })
    const list = await screen.findByTestId('studio3d-addon-items')
    expect(within(list).getByTestId('studio3d-addon-item-python')).toHaveTextContent('3D Helper Runtime')
    expect(within(list).getByTestId('studio3d-addon-item-python')).toHaveTextContent('2.8 GB')
    expect(within(list).getByTestId('studio3d-addon-item-triposr')).toHaveTextContent('Lightweight 3D Builder')
    expect(within(list).getByTestId('studio3d-addon-item-triposr')).toHaveTextContent('1.7 GB')
    expect(screen.getByRole('button', { name: 'Install all (5.0 GB)' })).toBeEnabled()
    expectPlainWords()
    unmount()

    const tightAfter = status({
      tier: 'tight-local',
      components: [
        { ...BLENDER, installedVersion: '1', state: 'installed' },
        SKILLS,
        { ...REMESHER, installedVersion: '1', state: 'installed' },
        { ...py, installedVersion: '3.11.9', state: 'installed' },
        { ...triposr, installedVersion: triposr.version, state: 'installed' }
      ],
      totalDownloadBytes: 0
    })
    renderSetup({ 'studio3d:addon-status': tightAfter })
    expect(await screen.findByText('Your 3D tools are ready.')).toBeInTheDocument()
    expect(screen.getByTestId('studio3d-addon-remove')).toHaveTextContent('Remove 3D Add-on (free 7.3 GB)')
    expectPlainWords()
  })

  it('prevents same-tick double clicks on Install all from firing duplicate addon-install invokes', async () => {
    let resolveInstall!: (v: { status: 'done'; addon: ReturnType<typeof status> }) => void
    const { api } = renderSetup({
      'studio3d:addon-status': status(),
      'studio3d:addon-install': () =>
        new Promise((resolve) => {
          resolveInstall = resolve
        })
    })
    const btn = await screen.findByRole('button', { name: 'Install all (427 MB)' })
    btn.click()
    btn.click()
    expect(api.calls.filter((c) => c.channel === 'studio3d:addon-install')).toHaveLength(1)
    resolveInstall({
      status: 'done',
      addon: status({
        components: [BLENDER, SKILLS, REMESHER].map((c) => ({ ...c, installedVersion: '1.0', state: 'installed' })),
        totalDownloadBytes: 0
      })
    })
  })
})
