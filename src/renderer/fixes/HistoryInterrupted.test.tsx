import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, describe, expect, it } from 'vitest'
import type { FixRefusal, JournalEntry } from '../../shared/model.ts'
import { sampleJournalEntry } from '../../shared/testing/sample.ts'
import { ApiProvider } from '../api.tsx'
import { Toaster } from '../components/ui/sonner.tsx'
import { NavProvider } from '../nav.tsx'
import { SessionProvider } from '../session.tsx'
import { fakeApi, type FakeApiAnswers } from '../testing/fake-api.ts'
import { HistoryScreen } from './HistoryScreen.tsx'

afterEach(() => {
  toast.dismiss()
  cleanup()
})

const origin = { by: 'auto-fix', runId: 'interrupted-run', issue: 'crashing' } as const
const interrupted = sampleJournalEntry({ id: 'cut-off', origin, status: 'in-progress', summary: 'Set aside Hair' })
const finished = ['Shoes', 'Hats', 'Dresses'].map((name) =>
  sampleJournalEntry({ id: name, origin, summary: `Set aside ${name}` })
)
const undone = (entry: JournalEntry): JournalEntry => ({ ...entry, status: 'undone' })

function showHistory(entries: JournalEntry[], answers: FakeApiAnswers = {}) {
  const api = fakeApi({ 'journal:list': entries, ...answers })
  render(
    <ApiProvider value={api}>
      <SessionProvider>
        <NavProvider initial={{ screen: 'history' }}>
          <HistoryScreen />
          <Toaster />
        </NavProvider>
      </SessionProvider>
    </ApiProvider>
  )
  return api
}

describe('individual Undo guidance for a guided fix', () => {
  const broken = sampleJournalEntry({
    id: 'old', action: 'disable-group', groupId: 'old', origin: undefined, summary: 'C:/Private/old'
  })
  const steps = finished.slice(0, 2)
  const collision = sampleJournalEntry({ id: origin.runId, summary: 'A different change' })
  const other = sampleJournalEntry({ id: 'other', origin: { ...origin, runId: 'other-run' } })

  it('points to individual Undo only in cards with readable, undoable steps', async () => {
    const cache = { ...other, action: 'clear-caches', undo: 'cannot-undo' } as const
    const mixedCache = { ...cache, id: 'mixed-cache', origin }
    showHistory([broken, ...steps, mixedCache, cache, undone({ ...other, id: 'back' })])
    const button = await screen.findByRole('button', { name: 'Undo this fix' })
    const card = button.closest<HTMLElement>('[data-slot="card"]')!
    expect(card).toHaveTextContent(/Show details, then Undo beside/i)
    expect(screen.getAllByText(/Show details, then Undo beside/i)).toHaveLength(1)
    fireEvent.click(within(card).getByRole('button', { name: 'Show details' }))
    expect(card).toHaveTextContent(/Undo beside one step at a time/i)
    expect(card).toHaveTextContent(/where available/i)
    expect(card).toHaveTextContent("Can't be undone")
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(2)
  })

  it.each(['not-started', 'unexpected'])('opens just the failed fix on %s and lets her undo both steps', async (failure) => {
    const api = showHistory([...(failure === 'not-started' ? [broken] : []), ...steps, other, collision], {
      'autofix:undo-run': () => {
        if (failure === 'unexpected') throw new Error('C:/Private/old')
        return { status: 'refused', refusal: { why: 'not-started' } }
      },
      'journal:undo': ({ entryId }) => ({ status: 'done', entry: undone(steps.find((e) => e.id === entryId)!) })
    })
    const button = (await screen.findAllByRole('button', { name: 'Undo this fix' }))[0]!
    const card = within(button.closest<HTMLElement>('[data-slot="card"]')!)
    fireEvent.click(button)
    expect(await card.findByRole('button', { name: 'Hide details' })).toBeVisible()
    expect(screen.getAllByRole('button', { name: 'Show details' })).toHaveLength(1)
    const error = screen.getByText(/couldn’t undo all the steps at once/i).closest('[role="alert"]')!
    expect(error).toHaveTextContent(/Undo beside/i)
    expect(card.getByText(/Undo beside one step at a time/i)).toBeVisible()
    expect(screen.getByRole('main')).not.toHaveTextContent(/private|just as they were/i)
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(api.calls.filter((c) => c.channel === 'journal:undo')).toHaveLength(0)
    for (const step of steps) {
      const row = within(document.getElementById(`history-entry-${step.id}`)!)
      fireEvent.click(row.getByRole('button', { name: 'Undo' }))
      expect(await row.findByText('Undone')).toBeVisible()
    }
    expect(api.calls.filter((c) => c.channel === 'journal:undo')).toEqual(
      steps.map(({ id }) => ({ channel: 'journal:undo', req: { entryId: id } }))
    )
    expect(card.queryByText(/Undo beside/i)).toBeNull()
    expect(screen.queryByText(/couldn’t undo all the steps at once/i)).toBeNull()
  })

  it.each<[FixRefusal, RegExp]>([
    [{ why: 'gate', refusal: { reason: 'game-running' } }, /Save and close the game/i],
    [{ why: 'gate', refusal: { reason: 'no-verified-backup', backup: 'none' } }, /verified safety copy is needed/i],
    [{ why: 'out-of-date', detail: 'file-changed' }, /Run a fresh check-up first/i]
  ])('keeps the specific refusal and never retries a colliding entry ID for %j', async (refusal, message) => {
    showHistory([broken, ...steps, interrupted, collision], { 'autofix:undo-run': { status: 'refused', refusal } })
    fireEvent.click(await screen.findByRole('button', { name: 'Undo this fix' }))
    expect(await screen.findByText(message)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Hide details' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(screen.queryByText(/Undo beside/i)).toBeNull()
  })
})

describe('History after an interrupted guided fix', () => {
  it('reports only the three restored steps and keeps individual Undo available for the fourth', async () => {
    const api = showHistory([...finished, interrupted], {
      'autofix:undo-run': { status: 'done', entries: finished.map(undone) },
      'journal:undo': { status: 'done', entry: undone(interrupted) }
    })
    const history = within(screen.getByRole('main'))
    const groupUndo = await history.findByRole('button', { name: 'Undo this fix' })
    fireEvent.click(groupUndo)
    await waitFor(() => expect(groupUndo).not.toBeInTheDocument())
    expect(api.calls.filter((call) => call.channel === 'autofix:undo-run')).toEqual([
      { channel: 'autofix:undo-run', req: { runId: origin.runId } }
    ])
    expect(await screen.findByText('3 steps undone')).toBeVisible()
    expect(screen.queryByText(/Auto-fix undone|put everything back/i)).toBeNull()
    expect(history.queryByText('Undone')).toBeNull()
    expect(history.getByText(/Show details, then Undo/i)).toBeVisible()

    fireEvent.click(history.getByRole('button', { name: 'Show details' }))
    const step = within(document.getElementById('history-entry-cut-off')!)
    expect(step.getByText('Needs attention')).toBeVisible()
    expect(
      history.getByText(/save and close The Sims 4, then choose Undo beside each step marked Needs attention/i)
    ).toBeVisible()
    fireEvent.click(step.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(history.queryByText('Needs attention')).toBeNull())
    expect(api.calls.filter((call) => call.channel === 'journal:undo')).toEqual([
      { channel: 'journal:undo', req: { entryId: interrupted.id } }
    ])
    expect(history.queryByText(/interrupted step/i)).toBeNull()
    expect(history.queryByText(/each step marked Needs attention/i)).toBeNull()
    expect(history.getAllByText('Undone')).toHaveLength(5) // Four individual steps and the run.
  })

  it('points straight to Show details when only interrupted steps remain', async () => {
    const api = showHistory([interrupted, { ...interrupted, id: 'other', summary: 'Set aside Clothes' }])
    await screen.findByText('Guided auto-fix')
    expect(screen.queryByRole('button', { name: 'Undo this fix' })).toBeNull()
    expect(screen.getByText(/Show details, then Undo beside each step marked Needs attention/i)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Show details' }))
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(2)
    for (const id of ['cut-off', 'other']) {
      const step = within(document.getElementById(`history-entry-${id}`)!)
      expect(step.getByText('Needs attention')).toBeVisible()
      expect(step.getByRole('button', { name: 'Undo' })).toBeEnabled()
    }
    expect(api.calls.some((call) => call.channel === 'autofix:undo-run' || call.channel === 'journal:undo')).toBe(false)
  })

  it('keeps needs-attention eligible for grouped Undo without offering Undo for a cache clear', async () => {
    const retry = { ...finished[0]!, status: 'needs-attention' } as const
    const cache = sampleJournalEntry({
      id: 'cache', origin, action: 'clear-caches', undo: 'cannot-undo', status: 'in-progress'
    })
    showHistory([retry, cache], { 'autofix:undo-run': { status: 'done', entries: [undone(retry)] } })
    fireEvent.click(await screen.findByRole('button', { name: 'Undo this fix' }))
    expect(await screen.findByText('1 step undone')).toBeVisible()
    expect(screen.queryByText(/Show details, then Undo/i)).toBeNull()
    expect(screen.queryByText('Undone')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show details' }))
    expect(screen.getByText("Can't be undone")).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })
})
