import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { toast } from 'sonner'
import { afterEach, describe, expect, it } from 'vitest'
import type { AutoFixPlanPreview, AutoFixRunOutcome, AutoFixUndoOutcome, Scan } from '../../shared/model.ts'
import { sampleJournalEntry, sampleScan } from '../../shared/testing/sample.ts'
import { ApiProvider } from '../api.tsx'
import { Toaster } from '../components/ui/sonner.tsx'
import { NavProvider } from '../nav.tsx'
import { SessionProvider, useSession } from '../session.tsx'
import { fakeApi } from '../testing/fake-api.ts'
import { AutoFixPanel } from './AutoFixPanel.tsx'
import { ExceptionVerdictCard } from './ExceptionVerdictCard.tsx'

afterEach(() => {
  toast.dismiss()
  cleanup()
})

function SessionScanProbe() {
  const { scan } = useSession()
  return <span data-testid="session-scan">{scan ? scan.id : 'none'}</span>
}

describe('AutoFixPanel', () => {
  it('shows confirm preview before changing anything, then executes and offers Undo', async () => {
    const scan = sampleScan({ symptom: 'broken-ui' })
    const preview: AutoFixPlanPreview = {
      planId: 'plan-1',
      issue: 'broken-ui',
      headline: 'Ready to fix your broken menus and buttons',
      summary: 'We will run 2 safe steps without touching your Saves or Tray.',
      steps: [
        {
          id: 'step-1',
          fix: 'disable-group',
          label: 'Set aside UI Cheats Extension',
          detail: 'Sets aside this UI mod safely.',
          undoable: true,
          source: 'deterministic',
          findingId: 'known-ui-mod:dir:uicheats',
          groupId: 'dir:uicheats'
        },
        {
          id: 'step-2',
          fix: 'clear-caches',
          label: 'Clear temporary game cache files',
          detail: 'Rebuilds automatically when you play.',
          undoable: false,
          source: 'deterministic',
          findingId: null,
          groupId: null
        }
      ],
      advisories: [],
      canOfferAi: false,
      aiUsed: false,
      aiVerdict: null,
      aiExplanation: null,
      recommendSmartFiftyFifty: false,
      prioritizedFiftyGroupIds: []
    }
    const runOutcome: AutoFixRunOutcome = {
      status: 'done',
      runId: 'run-42',
      issue: 'broken-ui',
      entries: [
        sampleJournalEntry({
          id: 'e-1',
          summary: 'Set aside UI Cheats Extension',
          origin: { by: 'auto-fix', runId: 'run-42', issue: 'broken-ui' }
        })
      ],
      skippedNotes: [],
      scan: sampleScan({ symptom: 'broken-ui', findings: [] })
    }

    const api = fakeApi({
      'autofix:preview': preview,
      'autofix:run': runOutcome,
      'autofix:undo-run': { status: 'done', entries: [] }
    })

    render(
      <ApiProvider value={api}>
        <SessionProvider initialScan={scan} initialSymptom="broken-ui">
          <NavProvider initial={{ screen: 'check-up' }}>
            <AutoFixPanel scan={scan} />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )

    fireEvent.click(screen.getByRole('button', { name: /Fix why my menus look broken/i }))
    await waitFor(() => expect(screen.getByTestId('autofix-preview')).toBeTruthy())
    expect(screen.getByText('Set aside UI Cheats Extension')).toBeTruthy()
    expect(screen.getByText('Rebuilds itself')).toBeTruthy()

    // Confirm nothing ran until she clicks "Fix this for me"
    expect(api.calls.some((c) => c.channel === 'autofix:run')).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: /Fix this for me/i }))
    await waitFor(() => expect(screen.getByTestId('autofix-done')).toBeTruthy())
    expect(api.calls.some((c) => c.channel === 'autofix:run')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: /Undo this fix/i }))
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'autofix:undo-run')).toBe(true))
  })
})

describe('AutoFixPanel: a fix that finished but could not be re-checked', () => {
  it('clears the stale check-up and tells her a fresh check-up is needed', async () => {
    const scan = { ...sampleScan({ symptom: 'closes' }), id: 'scan-before' }
    const preview: AutoFixPlanPreview = {
      planId: 'plan-9',
      issue: 'crashing',
      headline: 'Ready to fix crashing',
      summary: 'One safe step.',
      steps: [
        {
          id: 'step-1',
          fix: 'set-aside-files',
          label: 'Set aside 1 duplicate copy',
          detail: 'Moves the extra copy to holding.',
          undoable: true,
          source: 'deterministic',
          findingId: 'duplicate-files',
          groupId: null
        }
      ],
      advisories: [],
      canOfferAi: false,
      aiUsed: false,
      aiVerdict: null,
      aiExplanation: null,
      recommendSmartFiftyFifty: false,
      prioritizedFiftyGroupIds: []
    }
    const detail =
      'Your fixes finished safely, but Sims Helper could not re-check your Mods folder right away. Run a fresh check-up to see the updated list, or undo any change in History.'
    const runOutcome: AutoFixRunOutcome = {
      status: 'stopped-part-way',
      runId: 'run-9',
      issue: 'crashing',
      entries: [sampleJournalEntry({ id: 'e-9', origin: { by: 'auto-fix', runId: 'run-9', issue: 'crashing' } })],
      skippedNotes: [],
      detail,
      scan: null
    }
    const api = fakeApi({ 'autofix:preview': preview, 'autofix:run': runOutcome })

    render(
      <ApiProvider value={api}>
        <SessionProvider initialScan={scan} initialSymptom="closes">
          <NavProvider initial={{ screen: 'check-up' }}>
            <Toaster />
            <SessionScanProbe />
            <AutoFixPanel scan={scan} />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )

    expect(screen.getByTestId('session-scan').textContent).toBe('scan-before')
    fireEvent.click(screen.getByRole('button', { name: /Fix why my game is crashing/i }))
    await waitFor(() => expect(screen.getByTestId('autofix-preview')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /Fix this for me/i }))

    await waitFor(() => expect(screen.getByTestId('session-scan').textContent).toBe('none'))
    await waitFor(() => expect(screen.getByText('Fresh check-up needed')).toBeTruthy())
  })
})

describe('AutoFixPanel: she leaves the screen while a fix or undo is still running', () => {
  const panelPreview: AutoFixPlanPreview = {
    planId: 'plan-away',
    issue: 'crashing',
    headline: 'Ready to fix crashing',
    summary: 'One safe step.',
    steps: [
      {
        id: 'step-1',
        fix: 'set-aside-files',
        label: 'Set aside 1 duplicate copy',
        detail: 'Moves the extra copy to holding.',
        undoable: true,
        source: 'deterministic',
        findingId: 'duplicate-files',
        groupId: null
      }
    ],
    advisories: [],
    canOfferAi: false,
    aiUsed: false,
    aiVerdict: null,
    aiExplanation: null,
    recommendSmartFiftyFifty: false,
    prioritizedFiftyGroupIds: []
  }

  function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((r) => {
      resolve = r
    })
    return { promise, resolve }
  }

  function Switchable({ scan }: { scan: Scan }) {
    const [shown, setShown] = useState(true)
    return (
      <>
        <button type="button" onClick={() => setShown(false)}>
          Go somewhere else
        </button>
        {shown && <AutoFixPanel scan={scan} />}
      </>
    )
  }

  // Stands in for a check-up of another folder that finishes while she is away from this panel.
  function CheckFolderB() {
    const { setScan } = useSession()
    const base = sampleScan({ symptom: 'closes' })
    return (
      <button
        type="button"
        onClick={() => setScan({ ...base, id: 'scan-B', folder: { ...base.folder, path: 'D:\\Other Sims\\The Sims 4' } })}
      >
        Check folder B
      </button>
    )
  }

  // A second check-up of folder A (other slashes and casing) that looked before the run moved anything.
  function CheckFolderAAgain() {
    const { setScan } = useSession()
    const base = sampleScan({ symptom: 'closes' })
    return (
      <button
        type="button"
        onClick={() =>
          setScan({ ...base, id: 'scan-A2', folder: { ...base.folder, path: base.folder.path.replaceAll('\\', '/').toLowerCase() + '/' } })
        }
      >
        Check folder A again
      </button>
    )
  }

  function renderPanel(api: ReturnType<typeof fakeApi>, scan: Scan) {
    render(
      <ApiProvider value={api}>
        <SessionProvider initialScan={scan} initialSymptom="closes">
          <NavProvider initial={{ screen: 'check-up' }}>
            <Toaster />
            <SessionScanProbe />
            <CheckFolderB />
            <CheckFolderAAgain />
            <Switchable scan={scan} />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )
  }

  async function startRun() {
    fireEvent.click(screen.getByRole('button', { name: /Fix why my game is crashing/i }))
    await waitFor(() => expect(screen.getByTestId('autofix-preview')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /Fix this for me/i }))
  }

  const runEntries = [sampleJournalEntry({ id: 'e-away', origin: { by: 'auto-fix', runId: 'run-away', issue: 'crashing' } })]

  it('still hands the fresh check-up to the app when the run finishes', async () => {
    const scan = { ...sampleScan({ symptom: 'closes' }), id: 'scan-before' }
    const pending = deferred<AutoFixRunOutcome>()
    const api = fakeApi({ 'autofix:preview': panelPreview, 'autofix:run': () => pending.promise })
    renderPanel(api, scan)
    await startRun()
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'autofix:run')).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: 'Go somewhere else' }))
    expect(screen.queryByTestId('autofix-panel')).toBeNull()
    await act(async () => {
      pending.resolve({
        status: 'done',
        runId: 'run-away',
        issue: 'crashing',
        entries: runEntries,
        skippedNotes: [],
        scan: { ...sampleScan({ symptom: 'closes', findings: [] }), id: 'scan-after' }
      })
    })
    await waitFor(() => expect(screen.getByTestId('session-scan').textContent).toBe('scan-after'))
  })

  it('still drops the stale check-up and warns her when the run stopped with no fresh look', async () => {
    const scan = { ...sampleScan({ symptom: 'closes' }), id: 'scan-before' }
    const pending = deferred<AutoFixRunOutcome>()
    const api = fakeApi({ 'autofix:preview': panelPreview, 'autofix:run': () => pending.promise })
    renderPanel(api, scan)
    await startRun()
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'autofix:run')).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: 'Go somewhere else' }))
    await act(async () => {
      pending.resolve({
        status: 'stopped-part-way',
        runId: 'run-away',
        issue: 'crashing',
        entries: runEntries,
        skippedNotes: [],
        detail: 'Run a fresh check-up.',
        scan: null
      })
    })
    await waitFor(() => expect(screen.getByTestId('session-scan').textContent).toBe('none'))
    await waitFor(() => expect(screen.getByText('Fresh check-up needed')).toBeTruthy())
  })

  it('still hands over the fresh check-up and warns her when the run stopped part way with a fresh look', async () => {
    const scan = { ...sampleScan({ symptom: 'closes' }), id: 'scan-before' }
    const pending = deferred<AutoFixRunOutcome>()
    const api = fakeApi({ 'autofix:preview': panelPreview, 'autofix:run': () => pending.promise })
    renderPanel(api, scan)
    await startRun()
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'autofix:run')).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: 'Go somewhere else' }))
    expect(screen.queryByTestId('autofix-panel')).toBeNull()
    await act(async () => {
      pending.resolve({
        status: 'stopped-part-way',
        runId: 'run-away',
        issue: 'crashing',
        entries: runEntries,
        skippedNotes: [],
        detail: 'One step could not finish. The rest are in History.',
        scan: { ...sampleScan({ symptom: 'closes', findings: [] }), id: 'scan-partial' }
      })
    })
    await waitFor(() => expect(screen.getByTestId('session-scan').textContent).toBe('scan-partial'))
    await waitFor(() => expect(screen.getByText('Auto-fix stopped part way')).toBeTruthy())
    expect(screen.getByText('One step could not finish. The rest are in History.')).toBeTruthy()
  })

  it.each<[string, AutoFixRunOutcome]>([
    [
      'finished with a fresh look at folder A',
      {
        status: 'done',
        runId: 'run-away',
        issue: 'crashing',
        entries: runEntries,
        skippedNotes: [],
        scan: { ...sampleScan({ symptom: 'closes', findings: [] }), id: 'scan-A-after' }
      }
    ],
    [
      'stopped part way with no fresh look at folder A',
      {
        status: 'stopped-part-way',
        runId: 'run-away',
        issue: 'crashing',
        entries: runEntries,
        skippedNotes: [],
        detail: 'Run a fresh check-up.',
        scan: null
      }
    ],
    [
      'stopped part way with a fresh look at folder A',
      {
        status: 'stopped-part-way',
        runId: 'run-away',
        issue: 'crashing',
        entries: runEntries,
        skippedNotes: [],
        detail: 'One step could not finish.',
        scan: { ...sampleScan({ symptom: 'closes', findings: [] }), id: 'scan-A-partial' }
      }
    ]
  ])('keeps a newer check-up of folder B when the folder A run %s', async (_label, runOutcome) => {
    const scan = { ...sampleScan({ symptom: 'closes' }), id: 'scan-A' }
    const pending = deferred<AutoFixRunOutcome>()
    const api = fakeApi({ 'autofix:preview': panelPreview, 'autofix:run': () => pending.promise })
    renderPanel(api, scan)
    await startRun()
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'autofix:run')).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: 'Go somewhere else' }))
    fireEvent.click(screen.getByRole('button', { name: 'Check folder B' }))
    expect(screen.getByTestId('session-scan').textContent).toBe('scan-B')
    await act(async () => {
      pending.resolve(runOutcome)
    })
    expect(screen.getByTestId('session-scan').textContent).toBe('scan-B')
  })

  it.each<[string, AutoFixRunOutcome]>([
    [
      'finished',
      {
        status: 'done',
        runId: 'run-away',
        issue: 'crashing',
        entries: runEntries,
        skippedNotes: [],
        scan: { ...sampleScan({ symptom: 'closes', findings: [] }), id: 'scan-A3' }
      }
    ],
    [
      'stopped part way with a fresh look',
      {
        status: 'stopped-part-way',
        runId: 'run-away',
        issue: 'crashing',
        entries: runEntries,
        skippedNotes: [],
        detail: 'One step could not finish.',
        scan: { ...sampleScan({ symptom: 'closes', findings: [] }), id: 'scan-A3' }
      }
    ]
  ])('re-check 13: drops a second check-up of folder A taken before the move when the run %s', async (_label, runOutcome) => {
    const scan = { ...sampleScan({ symptom: 'closes' }), id: 'scan-A1' }
    const pending = deferred<AutoFixRunOutcome>()
    const api = fakeApi({ 'autofix:preview': panelPreview, 'autofix:run': () => pending.promise })
    renderPanel(api, scan)
    await startRun()
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'autofix:run')).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: 'Check folder A again' }))
    expect(screen.getByTestId('session-scan').textContent).toBe('scan-A2')
    await act(async () => {
      pending.resolve(runOutcome)
    })
    expect(screen.getByTestId('session-scan').textContent).toBe('none')
  })

  it('re-check 13: keeps a second check-up of folder A when the run changed nothing', async () => {
    const scan = { ...sampleScan({ symptom: 'closes' }), id: 'scan-A1' }
    const pending = deferred<AutoFixRunOutcome>()
    const api = fakeApi({ 'autofix:preview': panelPreview, 'autofix:run': () => pending.promise })
    renderPanel(api, scan)
    await startRun()
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'autofix:run')).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: 'Check folder A again' }))
    await act(async () => {
      pending.resolve({
        status: 'done',
        runId: 'run-away',
        issue: 'crashing',
        entries: [],
        skippedNotes: ['Skipped one step.'],
        scan: { ...sampleScan({ symptom: 'closes', findings: [] }), id: 'scan-A3' }
      })
    })
    expect(screen.getByTestId('session-scan').textContent).toBe('scan-A2')
  })

  it('re-check 13: an undo drops a second check-up of folder A taken while it ran', async () => {
    const scan = { ...sampleScan({ symptom: 'closes' }), id: 'scan-A' }
    const pending = deferred<AutoFixUndoOutcome>()
    const api = fakeApi({
      'autofix:preview': panelPreview,
      'autofix:run': {
        status: 'done',
        runId: 'run-away',
        issue: 'crashing',
        entries: runEntries,
        skippedNotes: [],
        scan: { ...sampleScan({ symptom: 'closes', findings: [] }), id: 'scan-A-after' }
      },
      'autofix:undo-run': () => pending.promise
    })
    renderPanel(api, scan)
    await startRun()
    await waitFor(() => expect(screen.getByTestId('autofix-done')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /Undo this fix/i }))
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'autofix:undo-run')).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: 'Go somewhere else' }))
    fireEvent.click(screen.getByRole('button', { name: 'Check folder A again' }))
    await act(async () => {
      pending.resolve({ status: 'done', entries: runEntries })
    })
    expect(screen.getByTestId('session-scan').textContent).toBe('none')
  })

  it('keeps a newer check-up of folder B when an undo started in folder A finishes', async () => {
    const scan = { ...sampleScan({ symptom: 'closes' }), id: 'scan-A' }
    const pending = deferred<AutoFixUndoOutcome>()
    const api = fakeApi({
      'autofix:preview': panelPreview,
      'autofix:run': {
        status: 'done',
        runId: 'run-away',
        issue: 'crashing',
        entries: runEntries,
        skippedNotes: [],
        scan: { ...sampleScan({ symptom: 'closes', findings: [] }), id: 'scan-A-after' }
      },
      'autofix:undo-run': () => pending.promise
    })
    renderPanel(api, scan)
    await startRun()
    await waitFor(() => expect(screen.getByTestId('autofix-done')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /Undo this fix/i }))
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'autofix:undo-run')).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: 'Go somewhere else' }))
    fireEvent.click(screen.getByRole('button', { name: 'Check folder B' }))
    await act(async () => {
      pending.resolve({ status: 'done', entries: runEntries })
    })
    expect(screen.getByTestId('session-scan').textContent).toBe('scan-B')
  })

  it.each<[string, AutoFixUndoOutcome, string, boolean]>([
    ['a full undo', { status: 'done', entries: runEntries }, 'Auto-fix undone', true],
    ['a full undo, staying on the screen', { status: 'done', entries: runEntries }, 'Auto-fix undone', false],
    [
      'an undo that stopped part way after putting a step back',
      { status: 'stopped-part-way', entries: runEntries, detail: 'One step could not be undone.' },
      'Undo stopped part way',
      true
    ],
    [
      'an undo that stopped part way, staying on the screen',
      { status: 'stopped-part-way', entries: runEntries, detail: 'One step could not be undone.' },
      'Undo stopped part way',
      false
    ]
  ])('still drops the stale check-up after %s', async (_label, undoOutcome, toastTitle, leave) => {
    const scan = { ...sampleScan({ symptom: 'closes' }), id: 'scan-before' }
    const pending = deferred<AutoFixUndoOutcome>()
    const api = fakeApi({
      'autofix:preview': panelPreview,
      'autofix:run': {
        status: 'done',
        runId: 'run-away',
        issue: 'crashing',
        entries: runEntries,
        skippedNotes: [],
        scan: { ...sampleScan({ symptom: 'closes', findings: [] }), id: 'scan-after' }
      },
      'autofix:undo-run': () => pending.promise
    })
    renderPanel(api, scan)
    await startRun()
    await waitFor(() => expect(screen.getByTestId('autofix-done')).toBeTruthy())
    expect(screen.getByTestId('session-scan').textContent).toBe('scan-after')
    fireEvent.click(screen.getByRole('button', { name: /Undo this fix/i }))
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'autofix:undo-run')).toBe(true))
    if (leave) fireEvent.click(screen.getByRole('button', { name: 'Go somewhere else' }))
    await act(async () => {
      pending.resolve(undoOutcome)
    })
    await waitFor(() => expect(screen.getByTestId('session-scan').textContent).toBe('none'))
    await waitFor(() => expect(screen.getByText(toastTitle)).toBeTruthy())
    if (undoOutcome.status === 'stopped-part-way') {
      expect(screen.getByText('One step could not be undone.')).toBeTruthy()
    }
  })
})

describe('AutoFixPanel: a preview that fails never leaves the last issue\'s plan to run', () => {
  it('drops the earlier preview and its "Fix this for me" button when the next issue\'s preview fails', async () => {
    const scan = sampleScan({ symptom: 'broken-ui' })
    const previewA: AutoFixPlanPreview = {
      planId: 'plan-ui',
      issue: 'broken-ui',
      headline: 'Ready to fix your broken menus and buttons',
      summary: 'One safe step.',
      steps: [
        {
          id: 'step-1',
          fix: 'disable-group',
          label: 'Set aside UI Cheats Extension',
          detail: 'Sets aside this UI mod safely.',
          undoable: true,
          source: 'deterministic',
          findingId: 'known-ui-mod:dir:uicheats',
          groupId: 'dir:uicheats'
        }
      ],
      advisories: [],
      canOfferAi: false,
      aiUsed: false,
      aiVerdict: null,
      aiExplanation: null,
      recommendSmartFiftyFifty: false,
      prioritizedFiftyGroupIds: []
    }
    const api = fakeApi({
      'autofix:preview': (req) =>
        req.issue === 'broken-ui' ? previewA : Promise.reject(new Error('preview failed'))
    })
    render(
      <ApiProvider value={api}>
        <SessionProvider initialScan={scan} initialSymptom="broken-ui">
          <NavProvider initial={{ screen: 'check-up' }}>
            <AutoFixPanel scan={scan} />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )

    fireEvent.click(screen.getByRole('button', { name: /Fix why my menus look broken/i }))
    await waitFor(() => expect(screen.getByRole('button', { name: /Fix this for me/i })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /Fix why my game is crashing/i }))
    await waitFor(() => expect(screen.getByText(/could not put a fix plan together/i)).toBeTruthy())
    expect(
      api.calls.some((c) => c.channel === 'autofix:preview' && (c.req as { issue: string }).issue === 'crashing')
    ).toBe(true)
    expect(screen.queryByRole('button', { name: /Fix this for me/i })).toBeNull()
  })
})

describe('ExceptionVerdictCard', () => {
  it('renders plain-English verdict badges including likely Sims 4 game bug', () => {
    render(
      <ExceptionVerdictCard
        verdict={{
          kind: 'likely-game-bug',
          headline: 'This looks like a Sims 4 update bug, not your mods',
          summary: 'Your logs only show base-game code and no mod files.',
          suspectGroupIds: [],
          suspectLabels: [],
          logFiles: ['lastException.txt']
        }}
      />
    )
    expect(screen.getByTestId('exception-verdict-card')).toBeTruthy()
    expect(screen.getByText('Likely a Sims 4 bug')).toBeTruthy()
    expect(screen.getByText(/This looks like a Sims 4 update bug/i)).toBeTruthy()
  })

  it('labels date-based update-mod suspects as "Worth checking for updates" rather than "Mentioned in logs"', () => {
    render(
      <ExceptionVerdictCard
        verdict={{
          kind: 'update-mod',
          headline: 'An outdated script or UI mod likely needs an update',
          summary: 'Check for updates from their creators first.',
          suspectGroupIds: ['dir:oldmod'],
          suspectLabels: ['OldMod'],
          logFiles: ['lastException.txt']
        }}
      />
    )
    expect(screen.getByText(/Worth checking for updates:/i)).toBeTruthy()
    expect(screen.queryByText(/Mentioned in logs:/i)).toBeNull()
  })
})

describe('AutoFixPanel: re-check 22, the plan is asked for the check-up on screen', () => {
  function planFor(issue: 'broken-ui'): AutoFixPlanPreview {
    return {
      planId: 'plan-b',
      issue,
      headline: 'Ready to fix your broken menus and buttons',
      summary: 'One safe step.',
      steps: [
        {
          id: 'step-1',
          fix: 'disable-group',
          label: 'Set aside UI Cheats Extension',
          detail: 'Sets aside this UI mod safely.',
          undoable: true,
          source: 'deterministic',
          findingId: 'known-ui-mod:dir:uicheats',
          groupId: 'dir:uicheats'
        }
      ],
      advisories: [],
      canOfferAi: false,
      aiUsed: false,
      aiVerdict: null,
      aiExplanation: null,
      recommendSmartFiftyFifty: false,
      prioritizedFiftyGroupIds: []
    }
  }
  const outOfDate: AutoFixPlanPreview = {
    ...planFor('broken-ui'),
    planId: '',
    headline: 'Run a fresh check-up first',
    summary: 'Your check-up changed since this screen opened. Run a fresh check-up before building a fix plan.',
    steps: []
  }

  it('sends the shown check-up id, and offers no "Fix this for me" when main holds another folder', async () => {
    const scan = { ...sampleScan({ symptom: 'broken-ui' }), id: 'scan-A' }
    const api = fakeApi({
      'autofix:preview': (req) => (req.scanId === 'scan-B' ? planFor('broken-ui') : outOfDate)
    })
    render(
      <ApiProvider value={api}>
        <SessionProvider initialScan={scan} initialSymptom="broken-ui">
          <NavProvider initial={{ screen: 'check-up' }}>
            <AutoFixPanel scan={scan} />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )

    fireEvent.click(screen.getByRole('button', { name: /Fix why my menus look broken/i }))
    await waitFor(() => expect(screen.getByText('Run a fresh check-up first')).toBeTruthy())
    const call = api.calls.find((c) => c.channel === 'autofix:preview')
    expect(call?.req).toMatchObject({ issue: 'broken-ui', scanId: 'scan-A' })
    expect(screen.queryByRole('button', { name: /Fix this for me/i })).toBeNull()
  })

  it('explains what Claude sees and who bills before Send, and lets her decline without a request', async () => {
    const scan = sampleScan({ symptom: 'broken-ui' })
    const aiPreviewText = 'Chosen issue: broken-ui\nAllowed mods: G1 Garden tools'
    const api = fakeApi({
      'autofix:preview': { ...planFor('broken-ui'), steps: [], canOfferAi: true, aiPreviewText }
    })
    render(
      <ApiProvider value={api}>
        <SessionProvider initialScan={scan}>
          <NavProvider initial={{ screen: 'check-up' }}>
            <AutoFixPanel scan={scan} />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: /Fix why my menus look broken/i }))
    fireEvent.click(await screen.findByRole('button', { name: /Review AI diagnosis/i }))
    const consent = screen.getByTestId('autofix-ai-consent')
    expect(consent).toHaveTextContent(/issue.*crash summary.*mod names.*check-up findings/i)
    expect(consent).toHaveTextContent(/game version/i)
    expect(consent).toHaveTextContent(/error log details/i)
    expect(consent).toHaveTextContent(/file names/i)
    expect(consent.querySelector('pre')?.textContent).toBe(aiPreviewText)
    expect(screen.getByRole('region', { name: /text to review/i })).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Send to AI diagnosis' })).toHaveAccessibleDescription(
      /Claude.*Anthropic.*bills.*API.*separately.*ChatGPT/i
    )
    fireEvent.click(screen.getByRole('button', { name: /don't send/i }))
    expect(screen.queryByTestId('autofix-ai-consent')).toBeNull()
    expect(screen.getByRole('button', { name: /review AI diagnosis/i })).toHaveFocus()
    expect(api.calls.filter((c) => c.channel === 'autofix:preview').map((c) => c.req)).toEqual([
      expect.objectContaining({ useAi: false })
    ])
  })

  it('prevents same-tick double clicks from firing duplicate paid AI previews or autofix runs', async () => {
    const scan = { ...sampleScan({ symptom: 'broken-ui' }), id: 'scan-B' }
    let resolveAi!: (v: AutoFixPlanPreview) => void
    let resolveRun!: (v: AutoFixRunOutcome) => void
    const aiOffer: AutoFixPlanPreview = {
      ...planFor('broken-ui'),
      canOfferAi: true,
      aiPreviewText: 'Redacted diagnosis summary'
    }
    const api = fakeApi({
      'autofix:preview': (req) => {
        if (req.useAi) {
          return new Promise((resolve) => {
            resolveAi = resolve
          })
        }
        return aiOffer
      },
      'autofix:run': () =>
        new Promise((resolve) => {
          resolveRun = resolve
        })
    })
    render(
      <ApiProvider value={api}>
        <SessionProvider initialScan={scan} initialSymptom="broken-ui">
          <NavProvider initial={{ screen: 'check-up' }}>
            <AutoFixPanel scan={scan} />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )

    fireEvent.click(screen.getByRole('button', { name: /Fix why my menus look broken/i }))
    await waitFor(() => expect(screen.getByRole('button', { name: /Fix this for me/i })).toBeTruthy())

    // Open AI consent and double-click Send to AI diagnosis in the same tick.
    const askAiBtn = screen.getByRole('button', { name: /Review AI diagnosis/i })
    fireEvent.click(askAiBtn)
    const sendAiBtn = await screen.findByRole('button', { name: /Send to AI diagnosis/i })
    await act(async () => {
      sendAiBtn.click()
      sendAiBtn.click()
    })
    expect(
      api.calls.filter((c) => c.channel === 'autofix:preview' && (c.req as { useAi?: boolean }).useAi)
    ).toHaveLength(1)

    await act(async () => {
      resolveAi({ ...aiOffer, aiUsed: true })
    })
    const runBtn = await screen.findByRole('button', { name: /Fix this for me/i })
    await act(async () => {
      runBtn.click()
      runBtn.click()
    })
    expect(api.calls.filter((c) => c.channel === 'autofix:run')).toHaveLength(1)

    await act(async () => {
      resolveRun({
        status: 'done',
        runId: 'r-1',
        issue: 'broken-ui',
        entries: [],
        skippedNotes: [],
        scan
      })
    })
  })
})
