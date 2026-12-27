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
