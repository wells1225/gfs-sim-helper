import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PATCH_DAY_COPY } from '../../../shared/copy/patchday.ts'
import type { AutoFixPlanPreview, FixCall, SaveCopy, Scan, WaitingOnMod } from '../../../shared/model.ts'
import {
  PATCH_DAY_STEPS,
  type PatchDaySetAsidePreview,
  type PatchDaySetAsideRow,
  type PatchDayState,
  type PatchDayStep,
  type PatchDayStepId
} from '../../../shared/patchday.ts'
import { sampleJournalEntry, sampleScan } from '../../../shared/testing/sample.ts'
import { ApiProvider } from '../../api.tsx'
import { NavProvider, useNav } from '../../nav.tsx'
import { getPatchGuardStore } from '../../patchguard/store.ts'
import { SessionProvider } from '../../session.tsx'
import { fakeApi, type FakeApi, type FakeApiAnswers } from '../../testing/fake-api.ts'
import { PatchDayChecklist } from './index.tsx'

afterEach(() => {
  cleanup()
})

function RouteProbe() {
  const { route } = useNav()
  return <output data-testid="route">{route.screen}</output>
}

function makeSteps(overrides: Partial<Record<PatchDayStepId, Partial<PatchDayStep>>> = {}): PatchDayStep[] {
  return PATCH_DAY_STEPS.map((id) => ({
    id,
    state: 'not-yet',
    at: null,
    runId: null,
    blockedBy: null,
    ...overrides[id]
  }))
}

function pdState(overrides: Partial<PatchDayState> = {}): PatchDayState {
  return {
    ready: true,
    gameVersion: '1.131.15.1020',
    catalogCheckedFor: '1.131.15.1020',
    episode: {
      fromVersion: '1.130.60.1030',
      toVersion: '1.131.15.1020',
      noticedAt: '2026-12-08T10:00:00.000Z',
      closedAt: null
    },
    steps: makeSteps({
      'saves-copied': { state: 'done', at: '2026-12-08T10:05:00.000Z' }
    }),
    note: null,
    ...overrides
  }
}

function makeRow(overrides: Partial<PatchDaySetAsideRow> = {}): PatchDaySetAsideRow {
  return {
    stepId: 'step-ui',
    groupId: 'cf:1001',
    label: 'UI Cheats Extension',
    reason: 'broken-for-this-version',
    preTicked: true,
    removalRisk: null,
    canOpen: ['catalog', 'curseforge'],
    ...overrides
  }
}

function makePreview(rows: PatchDaySetAsideRow[], scanId = sampleScan().id): PatchDaySetAsidePreview {
  const plan: AutoFixPlanPreview = {
    planId: 'plan-patch-1',
    issue: 'after-update',
    headline: 'Set aside mods after game update',
    summary: '',
    steps: rows.map((r) => ({
      id: r.stepId,
      fix: 'disable-group',
      label: `Set aside ${r.label}`,
      detail: '',
      undoable: true,
      source: 'deterministic',
      findingId: null,
      groupId: r.groupId
    })),
    advisories: [],
    canOfferAi: false,
    aiPreviewText: null,
    aiUsed: false,
    aiVerdict: null,
    aiExplanation: null,
    recommendSmartFiftyFifty: false,
    prioritizedFiftyGroupIds: []
  }
  return { planId: plan.planId, scanId, plan, rows }
}

function renderChecklist(scan: Scan | null, answers: FakeApiAnswers = {}): FakeApi {
  const api = fakeApi({
    'patchday:state': pdState(),
    'patchday:set-aside-preview': { ok: true, value: makePreview([], scan?.id ?? 'no-scan') },
    'patchguard:waiting': [],
    ...answers
  })
  render(
    <ApiProvider value={api}>
      <SessionProvider initialScan={scan}>
        <NavProvider initial={{ screen: 'patch-day' }}>
          <PatchDayChecklist ready />
          <RouteProbe />
        </NavProvider>
      </SessionProvider>
    </ApiProvider>
  )
  return api
}

describe('PatchDayChecklist (v0.11.0 5-step UI)', () => {
  it('loads state and waiting on mount, sends no mutating IPC calls, and has no em/en dashes', async () => {
    const scan = sampleScan()
    const api = renderChecklist(scan, {
      'patchday:set-aside-preview': { ok: true, value: makePreview([makeRow()], scan.id) }
    })

    expect(await screen.findByRole('heading', { name: 'Patch Day' })).toBeInTheDocument()
    expect(await screen.findByText('UI Cheats Extension')).toBeInTheDocument()
    expect(screen.getByTestId('patch-day-phase-line')).toHaveTextContent(
      'The Sims 4 updated (1.130.60.1030 → 1.131.15.1020). Follow these steps before you play.'
    )

    expect(api.calls.filter((c) => c.channel === 'patchday:state')).toHaveLength(1)
    expect(api.calls.filter((c) => c.channel === 'patchguard:waiting')).toHaveLength(1)
    expect(api.calls.filter((c) => c.channel === 'patchday:set-aside')).toHaveLength(0)
    expect(api.calls.filter((c) => c.channel === 'patchday:ack')).toHaveLength(0)
    expect(api.calls.filter((c) => c.channel === 'fix:apply')).toHaveLength(0)
    expect(api.calls.filter((c) => c.channel === 'patchguard:seen')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: 'Play without mods today' })).not.toBeInTheDocument()
    expect(api.calls.filter((c) => c.channel === 'playsets:mods-off')).toHaveLength(0)
    expect(document.body.textContent).not.toMatch(/[\u2014\u2013]/)
  })

  it('jumps from the heading to the current step and follows progress without making changes', async () => {
    const user = userEvent.setup()
    let copied = false
    const api = renderChecklist(sampleScan(), {
      'patchday:state': () => pdState({ steps: makeSteps({
        'saves-copied': { state: copied ? 'done' : 'not-yet' },
        played: copied ? { state: 'not-yet' } : { state: 'blocked', blockedBy: 'saves-copied' }
      }) }),
      'savecopies:make': { kind: 'refused', why: 'game-running' }
    })
    await screen.findByText('Close The Sims 4 first')
    const shortcut = screen.getByRole('button', { name: /Jump to step 1.*Save copies/ })
    expect(shortcut.compareDocumentPosition(screen.getByTestId('patch-day-rail')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const calls = api.calls.length
    shortcut.focus()
    await user.keyboard('{Enter}')
    const saves = screen.getByTestId('patch-day-step-saves-copied')
    expect(document.activeElement).toContainElement(saves)
    await user.tab()
    expect(within(saves).getByRole('button', { name: 'Save a copy of my saves' })).toHaveFocus()
    expect(api.calls).toHaveLength(calls)
    copied = true
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    const next = screen.getByRole('button', { name: /Jump to step 2.*Review mods/ })
    const refreshedCalls = api.calls.length
    await user.click(next)
    expect(document.activeElement).toContainElement(screen.getByTestId('patch-day-step-set-aside'))
    expect(api.calls).toHaveLength(refreshedCalls)
  })

  it('focuses each visible card from its rail row without triggering any IPC, even for completed and blocked steps', async () => {
    const user = userEvent.setup()
    const api = renderChecklist(sampleScan(), {
      'patchday:state': pdState({ steps: makeSteps({
        'saves-copied': { state: 'not-yet' },
        'set-aside': { state: 'done' },
        'caches-cleared': { state: 'skipped' },
        played: { state: 'blocked', blockedBy: 'saves-copied' },
        'put-back': { state: 'not-needed' }
      }) }),
      'savecopies:make': { kind: 'refused', why: 'game-running' }
    })
    await screen.findByText('Close The Sims 4 first')
    const rail = screen.getByTestId('patch-day-rail')
    const rows = within(rail).getAllByRole('button')
    expect(rows).toHaveLength(5)
    const calls = api.calls.length
    for (const [index, id] of PATCH_DAY_STEPS.entries()) {
      const row = rows[index]!
      const target = document.getElementById(row.getAttribute('aria-controls')!)!
      expect(target).toHaveAttribute('tabindex', '-1')
      expect(target).toContainElement(screen.getByTestId('patch-day-step-' + id))
      const scroll = vi.fn()
      target.scrollIntoView = scroll
      if (index % 2) {
        row.focus()
        await user.keyboard(' ')
      } else {
        await user.click(row)
      }
      expect(target).toHaveFocus()
      expect(scroll).toHaveBeenCalledWith({ behavior: 'instant', block: 'start' })
    }
    expect(api.calls).toHaveLength(calls)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: "I'm ready, let's play" })).toBeDisabled()
  })

  it('keeps completed steps readable without proposing an action when no step is pending', async () => {
    renderChecklist(null, {
      'patchday:state': pdState({ steps: makeSteps({
        'saves-copied': { state: 'done' },
        'set-aside': { state: 'skipped' },
        'caches-cleared': { state: 'not-needed' },
        played: { state: 'done' },
        'put-back': { state: 'not-needed' }
      }) })
    })
    const rail = await screen.findByTestId('patch-day-rail')
    expect(within(rail).getAllByRole('button')).toHaveLength(5)
    expect(screen.queryByRole('button', { name: /Jump to step/ })).not.toBeInTheDocument()
    expect(within(rail).queryByText(PATCH_DAY_COPY.nextChip)).not.toBeInTheDocument()
  })

  it('has no jump targets while finished steps are collapsed, and enables them only while shown', async () => {
    const user = userEvent.setup()
    renderChecklist(null, {
      'patchday:state': pdState({ episode: { ...pdState().episode!, closedAt: '2026-12-08T11:00:00.000Z' } })
    })
    const rail = await screen.findByTestId('patch-day-rail')
    expect(within(rail).queryAllByRole('button')).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: PATCH_DAY_COPY.showStepsButton }))
    expect(within(rail).getAllByRole('button')).toHaveLength(5)
    expect(screen.queryByRole('button', { name: /Jump to step/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: PATCH_DAY_COPY.hideStepsButton }))
    expect(within(rail).queryAllByRole('button')).toHaveLength(0)
  })

  it('drops stale shortcuts on a failed refresh and restores them on retry', async () => {
    const user = userEvent.setup()
    let failed = false
    renderChecklist(null, { 'patchday:state': () => {
      if (failed) throw new Error('offline')
      return pdState()
    } })
    const rail = await screen.findByTestId('patch-day-rail')
    expect(screen.getByRole('button', { name: /Jump to step 2/ })).toBeVisible()
    failed = true
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(within(rail).queryAllByRole('button')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: /Jump to step/ })).not.toBeInTheDocument()
    failed = false
    await user.click(within(screen.getByTestId('patch-day-load-failed')).getByRole('button', { name: PATCH_DAY_COPY.tryAgainButton }))
    expect(within(rail).getAllByRole('button')).toHaveLength(5)
  })

  it.each(['idle', 'finished'] as const)('keeps useful actions but drops skips and next prompts when %s', async (phase) => {
    const user = userEvent.setup()
    const scan = sampleScan()
    const api = renderChecklist(scan, {
      'patchday:state': pdState({
        episode: phase === 'idle' ? null : { ...pdState().episode!, closedAt: '2026-12-08T12:00:00.000Z' }
      }),
      'patchday:set-aside-preview': { ok: true, value: makePreview([makeRow()]) }
    })
    if (phase === 'finished') {
      await user.click(await screen.findByRole('button', { name: PATCH_DAY_COPY.showStepsButton }))
    }
    const creator = await screen.findByRole('button', { name: "Creator's page" })
    expect(screen.queryByText(PATCH_DAY_COPY.keepThemButton)).not.toBeInTheDocument()
    expect(screen.queryByText(PATCH_DAY_COPY.skipStepButton)).not.toBeInTheDocument()
    expect(screen.queryByText(PATCH_DAY_COPY.nextChip)).not.toBeInTheDocument()
    expect(screen.queryByText(PATCH_DAY_COPY.allDoneButton)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: PATCH_DAY_COPY.cacheButton })).toBeEnabled()
    creator.focus()
    await user.keyboard('{Enter}')
    expect(api.calls.filter((c) => c.channel === 'patchday:open-page')).toHaveLength(1)
    expect(api.calls.filter((c) => c.channel === 'patchday:ack')).toHaveLength(0)
  })

  it('does not show a session backup for a different folder when main still requires a copy', async () => {
    renderChecklist(sampleScan(), {
      'patchday:state': pdState({ steps: makeSteps({ played: { state: 'blocked', blockedBy: 'saves-copied' } }) }),
      'savecopies:make': { kind: 'done', copy: {
        id: 'elsewhere', at: '2026-12-08T10:05:00.000Z', reason: 'game-updated',
        gameVersion: '1.131.15.1020', saves: [], trayFiles: 1, bytes: 100, status: 'checked'
      } }
    })
    const card = await screen.findByTestId('patch-day-step-saves-copied')
    expect(await within(card).findByRole('button', { name: PATCH_DAY_COPY.copyNowButton })).toBeEnabled()
    expect(card).not.toHaveTextContent('Your saves and households are backed up.')
  })

  it('keeps Play available without asking for an empty backup again', async () => {
    const api = renderChecklist(sampleScan(), {
      'patchday:state': pdState({ steps: makeSteps({ 'saves-copied': { state: 'not-needed' } }) })
    })
    const card = await screen.findByTestId('patch-day-step-saves-copied')
    expect(card).not.toHaveTextContent('Copy your saves first')
    expect(card).not.toHaveTextContent('backed up')
    expect(screen.getByRole('button', { name: "I'm ready, let's play" })).toBeEnabled()
    expect(api.calls.filter((c) => c.channel === 'savecopies:make')).toHaveLength(0)
  })

  it('refreshes on return from the game and ignores a slow older reply after finishing', async () => {
    const user = userEvent.setup()
    let resolveOld!: (state: PatchDayState) => void
    const old = new Promise<PatchDayState>((resolve) => { resolveOld = resolve })
    let reads = 0
    const played = pdState({ steps: makeSteps({ 'saves-copied': { state: 'done' }, played: { state: 'done' } }) })
    const closed = { ...played, episode: { ...played.episode!, closedAt: '2026-12-08T12:00:00.000Z' } }
    const api = renderChecklist(sampleScan(), {
      'patchday:state': () => ++reads === 1 ? pdState() : reads === 3 ? old : played,
      'patchday:ack': { ok: true, value: closed }
    })
    await screen.findByTestId('patch-day-rail')
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(screen.getByTestId('patch-day-rail-played')).toHaveTextContent('Played.')
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(reads).toBe(3)
    await user.click(screen.getByRole('button', { name: PATCH_DAY_COPY.allDoneButton }))
    await act(async () => { resolveOld(pdState()) })
    expect(screen.getByTestId('patch-day-phase-line')).toHaveTextContent('Patch Day is done')
    expect(api.calls.filter((c) => c.channel === 'patchday:ack')).toHaveLength(1)
  })

  it('rechecks the episode on click even while a focus refresh is still pending', async () => {
    const user = userEvent.setup()
    let resolveFocus!: (state: PatchDayState) => void
    const focus = new Promise<PatchDayState>((resolve) => { resolveFocus = resolve })
    let reads = 0
    const version = '1.131.20.1020'
    const hotfix = pdState({ gameVersion: version, episode: { ...pdState().episode!, toVersion: version } })
    const api = renderChecklist(sampleScan(), {
      'patchday:state': () => ++reads === 1 ? pdState() : reads === 2 ? focus : hotfix,
      'patchday:ack': { ok: true, value: hotfix }
    })
    const finish = await screen.findByRole('button', { name: PATCH_DAY_COPY.allDoneButton })
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await user.click(finish)
    await act(async () => { resolveFocus(pdState()) })
    expect(api.calls.filter((c) => c.channel === 'patchday:ack')).toHaveLength(0)
    expect(api.calls.filter((c) => c.channel === 'patchguard:watch')).toHaveLength(1)
    expect(screen.getByTestId('patch-day-phase-line')).toHaveTextContent(version)
    expect(screen.getByRole('button', { name: PATCH_DAY_COPY.allDoneButton })).toBeEnabled()
  })

  it('points to individual History actions when grouped Undo is unavailable', async () => {
    const user = userEvent.setup()
    const api = renderChecklist(sampleScan(), {
      'patchday:state': pdState({
        steps: makeSteps({ 'saves-copied': { state: 'done' }, 'set-aside': { state: 'done', runId: null } })
      }),
      'patchguard:waiting': [{
        groupId: 'dir:ui', label: 'UI Cheats', entryId: 'manual', setAsideAt: '2026-12-08T10:05:00.000Z',
        state: 'not-curseforge', updatedAt: null
      }]
    })
    const step = await screen.findByTestId('patch-day-step-set-aside')
    expect(step).not.toHaveTextContent(PATCH_DAY_COPY.undoAllButton)
    expect(step).toHaveTextContent('Show details')
    await user.click(within(step).getByRole('button', { name: 'Open History' }))
    expect(screen.getByTestId('route')).toHaveTextContent('history')
    expect(api.calls.filter((c) => c.channel === 'autofix:undo-run' || c.channel === 'journal:undo')).toHaveLength(0)
  })

  it('shows direct Undo for an individual change as well as Show details for groups', async () => {
    renderChecklist(null, {
      'patchday:state': pdState({ steps: makeSteps({
        'saves-copied': { state: 'done' }, 'put-back': { state: 'not-yet' }
      }) }),
      'patchguard:waiting': [{
        groupId: 'dir:ui', label: 'UI Cheats', entryId: 'one', setAsideAt: '2026-12-08T10:05:00.000Z',
        state: 'not-curseforge', updatedAt: null
      }]
    })
    const card = await screen.findByTestId('patch-day-step-set-aside')
    expect(card).toHaveTextContent('For a single mod, choose Undo')
    expect(card).toHaveTextContent('Show details')
  })

  it('guides a restart with only an unfinished move to History even when the waiting list is empty', async () => {
    const user = userEvent.setup()
    const api = renderChecklist(null, {
      'patchday:state': pdState({ steps: makeSteps({
        'saves-copied': { state: 'done' },
        'put-back': { state: 'blocked', blockedBy: 'set-aside' }
      }) })
    })
    const card = await screen.findByTestId('patch-day-step-set-aside')
    expect(card).toHaveTextContent('Needs attention')
    expect(card).toHaveTextContent('Show details')
    expect(card).not.toHaveTextContent(PATCH_DAY_COPY.undoAllButton)
    expect(screen.getByTestId('patch-day-rail-put-back')).toHaveTextContent('History')
    expect(screen.getByTestId('patch-day-rail-put-back')).not.toHaveTextContent('Waiting on step 1')
    expect(screen.getByTestId('patch-day-step-put-back')).not.toHaveTextContent(PATCH_DAY_COPY.putBackNothing)
    await user.click(within(card).getByRole('button', { name: 'Open History' }))
    expect(screen.getByTestId('route')).toHaveTextContent('history')
    expect(api.calls.filter((c) => c.channel === 'autofix:undo-run' || c.channel === 'journal:undo')).toHaveLength(0)
  })

  describe('repeat mod review after play', () => {
    function afterPlay(overrides: Partial<Record<PatchDayStepId, Partial<PatchDayStep>>> = {}) {
      return pdState({ steps: makeSteps({
        'saves-copied': { state: 'done', at: '2026-12-08T10:05:00.000Z' },
        'caches-cleared': { state: 'done', at: '2026-12-08T10:10:00.000Z' },
        played: { state: 'done', at: '2026-12-08T10:15:00.000Z' },
        'put-back': { state: 'done', at: '2026-12-08T10:20:00.000Z' },
        ...overrides
      }) })
    }

    const groups: WaitingOnMod[] = ['UI Cheats', 'Better BuildBuy'].map((label, i) => ({
      label, groupId: 'dir:' + label, entryId: 'entry-' + i, state: 'not-curseforge',
      setAsideAt: '2026-12-08T10:08:00.000Z', updatedAt: null
    }))
    const beforeUndo = afterPlay({
      'set-aside': { state: 'done', at: groups[0]!.setAsideAt, runId: 'both' },
      'put-back': { state: 'not-yet' }
    })

    it.each(['active', 'finished'])('shows an unresolved History Undo on a fresh %s mount with no waiting rows', async (phaseName) => {
      const user = userEvent.setup()
      const state = afterPlay({ 'put-back': { state: 'blocked', blockedBy: 'set-aside' } })
      if (phaseName === 'finished') state.episode!.closedAt = '2026-12-08T10:30:00.000Z'
      const api = renderChecklist(null, { 'patchday:state': state })
      const rail = await screen.findByTestId('patch-day-rail-put-back')
      expect(rail).toHaveTextContent('Needs attention')
      expect(rail).toHaveTextContent('History')
      expect(rail).not.toHaveTextContent('Done')
      expect(screen.getByTestId('patch-day-rail-set-aside')).not.toHaveTextContent('Optional')
      const phase = screen.getByTestId('patch-day-phase-line')
      expect(phase).not.toHaveTextContent(PATCH_DAY_COPY.allDoneButton)
      expect(phase).not.toHaveTextContent('Patch Day is done')
      expect(phase).toHaveTextContent('History')
      if (phaseName === 'finished') {
        await user.click(screen.getByRole('button', { name: PATCH_DAY_COPY.showStepsButton }))
      } else {
        expect(screen.getByRole('button', { name: PATCH_DAY_COPY.allDoneButton })).toBeEnabled()
      }
      const card = screen.getByTestId('patch-day-step-set-aside')
      expect(card).not.toHaveTextContent('Optional')
      expect(card).not.toHaveTextContent(PATCH_DAY_COPY.undoAllButton)
      expect(card).toHaveTextContent('Leave any new copies in Mods')
      expect(screen.getByTestId('patch-day-step-put-back')).not.toHaveTextContent(PATCH_DAY_COPY.putBackNothing)
      await user.click(within(card).getByRole('button', { name: 'Open History' }))
      expect(screen.getByTestId('route')).toHaveTextContent('history')
      expect(api.calls.filter((c) => ['autofix:undo-run', 'journal:undo', 'patchday:ack'].includes(c.channel))).toHaveLength(0)
    })

    const needsAttention = () => afterPlay({ 'put-back': { state: 'blocked', blockedBy: 'set-aside' } })

    it('offers History first and returns focus on Cancel or Escape without finishing', async () => {
      const user = userEvent.setup()
      const api = renderChecklist(null, { 'patchday:state': needsAttention() })
      const finish = await screen.findByRole('button', { name: PATCH_DAY_COPY.allDoneButton })
      expect(finish).toBeEnabled()
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      finish.focus()
      await user.keyboard('{Enter}')
      expect(api.calls.filter((c) => c.channel === 'patchday:ack')).toHaveLength(0)
      const dialog = screen.getByRole('dialog', { name: /finish patch day/i })
      expect(dialog).toHaveAccessibleDescription(/won.t restore mods or replace.*newer copy.*History/i)
      expect(within(dialog).getByRole('button', { name: 'Open History' })).toHaveFocus()
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      await waitFor(() => expect(finish).toHaveFocus())
      expect(finish).toHaveAccessibleDescription(/needs attention/i)
      await user.click(finish)
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))
      await waitFor(() => expect(finish).toHaveFocus())
      await user.click(finish)
      await user.keyboard('{Enter}')
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(screen.getByTestId('route')).toHaveTextContent('history')
      expect(api.calls.filter((c) => c.channel === 'patchday:ack')).toHaveLength(0)
    })

    it('only finishes an unresolved change on explicit confirmation and sends the acknowledgement once', async () => {
      const user = userEvent.setup()
      const state = needsAttention()
      const closed = { ...state, episode: { ...state.episode!, closedAt: '2026-12-08T10:30:00.000Z' } }
      const api = renderChecklist(null, {
        'patchday:state': state,
        'patchday:ack': { ok: true, value: closed }
      })
      await user.click(await screen.findByRole('button', { name: PATCH_DAY_COPY.allDoneButton }))
      expect(api.calls.filter((c) => c.channel === 'patchday:ack')).toHaveLength(0)
      await user.dblClick(screen.getByRole('button', { name: 'Finish Patch Day anyway' }))
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: PATCH_DAY_COPY.showStepsButton })).toBeVisible()
      expect(screen.getByTestId('patch-day-rail-put-back')).toHaveTextContent('Needs attention')
      expect(api.calls.filter((c) => c.channel === 'patchday:ack').map((c) => c.req)).toEqual([{ ack: 'all-done' }])
      expect(api.calls.filter((c) => ['autofix:undo-run', 'journal:undo', 'fix:apply'].includes(c.channel))).toHaveLength(0)
    })

    it.each(['new episode', 'resolved', 'load failure'])('drops an open finish confirmation on refresh after %s', async (change) => {
      const user = userEvent.setup()
      let changed = false
      const api = renderChecklist(null, { 'patchday:state': () => {
        const state = needsAttention()
        if (!changed) return state
        if (change === 'load failure') throw new Error('offline')
        if (change === 'resolved') return afterPlay()
        return { ...state, episode: { ...state.episode!, noticedAt: '2026-12-08T10:40:00.000Z' } }
      } })
      await user.click(await screen.findByRole('button', { name: PATCH_DAY_COPY.allDoneButton }))
      expect(screen.getByRole('dialog')).toBeVisible()
      changed = true
      await act(async () => { window.dispatchEvent(new Event('focus')) })
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(api.calls.filter((c) => c.channel === 'patchday:ack')).toHaveLength(0)
      if (change === 'load failure') {
        expect(screen.getByRole('button', { name: PATCH_DAY_COPY.allDoneButton })).toBeDisabled()
      }
    })

    it('does not finish silently if the last read discovers a mod change needing attention', async () => {
      const user = userEvent.setup()
      let state = afterPlay()
      const api = renderChecklist(null, {
        'patchday:state': () => state,
        'patchday:ack': () => ({
          ok: true, value: { ...state, episode: { ...state.episode!, closedAt: '2026-12-08T10:30:00.000Z' } }
        })
      })
      const finish = await screen.findByRole('button', { name: PATCH_DAY_COPY.allDoneButton })
      state = needsAttention()
      await user.click(finish)
      expect(api.calls.filter((c) => c.channel === 'patchday:ack')).toHaveLength(0)
      const refreshed = screen.getByRole('button', { name: PATCH_DAY_COPY.allDoneButton })
      expect(refreshed).toHaveAccessibleDescription(/needs attention/i)
      await user.click(refreshed)
      expect(screen.getByRole('dialog')).toBeVisible()
      expect(api.calls.filter((c) => c.channel === 'patchday:ack')).toHaveLength(0)
      await user.click(screen.getByRole('button', { name: 'Finish Patch Day anyway' }))
      expect(api.calls.filter((c) => c.channel === 'patchday:ack').map((c) => c.req)).toEqual([{ ack: 'all-done' }])
    })

    it.each(['new version', 'new timestamp', 'resolved'])('rechecks before confirming without a focus refresh (%s)', async (change) => {
      const user = userEvent.setup()
      let state = needsAttention()
      const api = renderChecklist(null, { 'patchday:state': () => state })
      await user.click(await screen.findByRole('button', { name: PATCH_DAY_COPY.allDoneButton }))
      if (change === 'new version') {
        const version = '1.131.20.1020'
        state = { ...state, gameVersion: version, episode: { ...state.episode!, toVersion: version } }
      } else if (change === 'new timestamp') {
        state = { ...state, episode: { ...state.episode!, noticedAt: '2026-12-08T10:40:00.000Z' } }
      } else {
        state = afterPlay()
      }
      await user.click(screen.getByRole('button', { name: 'Finish Patch Day anyway' }))
      expect(api.calls.filter((c) => c.channel === 'patchday:ack')).toHaveLength(0)
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    it('keeps review optional after Undo all, through finish and reopening the steps', async () => {
      const user = userEvent.setup()
      let undone = false
      const result = afterPlay()
      const api = renderChecklist(sampleScan(), {
        'patchday:state': () => undone ? result : beforeUndo,
        'patchguard:waiting': () => undone ? [] : groups,
        'autofix:undo-run': () => {
          undone = true
          return {
            status: 'done',
            entries: groups.map((group) => sampleJournalEntry({
              id: group.entryId, groupId: group.groupId, groupLabel: group.label, at: group.setAsideAt,
              origin: { by: 'auto-fix', issue: 'after-update', runId: 'both' },
              action: 'disable-group', status: 'undone', undoneAt: '2026-12-08T10:20:00.000Z'
            }))
          }
        },
        'patchday:ack': { ok: true, value: {
          ...result, episode: { ...result.episode!, closedAt: '2026-12-08T10:25:00.000Z' }
        } }
      })
      expect(await screen.findAllByTestId('waiting-on-item')).toHaveLength(2)
      await user.click(screen.getByRole('button', { name: PATCH_DAY_COPY.undoAllButton }))
      const rail = screen.getByTestId('patch-day-rail-set-aside')
      const card = () => screen.getByTestId('patch-day-step-set-aside')
      expect(screen.getByTestId('patch-day-rail-put-back')).toHaveTextContent('Done')
      expect(screen.queryAllByTestId('waiting-on-item')).toHaveLength(0)
      expect(rail).toHaveTextContent('Optional')
      expect(rail).not.toHaveTextContent(/Next|To do|Done|Look over your mods/)
      expect(card()).toHaveTextContent('Optional')
      expect(card()).toHaveTextContent(PATCH_DAY_COPY.undoAllDoneTitle)
      expect(card()).not.toHaveTextContent(PATCH_DAY_COPY.undoAllButton)
      expect(screen.queryByRole('button', { name: /Jump to step/ })).not.toBeInTheDocument()
      expect(screen.getByTestId('patch-day-phase-line')).not.toHaveTextContent('before you play')
      expect(screen.getByTestId('patch-day-phase-line')).toHaveTextContent(PATCH_DAY_COPY.allDoneButton)
      await user.click(rail)
      expect(document.activeElement).toContainElement(card())
      await user.click(screen.getByRole('button', { name: PATCH_DAY_COPY.allDoneButton }))
      expect(screen.getByTestId('patch-day-phase-line')).toHaveTextContent('Patch Day is done')
      expect(screen.getByTestId('patch-day-rail')).not.toHaveTextContent('To do')
      expect(screen.getByTestId('patch-day-rail-set-aside')).toHaveTextContent('Optional')
      expect(screen.queryByTestId('patch-day-step-set-aside')).not.toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: PATCH_DAY_COPY.showStepsButton }))
      expect(card()).toHaveTextContent('Optional')
      expect(card()).not.toHaveTextContent(PATCH_DAY_COPY.checkUpFirstTitle)
      expect(within(card()).getByRole('button', { name: 'Run a check-up' })).toBeVisible()
      expect(api.calls.filter((c) => c.channel === 'autofix:undo-run')).toHaveLength(1)
      expect(api.calls.filter((c) => c.channel === 'patchday:ack').map((c) => c.req)).toEqual([{ ack: 'all-done' }])
    })

    it('jumps past optional review to genuinely pending cache work on a fresh load', async () => {
      renderChecklist(null, { 'patchday:state': afterPlay({ 'caches-cleared': { state: 'not-yet' } }) })
      expect(await screen.findByTestId('patch-day-rail-set-aside')).toHaveTextContent('Optional')
      expect(screen.getByRole('button', { name: /Jump to step 3/ })).toBeVisible()
      expect(screen.getByTestId('patch-day-rail-caches-cleared')).toHaveTextContent('Next')
    })

    it.each([
      ['a changed game version', { ...afterPlay(), gameVersion: '1.132.0.1020' }, []],
      ['no play evidence', afterPlay({ played: { state: 'not-yet' } }), []],
      ['no put-back evidence', afterPlay({ 'put-back': { state: 'not-needed' } }), []],
      ['a pending put-back', afterPlay({ 'put-back': { state: 'not-yet' } }), []],
      ['a remaining run', afterPlay({ 'set-aside': { runId: 'older' } }), []],
      ['an interrupted move', afterPlay({ 'put-back': { state: 'blocked', blockedBy: 'set-aside' } }), []],
      ['a waiting row', afterPlay(), groups],
      ['a replacement still in History', afterPlay(), [{ ...groups[0]!, state: 'back-in-mods' as const }]]
    ] as const)('keeps review actionable with %s', async (_, state, waiting) => {
      renderChecklist(null, { 'patchday:state': state, 'patchguard:waiting': [...waiting] })
      expect(await screen.findByTestId('patch-day-rail-set-aside')).toHaveTextContent('To do')
      expect(screen.getByTestId('patch-day-step-set-aside')).not.toHaveTextContent('Optional')
      expect(screen.getByRole('button', { name: /Jump to step 2/ })).toBeVisible()
    })

    it.each(['state', 'waiting'])('withdraws Optional if the %s refresh fails', async (source) => {
      let failed = false
      renderChecklist(null, {
        'patchday:state': () => {
          if (failed && source === 'state') throw new Error('offline')
          return afterPlay()
        },
        'patchguard:waiting': () => {
          if (failed && source === 'waiting') throw new Error('offline')
          return []
        }
      })
      const rail = await screen.findByTestId('patch-day-rail-set-aside')
      expect(rail).toHaveTextContent('Optional')
      failed = true
      await act(async () => { window.dispatchEvent(new Event('focus')) })
      expect(screen.getByTestId('patch-day-rail-set-aside')).not.toHaveTextContent('Optional')
      expect(screen.getByTestId('patch-day-step-set-aside')).not.toHaveTextContent('Optional')
      expect(screen.getByRole('button', { name: PATCH_DAY_COPY.tryAgainButton })).toBeVisible()
    })

    it('keeps History guidance after a partial Undo even if the waiting list empties', async () => {
      const user = userEvent.setup()
      let stopped = false
      renderChecklist(null, {
        'patchday:state': () => stopped ? afterPlay() : beforeUndo,
        'patchguard:waiting': () => stopped ? [] : groups,
        'autofix:undo-run': () => {
          stopped = true
          return { status: 'stopped-part-way', entries: [sampleJournalEntry()], detail: 'Check History.' }
        }
      })
      await user.click(await screen.findByRole('button', { name: PATCH_DAY_COPY.undoAllButton }))
      expect(screen.getByTestId('patch-day-rail-set-aside')).toHaveTextContent('To do')
      expect(screen.getByTestId('patch-day-step-set-aside')).toHaveTextContent('Undo stopped partway through')
      const card = screen.getByTestId('patch-day-step-set-aside')
      expect(within(card).getByRole('button', { name: 'Open History' })).toBeVisible()
    })
  })

  it('explains the scope of Undo and keeps the previous group available until a second click', async () => {
    const user = userEvent.setup()
    const remaining = ['new', 'old']
    const api = renderChecklist(null, {
      'patchday:state': () => pdState({ steps: makeSteps({
        'saves-copied': { state: 'done' },
        'set-aside': { state: remaining.length ? 'done' : 'not-yet', runId: remaining[0] ?? null },
        'put-back': { state: remaining.length ? 'not-yet' : 'not-needed' }
      }) }),
      'patchguard:waiting': () => remaining.map((id) => ({
        groupId: 'dir:' + id, label: id, entryId: id, setAsideAt: '2026-12-08T10:05:00.000Z',
        state: 'not-curseforge' as const, updatedAt: null
      })),
      'autofix:undo-run': () => ({ status: 'done', entries: [sampleJournalEntry({ id: remaining.shift()! })] })
    })
    const card = await screen.findByTestId('patch-day-step-set-aside')
    const undo = () => within(card).getByRole('button', { name: PATCH_DAY_COPY.undoAllButton })
    expect(undo()).toHaveAccessibleDescription(/most recent group/)
    await user.dblClick(undo())
    expect(card).toHaveTextContent('An earlier group is still set aside')
    expect(card).not.toHaveTextContent(PATCH_DAY_COPY.undoAllDoneDetail)
    expect(api.calls.filter((c) => c.channel === 'autofix:undo-run')).toHaveLength(1)
    undo().focus()
    await user.keyboard('{Enter}')
    expect(card).toHaveTextContent(PATCH_DAY_COPY.undoAllDoneTitle)
    expect(card).not.toHaveTextContent('An earlier group is still set aside')
    expect(api.calls.filter((c) => c.channel === 'autofix:undo-run').map((c) => c.req)).toEqual([
      { runId: 'new' }, { runId: 'old' }
    ])
  })

  it('checks the displayed run again before undoing if a replacement arrived without a focus change', async () => {
    const user = userEvent.setup()
    let replaced = false
    const api = renderChecklist(sampleScan(), {
      'patchday:state': () => pdState({
        steps: makeSteps({
          'saves-copied': { state: 'done' },
          'set-aside': { state: 'done', runId: replaced ? null : 'run-1' }
        })
      }),
      'patchguard:waiting': [{
        groupId: 'dir:ui', label: 'UI Cheats', entryId: 'manual', setAsideAt: '2026-12-08T10:05:00.000Z',
        state: 'not-curseforge', updatedAt: null
      }]
    })
    const undo = await screen.findByRole('button', { name: PATCH_DAY_COPY.undoAllButton })
    replaced = true
    await user.click(undo)
    expect(api.calls.filter((c) => c.channel === 'autofix:undo-run')).toHaveLength(0)
    expect(screen.queryByText(PATCH_DAY_COPY.undoAllButton)).not.toBeInTheDocument()
    expect(screen.getByTestId('patch-day-step-set-aside')).toHaveTextContent('Show details')
  })

  it('drops the previous run notice and Undo after clearing its last old copy', async () => {
    const user = userEvent.setup()
    const scan = sampleScan()
    let stage: 'before' | 'aside' | 'cleared' = 'before'
    const api = renderChecklist(scan, {
      'patchday:state': () => pdState({ steps: makeSteps({
        'saves-copied': { state: 'done' },
        'set-aside': { state: stage === 'before' ? 'not-yet' : 'done', runId: stage === 'aside' ? 'run-1' : null }
      }) }),
      'patchday:set-aside-preview': { ok: true, value: makePreview([makeRow()]) },
      'patchday:set-aside': () => {
        stage = 'aside'
        return { ok: true, run: { status: 'done', runId: 'run-1', issue: 'after-update',
          entries: [sampleJournalEntry()], skippedNotes: [], scan } }
      },
      'patchguard:waiting': () => stage === 'aside' ? [{
        entryId: 'old-1', groupId: 'cf:1001', label: 'UI Cheats Extension', state: 'back-in-mods',
        setAsideAt: '2026-12-08T10:05:00.000Z', updatedAt: '2026-12-08T10:06:00.000Z'
      }] : [],
      'patchguard:clear-holding': () => {
        stage = 'cleared'
        return { kind: 'done' }
      }
    })
    await user.click(await screen.findByRole('button', { name: 'Set aside 1 mod' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Set aside' }))
    await user.click(await screen.findByRole('button', { name: 'Clear the old copy' }))
    await user.click(await screen.findByRole('button', { name: 'Yes, clear old copy' }))
    await waitFor(() => expect(screen.queryByText('Clear the old copy')).not.toBeInTheDocument())
    expect(screen.queryByText(PATCH_DAY_COPY.undoAllButton)).not.toBeInTheDocument()
    expect(screen.queryByText(PATCH_DAY_COPY.setAsideDoneDetail)).not.toBeInTheDocument()
    expect(api.calls.filter((c) => c.channel === 'patchguard:clear-holding')).toHaveLength(1)
  })

  it('sends one skip while a reply is pending and explains a refusal', async () => {
    const user = userEvent.setup()
    let refuse!: () => void
    const pending = new Promise<void>((resolve) => { refuse = resolve })
    const api = renderChecklist(sampleScan(), {
      'patchday:ack': async () => {
        await pending
        return { ok: false, refusal: { why: 'out-of-date' } }
      }
    })
    const skip = await screen.findByRole('button', { name: PATCH_DAY_COPY.skipStepButton })
    await user.dblClick(skip)
    expect(skip).toBeDisabled()
    expect(api.calls.filter((c) => c.channel === 'patchday:ack')).toHaveLength(1)
    await act(async () => { refuse() })
    expect(screen.getByTestId('patch-day-step-caches-cleared')).toHaveTextContent(PATCH_DAY_COPY.finishRefused)
    expect(skip).toBeEnabled()
  })

  it('closes the Play prompt if progress refreshes with a blocked step', async () => {
    const user = userEvent.setup()
    let blocked = false
    const api = renderChecklist(sampleScan(), {
      'patchday:state': () => blocked
        ? pdState({ steps: makeSteps({ played: { state: 'blocked', blockedBy: 'saves-copied' } }) })
        : pdState(),
      'savecopies:make': { kind: 'refused', why: 'no-folder' }
    })
    await user.click(await screen.findByRole('button', { name: "I'm ready, let's play" }))
    expect(await screen.findByTestId('patch-day-play-cache-prompt')).toBeInTheDocument()
    blocked = true
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(screen.queryByTestId('patch-day-play-cache-prompt')).not.toBeInTheDocument()
    expect(api.calls.filter((c) => c.channel === 'patchguard:play')).toHaveLength(0)
  })

  it('keeps a failed update link notice with the note even when steps are collapsed', async () => {
    const user = userEvent.setup()
    const api = renderChecklist(sampleScan(), {
      'patchday:state': pdState({
        episode: { ...pdState().episode!, closedAt: '2026-12-08T12:00:00.000Z' },
        note: { versionPrefix: '1.131', kind: 'heads-up', title: 'Patch news', body: 'Check your mods.', hasSource: true }
      }),
      'patchday:open-page': 'refused'
    })
    await user.click(await screen.findByRole('button', { name: PATCH_DAY_COPY.updateNoteSourceButton }))
    expect(screen.getByTestId('patch-day-update-note')).toHaveTextContent(PATCH_DAY_COPY.openPageRefused)
    expect(api.calls.filter((c) => c.channel === 'patchday:open-page')).toHaveLength(1)
  })

  it('shows load failure with Try again when patchday:state rejects', async () => {
    const user = userEvent.setup()
    let fail = true
    const api = renderChecklist(sampleScan(), {
      'patchday:state': () => {
        if (fail) return Promise.reject(new Error('boom'))
        return pdState()
      }
    })

    expect(await screen.findByText(PATCH_DAY_COPY.loadFailedTitle)).toBeInTheDocument()
    fail = false
    await user.click(screen.getByRole('button', { name: PATCH_DAY_COPY.tryAgainButton }))
    expect(await screen.findByTestId('patch-day-rail')).toBeInTheDocument()
    expect(api.calls.filter((c) => c.channel === 'patchday:state')).toHaveLength(2)
  })

  it('renders no-game phase with check-up CTA and finished phase with collapsible steps', async () => {
    const user = userEvent.setup()
    renderChecklist(null, {
      'patchday:state': pdState({ gameVersion: null, episode: null })
    })
    expect(await screen.findByTestId('patch-day-phase-line')).toHaveTextContent(
      "We couldn't find The Sims 4 on this PC."
    )
    expect(within(screen.getByTestId('patch-day-rail')).queryAllByRole('button')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: /Jump to step/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Run a check-up' }))
    expect(screen.getByTestId('route')).toHaveTextContent('check-up')

    cleanup()

    renderChecklist(sampleScan(), {
      'patchday:state': pdState({
        episode: {
          fromVersion: '1.130.60.1030',
          toVersion: '1.131.15.1020',
          noticedAt: '2026-12-08T10:00:00.000Z',
          closedAt: '2026-12-08T12:00:00.000Z'
        },
        steps: makeSteps({
          'saves-copied': { state: 'done', at: '2026-12-08T10:05:00.000Z' },
          'set-aside': { state: 'done', at: '2026-12-08T10:06:00.000Z' },
          'caches-cleared': { state: 'done', at: '2026-12-08T10:07:00.000Z' },
          played: { state: 'done', at: '2026-12-08T10:10:00.000Z' },
          'put-back': { state: 'not-needed', at: null }
        })
      })
    })
    expect(await screen.findByTestId('patch-day-phase-line')).toHaveTextContent(
      'Patch Day is done for game version 1.131.15.1020.'
    )
    expect(screen.queryByTestId('patch-day-step-saves-copied')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: PATCH_DAY_COPY.showStepsButton }))
    expect(screen.getByTestId('patch-day-step-saves-copied')).toBeInTheDocument()
  })

  it('renders wait-for-ea update note as plain text, opens its source via patchday:open-page, and drops step 2 pre-ticks', async () => {
    const user = userEvent.setup()
    const scan = sampleScan()
    const api = renderChecklist(scan, {
      'patchday:state': pdState({
        note: {
          versionPrefix: '1.131',
          kind: 'wait-for-ea',
          title: 'This update has a problem in the game itself',
          body: 'Players see <b>loading loops</b> even with no mods.',
          hasSource: true
        }
      }),
      'patchday:set-aside-preview': {
        ok: true,
        value: makePreview([makeRow({ preTicked: true })], scan.id)
      },
      'patchday:open-page': 'opened'
    })

    const noteBanner = await screen.findByTestId('patch-day-update-note')
    expect(noteBanner).toHaveTextContent('Players see <b>loading loops</b> even with no mods.')
    expect(noteBanner).toHaveTextContent(PATCH_DAY_COPY.waitForEaTail)

    expect(screen.getByRole('button', { name: /Jump to step 3/ })).toBeVisible()
    // Pre-ticks dropped when wait-for-ea is active, and hold line is visible
    expect(await screen.findByTestId('patch-day-game-bug-hold')).toBeInTheDocument()
    const checkbox = screen.getByRole('checkbox', { name: 'Set aside UI Cheats Extension' })
    expect(checkbox).not.toBeChecked()

    // Rail marks caches-cleared (not set-aside) as Next
    expect(within(screen.getByTestId('patch-day-rail-set-aside')).queryByText('Next')).not.toBeInTheDocument()
    expect(within(screen.getByTestId('patch-day-rail-caches-cleared')).getByText('Next')).toBeInTheDocument()

    // Source link uses patchday:open-page { which: 'update-note' }
    await user.click(screen.getByRole('button', { name: PATCH_DAY_COPY.updateNoteSourceButton }))
    expect(api.calls.filter((c) => c.channel === 'patchday:open-page')).toEqual([
      { channel: 'patchday:open-page', req: { which: 'update-note' } }
    ])
  })

  it('auto-runs Step 1 save copy when active and not-yet, and reloads state when it settles', async () => {
    const copy: SaveCopy = {
      id: '20261208-100500-sc01',
      at: '2026-12-08T10:05:00.000Z',
      reason: 'game-updated',
      gameVersion: '1.131.15.1020',
      saves: [],
      trayFiles: 2,
      bytes: 1_000_000,
      status: 'checked'
    }
    let copied = false
    const api = renderChecklist(sampleScan(), {
      'patchday:state': () =>
        pdState({
          steps: makeSteps({
            'saves-copied': { state: copied ? 'done' : 'not-yet', at: copied ? copy.at : null },
            played: { state: copied ? 'not-yet' : 'blocked', blockedBy: copied ? null : 'saves-copied' }
          })
        }),
      'savecopies:make': () => {
        copied = true
        return { kind: 'done', copy }
      }
    })

    expect(await screen.findByText('Your saves and households are backed up.')).toBeInTheDocument()
    expect(api.calls.filter((c) => c.channel === 'savecopies:make')).toEqual([
      { channel: 'savecopies:make', req: { reason: 'game-updated' } }
    ])
    await waitFor(() => expect(api.calls.filter((c) => c.channel === 'patchday:state').length).toBeGreaterThanOrEqual(2))
  })

  it('runs Step 2 set-aside confirmation with general line + removalRisk, narrows stepIds, and supports Undo all via autofix:undo-run', async () => {
    const user = userEvent.setup()
    const scan = sampleScan()
    const rows = [
      makeRow({
        stepId: 'step-ui',
        groupId: 'cf:1001',
        label: 'UI Cheats Extension',
        reason: 'broken-for-this-version',
        preTicked: true,
        removalRisk: {
          note: 'Wait until your Sims are off a custom career before saving without this.',
          hasSource: true
        },
        canOpen: ['catalog', 'curseforge', 'removal-source']
      }),
      makeRow({
        stepId: 'step-mccc',
        groupId: 'cf:1002',
        label: 'MC Command Center',
        reason: 'usually-needs-update',
        preTicked: false,
        removalRisk: null,
        canOpen: ['catalog']
      }),
      makeRow({
        stepId: 'step-unknown',
        groupId: 'dir:custom',
        label: 'Mystery Script',
        reason: 'no-note',
        preTicked: false,
        removalRisk: null,
        canOpen: []
      })
    ]
    let runIdOnState: string | null = null
    const api = renderChecklist(scan, {
      'patchday:state': () =>
        pdState({
          steps: makeSteps({
            'saves-copied': { state: 'done', at: '2026-12-08T10:05:00.000Z' },
            'set-aside': {
              state: runIdOnState ? 'done' : 'not-yet',
              at: runIdOnState ? '2026-12-08T10:06:00.000Z' : null,
              runId: runIdOnState
            }
          })
        }),
      'patchday:set-aside-preview': { ok: true, value: makePreview(rows, scan.id) },
      'patchday:set-aside': () => {
        runIdOnState = 'run-pd-1'
        return {
          ok: true,
          run: {
            status: 'done',
            runId: 'run-pd-1',
            issue: 'after-update',
            entries: [sampleJournalEntry({ id: 'e-1', groupId: 'cf:1001' }), sampleJournalEntry({ id: 'e-2', groupId: 'cf:1002' })],
            skippedNotes: [],
            scan
          }
        }
      },
      'autofix:undo-run': () => {
        runIdOnState = null
        return { status: 'done', entries: [sampleJournalEntry({ id: 'e-1', folderPath: scan.folder.path })] }
      },
      'patchday:open-page': 'opened'
    })

    // Only broken-for-this-version is pre-ticked
    const uiBox = await screen.findByRole('checkbox', { name: 'Set aside UI Cheats Extension' })
    const mcccBox = screen.getByRole('checkbox', { name: 'Set aside MC Command Center' })
    const unkBox = screen.getByRole('checkbox', { name: 'Set aside Mystery Script' })
    expect(uiBox).toBeChecked()
    expect(mcccBox).not.toBeChecked()
    expect(unkBox).not.toBeChecked()
    expect(screen.getByRole('button', { name: 'Set aside 1 mod' })).toBeEnabled()

    // Open row page via frozen channel (no URL anywhere in req)
    await user.click(screen.getByRole('button', { name: 'CurseForge page' }))
    expect(api.calls.filter((c) => c.channel === 'patchday:open-page')).toEqual([
      { channel: 'patchday:open-page', req: { which: 'curseforge', scanId: scan.id, groupId: 'cf:1001' } }
    ])
    expect(JSON.stringify(api.calls)).not.toContain('http')

    // Tick MCCC too -> 2 mods selected
    await user.click(mcccBox)
    await user.click(screen.getByRole('button', { name: 'Set aside 2 mods' }))

    // Confirmation dialog shows required general line AND per-mod removalRisk warning
    const dialog = await screen.findByTestId('patch-day-set-aside-confirm')
    expect(dialog).toHaveTextContent(PATCH_DAY_COPY.setAsideGeneral)
    expect(dialog).toHaveTextContent(
      'UI Cheats Extension: Wait until your Sims are off a custom career before saving without this.'
    )

    // Cancel sends nothing
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(api.calls.filter((c) => c.channel === 'patchday:set-aside')).toHaveLength(0)

    // Reopen and confirm
    await user.click(screen.getByRole('button', { name: 'Set aside 2 mods' }))
    const dialog2 = await screen.findByTestId('patch-day-set-aside-confirm')
    await user.click(within(dialog2).getByRole('button', { name: 'Set aside' }))

    await waitFor(() => {
      expect(api.calls.filter((c) => c.channel === 'patchday:set-aside')).toEqual([
        {
          channel: 'patchday:set-aside',
          req: { scanId: scan.id, planId: 'plan-patch-1', stepIds: ['step-ui', 'step-mccc'] }
        }
      ])
    })

    // Done alert shows Undo all -> calls autofix:undo-run { runId }
    const doneAlert = await screen.findByTestId('patch-day-set-aside-done')
    expect(doneAlert).toHaveTextContent('Set aside 2 mods')
    await user.click(within(doneAlert).getByRole('button', { name: 'Undo all' }))

    await waitFor(() => {
      expect(api.calls.filter((c) => c.channel === 'autofix:undo-run')).toEqual([
        { channel: 'autofix:undo-run', req: { runId: 'run-pd-1' } }
      ])
    })
    expect(await screen.findByText(PATCH_DAY_COPY.undoAllDoneTitle)).toBeInTheDocument()
  })

  it('sends patchday:ack skip-set-aside when she clicks I looked, keep them', async () => {
    const user = userEvent.setup()
    const scan = sampleScan()
    const skippedState = pdState({
      steps: makeSteps({
        'saves-copied': { state: 'done', at: '2026-12-08T10:05:00.000Z' },
        'set-aside': { state: 'skipped', at: '2026-12-08T10:06:00.000Z' }
      })
    })
    const api = renderChecklist(scan, {
      'patchday:set-aside-preview': { ok: true, value: makePreview([makeRow()], scan.id) },
      'patchday:ack': { ok: true, value: skippedState }
    })

    await user.click(await screen.findByRole('button', { name: PATCH_DAY_COPY.keepThemButton }))
    expect(api.calls.filter((c) => c.channel === 'patchday:ack')).toEqual([
      { channel: 'patchday:ack', req: { ack: 'skip-set-aside' } }
    ])
    expect(await screen.findByText(PATCH_DAY_COPY.setAsideSkippedDetail)).toBeInTheDocument()
  })

  it('clears caches via fix:apply finding route after confirmation, and supports skip-caches ack', async () => {
    const user = userEvent.setup()
    const scan = sampleScan()
    let cleared = false
    const api = renderChecklist(scan, {
      'patchday:state': () =>
        pdState({
          steps: makeSteps({
            'saves-copied': { state: 'done', at: '2026-12-08T10:05:00.000Z' },
            'set-aside': { state: 'done', at: '2026-12-08T10:06:00.000Z' },
            'caches-cleared': { state: cleared ? 'done' : 'not-yet', at: cleared ? '2026-12-08T10:07:00.000Z' : null }
          })
        }),
      'fix:apply': (req: FixCall) => {
        if (req.via === 'finding' && req.fix === 'clear-caches') {
          cleared = true
          return { status: 'done', entry: sampleJournalEntry({ action: 'clear-caches' }) }
        }
        throw new Error('unexpected fix')
      }
    })

    const cacheCard = await screen.findByTestId('patch-day-step-caches-cleared')
    await user.click(within(cacheCard).getByRole('button', { name: PATCH_DAY_COPY.cacheButton }))

    const confirm = await screen.findByTestId('patch-day-cache-confirm')
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }))
    expect(api.calls.filter((c) => c.channel === 'fix:apply')).toHaveLength(0)

    await user.click(within(cacheCard).getByRole('button', { name: PATCH_DAY_COPY.cacheButton }))
    const confirm2 = await screen.findByTestId('patch-day-cache-confirm')
    await user.click(within(confirm2).getByRole('button', { name: PATCH_DAY_COPY.cacheButton }))

    await waitFor(() => {
      expect(api.calls.filter((c) => c.channel === 'fix:apply')).toEqual([
        { channel: 'fix:apply', req: { via: 'finding', findingId: 'stale-thumbnail-cache', fix: 'clear-caches' } }
      ])
    })

    // Also verify skip-caches ack on a fresh mount
    cleanup()
    const skipApi = renderChecklist(scan, {
      'patchday:ack': {
        ok: true,
        value: pdState({
          steps: makeSteps({
            'saves-copied': { state: 'done', at: '2026-12-08T10:05:00.000Z' },
            'caches-cleared': { state: 'skipped', at: '2026-12-08T10:07:00.000Z' }
          })
        })
      }
    })
    const cacheCard2 = await screen.findByTestId('patch-day-step-caches-cleared')
    await user.click(within(cacheCard2).getByRole('button', { name: PATCH_DAY_COPY.skipStepButton }))
    expect(skipApi.calls.filter((c) => c.channel === 'patchday:ack')).toEqual([
      { channel: 'patchday:ack', req: { ack: 'skip-caches' } }
    ])
    expect(skipApi.calls.filter((c) => c.channel === 'patchguard:watch')).toHaveLength(1)
  })

  it('Step 4 prompts when caches are stale, plays without patchguard:seen, and finishes with all-done ack', async () => {
    const user = userEvent.setup()
    const scan = sampleScan()
    const finished = pdState({
      episode: {
        fromVersion: '1.130.60.1030',
        toVersion: '1.131.15.1020',
        noticedAt: '2026-12-08T10:00:00.000Z',
        closedAt: '2026-12-08T11:00:00.000Z'
      }
    })
    const api = renderChecklist(scan, {
      'patchguard:play': { kind: 'started' },
      'patchday:ack': { ok: true, value: finished }
    })

    const playCard = await screen.findByTestId('patch-day-step-played')
    await user.click(within(playCard).getByRole('button', { name: "I'm ready, let's play" }))

    // Caches are still not-yet -> prompt appears
    const prompt = await screen.findByTestId('patch-day-play-cache-prompt')
    await user.click(within(prompt).getByRole('button', { name: PATCH_DAY_COPY.playAnywayButton }))

    await waitFor(() => {
      expect(api.calls.filter((c) => c.channel === 'patchguard:play')).toEqual([
        { channel: 'patchguard:play', req: { ignoreUpdate: true } }
      ])
    })
    expect(api.calls.filter((c) => c.channel === 'patchguard:seen')).toHaveLength(0)
    expect(api.calls.filter((c) => c.channel === 'fix:apply')).toHaveLength(0)
    expect(api.calls.filter((c) => c.channel === 'playsets:mods-off')).toHaveLength(0)

    // "All good, I'm done" sends patchday:ack { ack: 'all-done' }
    const loadWatch = vi.spyOn(getPatchGuardStore(api), 'loadWatch')
    await user.click(screen.getByRole('button', { name: PATCH_DAY_COPY.allDoneButton }))
    expect(api.calls.filter((c) => c.channel === 'patchday:ack')).toEqual([
      { channel: 'patchday:ack', req: { ack: 'all-done' } }
    ])
    expect(loadWatch).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('keeps the current update watch when the all-done acknowledgement is refused', async () => {
    const user = userEvent.setup()
    const api = renderChecklist(sampleScan(), {
      'patchday:ack': { ok: false, refusal: { why: 'no-episode' } }
    })

    await user.click(await screen.findByRole('button', { name: PATCH_DAY_COPY.allDoneButton }))
    expect(await screen.findByText(PATCH_DAY_COPY.finishRefused)).toBeInTheDocument()
    expect(api.calls.filter((c) => c.channel === 'patchguard:watch')).toHaveLength(1)
  })

  it('Step 5 renders waiting rows, CurseForge lag note, and Turn all N back on for updated rows only', async () => {
    const user = userEvent.setup()
    let waitingList: WaitingOnMod[] = [
      {
        groupId: 'cf:2001',
        label: 'Mod Alpha',
        entryId: 'e-a',
        setAsideAt: '2026-12-08T10:00:00.000Z',
        state: 'updated',
        updatedAt: '2026-12-08T12:00:00.000Z'
      },
      {
        groupId: 'cf:2002',
        label: 'Mod Beta',
        entryId: 'e-b',
        setAsideAt: '2026-12-08T10:00:00.000Z',
        state: 'updated',
        updatedAt: '2026-12-08T12:05:00.000Z'
      },
      {
        groupId: 'cf:2003',
        label: 'Mod Gamma',
        entryId: 'e-c',
        setAsideAt: '2026-12-08T10:00:00.000Z',
        state: 'waiting',
        updatedAt: null
      }
    ]

    const api = renderChecklist(sampleScan(), {
      'patchguard:waiting': () => [...waitingList],
      'fix:apply': (req: FixCall) => {
        if (req.via === 'group' && req.fix === 'enable-group') {
          waitingList = waitingList.filter((m) => m.groupId !== req.groupId)
          return { status: 'done', entry: sampleJournalEntry({ groupId: req.groupId }) }
        }
        throw new Error('unexpected fix')
      }
    })

    expect(await screen.findByTestId('patch-day-cf-lag-note')).toHaveTextContent(PATCH_DAY_COPY.curseForgeLagNote)
    await user.click(screen.getByRole('button', { name: 'Turn all 2 back on' }))

    await waitFor(() => {
      expect(api.calls.filter((c) => c.channel === 'fix:apply')).toEqual([
        { channel: 'fix:apply', req: { via: 'group', fix: 'enable-group', groupId: 'cf:2001' } },
        { channel: 'fix:apply', req: { via: 'group', fix: 'enable-group', groupId: 'cf:2002' } }
      ])
    })
    await waitFor(() => expect(screen.queryByText('Mod Alpha')).not.toBeInTheDocument())
    expect(screen.getByText('Mod Gamma')).toBeInTheDocument()
  })

  it('covers Clear and play, Step 3 game-running refusal, open-page refused, blocked Play, idle save copy button, and empty Put back', async () => {
    const user = userEvent.setup()
    const scan = sampleScan()
    const api = renderChecklist(scan, {
      'patchday:state': pdState({
        steps: makeSteps({
          'saves-copied': { state: 'done', at: '2026-12-08T10:05:00.000Z' },
          'caches-cleared': { state: 'not-yet' },
          played: { state: 'not-yet' }
        })
      }),
      'patchday:set-aside-preview': { ok: true, value: makePreview([makeRow()], scan.id) },
      'patchday:open-page': 'refused',
      'fix:apply': { status: 'done', entry: sampleJournalEntry({ action: 'clear-caches' }) },
      'patchguard:play': { kind: 'started' }
    })

    // Empty waiting list shows calm empty message
    expect(await screen.findByText(PATCH_DAY_COPY.putBackNothing)).toBeInTheDocument()

    // Open page refused shows calm warning
    await user.click(await screen.findByRole('button', { name: "Creator's page" }))
    expect(await screen.findByText(PATCH_DAY_COPY.openPageRefused)).toBeInTheDocument()

    // Clear and play runs fix:apply clear-caches then patchguard:play
    const playCard = screen.getByTestId('patch-day-step-played')
    await user.click(within(playCard).getByRole('button', { name: "I'm ready, let's play" }))
    const prompt = await screen.findByTestId('patch-day-play-cache-prompt')
    await user.click(within(prompt).getByRole('button', { name: PATCH_DAY_COPY.clearAndPlayButton }))

    await waitFor(() => {
      expect(api.calls.filter((c) => c.channel === 'fix:apply')).toEqual([
        { channel: 'fix:apply', req: { via: 'finding', findingId: 'stale-thumbnail-cache', fix: 'clear-caches' } }
      ])
      expect(api.calls.filter((c) => c.channel === 'patchguard:play')).toEqual([
        { channel: 'patchguard:play', req: { ignoreUpdate: true } }
      ])
    })
    expect(api.calls.filter((c) => c.channel === 'playsets:mods-off')).toHaveLength(0)

    cleanup()

    // Blocked Play + idle Copy my saves now + Step 3 game-running refusal + no-scan Step 2 check-up card
    const api2 = renderChecklist(null, {
      'patchday:state': pdState({
        episode: null,
        steps: makeSteps({
          'saves-copied': { state: 'not-yet' },
          'caches-cleared': { state: 'not-yet' },
          played: { state: 'blocked', blockedBy: 'saves-copied' }
        })
      }),
      'savecopies:make': { kind: 'refused', why: 'game-running' }
    })

    const playCard2 = await screen.findByTestId('patch-day-step-played')
    expect(within(playCard2).getByRole('button', { name: "I'm ready, let's play" })).toBeDisabled()
    expect(within(playCard2).getByText(PATCH_DAY_COPY.playBlockedBySavesLine)).toBeInTheDocument()
    expect(screen.getByText(PATCH_DAY_COPY.checkUpFirstTitle)).toBeInTheDocument()
    expect(api2.calls.filter((c) => c.channel === 'patchday:set-aside-preview')).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: PATCH_DAY_COPY.copyNowButton }))
    expect(await screen.findByText('Close The Sims 4 first')).toBeInTheDocument()
  })
})
