import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import type { CcSnapshotSummary } from '../../shared/ccinspector.ts'
import type { TownieOutcome, TowniePreview, TownieRefusal, TownieSkip } from '../../shared/ccv2.ts'
import {
  applyButtonText,
  doneResultText,
  previewSummaryText,
  spaceNeededText,
  TOWNIE_COPY,
  TOWNIE_SKIP_TEXT,
  townieFileName,
  townieProgressText,
  townieRefusalText,
  townieSkipText
} from '../../shared/copy/towniefixer.ts'
import type { Progress } from '../../shared/model.ts'
import { sampleJournalEntry } from '../../shared/testing/sample.ts'
import { ApiProvider } from '../api.tsx'
import { fakeApi } from '../testing/fake-api.ts'
import { TownieFixerCard } from './index.tsx'

const SNAP_ID = '20261206-120000-sn01'

function sampleSummary(over: Partial<CcSnapshotSummary> = {}): CcSnapshotSummary {
  return {
    snapshotId: SNAP_ID,
    scanId: 'scan-1',
    builtAt: '2026-12-06T12:00:00.000Z',
    packages: 4,
    items: 6,
    trayItems: 0,
    skipped: 0,
    truncated: false,
    health: { 'broken-package': 0, 'missing-mesh': 0, 'shared-key': 0 },
    meshCheck: { state: 'on' },
    notInTray: { state: 'on' },
    notInTrayPackages: 0,
    perf: { state: 'off', why: 'not-ready' },
    heavyPackages: 0,
    veryHeavyPackages: 0,
    ...over
  }
}

const SAMPLE_PREVIEW: TowniePreview = {
  previewId: '20261206-120001-pv01',
  snapshotId: SNAP_ID,
  files: [
    { packageId: 'p0', relPath: 'CAS/Hair/wavy_hair.package', bytes: 3 * 1024 * 1024, items: 2 },
    { packageId: 'p1', relPath: 'CAS/Tops/cozy_sweater.package', bytes: 2 * 1024 * 1024, items: 1 }
  ],
  leftAlone: [
    { packageId: 'p2', relPath: 'From Tyler - Gift/gift_hat.package', why: 'helper-folder' },
    { packageId: 'p3', relPath: 'Overrides/default_eyes.package', why: 'replaces-game-item' }
  ],
  more: true,
  bytes: 5 * 1024 * 1024
}

afterEach(() => {
  cleanup()
})

describe('towniefixer copy rules (§6 & Amendment 3)', () => {
  const BANNED = /\b(GEOM|MLOD|MODL|LRLE|RLE2|DST|DBPF|CASP|polygon buffer|vertex|LOD|index|flag|bit|hash|journal|staging)\b/i

  it('uses plain words only and contains zero banned technical terms', () => {
    const skips: TownieSkip[] = [
      'not-cas',
      'already-off',
      'helper-folder',
      'link',
      'too-big',
      'unreadable',
      'damaged',
      'unknown-layout',
      'packed-differently',
      'replaces-game-item',
      'game-files-unknown',
      'changed'
    ]
    const refusals: TownieRefusal[] = [
      { why: 'not-ready' },
      { why: 'recovering' },
      { why: 'bad-request' },
      { why: 'fifty-fifty-running' },
      { why: 'stale' },
      { why: 'busy' },
      { why: 'game-running' },
      { why: 'game-state-unknown' },
      { why: 'no-space' },
      { why: 'nothing-to-do' },
      { why: 'cancelled' },
      { why: 'stopped-put-back' },
      { why: 'fix', refusal: { why: 'fifty-fifty-running' } },
      { why: 'fix', refusal: { why: 'not-started' } },
      { why: 'fix', refusal: { why: 'out-of-date', detail: 'file-changed' } },
      { why: 'fix', refusal: { why: 'out-of-date', detail: 'no-scan' } },
      { why: 'fix', refusal: { why: 'gate', refusal: { reason: 'game-running' } } },
      { why: 'fix', refusal: { why: 'gate', refusal: { reason: 'no-verified-backup', backup: 'none' } } },
      { why: 'fix', refusal: { why: 'backup', reason: 'not-enough-space' } }
    ]
    const progressSamples: (Progress | null)[] = [
      null,
      { task: 'townie-fix', stage: 'checking', done: 1, total: 5 },
      { task: 'townie-fix', stage: 'copying', done: 2, total: 5 },
      { task: 'townie-fix', stage: 'verifying', done: 3, total: 5 },
      { task: 'backup', stage: 'copying', done: 1, total: 2 },
      { task: 'fix', stage: 'moving', done: 2, total: 4 }
    ]

    const allStrings: string[] = [
      ...Object.values(TOWNIE_COPY),
      ...skips.map((s) => townieSkipText(s)),
      ...refusals.map((r) => townieRefusalText(r)),
      ...progressSamples.map((p) => townieProgressText(p).label),
      previewSummaryText(2, 3),
      spaceNeededText(5 * 1024 * 1024),
      applyButtonText(2),
      doneResultText(1204, 212)
    ]

    for (const text of allStrings) {
      expect(text, `banned word found in: ${text}`).not.toMatch(BANNED)
    }

    expect(TOWNIE_COPY.title).toBe('Keep my custom content off townies')
    expect(TOWNIE_COPY.description).toContain('the Sims the game makes up to fill the world')
    expect(doneResultText(1204, 212)).toBe(
      'Done. 1,204 items in 212 files will no longer be given to townies. You can still pick them yourself. The app kept your original files, so you can undo this.'
    )
    expect(TOWNIE_SKIP_TEXT['helper-folder']).toContain('Tyler')
    expect(townieFileName('CAS/Hair/wavy_hair.package')).toBe('wavy_hair.package')
    expect(townieFileName('C:\\Users\\Lila\\Mods\\wavy_hair.package')).toBe('wavy_hair.package')
  })
})

describe('TownieFixerCard', () => {
  it('renders nothing while towniefix:state reports ready: false', async () => {
    const api = fakeApi({
      'towniefix:state': { ready: false, busy: false, lastEntryId: null }
    })
    const { container } = render(
      <ApiProvider value={api}>
        <TownieFixerCard summary={sampleSummary()} onChanged={async () => undefined} />
      </ApiProvider>
    )
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'towniefix:state')).toBe(true))
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing when summary is null and no outcome is shown', async () => {
    const api = fakeApi({
      'towniefix:state': { ready: true, busy: false, lastEntryId: null }
    })
    const { container } = render(
      <ApiProvider value={api}>
        <TownieFixerCard summary={null} onChanged={async () => undefined} />
      </ApiProvider>
    )
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'towniefix:state')).toBe(true))
    expect(container).toBeEmptyDOMElement()
  })

  it('runs preview -> progress -> apply, survives summary clearing to null, and supports Undo', async () => {
    const user = userEvent.setup()
    let resolveApply!: (value: TownieOutcome) => void
    const applyPromise = new Promise<TownieOutcome>((resolve) => {
      resolveApply = resolve
    })
    const entry = sampleJournalEntry({ id: '20261206-120005-tf01', action: 'townie-fix' })
    let changedCalls = 0

    const api = fakeApi({
      'towniefix:state': { ready: true, busy: false, lastEntryId: null },
      'towniefix:preview': { ok: true, value: SAMPLE_PREVIEW },
      'towniefix:apply': () => applyPromise,
      'journal:undo': { status: 'done', entry: { ...entry, status: 'undone' } }
    })

    function Harness() {
      const [summary, setSummary] = useState<CcSnapshotSummary | null>(sampleSummary())
      return (
        <ApiProvider value={api}>
          <TownieFixerCard
            summary={summary}
            onChanged={async () => {
              changedCalls += 1
              setSummary(null)
            }}
          />
        </ApiProvider>
      )
    }

    render(<Harness />)
    await screen.findByText('Keep my custom content off townies')
    await user.click(screen.getByRole('button', { name: 'See what would change' }))

    // Preview shows file basenames ONLY (never parent folders), space needed, and more waiting
    await screen.findByText('wavy_hair.package')
    expect(screen.getByText('cozy_sweater.package')).toBeInTheDocument()
    expect(screen.queryByText(/CAS\/Hair/)).toBeNull()
    expect(screen.getByText(/Needs about 10 MB of free space/)).toBeInTheDocument()
    expect(screen.getByText(/More files are waiting after this run/)).toBeInTheDocument()

    // Expand Left alone list
    await user.click(screen.getByRole('button', { name: 'Show list' }))
    expect(screen.getByText('gift_hat.package')).toBeInTheDocument()
    expect(screen.getByText(/installed by Sims Helper or sent from Tyler/)).toBeInTheDocument()
    expect(screen.getByText('default_eyes.package')).toBeInTheDocument()
    expect(screen.getByText(/changes one of the game's own items/)).toBeInTheDocument()

    // Start apply and verify progress stages + cancel hiding once swap begins
    await user.click(screen.getByRole('button', { name: 'Change 2 files' }))
    act(() => {
      api.emitProgress({ task: 'townie-fix', stage: 'checking', done: 1, total: 2 })
    })
    expect(await screen.findByText(/Checking your files \(1 of 2 files\)/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()

    act(() => {
      api.emitProgress({ task: 'townie-fix', stage: 'verifying', done: 2, total: 2 })
    })
    expect(await screen.findByText(/Double-checking updated copies \(2 of 2 files\)/)).toBeInTheDocument()

    act(() => {
      api.emitProgress({ task: 'fix', stage: 'moving', done: 0, total: 4 })
    })
    expect(await screen.findByText(/Swapping in the checked copies/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()

    // Resolve apply -> parent clears summary to null -> Done + Undo MUST stay visible!
    await act(async () => {
      resolveApply({ ok: true, status: 'done', entry, files: 2, items: 3, leftAlone: [] })
    })

    expect(
      await screen.findByText(
        'Done. 3 items in 2 files will no longer be given to townies. You can still pick them yourself. The app kept your original files, so you can undo this.'
      )
    ).toBeInTheDocument()
    expect(changedCalls).toBe(1)

    // Click Undo -> calls journal:undo and shows Put back message
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => {
      expect(api.calls.some((c) => c.channel === 'journal:undo' && (c.req as { entryId: string }).entryId === entry.id)).toBe(true)
    })
    expect(await screen.findByText(TOWNIE_COPY.undoneMessage)).toBeInTheDocument()
    expect(changedCalls).toBe(2)
  })

  it('shows plain refusal wording and supports cancel during preview', async () => {
    const user = userEvent.setup()
    let resolvePrev!: (value: { ok: false; refusal: TownieRefusal }) => void
    const prevPromise = new Promise<{ ok: false; refusal: TownieRefusal }>((r) => {
      resolvePrev = r
    })
    const api = fakeApi({
      'towniefix:state': { ready: true, busy: false, lastEntryId: null },
      'towniefix:preview': () => prevPromise,
      'towniefix:cancel': () => {
        resolvePrev({ ok: false, refusal: { why: 'cancelled' } })
        return { status: 'cancelled' }
      }
    })

    render(
      <ApiProvider value={api}>
        <TownieFixerCard summary={sampleSummary()} onChanged={async () => undefined} />
      </ApiProvider>
    )
    await screen.findByRole('button', { name: 'See what would change' })
    await user.click(screen.getByRole('button', { name: 'See what would change' }))
    await user.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(await screen.findByText('Stopped. Nothing was changed.')).toBeInTheDocument()
  })

  it('shows needs-attention banner and Undo button when apply ends needs-attention', async () => {
    const user = userEvent.setup()
    const entry = sampleJournalEntry({ id: '20261206-120006-tf02', action: 'townie-fix', status: 'needs-attention' })
    const api = fakeApi({
      'towniefix:state': { ready: true, busy: false, lastEntryId: null },
      'towniefix:preview': { ok: true, value: SAMPLE_PREVIEW },
      'towniefix:apply': { ok: true, status: 'needs-attention', entry, files: 2, items: 3, leftAlone: [] }
    })

    render(
      <ApiProvider value={api}>
        <TownieFixerCard summary={sampleSummary()} onChanged={async () => undefined} />
      </ApiProvider>
    )
    await user.click(await screen.findByRole('button', { name: 'See what would change' }))
    await user.click(await screen.findByRole('button', { name: 'Change 2 files' }))
    expect(await screen.findByText(TOWNIE_COPY.needsAttentionMessage)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()
  })
  it('keeps Done + Undo and the Put back message when the screen reload (onChanged) throws', async () => {
    const user = userEvent.setup()
    const entry = sampleJournalEntry({ id: '20261206-120007-tf03', action: 'townie-fix' })
    const api = fakeApi({
      'towniefix:state': { ready: true, busy: false, lastEntryId: null },
      'towniefix:preview': { ok: true, value: SAMPLE_PREVIEW },
      'towniefix:apply': { ok: true, status: 'done', entry, files: 2, items: 3, leftAlone: [] },
      'journal:undo': { status: 'done', entry: { ...entry, status: 'undone' } }
    })
    let changedCalls = 0
    render(
      <ApiProvider value={api}>
        <TownieFixerCard
          summary={sampleSummary()}
          onChanged={async () => {
            changedCalls += 1
            throw new Error('reload failed')
          }}
        />
      </ApiProvider>
    )
    await user.click(await screen.findByRole('button', { name: 'See what would change' }))
    await user.click(await screen.findByRole('button', { name: 'Change 2 files' }))
    await waitFor(() => expect(changedCalls).toBe(1))
    expect(screen.getByText(doneResultText(3, 2))).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()
    expect(screen.queryByText(townieRefusalText({ why: 'fix', refusal: { why: 'not-started' } }))).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(changedCalls).toBe(2))
    expect(screen.getByText(TOWNIE_COPY.undoneMessage)).toBeInTheDocument()
    expect(screen.queryByText(TOWNIE_COPY.undoFailedMessage)).toBeNull()
  })
})
