import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, describe, expect, it } from 'vitest'
import type { AutoFixUndoOutcome, FixOutcome, JournalEntry } from '../../shared/model.ts'
import { sampleJournalEntry, sampleScan } from '../../shared/testing/sample.ts'
import { ApiProvider } from '../api.tsx'
import { Toaster } from '../components/ui/sonner.tsx'
import { NavProvider } from '../nav.tsx'
import { SessionProvider, useSession } from '../session.tsx'
import { fakeApi } from '../testing/fake-api.ts'
import { HistoryScreen } from './HistoryScreen.tsx'

afterEach(() => {
  toast.dismiss()
  cleanup()
})

function SessionScanProbe() {
  const { scan } = useSession()
  return <span data-testid="session-scan">{scan ? scan.id : 'none'}</span>
}

const origin = { by: 'auto-fix' as const, runId: 'run-h', issue: 'crashing' as const }
const runEntries: JournalEntry[] = [
  sampleJournalEntry({ id: 'h-1', summary: 'Set aside 1 duplicate copy', origin, undo: 'can-undo', status: 'done' }),
  sampleJournalEntry({ id: 'h-2', summary: 'Set aside Hair', origin, undo: 'can-undo', status: 'done', at: '2026-11-24T12:05:00.000Z' })
]
const undoneOne = { ...runEntries[1]!, status: 'undone' as const }

describe('HistoryScreen: undoing a guided fix run', () => {
  it.each<[string, AutoFixUndoOutcome]>([
    ['a full undo', { status: 'done', entries: runEntries.map((e) => ({ ...e, status: 'undone' as const })) }],
    ['an undo that stopped part way after putting a step back', { status: 'stopped-part-way', entries: [undoneOne], detail: 'part' }]
  ])('drops the check-up taken before %s', async (_label, outcome) => {
    const api = fakeApi({ 'journal:list': runEntries, 'autofix:undo-run': outcome })
    render(
      <ApiProvider value={api}>
        <SessionProvider initialScan={{ ...sampleScan(), id: 'scan-before' }}>
          <NavProvider initial={{ screen: 'history' }}>
            <Toaster />
            <SessionScanProbe />
            <HistoryScreen />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )
    const undo = await screen.findByRole('button', { name: /Undo this fix/i })
    expect(screen.getByTestId('session-scan').textContent).toBe('scan-before')
    fireEvent.click(undo)
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'autofix:undo-run')).toBe(true))
    await waitFor(() => expect(screen.getByTestId('session-scan').textContent).toBe('none'))
  })

  it('keeps the check-up when nothing was put back', async () => {
    const api = fakeApi({
      'journal:list': runEntries,
      'autofix:undo-run': { status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } }
    })
    render(
      <ApiProvider value={api}>
        <SessionProvider initialScan={{ ...sampleScan(), id: 'scan-before' }}>
          <NavProvider initial={{ screen: 'history' }}>
            <SessionScanProbe />
            <HistoryScreen />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )
    fireEvent.click(await screen.findByRole('button', { name: /Undo this fix/i }))
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'autofix:undo-run')).toBe(true))
    await waitFor(() => expect(screen.queryByRole('button', { name: /Undoing/i })).toBeNull())
    expect(screen.getByTestId('session-scan').textContent).toBe('scan-before')
  })
})

describe('HistoryScreen: undoing one step of a guided fix run (re-check 7)', () => {
  const stepOutcomes: [string, FixOutcome][] = [
    ['done', { status: 'done', entry: undoneOne }],
    ['stopped-part-way', { status: 'stopped-part-way', entry: runEntries[1]!, detail: 'part' }]
  ]

  function renderHistory(api: ReturnType<typeof fakeApi>, showHistory: boolean) {
    return (
      <ApiProvider value={api}>
        <SessionProvider initialScan={{ ...sampleScan(), id: 'scan-before' }}>
          <NavProvider initial={{ screen: 'history' }}>
            <SessionScanProbe />
            {showHistory && <HistoryScreen />}
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )
  }

  it.each(stepOutcomes)('drops the check-up when one step undo answers %s', async (_label, outcome) => {
    const api = fakeApi({ 'journal:list': runEntries, 'journal:undo': outcome })
    render(renderHistory(api, true))
    fireEvent.click(await screen.findByRole('button', { name: /Show details/i }))
    const stepUndo = screen.getAllByRole('button', { name: /^Undo$/ })[0]!
    fireEvent.click(stepUndo)
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'journal:undo')).toBe(true))
    await waitFor(() => expect(screen.getByTestId('session-scan').textContent).toBe('none'))
  })

  it.each(stepOutcomes)('drops the check-up even when History closed before the step undo answered %s', async (_label, outcome) => {
    let answer: (o: FixOutcome) => void = () => {}
    const pending = new Promise<FixOutcome>((resolve) => {
      answer = resolve
    })
    const api = fakeApi({ 'journal:list': runEntries, 'journal:undo': () => pending })
    const view = render(renderHistory(api, true))
    fireEvent.click(await screen.findByRole('button', { name: /Show details/i }))
    fireEvent.click(screen.getAllByRole('button', { name: /^Undo$/ })[0]!)
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'journal:undo')).toBe(true))
    view.rerender(renderHistory(api, false))
    expect(screen.getByTestId('session-scan').textContent).toBe('scan-before')
    await act(async () => {
      answer(outcome)
      await pending
    })
    await waitFor(() => expect(screen.getByTestId('session-scan').textContent).toBe('none'))
  })
})

describe('HistoryScreen: an undo of folder A keeps a newer check-up of folder B (re-check 13)', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((r) => {
      resolve = r
    })
    return { promise, resolve }
  }

  function CheckFolderB() {
    const { setScan } = useSession()
    const base = sampleScan()
    return (
      <button
        type="button"
        onClick={() => setScan({ ...base, id: 'scan-B', folder: { ...base.folder, path: 'D:\\Other Sims\\The Sims 4' } })}
      >
        Check folder B
      </button>
    )
  }

  function CheckFolderAAgain() {
    const { setScan } = useSession()
    const base = sampleScan()
    return (
      <button
        type="button"
        onClick={() =>
          setScan({ ...base, id: 'scan-A2', folder: { ...base.folder, path: base.folder.path.replaceAll('\\', '/').toUpperCase() + '/' } })
        }
      >
        Check folder A again
      </button>
    )
  }

  function view(api: ReturnType<typeof fakeApi>, showHistory: boolean) {
    return (
      <ApiProvider value={api}>
        <SessionProvider initialScan={{ ...sampleScan(), id: 'scan-A' }}>
          <NavProvider initial={{ screen: 'history' }}>
            <SessionScanProbe />
            <CheckFolderB />
            <CheckFolderAAgain />
            {showHistory && <HistoryScreen />}
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )
  }

  const cases: [string, string, string][] = [
    ['folder B', 'Check folder B', 'scan-B'],
    ['a second look at folder A', 'Check folder A again', 'none']
  ]

  describe.each(cases)('then %s', (_label, button, expected) => {
    it.each<[string, FixOutcome]>([
      ['done', { status: 'done', entry: undoneOne }],
      ['stopped-part-way', { status: 'stopped-part-way', entry: runEntries[1]!, detail: 'part' }]
    ])('single-step undo answering %s', async (_l, outcome) => {
      const pending = deferred<FixOutcome>()
      const api = fakeApi({ 'journal:list': runEntries, 'journal:undo': () => pending.promise })
      const r = render(view(api, true))
      fireEvent.click(await screen.findByRole('button', { name: /Show details/i }))
      fireEvent.click(screen.getAllByRole('button', { name: /^Undo$/ })[0]!)
      await waitFor(() => expect(api.calls.some((c) => c.channel === 'journal:undo')).toBe(true))
      r.rerender(view(api, false))
      fireEvent.click(screen.getByRole('button', { name: button }))
      await act(async () => {
        pending.resolve(outcome)
        await pending.promise
      })
      expect(screen.getByTestId('session-scan').textContent).toBe(expected)
    })

    it.each<[string, AutoFixUndoOutcome]>([
      ['done', { status: 'done', entries: runEntries.map((e) => ({ ...e, status: 'undone' as const })) }],
      ['stopped-part-way', { status: 'stopped-part-way', entries: [undoneOne], detail: 'part' }]
    ])('grouped undo answering %s', async (_l, outcome) => {
      const pending = deferred<AutoFixUndoOutcome>()
      const api = fakeApi({ 'journal:list': runEntries, 'autofix:undo-run': () => pending.promise })
      const r = render(view(api, true))
      fireEvent.click(await screen.findByRole('button', { name: /Undo this fix/i }))
      await waitFor(() => expect(api.calls.some((c) => c.channel === 'autofix:undo-run')).toBe(true))
      r.rerender(view(api, false))
      fireEvent.click(screen.getByRole('button', { name: button }))
      await act(async () => {
        pending.resolve(outcome)
        await pending.promise
      })
      expect(screen.getByTestId('session-scan').textContent).toBe(expected)
    })
  })

  it('guards against same-tick double clicks on single and grouped undo', async () => {
    const pendingSingle = deferred<FixOutcome>()
    const api = fakeApi({
      'journal:list': runEntries,
      'journal:undo': () => pendingSingle.promise
    })
    render(view(api, true))
    fireEvent.click(await screen.findByRole('button', { name: /Show details/i }))
    const undoBtn = screen.getAllByRole('button', { name: /^Undo$/ })[0]!
    await act(async () => {
      undoBtn.click()
      undoBtn.click()
    })
    expect(api.calls.filter((c) => c.channel === 'journal:undo')).toHaveLength(1)
    await act(async () => {
      pendingSingle.resolve({ status: 'done', entry: undoneOne })
      await pendingSingle.promise
    })
  })
})
