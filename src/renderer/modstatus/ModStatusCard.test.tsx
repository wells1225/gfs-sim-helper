import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { ModStatusReport } from '../../shared/model.ts'
import { sampleJournalEntry, sampleScan } from '../../shared/testing/sample.ts'
import { ApiProvider } from '../api.tsx'
import { groupHistoryEntries } from '../fixes/history-groups.ts'
import { fakeApi } from '../testing/fake-api.ts'
import { ModStatusCard } from './ModStatusCard.tsx'

afterEach(() => {
  cleanup()
})

describe('ModStatusCard', () => {
  const localReport: ModStatusReport = {
    checkedAt: '2026-11-28T12:00:00.000Z',
    gameVersion: '1.129.0.1020',
    source: 'local-only',
    onlineStatus: 'idle',
    unknownCount: 1,
    updateNote: null,
    catalogCheckedFor: null,
    entries: [
      {
        groupId: 'dir:uicheats',
        label: 'UI Cheats Extension',
        knownModId: 'ui-cheats',
        category: 'ui',
        status: 'update-needed',
        source: 'local-rules',
        note: 'UI Cheats changes Live Mode menus and almost always needs an update after a Sims 4 patch.',
        checkUrl: 'https://www.patreon.com/weerbesu',
        patch: null
      },
      {
        groupId: 'dir:custom',
        label: 'Custom Script',
        knownModId: null,
        category: 'script',
        status: 'unknown',
        source: 'local-rules',
        note: 'No patch status yet.',
        checkUrl: 'https://scarletsrealm.com/the-mod-list/',
        patch: null
      }
    ]
  }

  it('shows tracked mods, opens Scarlet\'s Realm and each creator page in the browser (re-check 8)', async () => {
    const api = fakeApi({ 'modstatus:check': localReport, 'modstatus:open-link': 'opened' })
    render(
      <ApiProvider value={api}>
        <ModStatusCard scan={sampleScan()} />
      </ApiProvider>
    )

    await waitFor(() => expect(screen.getByTestId('mod-status-card')).toBeTruthy())
    expect(screen.getByText('UI Cheats Extension')).toBeTruthy()
    expect(screen.getByText('1 unknown')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Check Scarlet's Realm/i })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /Open Scarlet's Realm/i }))
    await waitFor(() =>
      expect(api.calls).toContainEqual({ channel: 'modstatus:open-link', req: { url: 'https://scarletsrealm.com/the-mod-list/' } })
    )

    fireEvent.click(screen.getAllByRole('button', { name: /Check creator/i })[0]!)
    await waitFor(() =>
      expect(api.calls).toContainEqual({ channel: 'modstatus:open-link', req: { url: 'https://www.patreon.com/weerbesu' } })
    )
    // The status itself is only ever read locally.
    expect(api.calls.filter((c) => c.channel === 'modstatus:check').every((c) => !(c.req as { includeOnline?: boolean })?.includeOnline)).toBe(true)
  })
})

describe('ModStatusCard: re-check 22, the status shown is for the check-up on screen', () => {
  const report: ModStatusReport = {
    checkedAt: '2026-11-28T12:00:00.000Z',
    gameVersion: '1.129.0.1020',
    source: 'local-only',
    onlineStatus: 'idle',
    unknownCount: 0,
    updateNote: null,
    catalogCheckedFor: null,
    entries: [
      {
        groupId: 'dir:uicheats',
        label: 'UI Cheats Extension',
        knownModId: 'ui-cheats',
        category: 'ui',
        status: 'update-needed',
        source: 'local-rules',
        note: 'Needs an update.',
        checkUrl: 'https://www.patreon.com/weerbesu',
        patch: null
      }
    ]
  }
  const empty: ModStatusReport = { ...report, gameVersion: null, entries: [] }

  it.each([
    ['comes back empty for another folder', 'empty'],
    ['fails', 'reject'],
    ['has not come back yet', 'pending']
  ])('asks with the shown scan id, and hides folder A rows once the check for scan B %s', async (_name, mode) => {
    const api = fakeApi({
      'modstatus:check': (req) => {
        if (req.scanId === 'scan-A') return report
        if (mode === 'empty') return empty
        if (mode === 'reject') return Promise.reject(new Error('check failed'))
        return new Promise<ModStatusReport>(() => {})
      }
    })
    const scanA = { ...sampleScan(), id: 'scan-A' }
    const scanB = { ...sampleScan(), id: 'scan-B' }
    const view = render(
      <ApiProvider value={api}>
        <ModStatusCard scan={scanA} />
      </ApiProvider>
    )
    await waitFor(() => expect(screen.getByText('UI Cheats Extension')).toBeTruthy())
    expect(api.calls).toContainEqual({ channel: 'modstatus:check', req: { includeOnline: false, scanId: 'scan-A' } })

    view.rerender(
      <ApiProvider value={api}>
        <ModStatusCard scan={scanB} />
      </ApiProvider>
    )
    await waitFor(() =>
      expect(api.calls.some((c) => c.channel === 'modstatus:check' && (c.req as { scanId?: string }).scanId === 'scan-B')).toBe(true)
    )
    await new Promise((r) => setTimeout(r, 0))
    expect(screen.queryByTestId('mod-status-card')).toBeNull()
    expect(screen.queryByText('UI Cheats Extension')).toBeNull()
  })
})

describe('groupHistoryEntries for auto-fix runs', () => {
  it('folds multiple entries with the same auto-fix runId into one row and tracks cache clear + undo counts', () => {
    const entries = [
      sampleJournalEntry({
        id: 'e1',
        at: '2026-11-28T12:00:01.000Z',
        action: 'turn-mods-on',
        summary: 'Turned mods and script mods back on',
        origin: { by: 'auto-fix', runId: 'run-9', issue: 'mods-not-showing' },
        undo: 'can-undo'
      }),
      sampleJournalEntry({
        id: 'e2',
        at: '2026-11-28T12:00:02.000Z',
        action: 'clear-caches',
        summary: 'Cleared 2 temporary cache items',
        origin: { by: 'auto-fix', runId: 'run-9', issue: 'mods-not-showing' },
        undo: 'cannot-undo'
      })
    ]

    const rows = groupHistoryEntries(entries)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      kind: 'auto-fix',
      runId: 'run-9',
      issue: 'mods-not-showing',
      canUndoCount: 1,
      allUndone: false,
      hasCacheClear: true
    })
  })
})

describe('ModStatusCard v2: not-checked, newSinceUpdate, removalRisk, and updateNote', () => {
  const recent: ModStatusReport['entries'][number] = {
    groupId: 'dir:lot51',
    label: 'Lot 51 Core Library',
    knownModId: 'lot51-core',
    category: 'core-library',
    status: 'updated',
    source: 'local-rules',
    note: 'Your installed copy is newer than your latest Sims 4 update.',
    checkUrl: 'https://lot51.cc/core',
    patch: { checkedFor: null, newSinceUpdate: 'yes', removalRisk: null, canOpen: ['catalog'] }
  }

  async function showReport(overrides: Partial<ModStatusReport> = {}) {
    const api = fakeApi({
      'modstatus:check': {
        checkedAt: '2026-12-03T12:00:00.000Z',
        gameVersion: '1.131.15.1020',
        source: 'local-only',
        onlineStatus: 'idle',
        unknownCount: 0,
        catalogCheckedFor: '1.130',
        updateNote: null,
        entries: [recent],
        ...overrides
      }
    })
    render(<ApiProvider value={api}><ModStatusCard scan={sampleScan()} /></ApiProvider>)
    return screen.findByTestId('mod-status-card')
  }

  it('shows a recent local file date without an all-clear on a newer game', async () => {
    const card = await showReport()
    expect(screen.getByText('1 not checked yet')).toBeVisible()
    expect(screen.getByText('Not checked for this update yet')).toBeVisible()
    expect(screen.getByText(recent.note)).toBeVisible()
    expect(screen.queryByText(/Looking good|Updated after patch|New version since/)).toBeNull()
    expect(card.querySelector('.text-severity-ok, .lucide-circle-check')).toBeNull()
  })

  it('explains conflicting age checks without losing the update warning or surrounding advice', async () => {
    const library = 'Lot 51 Core Library powers many gameplay mods — if it is outdated, dependent mods stop working.'
    const older = 'Your installed copy looks older than your latest Sims 4 update.'
    const advice = 'Its creator paused updates on November 2, 2026, so a fix for a new Sims 4 patch may not come.'
    const card = await showReport({
      gameVersion: '1.130.84.1020',
      entries: [{ ...recent, status: 'update-needed', note: `${library} ${older} ${advice}` }]
    })
    expect(screen.getByText('1 to check')).toBeVisible()
    expect(screen.getByText('Check for update')).toBeVisible()
    expect(card).toHaveTextContent(library)
    expect(card).toHaveTextContent(/looks older on this PC, but a second date check puts it on or after the game update/)
    expect(card).toHaveTextContent(advice)
    expect(card).not.toHaveTextContent(older)
    expect(card).not.toHaveTextContent(/File dated on or after|Looking good|Updated after patch/)
    expect(screen.getByRole('button', { name: 'Check creator' })).toBeVisible()
  })

  it('distinguishes a newer copy on disk from an older file date', async () => {
    await showReport({ entries: [{ ...recent, patch: { ...recent.patch!, newSinceUpdate: 'no' } }] })
    expect(screen.getByText('Not checked for this update yet')).toBeVisible()
    expect(screen.getByText(/looks newer on this PC, but its file date is before the game update/)).toBeVisible()
    expect(screen.queryByText(recent.note)).toBeNull()
  })

  it('counts a newer local copy with an older file date alongside existing unknown rows', async () => {
    const card = await showReport({
      gameVersion: '1.130.84.1020',
      unknownCount: 1,
      entries: [
        { ...recent, patch: { ...recent.patch!, newSinceUpdate: 'no' } },
        { ...recent, groupId: 'other', label: 'Other script', status: 'unknown', note: 'No patch status yet.', patch: null }
      ]
    })
    expect(screen.getAllByText('Unknown')).toHaveLength(2)
    expect(screen.getByText('2 unknown')).toBeVisible()
    expect(screen.getByText(/looks newer on this PC, but its file date is before the game update/)).toBeVisible()
    expect(screen.queryByText(recent.note)).toBeNull()
    expect(card).not.toHaveTextContent(/File dated before|Looking good|not checked yet/)
  })

  it('keeps a matching catalog verdict for a build within the checked patch', async () => {
    await showReport({
      gameVersion: '1.130.84.1020',
      entries: [{
        ...recent,
        source: 'catalog',
        note: 'A fixed version is out, and your copy is newer than the update.',
        patch: { ...recent.patch!, checkedFor: '1.130' }
      }]
    })
    expect(screen.getByText('Updated after patch')).toBeVisible()
    expect(screen.getByText('Looking good')).toBeVisible()
    expect(screen.queryByText(/not checked/i)).toBeNull()
  })

  it('keeps local warnings, unknown counts and the attention filter while marking each row once', async () => {
    const logNote = 'Mentioned in a recent Sims 4 error log.'
    await showReport({
      unknownCount: 1,
      entries: [
        recent,
        { ...recent, groupId: 'log', label: 'Named script', status: 'broken', note: logNote },
        { ...recent, groupId: 'old', label: 'Old mod', status: 'update-needed', note: 'Check the creator page.', patch: null },
        { ...recent, groupId: 'other', label: 'Other script', status: 'unknown', note: 'No patch status yet.', patch: null }
      ]
    })
    expect(screen.getByText('4 not checked yet')).toBeVisible()
    expect(screen.getByText('2 to check')).toBeVisible()
    expect(screen.getByText('1 unknown')).toBeVisible()
    const mods = screen.getByRole('list', { name: 'Tracked mods' })
    const rows = within(mods).getAllByRole('listitem')
    expect(rows).toHaveLength(4)
    for (const row of rows) {
      expect(within(row).getByText('Not checked for this update yet')).toBeVisible()
      expect(row.querySelectorAll('[data-slot="badge"]')).toHaveLength(1)
    }
    fireEvent.change(screen.getByLabelText('Show tracked mods'), { target: { value: 'attention' } })
    expect(screen.getByText('Likely broken')).toBeVisible()
    expect(screen.getByText(logNote)).toBeVisible()
    expect(screen.getByText('Check for update')).toBeVisible()
    expect(screen.queryByText(recent.label)).toBeNull()
    expect(screen.queryByText('Other script')).toBeNull()
    expect(screen.queryByText(/often fine/)).toBeNull()
  })

  it.each([[null, '1.130'], ['1.131', null], ['1.131x', '1.130'], ['1.131', '1.13x']])(
    'makes no all-clear or newer-game claim for unreadable versions (%s, %s)',
    async (gameVersion, catalogCheckedFor) => {
      const card = await showReport({ gameVersion, catalogCheckedFor })
      expect(screen.getByText(recent.note)).toBeVisible()
      expect(card).not.toHaveTextContent(/Looking good|not checked yet|Not checked for this update yet/)
      expect(card.querySelector('.text-severity-ok')).toBeNull()
    }
  )

  it('respects a more specific entry check even when the list covers this patch family', async () => {
    const cleared = {
      ...recent, status: 'cleared' as const, source: 'catalog' as const,
      note: 'Checked for this update: it works as it is.'
    }
    await showReport({
      catalogCheckedFor: '1.131',
      entries: [
        { ...cleared, patch: { ...recent.patch!, checkedFor: '1.131.14' } },
        { ...cleared, groupId: 'same', label: 'Current mod', patch: { ...recent.patch!, checkedFor: '1.131.15' } }
      ]
    })
    const stale = screen.getByText(recent.label).closest('li')!
    expect(stale).toHaveTextContent('Not checked for this update yet')
    expect(stale).not.toHaveTextContent(/Cleared|works as it is/)
    expect(screen.getByText('Current mod').closest('li')).toHaveTextContent('Cleared')
    expect(screen.getByText('1 not checked yet')).toBeVisible()
  })

  it('renders not-checked, newSinceUpdate, removalRisk warnings, and updateNote in plain language with zero raw URLs', async () => {
    const v2Report: ModStatusReport = {
      checkedAt: '2026-12-03T12:00:00.000Z',
      gameVersion: '1.131.15.1020',
      source: 'local-only',
      onlineStatus: 'idle',
      unknownCount: 0,
      catalogCheckedFor: '1.130',
      updateNote: {
        versionPrefix: '1.131',
        kind: 'wait-for-ea',
        title: 'Hold off on rebuilding your Mods folder',
        body: 'This update has a known game-side issue. Wait for EA to post a hotfix.',
        hasSource: true
      },
      entries: [
        {
          groupId: 'cf:110101',
          label: 'MC Command Center',
          knownModId: 'mccc',
          category: 'script',
          status: 'not-checked',
          source: 'catalog',
          note: 'Not checked for this update yet (last checked for 1.130). Check the creator page before using it.',
          checkUrl: 'https://deaderpool-mccc.com/',
          patch: {
            checkedFor: '1.130',
            newSinceUpdate: 'yes',
            removalRisk: null,
            canOpen: ['catalog', 'curseforge']
          }
        },
        {
          groupId: 'dir:worldmod',
          label: 'Basemental Mods',
          knownModId: 'basemental',
          category: 'script',
          status: 'update-needed',
          source: 'local-rules',
          note: 'Basemental script mods commonly need an update after major Sims 4 patches.',
          checkUrl: 'https://basementalcc.com/',
          patch: {
            checkedFor: null,
            newSinceUpdate: 'no',
            removalRisk: {
              note: 'Removing this mod mid-save may affect custom objects or careers.',
              hasSource: true
            },
            canOpen: ['catalog', 'removal-source']
          }
        },
        {
          groupId: 'dir:cleared',
          label: 'Lot 51 Core Library',
          knownModId: 'lot51-core',
          category: 'core-library',
          status: 'cleared',
          source: 'catalog',
          note: 'Checked for this update: it works as it is.',
          checkUrl: 'https://lot51.cc/core',
          patch: {
            checkedFor: '1.131',
            newSinceUpdate: 'no',
            removalRisk: null,
            canOpen: ['catalog']
          }
        }
      ]
    }

    const api = fakeApi({ 'modstatus:check': v2Report, 'modstatus:open-link': 'opened' })
    const { container } = render(
      <ApiProvider value={api}>
        <ModStatusCard scan={sampleScan()} />
      </ApiProvider>
    )

    await waitFor(() => expect(screen.getByTestId('mod-status-card')).toBeTruthy())

    // Header shows both attention count and not-checked-yet count
    expect(screen.getByText('1 to check')).toBeTruthy()
    expect(screen.getByText('3 not checked yet')).toBeTruthy()

    // Whole-update note renders title and body
    expect(screen.getByTestId('mod-status-update-note')).toBeTruthy()
    expect(screen.getByText('Hold off on rebuilding your Mods folder')).toBeTruthy()
    expect(screen.getByText(/Wait for EA to post a hotfix/)).toBeTruthy()

    // Per-row badges and facts
    expect(screen.getAllByText(/Not checked for this update yet/)).toHaveLength(3)
    expect(screen.getByText(/last checked for 1.130/i)).toBeVisible()
    expect(screen.getByText('File dated on or after the game update.')).toBeVisible()
    expect(screen.getByText('Check for update')).toBeVisible()
    expect(screen.queryByText(/often fine|works as it is/)).toBeNull()
    expect(
      screen.getByText(/Removal heads-up: Removing this mod mid-save may affect custom objects or careers\./)
    ).toBeTruthy()

    // A cleared verdict can itself supply "no", so only Basemental has evidence of an older file.
    expect(screen.getByText('File dated before the game update.')).toBeVisible()

    // Never render raw URLs in visible text
    expect(container.textContent).not.toMatch(/https?:\/\//i)
  })

  it('shows "not checked yet" in the header instead of "Looking good" when all rows are not-checked', async () => {
    const onlyNotChecked: ModStatusReport = {
      checkedAt: '2026-12-03T12:00:00.000Z',
      gameVersion: '1.131.15.1020',
      source: 'local-only',
      onlineStatus: 'idle',
      unknownCount: 0,
      catalogCheckedFor: '1.130',
      updateNote: null,
      entries: [
        {
          groupId: 'dir:mccc',
          label: 'MC Command Center',
          knownModId: 'mccc',
          category: 'script',
          status: 'not-checked',
          source: 'catalog',
          note: 'Not checked for this update yet (last checked for 1.130). Check the creator page before using it.',
          checkUrl: 'https://deaderpool-mccc.com/',
          patch: {
            checkedFor: '1.130',
            newSinceUpdate: 'unknown',
            removalRisk: null,
            canOpen: ['catalog']
          }
        }
      ]
    }
    const api = fakeApi({ 'modstatus:check': onlyNotChecked })
    render(
      <ApiProvider value={api}>
        <ModStatusCard scan={sampleScan()} />
      </ApiProvider>
    )

    await waitFor(() => expect(screen.getByTestId('mod-status-card')).toBeTruthy())
    expect(screen.getByText('1 not checked yet')).toBeTruthy()
    expect(screen.queryByText('Looking good')).toBeNull()
  })
})
