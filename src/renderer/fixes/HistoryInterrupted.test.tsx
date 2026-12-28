import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, describe, expect, it } from 'vitest'
import type { JournalEntry } from '../../shared/model.ts'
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
