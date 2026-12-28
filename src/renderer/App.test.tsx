import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { APP_TITLE } from '../shared/app.ts'
import type { StartupRecovery } from '../shared/model.ts'
import { samplePatchDayState } from '../shared/testing/patchday.ts'
import { sampleJournalEntry, sampleScan } from '../shared/testing/sample.ts'
import { ApiProvider } from './api.tsx'
import { App } from './App.tsx'
import type { Route } from './nav.tsx'
import { fakeApi } from './testing/fake-api.ts'

const FOOTER = 'Your existing saves and households are never overwritten · A backup is made before any change'
const SIMS_FOLDER = 'C:\\Users\\Lila\\Documents\\Electronic Arts\\The Sims 4'

afterEach(() => {
  vi.useRealTimers()
  cleanup()
})

// A first run: welcome not seen, no folder chosen, one Sims folder found, nothing backed up or set aside yet.
function firstRunApi() {
  return fakeApi({
    'settings:get': { welcome: 'not-seen', folderPath: null },
    'settings:update': (req) => ({ welcome: 'not-seen', folderPath: null, ...req }),
    'locate:run': {
      folders: [{ path: SIMS_FOLDER, inOneDrive: false, newestFileAt: new Date('2026-11-23T00:00:00.000Z') }],
      game: null,
      gameRunning: 'not-running'
    },
    'game:check': 'not-running',
    'backup:status': { state: 'none' },
    'backup:summary': {
      status: { state: 'none' },
      verifiedCount: 0,
      totalBytes: 0,
      reclaimableBytes: 0,
      reclaimableBackups: 0,
      canPrune: false
    },
    'patchday:state': samplePatchDayState(),
    'journal:list': [],
    'groups:disabled': [],
    'fifty:get': null,
    'assist:status': { key: 'not-set', offer: 'hide' }
  })
}

function renderApp(initialRoute?: Route) {
  return render(
    <ApiProvider value={firstRunApi()}>
      <App initialRoute={initialRoute} />
    </ApiProvider>
  )
}

describe('App shell', () => {
  it('opens a first run with the six hubs, ready sections, header actions and safety footer', async () => {
    renderApp()
    expect(await screen.findByTestId('wizard-step-welcome')).toBeInTheDocument()
    expect(screen.getByText(FOOTER)).toBeInTheDocument()
    const header = within(screen.getByRole('banner'))
    expect(header.getByText(APP_TITLE)).toBeInTheDocument()
    for (const name of ['About', 'AI helpers', 'Play']) {
      expect(header.getByRole('button', { name })).toBeEnabled()
    }
    const hubs = within(header.getByRole('navigation', { name: 'Primary' }))
    const sections = {
      Home: ['What happened?', 'Check-up'],
      'Patch Day': [],
      'Mods & CC': ['Your mods', 'Custom content', 'Play sets'],
      Saves: ['Save copies'],
      Create: ['Make a mod', 'Make furniture', 'Theme Packs', 'Ask Tyler for a mod'],
      History: []
    }
    expect(hubs.getAllByRole('button').map(btn => btn.textContent)).toEqual(Object.keys(sections))
    for (const [name, labels] of Object.entries(sections)) {
      fireEvent.click(hubs.getByRole('button', { name }))
      const section = header.queryByRole('navigation', { name: 'Section' })
      if (labels.length) {
        expect(section).toBeInTheDocument()
        expect(within(section!).getAllByRole('button').map(btn => btn.textContent)).toEqual(labels)
      } else {
        expect(section).toBeNull()
      }
      expect(header.queryByRole('button', { name: 'Share saves' })).toBeNull()
    }
  })

  it('displays a toast through the mounted shell', async () => {
    renderApp({ screen: 'about' })
    await screen.findByTestId('screen-stage')
    const id = toast.success('Test backup complete')
    expect(await screen.findByText('Test backup complete')).toBeVisible()
    toast.dismiss(id)
  })

  it('opens the five-step checklist from Patch Day and the home card', async () => {
    renderApp({ screen: 'what-happened' })
    await screen.findByRole('heading', { name: 'What happened?' })
    fireEvent.click(screen.getByRole('button', { name: 'Patch Day' }))
    expect(await screen.findByRole('heading', { name: 'Patch Day' })).toBeInTheDocument()
    expect(await screen.findByTestId('patch-day-rail')).toBeVisible()
    expect(screen.getByRole('note', { name: 'What usually breaks after a game update' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Sims Helper home' }))
    fireEvent.click(await screen.findByRole('button', { name: /The Sims 4 just updated/ }))
    expect(await screen.findByRole('heading', { name: 'Patch Day' })).toBeInTheDocument()
    expect(await screen.findByTestId('patch-day-rail')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Back to What happened?' })).toBeEnabled()
  })

  it.each([0, 2])('returns straight home from folder selection when Check-up finds %i folders', async count => {
    const folders = [
      { path: SIMS_FOLDER, inOneDrive: false, newestFileAt: new Date(0) },
      { path: SIMS_FOLDER.replace('Documents', 'OneDrive\\Documents'), inOneDrive: true, newestFileAt: new Date(1) }
    ].slice(0, count)
    const api = fakeApi({
      'settings:get': { welcome: 'not-seen', folderPath: null },
      'locate:run': { folders, game: null, gameRunning: 'not-running' }
    })
    render(
      <ApiProvider value={api}>
        <App initialRoute={{ screen: 'what-happened' }} />
      </ApiProvider>
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Check my game' }))
    await screen.findByText(count === 0 ? "We couldn't find your Sims 4 folder" : 'Which Sims 4 folder do you play in?')
    const stage = screen.getByTestId('screen-stage')
    expect(stage).toHaveAttribute('aria-label', 'Choose your game folder')
    expect(screen.queryByRole('button', { name: 'Back to Check-up' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Back to What happened?' }))
    expect(await screen.findByRole('heading', { name: 'What happened?' })).toBeVisible()
    expect(stage).toHaveAttribute('aria-label', 'What happened?')
    expect(screen.queryByRole('button', { name: /^Back to / })).toBeNull()
  })

  it('opens the same five-step checklist from the game update banner', async () => {
    const api = fakeApi({
      'patchday:state': samplePatchDayState(),
      'patchguard:watch': {
        current: '1.130.12.1020',
        lastSeen: '1.129.39.1030',
        changed: true,
        seenAt: '2026-11-20T10:00:00.000Z'
      }
    })
    render(
      <ApiProvider value={api}>
        <App initialRoute={{ screen: 'about' }} />
      </ApiProvider>
    )
    const banner = await screen.findByRole('status', { name: 'Game update' })
    fireEvent.click(within(banner).getByRole('button', { name: 'Open Patch Day' }))
    expect(await screen.findByRole('heading', { name: 'Patch Day' })).toBeInTheDocument()
    expect(await screen.findByTestId('patch-day-rail')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Back to About' })).toBeEnabled()
    const calls = api.calls.map(call => call.channel).filter(channel => channel.startsWith('patchday:'))
    expect(calls).toEqual(['patchday:state'])
  })

  it('keeps Updates and the Setup guide in About', async () => {
    renderApp({ screen: 'what-happened' })
    await screen.findByTestId('screen-stage')
    fireEvent.click(screen.getByRole('button', { name: 'About' }))
    expect(await screen.findByRole('region', { name: 'Updates' })).toBeInTheDocument()
    expect(screen.getByTestId('setup-guide-card')).toHaveTextContent('Setup guide')
  })

  it('opens the offline modular builder from Create without an add-on', async () => {
    renderApp({ screen: 'what-happened' })
    await screen.findByTestId('screen-stage')
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    const section = within(screen.getByRole('navigation', { name: 'Section' }))
    fireEvent.click(section.getByRole('button', { name: 'Make furniture' }))
    const builder = within(await screen.findByTestId('studio3d-builder'))
    fireEvent.click(builder.getByRole('button', { name: 'Start building' }))
    expect(builder.getByRole('heading', { name: '1. What should it be?' })).toBeInTheDocument()
  })

  it.each(['dialog', 'alertdialog', 'menu'])('keeps key setup closed behind a %s', async role => {
    renderApp({ screen: 'about' })
    const stage = await screen.findByTestId('screen-stage')
    const overlay = document.createElement('div')
    overlay.setAttribute('role', role)
    stage.appendChild(overlay)
    fireEvent.keyDown(window, { key: 'K', ctrlKey: true, shiftKey: true })
    fireEvent.keyDown(window, { key: 'K', metaKey: true, shiftKey: true })
    expect(stage).toHaveAttribute('aria-label', 'About')
    overlay.remove()
    fireEvent.keyDown(window, { key: 'K', metaKey: true, shiftKey: true })
    expect(stage).toHaveAttribute('aria-label', 'AI key setup')
  })

  it('opens AI helpers without a stored API key and routes a plan question to ChatGPT', async () => {
    const api = fakeApi({
      'assist:status': { key: 'not-set', offer: 'hide', plan: 'ready' },
      'assist:preview': { id: 'preview', provider: 'chatgpt', model: 'sample', plan: 'ready', text: 'Summary' }
    })
    render(
      <ApiProvider value={api}>
        <App initialRoute={{ screen: 'about' }} />
      </ApiProvider>
    )
    const helpers = await screen.findByRole('button', { name: 'AI helpers' })
    await waitFor(() => expect(helpers).not.toBeDisabled())
    fireEvent.click(helpers)
    fireEvent.click(await screen.findByRole('button', { name: 'Ask ChatGPT' }))
    expect(await screen.findByTestId('assist-preview')).toHaveTextContent('Summary')
    expect(api.calls.filter(call => call.channel.startsWith('assist:'))).toEqual([
      expect.objectContaining({ channel: 'assist:status' }),
      { channel: 'assist:preview', req: { provider: 'chatgpt', question: '' } }
    ])
  })

  it('opens key setup on Ctrl+Shift+K without throwing', async () => {
    renderApp({ screen: 'about' })

    const about = await screen.findByRole('button', { name: 'About' })
    await waitFor(() => expect(about).not.toBeDisabled())
    expect(about).toHaveAttribute('aria-current', 'page')

    fireEvent.keyDown(window, { key: 'K', ctrlKey: true, shiftKey: true })

    expect(screen.getByRole('button', { name: 'About' })).not.toHaveAttribute('aria-current')
    const nav = screen.getByRole('navigation', { name: 'Primary' })
    expect(nav.querySelector('[aria-current]')).toBeNull()
    expect(screen.getByText(FOOTER)).toBeInTheDocument()
  })

  it('opens Save copies', async () => {
    renderApp({ screen: 'save-copies' })
    expect(await screen.findByRole('heading', { name: 'Save copies' })).toBeInTheDocument()
  })

  it('opens the request form when the mods folder is connected', async () => {
    const api = fakeApi({ 'requests:folder': { kind: 'set', path: 'G:\\Sims Helper Mods' } })
    render(
      <ApiProvider value={api}>
        <App initialRoute={{ screen: 'ask-tyler' }} />
      </ApiProvider>
    )
    expect(await screen.findByRole('heading', { name: 'Your requests' })).toBeInTheDocument()
  })

  it('opens the folder picker guide for request setup', async () => {
    renderApp({ screen: 'ask-tyler-setup' })
    expect(await screen.findByRole('button', { name: 'Pick the Sims Helper Mods folder' })).toBeInTheDocument()
  })

  it('renders immediately without waiting on recovery when mounted without ApiProvider', () => {
    render(<App initialRoute={{ screen: 'about' }} />)
    expect(screen.getByText(FOOTER)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'About' })).not.toBeDisabled()
  })

  it('gates screens and nav while startup recovery runs, shows calm wait card after 250 ms with progress, and hands off cleanly', async () => {
    vi.useFakeTimers()

    let resolveRecovery!: (value: StartupRecovery) => void
    const putBack = sampleJournalEntry({
      id: 'e-put-back',
      summary: 'Set aside Hair',
      status: 'undone',
      undo: 'can-undo',
      undoneAt: '2026-11-24T12:20:00.000Z'
    })

    const api = fakeApi({
      'journal:recovery': () =>
        new Promise<StartupRecovery>((resolve) => {
          resolveRecovery = resolve
        }),
      'journal:list': [putBack],
      'settings:get': { welcome: 'not-seen', folderPath: null },
      'fifty:get': null
    })

    const { container } = render(
      <ApiProvider value={api}>
        <App />
      </ApiProvider>
    )

    // 0..249 ms quiet gate: header & footer shown, nav disabled, Ctrl+Shift+K ignored, Start/banners unmounted, no wait card yet
    expect(screen.getByText(APP_TITLE)).toBeInTheDocument()
    expect(screen.getByText(FOOTER)).toBeInTheDocument()
    for (const btn of screen.getAllByRole('button')) {
      expect(btn).toBeDisabled()
    }

    fireEvent.keyDown(window, { key: 'K', ctrlKey: true, shiftKey: true })
    expect(api.calls.map((c) => c.channel)).toEqual(['journal:recovery'])
    expect(screen.queryByText(/Getting things ready/)).toBeNull()
    const liveRegion = screen.getByRole('status')
    expect(liveRegion).toHaveAttribute('aria-live', 'polite')
    expect(liveRegion).toBeEmptyDOMElement()
    expect(screen.queryByText('Checking your last session...')).toBeNull()

    await act(async () => {
      vi.advanceTimersByTime(249)
    })
    expect(screen.getByRole('status')).toBe(liveRegion)
    expect(liveRegion).toBeEmptyDOMElement()
    expect(screen.queryByText('Checking your last session...')).toBeNull()

    // At 250 ms: calm status card populates the same live region with no em/en dashes
    await act(async () => {
      vi.advanceTimersByTime(1)
    })
    const statusCard = screen.getByRole('status')
    expect(statusCard).toBe(liveRegion)
    expect(statusCard).toHaveAttribute('aria-live', 'polite')
    expect(statusCard).not.toBeEmptyDOMElement()
    expect(screen.getByText('Checking your last session...')).toBeInTheDocument()
    expect(
      screen.getByText('Making sure your last change finished cleanly. Your saves and households are never touched.')
    ).toBeInTheDocument()
    expect(statusCard.textContent).not.toMatch(/[—–]/)

    // Progress updates from backup and fix events while recoveryPending
    act(() => {
      api.emitProgress({ task: 'backup', stage: 'copying', done: 3, total: 10 })
    })
    expect(screen.getByText('Making a safety copy first...')).toBeInTheDocument()
    expect(screen.getByText('Copying 3 of 10 files')).toBeInTheDocument()

    act(() => {
      api.emitProgress({ task: 'fix', stage: 'moving', done: 1, total: 2 })
    })
    expect(screen.getByText('Putting files back...')).toBeInTheDocument()
    expect(screen.getByText('1 of 2 steps')).toBeInTheDocument()

    // Still gated before resolution
    expect(api.calls.map((c) => c.channel)).toEqual(['journal:recovery'])

    // Resolve recovery and verify clean handoff without a duplicate journal:recovery IPC call
    await act(async () => {
      resolveRecovery({ status: 'finished', touched: [putBack] })
    })

    expect(screen.queryByText('Checking your last session...')).toBeNull()
    expect(api.calls.filter((c) => c.channel === 'journal:recovery')).toHaveLength(1)
    expect(screen.getByText('A change was cut off, so we put things back as they were.')).toBeInTheDocument()
    const primary = within(screen.getByRole('navigation', { name: 'Primary' }))
    expect(primary.getByRole('button', { name: 'Home' })).toBeEnabled()
    fireEvent.click(primary.getByRole('button', { name: 'Home' }))
    expect(screen.getByRole('button', { name: 'Check-up' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'About' })).not.toBeDisabled()

    // Ctrl+Shift+K now works
    fireEvent.keyDown(window, { key: 'K', ctrlKey: true, shiftKey: true })
    expect(container.textContent).not.toMatch(/Checking your last session/)
  })

  it('treats a rejected journal:recovery call as failed and mounts RecoveryNotice', async () => {
    const api = fakeApi({
      'journal:recovery': () => Promise.reject(new Error('boom')),
      'journal:list': [],
      'settings:get': { welcome: 'seen', folderPath: SIMS_FOLDER },
      'fifty:get': null
    })

    render(
      <ApiProvider value={api}>
        <App initialRoute={{ screen: 'about' }} />
      </ApiProvider>
    )

    expect(await screen.findByText('We could not check for a cut-off change')).toBeInTheDocument()
    expect(api.calls.filter((c) => c.channel === 'journal:recovery')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'About' })).not.toBeDisabled()
  })

  it('uses the header brand as a Home action that preserves scan state and respects first-run lockout', async () => {
    const api = fakeApi({
      'settings:get': { welcome: 'seen', folderPath: SIMS_FOLDER },
      'scan:run': { status: 'done', scan: sampleScan() }
    })

    render(
      <ApiProvider value={api}>
        <App initialRoute={{ screen: 'check-up' }} />
      </ApiProvider>
    )

    expect(await screen.findByRole('button', { name: 'Check again' })).toBeInTheDocument()

    const about = screen.getByRole('button', { name: 'About' })
    fireEvent.click(about)
    expect(await screen.findByText('Built by Tyler, for Lila.')).toBeInTheDocument()

    const homeButton = screen.getByRole('button', { name: /Sims Helper home/i })
    expect(homeButton).not.toBeDisabled()
    fireEvent.click(homeButton)

    expect(await screen.findByRole('heading', { name: 'What happened?' })).toBeInTheDocument()
    expect(screen.getByText('Your last check-up')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Review results' })).toBeInTheDocument()
    expect(homeButton).toHaveAttribute('aria-current', 'page')

    cleanup()

    renderApp({ screen: 'welcome' })
    expect(await screen.findByTestId('wizard-step-welcome')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Sims Helper home/i })).toBeDisabled()
  })
})
