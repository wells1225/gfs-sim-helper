// @vitest-environment node
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  JournalEntry,
  ModGroup,
  ModStatusEntry,
  ModStatusReport,
  SaveCopy,
  Scan
} from '../../shared/model.ts'
import { PATCH_DAY_CAPS, PATCH_DAY_STEPS } from '../../shared/patchday.ts'
import { sampleScan } from '../../shared/testing/sample.ts'
import type { Host } from '../locate/host.ts'
import type { AppContext } from '../ports.ts'
import { COPY_FILE } from '../savecopies/store.ts'
import { buildAfterUpdatePlan, buildSetAsidePreview, curseForgeProjectUrl, derivePatchDayState } from './service.ts'
import { PATCH_DAY_FILE, type StoredPatchDayState } from './store.ts'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sims-helper-pd-service-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

function makeGroup(overrides: Partial<ModGroup> & { id: string; label: string }): ModGroup {
  return {
    source: 'folder',
    files: [`${overrides.label}/mod.ts4script`],
    bytes: 1024,
    hasScript: true,
    curseForge: null,
    ...overrides
  }
}

function makeReport(entries: ModStatusEntry[], gameVersion: string | null = '1.131.15.1020'): ModStatusReport {
  return {
    checkedAt: '2026-12-02T19:00:00.000Z',
    gameVersion,
    source: 'local-only',
    onlineStatus: 'idle',
    entries,
    unknownCount: entries.filter((e) => e.status === 'unknown').length,
    updateNote: null,
    catalogCheckedFor: '1.131.15.1020'
  }
}

async function writeSaveCopy(saveCopiesDir: string, copy: SaveCopy): Promise<void> {
  const dir = join(saveCopiesDir, copy.id)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, COPY_FILE), JSON.stringify(copy))
}

function makeJournalEntry(overrides: Partial<JournalEntry> & { id: string; action: JournalEntry['action']; at: string; folderPath: string }): JournalEntry {
  return {
    summary: 'test entry',
    origin: { by: 'auto-fix', runId: 'run-1', issue: 'after-update' },
    groupId: 'dir:ui',
    groupLabel: 'UI Cheats',
    hasScript: true,
    backupId: 'b-1',
    steps: [],
    status: 'done',
    undo: 'can-undo',
    undoneAt: null,
    ...overrides
  }
}

async function makeDiskFixture(options: {
  gameVersion?: string | null
  exeMtime?: Date
  gameVersionTxt?: { version: string; mtime: Date }
  thumbCacheMtime?: Date
  gameVersionJson?: { version: string; seenAt: string }
  patchDayJson?: StoredPatchDayState
  copies?: SaveCopy[]
  journal?: JournalEntry[]
  scan?: Scan | null
  now?: Date
}) {
  const root = await makeTempDir()
  const simsDir = join(root, 'Sims4')
  const installDir = join(root, 'Install')
  const stateDir = join(root, 'data', 'state')
  const saveCopiesDir = join(root, 'data', 'save-copies')
  const journalDir = join(root, 'data', 'journal')
  const holdingDir = join(root, 'data', 'holding')

  await mkdir(join(simsDir, 'Mods'), { recursive: true })
  await mkdir(join(installDir, 'Game', 'Bin'), { recursive: true })
  await mkdir(stateDir, { recursive: true })
  await mkdir(saveCopiesDir, { recursive: true })
  await mkdir(journalDir, { recursive: true })
  await mkdir(holdingDir, { recursive: true })

  await writeFile(join(simsDir, 'Options.ini'), '[options]\nmodsdisabled = 0\n')
  await writeFile(join(stateDir, 'settings.json'), JSON.stringify({ folderPath: simsDir }))

  const exePath = join(installDir, 'Game', 'Bin', 'TS4_x64.exe')
  await writeFile(exePath, 'exe')
  if (options.exeMtime) {
    await utimes(exePath, options.exeMtime, options.exeMtime)
  }

  if (options.gameVersionTxt) {
    const txtPath = join(simsDir, 'GameVersion.txt')
    await writeFile(txtPath, options.gameVersionTxt.version)
    await utimes(txtPath, options.gameVersionTxt.mtime, options.gameVersionTxt.mtime)
  }

  if (options.thumbCacheMtime) {
    const cachePath = join(simsDir, 'localthumbcache.package')
    await writeFile(cachePath, 'cache')
    await utimes(cachePath, options.thumbCacheMtime, options.thumbCacheMtime)
  }

  if (options.gameVersionJson) {
    await writeFile(
      join(stateDir, 'game-version.json'),
      JSON.stringify({ format: 1, ...options.gameVersionJson })
    )
  }

  if (options.patchDayJson) {
    await writeFile(join(stateDir, PATCH_DAY_FILE), JSON.stringify(options.patchDayJson))
  }

  for (const copy of options.copies ?? []) {
    await writeSaveCopy(saveCopiesDir, copy)
  }

  const gameVersion = options.gameVersion === undefined ? '1.131.15.1020' : options.gameVersion
  const host: Host = {
    env: {},
    documentsDir: join(root, 'Docs'),
    readRegistry: async () => (gameVersion !== null ? installDir : undefined),
    fileVersion: async () => gameVersion ?? undefined,
    listProcesses: async () => []
  }

  const journal = options.journal ?? []
  const now = options.now ?? new Date('2026-12-02T20:00:00.000Z')
  const ctx = {
    host,
    clock: { now: () => now },
    paths: {
      dataDir: join(root, 'data'),
      stateDir,
      saveCopiesDir,
      journalDir,
      holdingDir,
      curseForgeInstanceFile: null
    },
    gate: {
      async run() {
        throw new Error('derivePatchDayState must never write through the gate')
      }
    },
    safety: {
      async listJournal() {
        return journal
      }
    },
    session: {
      scan: options.scan ?? null
    },
    startupRecovery: async () => ({ status: 'finished', touched: [] })
  } as unknown as AppContext

  return { root, simsDir, installDir, stateDir, saveCopiesDir, ctx }
}

describe('curseForgeProjectUrl', () => {
  it('builds a valid CurseForge project URL only for positive safe integers', () => {
    expect(curseForgeProjectUrl(110101)).toBe('https://www.curseforge.com/projects/110101')
    for (const bad of [0, -1, 1.5, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '123', null, undefined, {}]) {
      expect(curseForgeProjectUrl(bad), String(bad)).toBeNull()
    }
  })
})

describe('buildAfterUpdatePlan and buildSetAsidePreview', () => {
  it('pre-ticks ONLY catalog entries marked broken for this exact game version and orders rows properly', () => {
    const groups: ModGroup[] = [
      makeGroup({ id: 'dir:cas', label: 'Cozy Sweater', hasScript: false, files: ['CAS/cozy.package'] }),
      makeGroup({ id: 'dir:mystery', label: 'Mystery Script', hasScript: true, files: ['Mystery/odd.ts4script'] }),
      makeGroup({
        id: 'cf:110101',
        label: 'MCCC',
        source: 'curseforge',
        hasScript: true,
        files: ['MCCC/mccc.ts4script'],
        curseForge: { addonId: 110101, fileId: 1, fileDate: '2026-12-01T10:00:00.000Z' }
      }),
      makeGroup({ id: 'dir:ui-cheats', label: 'UI Cheats', hasScript: true, files: ['UI/ui_cheats.ts4script', 'UI/ui_cheats.package'] }),
      makeGroup({ id: 'dir:stale-catalog', label: 'Stale Broken Mod', hasScript: true, files: ['Stale/mod.ts4script'] }),
      makeGroup({ id: 'dir:local-broken', label: 'Local Log Broken', hasScript: true, files: ['Local/mod.ts4script'] }),
      makeGroup({ id: 'dir:cleared-ui', label: 'Cleared UI Mod', hasScript: false, files: ['Cleared/ui.package'] })
    ]
    const scan = sampleScan({
      game: { path: 'C:\\Install', version: '1.131.15.1020', packs: [] },
      inventory: {
        modsDir: 'C:\\Sims\\Mods',
        modsDirState: 'present',
        files: [],
        groups,
        resourceCfg: { status: 'ok', maxPackageDepth: 5 },
        curseForge: { status: 'not-found' },
        skipped: []
      }
    })
    const report = makeReport([
      {
        groupId: 'dir:ui-cheats',
        label: 'UI Cheats Extension',
        knownModId: 'ui-cheats',
        category: 'ui',
        status: 'broken',
        source: 'catalog',
        note: 'Broken for 1.131.15.1020',
        checkUrl: 'https://www.patreon.com/weerbesu',
        patch: {
          checkedFor: '1.131.15.1020',
          newSinceUpdate: 'no',
          removalRisk: { note: 'Safe to remove', hasSource: true },
          canOpen: ['catalog', 'removal-source']
        }
      },
      {
        groupId: 'dir:stale-catalog',
        label: 'Stale Broken Mod',
        knownModId: 'more-columns',
        category: 'ui',
        status: 'broken',
        source: 'catalog',
        note: 'Broken for old version',
        checkUrl: 'https://www.patreon.com/weerbesu',
        patch: {
          checkedFor: '1.130.60.1030', // older version -> must NOT be preTicked!
          newSinceUpdate: 'unknown',
          removalRisk: null,
          canOpen: ['catalog']
        }
      },
      {
        groupId: 'dir:local-broken',
        label: 'Local Log Broken',
        knownModId: null,
        category: 'script',
        status: 'broken',
        source: 'local-rules', // local error log, NOT catalog -> must NOT be preTicked!
        note: 'In error log',
        checkUrl: null,
        patch: null
      },
      {
        groupId: 'cf:110101',
        label: 'MCCC',
        knownModId: 'mccc',
        category: 'script',
        status: 'not-checked',
        source: 'catalog',
        note: 'Not checked yet',
        checkUrl: 'https://deaderpool-mccc.com/',
        patch: {
          checkedFor: '1.130.60.1030',
          newSinceUpdate: 'no',
          removalRisk: null,
          canOpen: ['catalog']
        }
      },
      {
        groupId: 'dir:cleared-ui',
        label: 'Cleared UI Mod',
        knownModId: 'color-sliders',
        category: 'ui',
        status: 'cleared',
        source: 'catalog',
        note: 'Cleared for 1.131.15.1020',
        checkUrl: 'https://www.patreon.com/thepancake1',
        patch: {
          checkedFor: '1.131.15.1020',
          newSinceUpdate: 'no',
          removalRisk: null,
          canOpen: ['catalog']
        }
      }
    ])

    const { stored, preview } = buildSetAsidePreview(scan, report, 'plan-1')

    // Plain package-only CC is excluded.
    expect(preview.rows.map((r) => r.groupId)).not.toContain('dir:cas')

    // Order: broken-for-this-version, then usually-needs-update (alpha), then no-note (alpha).
    expect(preview.rows.map((r) => [r.groupId, r.reason, r.preTicked])).toEqual([
      ['dir:ui-cheats', 'broken-for-this-version', true],
      ['dir:local-broken', 'usually-needs-update', false],
      ['dir:stale-catalog', 'usually-needs-update', false],
      ['dir:cleared-ui', 'no-note', false],
      ['cf:110101', 'no-note', false],
      ['dir:mystery', 'no-note', false]
    ])

    // Removal risk & canOpen
    expect(preview.rows[0]!.removalRisk).toEqual({ note: 'Safe to remove', hasSource: true })
    expect(preview.rows[0]!.canOpen).toEqual(['catalog', 'removal-source'])
    expect(preview.rows[4]!.canOpen).toEqual(['catalog', 'curseforge'])

    // StoredAutoFixPlan invariants
    expect(stored.issue).toBe('after-update')
    expect(stored.aiConsent).toBeNull()
    expect(stored.preview.canOfferAi).toBe(false)
    expect(stored.preview.aiPreviewText).toBeNull()
    expect(stored.steps).toHaveLength(preview.rows.length)
    for (let i = 0; i < stored.steps.length; i += 1) {
      const step = stored.steps[i]!
      const row = preview.rows[i]!
      expect(step.preview.id).toBe(row.stepId)
      expect(step.preview.fix).toBe('disable-group')
      expect(step.request).toEqual({ fix: 'disable-group', groupId: row.groupId })
      expect(step.findingId).toBeNull()
      expect(step.approvedGroupFiles).not.toBeNull()
    }
    expect(stored.steps[0]!.approvedGroupFiles).toEqual(['UI/ui_cheats.ts4script', 'UI/ui_cheats.package'])

    // buildAfterUpdatePlan matches buildSetAsidePreview().stored
    expect(buildAfterUpdatePlan(scan, report, 'plan-1')).toEqual(stored)
  })

  it('caps listed rows and plan steps at PATCH_DAY_CAPS.maxRows keeping highest-priority reasons', () => {
    const groups: ModGroup[] = []
    for (let i = 0; i < PATCH_DAY_CAPS.maxRows + 25; i += 1) {
      groups.push(makeGroup({ id: `dir:script-${String(i).padStart(4, '0')}`, label: `Script ${i}` }))
    }
    groups.push(makeGroup({ id: 'dir:broken-top', label: 'Z Broken Mod' }))
    const scan = sampleScan({
      game: { path: 'C:\\Install', version: '1.131.15.1020', packs: [] },
      inventory: {
        modsDir: 'C:\\Sims\\Mods',
        modsDirState: 'present',
        files: [],
        groups,
        resourceCfg: { status: 'ok', maxPackageDepth: 5 },
        curseForge: { status: 'not-found' },
        skipped: []
      }
    })
    const report = makeReport([
      {
        groupId: 'dir:broken-top',
        label: 'Z Broken Mod',
        knownModId: 'ui-cheats',
        category: 'ui',
        status: 'broken',
        source: 'catalog',
        note: 'Broken',
        checkUrl: null,
        patch: { checkedFor: '1.131.15.1020', newSinceUpdate: 'no', removalRisk: null, canOpen: [] }
      }
    ])

    const { stored, preview } = buildSetAsidePreview(scan, report, 'plan-cap')
    expect(preview.rows).toHaveLength(PATCH_DAY_CAPS.maxRows)
    expect(stored.steps).toHaveLength(PATCH_DAY_CAPS.maxRows)
    expect(preview.plan.steps).toHaveLength(PATCH_DAY_CAPS.maxRows)
    expect(preview.rows[0]!.groupId).toBe('dir:broken-top')
    expect(preview.rows[0]!.preTicked).toBe(true)
  })
})

describe('derivePatchDayState', () => {
  it('derives all five steps cleanly on a fresh patch day without writing anything', async () => {
    const patchDate = new Date('2026-12-02T18:00:00.000Z')
    const { ctx } = await makeDiskFixture({
      exeMtime: patchDate,
      // Even if GameVersion.txt matches exeMtime (as in v011-patch-day.json), played must stay blocked/not-yet.
      gameVersionTxt: { version: '1.131.15.1020', mtime: patchDate },
      thumbCacheMtime: new Date('2026-11-20T10:00:00.000Z'),
      gameVersionJson: { version: '1.130.60.1030', seenAt: '2026-11-20T18:00:00.000Z' }
    })

    const state = await derivePatchDayState(ctx, { ready: true })
    expect(state.ready).toBe(true)
    expect(state.gameVersion).toBe('1.131.15.1020')
    expect(state.episode).toEqual({
      fromVersion: '1.130.60.1030',
      toVersion: '1.131.15.1020',
      noticedAt: '2026-12-02T18:00:00.000Z',
      closedAt: null
    })
    expect(state.steps.map((s) => [s.id, s.state, s.blockedBy])).toEqual([
      [PATCH_DAY_STEPS[0], 'not-yet', null],
      ['set-aside', 'not-yet', null],
      ['caches-cleared', 'not-yet', null],
      ['played', 'blocked', PATCH_DAY_STEPS[0]],
      ['put-back', 'not-needed', null]
    ])
  })

  it('marks step 1 done on a checked copy since noticedAt, unblocking step 4, and ticks step 4 when played', async () => {
    const patchDate = new Date('2026-12-02T18:00:00.000Z')
    const { ctx } = await makeDiskFixture({
      exeMtime: patchDate,
      gameVersionTxt: { version: '1.131.15.1020', mtime: new Date('2026-12-02T19:30:00.000Z') },
      copies: [
        {
          id: '20261202-183000-aaaa',
          at: '2026-12-02T18:30:00.000Z',
          reason: 'game-updated',
          gameVersion: '1.130.60.1030',
          saves: [],
          trayFiles: 0,
          bytes: 0,
          status: 'checked'
        }
      ]
    })

    const state = await derivePatchDayState(ctx, { ready: true })
    expect(state.steps[0]).toEqual({
      id: PATCH_DAY_STEPS[0],
      state: 'done',
      at: '2026-12-02T18:30:00.000Z',
      runId: null,
      blockedBy: null
    })
    expect(state.steps[3]).toEqual({
      id: 'played',
      state: 'done',
      at: '2026-12-02T19:30:00.000Z',
      runId: null,
      blockedBy: null
    })
  })

  it('derives step 2 from after-update auto-fix journal state and reverts to not-yet when undone', async () => {
    const patchDate = new Date('2026-12-02T18:00:00.000Z')
    const entry = makeJournalEntry({
      id: '20261202-184000-0001',
      action: 'disable-group',
      at: '2026-12-02T18:40:00.000Z',
      folderPath: '',
      origin: { by: 'auto-fix', runId: 'run-after-1', issue: 'after-update' },
      status: 'done'
    })
    const fixture = await makeDiskFixture({
      exeMtime: patchDate,
      journal: [entry]
    })
    entry.folderPath = fixture.simsDir

    const whileSetAside = await derivePatchDayState(fixture.ctx, { ready: true })
    expect(whileSetAside.steps[1]).toEqual({
      id: 'set-aside',
      state: 'done',
      at: '2026-12-02T18:40:00.000Z',
      runId: 'run-after-1',
      blockedBy: null
    })
    expect(whileSetAside.steps[4]!.state).toBe('not-yet')

    // Simulate autofix:undo-run marking every entry of the run undone
    entry.status = 'undone'
    entry.undo = 'cannot-undo'
    entry.undoneAt = '2026-12-02T18:45:00.000Z'

    const afterUndo = await derivePatchDayState(fixture.ctx, { ready: true })
    expect(afterUndo.steps[1]).toEqual({
      id: 'set-aside',
      state: 'not-yet',
      at: null,
      runId: null,
      blockedBy: null
    })
    expect(afterUndo.steps[4]!.state).toBe('not-needed')
  })

  it('detects stale cache after mod removal even when cache mtime is newer than the patch, and marks done after clear-caches', async () => {
    const patchDate = new Date('2026-12-02T18:00:00.000Z')
    const disableEntry = makeJournalEntry({
      id: '20261202-184000-0001',
      action: 'disable-group',
      at: '2026-12-02T18:40:00.000Z',
      folderPath: '',
      status: 'done'
    })
    const journal: JournalEntry[] = [disableEntry]
    const fixture = await makeDiskFixture({
      exeMtime: patchDate,
      thumbCacheMtime: new Date('2026-12-02T18:10:00.000Z'), // newer than patch, older than disableEntry!
      journal
    })
    disableEntry.folderPath = fixture.simsDir

    const stale = await derivePatchDayState(fixture.ctx, { ready: true })
    expect(stale.steps[2]!.state).toBe('not-yet')

    // Now clear-caches runs and removes localthumbcache.package
    await rm(join(fixture.simsDir, 'localthumbcache.package'))
    journal.unshift(
      makeJournalEntry({
        id: '20261202-185000-0002',
        action: 'clear-caches',
        at: '2026-12-02T18:50:00.000Z',
        folderPath: fixture.simsDir,
        origin: { by: 'fix' },
        groupId: null,
        groupLabel: null,
        hasScript: false,
        status: 'done',
        undo: 'cannot-undo'
      })
    )

    const cleared = await derivePatchDayState(fixture.ctx, { ready: true })
    expect(cleared.steps[2]).toEqual({
      id: 'caches-cleared',
      state: 'done',
      at: '2026-12-02T18:50:00.000Z',
      runId: null,
      blockedBy: null
    })
  })

  it('marks step 3 not-needed when no cache files exist on disk', async () => {
    const { ctx } = await makeDiskFixture({
      exeMtime: new Date('2026-12-02T18:00:00.000Z')
    })
    const state = await derivePatchDayState(ctx, { ready: true })
    expect(state.steps[2]!.state).toBe('not-needed')
  })

  it('keeps step 4 blocked when step 1 is not-yet even if game-version.json was marked seen', async () => {
    const { ctx } = await makeDiskFixture({
      exeMtime: new Date('2026-12-02T18:00:00.000Z'),
      gameVersionJson: { version: '1.131.15.1020', seenAt: '2026-12-02T19:00:00.000Z' }
    })
    const state = await derivePatchDayState(ctx, { ready: true })
    expect(state.steps[0]!.state).toBe('not-yet')
    expect(state.steps[3]).toEqual({
      id: 'played',
      state: 'blocked',
      at: null,
      runId: null,
      blockedBy: PATCH_DAY_STEPS[0]
    })
  })

  it('marks step 5 done once played and every set-aside mod from the episode has been put back', async () => {
    const patchDate = new Date('2026-12-02T18:00:00.000Z')
    const entry = makeJournalEntry({
      id: '20261202-184000-0001',
      action: 'disable-group',
      at: '2026-12-02T18:40:00.000Z',
      folderPath: '',
      status: 'undone',
      undo: 'cannot-undo',
      undoneAt: '2026-12-02T19:45:00.000Z'
    })
    const fixture = await makeDiskFixture({
      exeMtime: patchDate,
      gameVersionJson: { version: '1.131.15.1020', seenAt: '2026-12-02T19:15:00.000Z' },
      copies: [
        {
          id: '20261202-183000-aaaa',
          at: '2026-12-02T18:30:00.000Z',
          reason: 'game-updated',
          gameVersion: '1.130.60.1030',
          saves: [],
          trayFiles: 0,
          bytes: 0,
          status: 'checked'
        }
      ],
      journal: [entry]
    })
    entry.folderPath = fixture.simsDir

    const state = await derivePatchDayState(fixture.ctx, { ready: true })
    expect(state.steps[3]!.state).toBe('done')
    expect(state.steps[4]).toEqual({
      id: 'put-back',
      state: 'done',
      at: '2026-12-02T19:45:00.000Z',
      runId: null,
      blockedBy: null
    })
  })
})
