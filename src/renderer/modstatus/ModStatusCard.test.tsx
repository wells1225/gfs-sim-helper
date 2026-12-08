import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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
    expect(screen.getByText('1 not checked yet')).toBeTruthy()

    // Whole-update note renders title and body
    expect(screen.getByTestId('mod-status-update-note')).toBeTruthy()
    expect(screen.getByText('Hold off on rebuilding your Mods folder')).toBeTruthy()
    expect(screen.getByText(/Wait for EA to post a hotfix/)).toBeTruthy()

    // Per-row badges and facts
    expect(screen.getByText('Not checked for this update yet')).toBeTruthy()
    expect(screen.getByText('New version since the update')).toBeTruthy()
    expect(screen.getByText('No new version since the update. That is often fine.')).toBeTruthy()
    expect(
      screen.getByText(/Removal heads-up: Removing this mod mid-save may affect custom objects or careers\./)
    ).toBeTruthy()

    // Cleared row suppresses the "No new version since the update" line (only Basemental shows it)
    expect(screen.getAllByText('No new version since the update. That is often fine.')).toHaveLength(1)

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
