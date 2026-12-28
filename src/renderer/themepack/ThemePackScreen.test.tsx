import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import type { FixOutcome, ThemePackBuildOutcome, ThemePackPlanOutcome, ThemePackPreview, ThemePackView } from '../../shared/model.ts'
import { THEMEPACK_READY } from '../../shared/model.ts'
import { sampleJournalEntry } from '../../shared/testing/sample.ts'
import { THEMEPACK_IDEA_CHARS_AT_MOST } from '../../main/themepack/planner/classify.ts'
import { ApiProvider } from '../api.tsx'
import { App } from '../App.tsx'
import { Toaster } from '../components/ui/sonner.tsx'
import { NavProvider, useNav } from '../nav.tsx'
import { SessionProvider } from '../session.tsx'
import { fakeApi, sampleMakerBudget, type FakeApiAnswers } from '../testing/fake-api.ts'
import { ThemePackScreen } from './ThemePackScreen.tsx'
import { MAX_PACK_IDEA_CHARS, PACK_EXAMPLE_IDEAS, itemName, packContents, packCounts } from './words.ts'

afterEach(() => {
  cleanup()
})

// What she must never read: file formats, hashes, tuning words or internal action names, and no em or en dashes.
const FORBIDDEN_JARGON = /\b(?:DBPF|STBL|SimData|FNV|tuning|XML|schema|install-mod|relbit|buff|IPC|JSON|SHA-256)\b|[—–]/i

const PACK_ID = 'tp-20261130-120000-abcd'
const IDEA = PACK_EXAMPLE_IDEAS[0]!.idea

function pack(overrides: Partial<ThemePackView> = {}): ThemePackView {
  return {
    packId: PACK_ID,
    title: 'Reading Nook',
    status: 'ready',
    objectCount: 0,
    tuningCount: 2,
    hasScript: false,
    installedFolder: null,
    lastEntryId: null,
    updatedAt: '2026-11-30T12:00:00.000Z',
    items: [
      { kind: 'gameplay', tuningType: 'trait' },
      { kind: 'gameplay', tuningType: 'buff' }
    ],
    ...overrides
  }
}

function preview(overrides: Partial<ThemePackPreview> = {}): ThemePackPreview {
  return {
    id: 'tpp-1',
    packId: PACK_ID,
    text: IDEA,
    eligibility: { kind: 'ok' },
    firstStepMaxCents: 35,
    packCapCents: 400,
    packSpentCents: 0,
    monthlyRemainingCents: 9_640,
    ...overrides
  }
}

function RouteSpy() {
  const { route } = useNav()
  return <output data-testid="route">{JSON.stringify(route)}</output>
}

function renderScreen(answers: FakeApiAnswers = {}) {
  const api = fakeApi({
    'themepack:status': { ready: true, hasKey: true, budget: sampleMakerBudget() },
    'themepack:list': [],
    ...answers
  })
  render(
    <ApiProvider value={api}>
      <SessionProvider>
        <NavProvider initial={{ screen: 'theme-packs' }}>
          <ThemePackScreen />
          <RouteSpy />
        </NavProvider>
      </SessionProvider>
    </ApiProvider>
  )
  return api
}

const callsTo = (api: ReturnType<typeof fakeApi>, channel: string) => api.calls.filter((c) => c.channel === channel)

/** One api across mounts, with a toaster that stays when the screen goes, as the app has. */
function mountable(api: ReturnType<typeof fakeApi>) {
  return (child: ReactNode) => (
    <ApiProvider value={api}>
      <SessionProvider>
        <NavProvider initial={{ screen: 'theme-packs' }}>
          {child}
          <RouteSpy />
          <Toaster />
        </NavProvider>
      </SessionProvider>
    </ApiProvider>
  )
}

describe('ThemePackScreen', () => {
  it('starts with the idea box, examples, the budget and an empty list, in plain words', async () => {
    renderScreen()
    expect(await screen.findByText('$96.40 of $100.00 left this month')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Theme Packs' })).toBeInTheDocument()
    expect(screen.getByLabelText('Your pack idea')).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Check my idea' })).toBeDisabled()
    expect(screen.getByText(/No theme packs yet/)).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(FORBIDDEN_JARGON)
  })

  it('checks the idea for free, shows what is sent and what it costs, then plans the pack', async () => {
    const user = userEvent.setup()
    const planned: ThemePackPlanOutcome = { status: 'ready', pack: pack(), spentCents: 12, leftOut: 1 }
    const api = renderScreen({ 'themepack:preview': preview(), 'themepack:plan': planned })
    await screen.findByText('$96.40 of $100.00 left this month')

    await user.click(screen.getByRole('button', { name: 'Cozy reading nook' }))
    expect(screen.getByLabelText('Your pack idea')).toHaveValue(IDEA)
    await user.click(screen.getByRole('button', { name: 'Check my idea' }))

    expect(await screen.findByText('This is what will be sent to Claude to plan your pack:')).toBeInTheDocument()
    expect(screen.getByText(/The first step costs up to \$0\.35, and the whole pack can cost up to \$4\.00/)).toBeInTheDocument()
    expect(callsTo(api, 'themepack:preview')).toEqual([{ channel: 'themepack:preview', req: { idea: IDEA } }])
    expect(callsTo(api, 'themepack:plan')).toEqual([])
    expect(document.body.textContent).not.toMatch(FORBIDDEN_JARGON)

    await user.click(screen.getByRole('button', { name: 'Plan my pack' }))
    expect(await screen.findByText('Reading Nook is ready')).toBeInTheDocument()
    expect(screen.getByText(/A few small details were left out/)).toBeInTheDocument()
    expect(callsTo(api, 'themepack:plan')).toEqual([{ channel: 'themepack:plan', req: { previewId: 'tpp-1' } }])
  })

  it('shows Cancel while planning and asks main to stop that pack', async () => {
    const user = userEvent.setup()
    let finish!: (outcome: ThemePackPlanOutcome) => void
    const api = renderScreen({
      'themepack:preview': preview(),
      'themepack:plan': () => new Promise<ThemePackPlanOutcome>((resolve) => (finish = resolve)),
      'themepack:cancel': { status: 'cancelled' }
    })
    await user.type(await screen.findByLabelText('Your pack idea'), 'A garden pack')
    await user.click(screen.getByRole('button', { name: 'Check my idea' }))
    await user.click(await screen.findByRole('button', { name: 'Plan my pack' }))
    expect(await screen.findByText(/Planning your pack/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(callsTo(api, 'themepack:cancel')).toEqual([{ channel: 'themepack:cancel', req: { packId: PACK_ID } }])
    finish({ status: 'cancelled', spentCents: 5 })
    expect(await screen.findByText('Planning stopped')).toBeInTheDocument()
  })

  it('sends a refused idea to Tyler with her words', async () => {
    const user = userEvent.setup()
    renderScreen({
      'themepack:preview': preview({
        id: '',
        eligibility: { kind: 'refused', message: 'A Theme Pack cannot make clothes. You can send this idea to Tyler instead.' }
      })
    })
    await user.type(await screen.findByLabelText('Your pack idea'), 'New hairstyles')
    await user.click(screen.getByRole('button', { name: 'Check my idea' }))
    expect(await screen.findByText('This idea doesn’t fit a theme pack')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Plan my pack' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Send idea to Tyler' }))
    expect(screen.getByTestId('route')).toHaveTextContent('"screen":"ask-tyler"')
    expect(screen.getByTestId('route')).toHaveTextContent('New hairstyles')
    expect(document.body.textContent).not.toMatch(FORBIDDEN_JARGON)
  })

  it('offers Tyler when the plan runs out of budget', async () => {
    const user = userEvent.setup()
    renderScreen({
      'themepack:preview': preview(),
      'themepack:plan': { status: 'ask-tyler', message: "This month's mod-making budget is used up.", spentCents: 0 }
    })
    await user.type(await screen.findByLabelText('Your pack idea'), 'A garden pack')
    await user.click(screen.getByRole('button', { name: 'Check my idea' }))
    await user.click(await screen.findByRole('button', { name: 'Plan my pack' }))
    expect(await screen.findByText("This month's mod-making budget is used up.")).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send idea to Tyler' })).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(FORBIDDEN_JARGON)
  })

  it('lets her close the picker without endorsing or saving the only remaining folder', async () => {
    const user = userEvent.setup()
    const path = 'C:/Documents/Electronic Arts/The Sims 4'
    const api = renderScreen({
      'themepack:list': [pack()],
      'themepack:install': { status: 'refused', refusal: { why: 'backup', reason: 'sims-folder-missing' } },
      'locate:run': { game: null, gameRunning: 'not-running', folders: [{ path, inOneDrive: false, newestFileAt: new Date() }] }
    })
    await user.click(await screen.findByRole('button', { name: 'Add to my game' }))
    await user.click(await screen.findByRole('button', { name: 'Choose your game folder' }))
    expect(await screen.findByText(path)).toBeVisible()
    expect(screen.queryByText('Most recently used')).toBeNull()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(callsTo(api, 'settings:update')).toEqual([])
    expect(callsTo(api, 'themepack:install')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Add to my game' })).toBeEnabled()
  })

  it('adds a ready pack to her game and then points her to Undo in History', async () => {
    const user = userEvent.setup()
    const done: FixOutcome = { status: 'done', entry: sampleJournalEntry({ id: 'entry-1', action: 'install-mod' }) }
    let listed: ThemePackView[] = [pack()]
    const api = renderScreen({
      'themepack:list': () => listed,
      'themepack:install': () => {
        listed = [pack({ status: 'installed', installedFolder: 'Sims Helper - Reading Nook', lastEntryId: 'entry-1' })]
        return done
      }
    })
    const card = await screen.findByTestId(`themepack-${PACK_ID}`)
    expect(within(card).getByText('Ready')).toBeInTheDocument()
    expect(within(card).getByText('2 gameplay tweaks')).toBeInTheDocument()
    expect(within(card).getByText(/Inside: a trait and a moodlet\./)).toBeInTheDocument()
    expect(card.textContent).not.toMatch(FORBIDDEN_JARGON)

    await user.click(within(card).getByRole('button', { name: 'Add to my game' }))
    expect(await screen.findByText('Added to your game')).toBeInTheDocument()
    expect(callsTo(api, 'themepack:install')).toEqual([{ channel: 'themepack:install', req: { packId: PACK_ID } }])
    await waitFor(() => expect(within(screen.getByTestId(`themepack-${PACK_ID}`)).getByText('In your game')).toBeInTheDocument())
    const installed = screen.getByTestId(`themepack-${PACK_ID}`)
    expect(within(installed).getAllByText('Find it in your game. To take it out, use Undo in History.').length).toBeGreaterThan(0)
    expect(within(installed).queryByRole('button', { name: 'Delete' })).toBeNull()
    expect(within(installed).queryByRole('button', { name: 'Add to my game' })).toBeNull()
    expect(document.body.textContent).not.toMatch(FORBIDDEN_JARGON)
    await user.click(within(installed).getByRole('button', { name: 'Open History' }))
    expect(screen.getByTestId('route')).toHaveTextContent('"screen":"history"')
  })

  it('waits for the refreshed pack list before showing Added to your game or re-enabling the card', async () => {
    const user = userEvent.setup()
    const done: FixOutcome = { status: 'done', entry: sampleJournalEntry({ id: 'entry-1', action: 'install-mod' }) }
    let listCalls = 0
    let finishRefresh!: (packs: ThemePackView[]) => void
    renderScreen({
      'themepack:list': () => {
        listCalls += 1
        if (listCalls === 1) return [pack()]
        return new Promise<ThemePackView[]>((resolve) => (finishRefresh = resolve))
      },
      'themepack:install': () => done
    })

    const card = await screen.findByTestId(`themepack-${PACK_ID}`)
    await user.click(within(card).getByRole('button', { name: 'Add to my game' }))
    await waitFor(() => expect(listCalls).toBe(2))

    // While the post-install refresh is still in flight, the card stays busy and does not show a stale Ready + Added pair.
    expect(screen.queryByText('Added to your game')).toBeNull()
    expect(within(card).getByRole('button', { name: 'Adding…' })).toBeDisabled()

    await act(async () => {
      finishRefresh([pack({ status: 'installed', installedFolder: 'Sims Helper - Reading Nook', lastEntryId: 'entry-1' })])
    })
    expect(screen.getByText('Added to your game')).toBeInTheDocument()
    const installed = screen.getByTestId(`themepack-${PACK_ID}`)
    expect(within(installed).getByText('In your game')).toBeInTheDocument()
    expect(within(installed).queryByRole('button', { name: 'Add to my game' })).toBeNull()
  })

  it('never offers Delete while an older version is in her game', async () => {
    renderScreen({ 'themepack:list': [pack({ status: 'ready', installedFolder: 'Sims Helper - Reading Nook', lastEntryId: 'entry-1' })] })
    const card = await screen.findByTestId(`themepack-${PACK_ID}`)
    expect(within(card).getByRole('button', { name: 'Add to my game' })).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Delete' })).toBeNull()
    expect(card.textContent).not.toMatch(FORBIDDEN_JARGON)
  })

  it('asks before deleting, and Keep it changes nothing', async () => {
    const user = userEvent.setup()
    let listed: ThemePackView[] = [pack({ status: 'draft', objectCount: 1, items: [{ kind: 'object', template: 'lamp', isLamp: true }] })]
    const api = renderScreen({
      'themepack:list': () => listed,
      'themepack:delete': () => {
        listed = []
        return { status: 'refused', refusal: { why: 'out-of-date', detail: 'nothing-to-do' } }
      }
    })
    const card = await screen.findByTestId(`themepack-${PACK_ID}`)
    expect(within(card).getByText('Plan saved')).toBeInTheDocument()
    expect(card.textContent).not.toMatch(FORBIDDEN_JARGON)
    expect(within(card).queryByRole('button', { name: 'Add to my game' })).toBeNull()

    await user.click(within(card).getByRole('button', { name: 'Delete' }))
    await user.click(screen.getByRole('button', { name: 'Keep it' }))
    expect(callsTo(api, 'themepack:delete')).toEqual([])

    await user.click(within(screen.getByTestId(`themepack-${PACK_ID}`)).getByRole('button', { name: 'Delete' }))
    expect(screen.getByText(/the pack can’t be brought back/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Yes, delete it' }))
    expect(await screen.findByText('Deleted')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(FORBIDDEN_JARGON)
    expect(callsTo(api, 'themepack:delete')).toEqual([{ channel: 'themepack:delete', req: { packId: PACK_ID } }])
    await waitFor(() => expect(screen.queryByTestId(`themepack-${PACK_ID}`)).toBeNull())
  })

  it('finishes building a saved plan once however fast she clicks, and says so in plain words', async () => {
    const draft = pack({ status: 'draft', objectCount: 2, items: [{ kind: 'object', template: 'armchair', isLamp: false }, { kind: 'object', template: 'lamp', isLamp: true }] })
    let listed: ThemePackView[] = [draft]
    let finish!: (outcome: ThemePackBuildOutcome) => void
    const api = renderScreen({
      'themepack:list': () => listed,
      'themepack:build': () => new Promise<ThemePackBuildOutcome>((resolve) => (finish = resolve))
    })
    const card = await screen.findByTestId(`themepack-${PACK_ID}`)
    expect(within(card).getByText(/Click Finish building to make it/)).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Add to my game' })).toBeNull()
    const button = within(card).getByRole('button', { name: 'Finish building' })
    // Both clicks land before React re-renders: only the guard taken before the first await stops the second.
    await act(() => {
      button.click()
      button.click()
    })
    expect(callsTo(api, 'themepack:build')).toEqual([{ channel: 'themepack:build', req: { packId: PACK_ID } }])
    expect(within(card).getByRole('button', { name: 'Building…' })).toBeDisabled()
    expect(within(card).getByRole('button', { name: 'Delete' })).toBeDisabled()

    const ready = { ...draft, status: 'ready' as const }
    listed = [ready]
    await act(async () => finish({ status: 'ready', pack: ready, leftOut: 0 }))
    expect(await screen.findByText('Your theme pack is ready')).toBeInTheDocument()
    expect(screen.getByText('Click Add to my game when you want to play with it.')).toBeInTheDocument()
    expect(await within(screen.getByTestId(`themepack-${PACK_ID}`)).findByRole('button', { name: 'Add to my game' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Finish building' })).toBeNull()
    expect(document.body.textContent).not.toMatch(FORBIDDEN_JARGON)
  })

  it('tells her plainly when a saved plan could not be finished, and keeps the button', async () => {
    const user = userEvent.setup()
    const message = 'Sims Helper could not make the furniture in this pack. Your plan is still saved, so you can try again.'
    const api = renderScreen({
      'themepack:list': [pack({ status: 'draft', objectCount: 1, items: [{ kind: 'object', template: 'rug', isLamp: false }] })],
      'themepack:build': { status: 'failed', message }
    })
    const card = await screen.findByTestId(`themepack-${PACK_ID}`)
    await user.click(within(card).getByRole('button', { name: 'Finish building' }))
    expect(await screen.findByText('Your theme pack isn’t finished yet')).toBeInTheDocument()
    expect(screen.getByText(message)).toBeInTheDocument()
    expect(within(screen.getByTestId(`themepack-${PACK_ID}`)).getByRole('button', { name: 'Finish building' })).toBeEnabled()
    expect(callsTo(api, 'themepack:build')).toHaveLength(1)
    expect(document.body.textContent).not.toMatch(FORBIDDEN_JARGON)
  })

  it('sends one check, one plan and one install however fast she clicks', async () => {
    const user = userEvent.setup()
    let finishPlan!: (outcome: ThemePackPlanOutcome) => void
    let finishInstall!: (outcome: FixOutcome) => void
    const api = renderScreen({
      'themepack:list': [pack()],
      'themepack:preview': preview(),
      'themepack:plan': () => new Promise<ThemePackPlanOutcome>((resolve) => (finishPlan = resolve)),
      'themepack:install': () => new Promise<FixOutcome>((resolve) => (finishInstall = resolve))
    })
    // Both clicks land inside one act(), before React re-renders: only the guard taken before the first await stops
    // the second one, since the button is still there and still enabled.
    const twice = (button: HTMLElement) =>
      act(() => {
        button.click()
        button.click()
      })
    await user.type(await screen.findByLabelText('Your pack idea'), 'A garden pack')
    await twice(screen.getByRole('button', { name: 'Check my idea' }))
    expect(callsTo(api, 'themepack:preview')).toHaveLength(1)

    await twice(await screen.findByRole('button', { name: 'Plan my pack' }))
    expect(callsTo(api, 'themepack:plan')).toHaveLength(1)

    await twice(within(screen.getByTestId(`themepack-${PACK_ID}`)).getByRole('button', { name: 'Add to my game' }))
    expect(callsTo(api, 'themepack:install')).toHaveLength(1)
    finishInstall({ status: 'refused', refusal: { why: 'out-of-date', detail: 'nothing-to-do' } })
    finishPlan({ status: 'cancelled', spentCents: 0 })
    expect(await screen.findByText('Planning stopped')).toBeInTheDocument()
  })

  it('keeps a plan running when she leaves, and shows its progress and Cancel when she comes back', async () => {
    const user = userEvent.setup()
    let finish!: (outcome: ThemePackPlanOutcome) => void
    const api = fakeApi({
      'themepack:status': { ready: true, hasKey: true, budget: sampleMakerBudget() },
      'themepack:list': [],
      'themepack:preview': preview(),
      'themepack:plan': () => new Promise<ThemePackPlanOutcome>((resolve) => (finish = resolve)),
      'themepack:cancel': { status: 'cancelled' }
    })
    const tree = mountable(api)
    const { rerender } = render(tree(<ThemePackScreen />))
    await user.type(await screen.findByLabelText('Your pack idea'), 'A garden pack')
    await user.click(screen.getByRole('button', { name: 'Check my idea' }))
    await user.click(await screen.findByRole('button', { name: 'Plan my pack' }))
    expect(await screen.findByText(/Planning your pack/)).toBeInTheDocument()

    rerender(tree(<p>Somewhere else</p>))
    expect(screen.queryByText(/Planning your pack/)).toBeNull()
    rerender(tree(<ThemePackScreen />))

    expect(await screen.findByText(/Planning your pack/)).toBeInTheDocument()
    expect(screen.getByLabelText('Your pack idea')).toHaveValue('A garden pack')
    expect(screen.queryByRole('button', { name: 'Plan my pack' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(callsTo(api, 'themepack:cancel')).toEqual([{ channel: 'themepack:cancel', req: { packId: PACK_ID } }])
    expect(callsTo(api, 'themepack:plan')).toHaveLength(1)

    await act(async () => finish({ status: 'cancelled', spentCents: 5 }))
    expect(await screen.findByText('Planning stopped')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(FORBIDDEN_JARGON)
  })

  it('tells her with a toast when a plan ends while she is away, and shows it when she comes back', async () => {
    const user = userEvent.setup()
    let finish!: (outcome: ThemePackPlanOutcome) => void
    let listed: ThemePackView[] = []
    const api = fakeApi({
      'themepack:status': { ready: true, hasKey: true, budget: sampleMakerBudget() },
      'themepack:list': () => listed,
      'themepack:preview': preview(),
      'themepack:plan': () => new Promise<ThemePackPlanOutcome>((resolve) => (finish = resolve))
    })
    const tree = mountable(api)
    const { rerender } = render(tree(<ThemePackScreen />))
    await user.type(await screen.findByLabelText('Your pack idea'), 'A garden pack')
    await user.click(screen.getByRole('button', { name: 'Check my idea' }))
    await user.click(await screen.findByRole('button', { name: 'Plan my pack' }))
    rerender(tree(<p>Somewhere else</p>))

    const ready = pack()
    listed = [ready]
    await act(async () => finish({ status: 'ready', pack: ready, spentCents: 12, leftOut: 0 }))
    expect(await screen.findByText('Your theme pack is ready: Reading Nook')).toBeInTheDocument()
    expect(screen.getByText('Open Theme Packs to add it to your game.')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(FORBIDDEN_JARGON)

    const listsBefore = callsTo(api, 'themepack:list').length
    rerender(tree(<ThemePackScreen />))
    expect(await screen.findByText('Reading Nook is ready')).toBeInTheDocument()
    expect(await screen.findByTestId(`themepack-${PACK_ID}`)).toBeInTheDocument()
    expect(callsTo(api, 'themepack:list').length).toBeGreaterThan(listsBefore)
    expect(screen.getByLabelText('Your pack idea')).toHaveValue('')

    // Shown once: opening the screen again later starts fresh.
    rerender(tree(<p>Somewhere else</p>))
    rerender(tree(<ThemePackScreen />))
    expect(await screen.findByTestId(`themepack-${PACK_ID}`)).toBeInTheDocument()
    expect(screen.queryByText('Reading Nook is ready')).toBeNull()
  })

  it('keeps her idea for Tyler when a plan she left runs out of budget', async () => {
    const user = userEvent.setup()
    let finish!: (outcome: ThemePackPlanOutcome) => void
    const api = fakeApi({
      'themepack:status': { ready: true, hasKey: true, budget: sampleMakerBudget() },
      'themepack:list': [],
      'themepack:preview': preview(),
      'themepack:plan': () => new Promise<ThemePackPlanOutcome>((resolve) => (finish = resolve))
    })
    const tree = mountable(api)
    const { rerender } = render(tree(<ThemePackScreen />))
    await user.type(await screen.findByLabelText('Your pack idea'), 'A garden pack')
    await user.click(screen.getByRole('button', { name: 'Check my idea' }))
    await user.click(await screen.findByRole('button', { name: 'Plan my pack' }))
    rerender(tree(<p>Somewhere else</p>))
    await act(async () => finish({ status: 'ask-tyler', message: "This month's mod-making budget is used up.", spentCents: 0 }))
    expect(await screen.findByText('Your theme pack did not finish')).toBeInTheDocument()

    rerender(tree(<ThemePackScreen />))
    expect(await screen.findByText("This month's mod-making budget is used up.")).toBeInTheDocument()
    expect(screen.getByLabelText('Your pack idea')).toHaveValue('A garden pack')
    await user.click(screen.getByRole('button', { name: 'Send idea to Tyler' }))
    expect(screen.getByTestId('route')).toHaveTextContent('"screen":"ask-tyler"')
    expect(screen.getByTestId('route')).toHaveTextContent('A garden pack')
  })

  it('tells her plainly when pack making is not set up', async () => {
    renderScreen({ 'themepack:status': { ready: true, hasKey: false, budget: sampleMakerBudget() } })
    expect(await screen.findByText('Pack making isn’t set up on this PC yet')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Check my idea' })).toBeDisabled()
  })
})

describe('Theme Packs in the app', () => {
  it('stays out of the nav until Gate 3 passes, and the screen still opens by its route', () => {
    render(<App initialRoute={{ screen: 'theme-packs' }} />)
    expect(screen.queryAllByRole('button', { name: 'Theme Packs' })).toHaveLength(THEMEPACK_READY ? 1 : 0)
    expect(screen.getByRole('heading', { name: 'Theme Packs' })).toBeInTheDocument()
  })
})

describe('Theme Pack words', () => {
  it('caps her idea where main does', () => {
    expect(MAX_PACK_IDEA_CHARS).toBe(THEMEPACK_IDEA_CHARS_AT_MOST)
  })

  it('names every pack part in everyday words, with a safe default', () => {
    expect(itemName({ kind: 'gameplay', tuningType: 'buff' })).toBe('moodlet')
    expect(itemName({ kind: 'gameplay', tuningType: 'relbit' })).toBe('relationship type')
    expect(itemName({ kind: 'gameplay', tuningType: 'something_new' })).toBe('gameplay tweak')
    expect(itemName({ kind: 'object', template: 'dining-chair', isLamp: false })).toBe('dining chair')
    expect(itemName({ kind: 'object', template: 'mystery', isLamp: true })).toBe('lamp')
    expect(packCounts({ objectCount: 2, tuningCount: 3, hasScript: true })).toBe('2 objects, 3 gameplay tweaks, plus a script')
    expect(packCounts({ objectCount: 1, tuningCount: 1, hasScript: false })).toBe('1 object, 1 gameplay tweak')
    expect(
      packContents([
        { kind: 'object', template: 'armchair', isLamp: false },
        { kind: 'gameplay', tuningType: 'trait' },
        { kind: 'gameplay', tuningType: 'trait' }
      ])
    ).toBe('Inside: an armchair and 2 traits.')
  })
})
