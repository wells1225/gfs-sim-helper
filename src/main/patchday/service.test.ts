// @vitest-environment node
import { link as hardLink, mkdir, mkdtemp, readFile, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateFixture, loadSpec } from '../../../scripts/fixtures/make-fixture.ts'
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
import { appPaths } from '../app-paths.ts'
import { autoFixHandlers } from '../autofix/handlers.ts'
import { fixHandlers } from '../fixes/handlers.ts'
import * as fileReads from '../fs-read.ts'
import { sha256File } from '../fs-read.ts'
import { createFixtureHost } from '../locate/fixture-host.ts'
import type { Host } from '../locate/host.ts'
import { playGame } from '../patchguard/play.ts'
import { clearHoldingEntry, listWaitingOnMods } from '../patchguard/waiting.ts'
import { markGameVersionSeen } from '../patchguard/watch.ts'
import type { AppContext } from '../ports.ts'
import { makeSaveCopy } from '../savecopies/index.ts'
import { COPY_FILE, COPY_META_FILE, listSaveCopies } from '../savecopies/store.ts'
import { scanHandlers } from '../scan/handlers.ts'
import { createContext } from '../services.ts'
import { patchDayHandlers } from './handlers.ts'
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

function checkedCopy(overrides: Partial<SaveCopy> = {}): SaveCopy {
  return {
    id: '20261202-183000-aaaa',
    at: '2026-12-02T18:30:00.000Z',
    reason: 'game-updated',
    gameVersion: '1.130.60.1030', // GameVersion.txt still names the last version played before the update.
    saves: [{
      name: 'Slot_00000002.save', bytes: 42, sha256: 'a'.repeat(64), savedAt: '2026-11-20T18:00:00.000Z'
    }],
    trayFiles: 0,
    bytes: 42,
    status: 'checked',
    ...overrides
  }
}

async function writeSaveCopy(saveCopiesDir: string, copy: SaveCopy, folderPath: string | null): Promise<void> {
  const dir = join(saveCopiesDir, copy.id)
  await mkdir(dir, { recursive: true })
  if (folderPath) await writeFile(join(dir, COPY_META_FILE), JSON.stringify({ folderPath }))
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
  const root = await realpath(await makeTempDir())
  const simsDir = join(root, 'Docs', 'Electronic Arts', 'The Sims 4')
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
    await writeSaveCopy(saveCopiesDir, copy, simsDir)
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

async function patchDayFixture() {
  const root = join(await realpath(await makeTempDir()), 'pc')
  const spec = await loadSpec(join(import.meta.dirname, '../../../scripts/fixtures/specs/v011-patch-day.json'))
  await generateFixture(spec, root)
  const player = join(root, 'Users', 'Player')
  const folder = join(root, spec.userFolders[0]!.relPath)
  const paths = appPaths({
    localAppData: join(player, 'AppData', 'Local'),
    appData: join(player, 'AppData', 'Roaming'),
    desktopDir: join(player, 'Desktop')
  })
  await mkdir(paths.desktopDir, { recursive: true })
  await writeFile(join(paths.stateDir, 'settings.json'), JSON.stringify({ folderPath: folder }))
  // Multiple real backups in a grouped Undo must have distinct timestamps, even in fast tests.
  let time = Date.parse('2026-12-02T19:00:00.000Z')
  const start = (processes: string[] = []) => createContext({
    host: createFixtureHost(root, { listProcesses: async () => [...processes] }),
    paths,
    clock: { now: () => new Date(time++) },
    safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => '' },
    emit: () => {},
    reveal: () => {}
  })
  return { ctx: start(), folder, paths, root, start }
}

async function setAsideGroup(ctx: AppContext, folder: string, count: number) {
  const check = await scanHandlers(ctx)['scan:run']({ folderPath: folder, symptom: 'broken-ui' })
  if (check.status !== 'done') throw new Error('Fixture check-up failed')
  const h = patchDayHandlers(ctx, { ready: true })
  const scanId = check.scan.id
  const preview = await h['patchday:set-aside-preview']({ scanId })
  if (!preview.ok) throw new Error('Fixture preview refused')
  const stepIds = preview.value.rows.slice(0, count).map((row) => row.stepId)
  expect(stepIds).toHaveLength(count)
  const result = await h['patchday:set-aside']({ scanId, planId: preview.value.planId, stepIds })
  if (!result.ok || result.run.status !== 'done') throw new Error('Fixture set-aside failed')
  expect(result.run.entries).toHaveLength(count)
  return result.run
}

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

  it('does not credit the real before-play backup, a failed launch or a dismissed banner as play', async () => {
    const { ctx } = await patchDayFixture()
    const read = () => derivePatchDayState(ctx, { ready: true })
    const initial = await read()
    expect(initial.episode).toMatchObject({ fromVersion: '1.130.60.1030', toVersion: '1.131.15.1020' })
    expect(initial.steps[3]!.state).toBe('blocked')
    // No game opener in the fixture. This fails after the real backup has finished.
    const result = await playGame(ctx, { ignoreUpdate: true })
    expect(await listSaveCopies(ctx.paths)).toMatchObject([{ status: 'checked', reason: 'before-play' }])
    expect(result).toEqual({ kind: 'refused', why: 'error' })
    const failed = await read()
    expect(failed.steps[0]!.state).toBe('done')
    expect(failed.steps[3]!.state).toBe('not-yet')
    await markGameVersionSeen(ctx)
    expect((await read()).steps[3]!.state).toBe('not-yet')
  })

  it('does not offer Undo over a replacement, and keeps step 2 complete after Clear the old copy', async () => {
    const { ctx, folder, paths } = await patchDayFixture()
    await ctx.startupRecovery()
    const id = '20261202-183000-f001'
    const from = join(folder, 'Mods', 'MCCC', 'mc_cmd_center.ts4script')
    const to = join(paths.holdingDir, id, 'Mods', 'MCCC', 'mc_cmd_center.ts4script')
    const replacement = await sha256File(from)
    await mkdir(dirname(to), { recursive: true })
    await writeFile(to, 'old')
    const entry = makeJournalEntry({
      id, action: 'disable-group', at: '2026-12-02T18:30:00.000Z', folderPath: folder,
      groupId: 'cf:110101', groupLabel: 'MCCC',
      steps: [{ kind: 'move', from, to, state: 'applied', bytes: 3, sha256: await sha256File(to) }]
    })
    await mkdir(paths.journalDir, { recursive: true })
    await writeFile(join(paths.journalDir, id + '.json'), JSON.stringify(entry))
    expect(await listWaitingOnMods(ctx)).toMatchObject([{ entryId: id, state: 'back-in-mods' }])
    const step = async () => (await derivePatchDayState(ctx)).steps[1]
    expect(await step()).toMatchObject({ state: 'done', runId: null })
    expect(await clearHoldingEntry(ctx, id)).toEqual({ kind: 'done' })
    expect(await listWaitingOnMods(ctx)).toEqual([])
    expect(await step()).toMatchObject({ state: 'done', runId: null })
    expect(await sha256File(from)).toBe(replacement)
  })

  it.each(['other folder', 'missing metadata', 'broken', 'old', 'future'] as const)(
    'rejects a copy with %s even alongside a matching game version file',
    async (reason) => {
      const { ctx, simsDir, root, saveCopiesDir } = await makeDiskFixture({
        exeMtime: new Date('2026-12-02T18:00:00Z'),
        gameVersionTxt: { version: '1.131.15.1020', mtime: new Date('2026-12-02T19:00:00Z') }
      })
      const copy = checkedCopy({ reason: 'before-play' })
      if (reason === 'broken') copy.status = 'broken'
      if (reason === 'old') copy.at = '2026-12-02T17:59:59.000Z'
      if (reason === 'future') copy.at = '2026-12-02T20:00:01.000Z'
      await writeSaveCopy(saveCopiesDir, copy,
        reason === 'other folder' ? join(root, 'Other') : reason === 'missing metadata' ? null : simsDir)
      const state = await derivePatchDayState(ctx, { ready: true })
      expect(state.steps[0]!.state).toBe('not-yet')
      expect(state.steps[3]!.state).toBe('blocked')
    }
  )

  it.each([
    ['1.130.60.1030', '19:00:00'],
    ['1.131.15.1020', '18:00:00'],
    ['1.131.15.1020', '18:29:59'],
    ['1.131.15.1020', '20:00:01']
  ])('requires fresh game evidence, not a seen timestamp or %s at %s', async (version, time) => {
    const { ctx } = await makeDiskFixture({
      exeMtime: new Date('2026-12-02T18:00:00Z'),
      gameVersionJson: { version: '1.131.15.1020', seenAt: '2026-12-02T19:00:00.000Z' },
      gameVersionTxt: { version, mtime: new Date(`2026-12-02T${time}Z`) },
      copies: [checkedCopy()]
    })
    expect((await derivePatchDayState(ctx)).steps[3]!.state).toBe('not-yet')
  })

  it('uses the earliest eligible backup for play evidence while displaying the newest backup', async () => {
    const { ctx, root, saveCopiesDir } = await makeDiskFixture({
      exeMtime: new Date('2026-12-02T18:00:00Z'),
      gameVersionTxt: { version: '1.131.15.1020', mtime: new Date('2026-12-02T19:00:00Z') },
      copies: [
        checkedCopy(),
        checkedCopy({ id: 'later', at: '2026-12-02T19:05:00.000Z', gameVersion: '1.131.15.1020' }),
        checkedCopy({ id: 'broken', at: '2026-12-02T19:10:00.000Z', status: 'broken', reason: 'before-play' })
      ]
    })
    await writeSaveCopy(saveCopiesDir, checkedCopy({
      id: 'other', at: '2026-12-02T19:15:00.000Z', reason: 'before-play'
    }), join(root, 'Other'))
    const state = await derivePatchDayState(ctx)
    expect(state.steps[0]).toMatchObject({ state: 'done', at: '2026-12-02T19:05:00.000Z' })
    expect(state.steps[3]).toMatchObject({ state: 'done', at: '2026-12-02T19:00:00.000Z' })
  })

  it('accepts an empty checked copy without claiming there were saves to protect', async () => {
    const { ctx, root, paths } = await patchDayFixture()
    const folder = join(root, 'New player')
    await mkdir(folder)
    await writeFile(join(folder, 'Options.ini'), '[options]')
    await writeFile(join(paths.stateDir, 'settings.json'), JSON.stringify({ folderPath: folder }))
    expect(await makeSaveCopy(ctx, folder, 'game-updated')).toMatchObject({
      kind: 'done', copy: { status: 'checked', saves: [], trayFiles: 0, gameVersion: null }
    })
    const state = await derivePatchDayState(ctx)
    expect(state.steps[0]!.state).toBe('not-needed')
    expect(state.steps[3]!.state).toBe('not-yet')
  })

  it('marks step 1 done on a checked copy since noticedAt, unblocking step 4, and ticks step 4 when played', async () => {
    const patchDate = new Date('2026-12-02T18:00:00.000Z')
    const { ctx } = await makeDiskFixture({
      exeMtime: patchDate,
      gameVersionTxt: { version: '1.131.15.1020', mtime: new Date('2026-12-02T19:30:00.000Z') },
      copies: [checkedCopy()]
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
    // safety/actions.ts preserves the original undo capability on a genuine reversal.
    expect(entry.undo).toBe('can-undo')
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

  it('keeps a settled old copy complete, with Undo only while the run still has an active change', async () => {
    const journal: JournalEntry[] = []
    const { ctx, simsDir } = await makeDiskFixture({ exeMtime: new Date('2026-12-02T18:00:00Z'), journal })
    const entry = makeJournalEntry({
      id: '20261202-184000-0001', action: 'disable-group', at: '2026-12-02T18:40:00.000Z', folderPath: simsDir,
      status: 'undone', undo: 'cannot-undo', undoneAt: '2026-12-02T19:45:00.000Z'
    })
    journal.push(entry)
    const step = async () => (await derivePatchDayState(ctx)).steps[1]
    expect(await step()).toMatchObject({ state: 'done', at: entry.at, runId: null })
    journal.push(makeJournalEntry({
      id: '20261202-184100-0002', action: 'disable-group', at: '2026-12-02T18:41:00.000Z', folderPath: simsDir
    }))
    expect(await step()).toMatchObject({ state: 'done', runId: 'run-1' })
    journal[1]!.status = 'undone'
    journal[1]!.undoneAt = '2026-12-02T19:50:00.000Z'
    expect(await step()).toMatchObject({ state: 'done', runId: null })
  })

  it('keeps Undo available for an interrupted run without claiming that step 2 finished', async () => {
    const journal: JournalEntry[] = []
    const { ctx, simsDir } = await makeDiskFixture({ exeMtime: new Date('2026-12-02T18:00:00Z'), journal })
    journal.push(makeJournalEntry({
      id: '20261202-184000-0001', action: 'disable-group', at: '2026-12-02T18:40:00.000Z', folderPath: simsDir,
      status: 'needs-attention'
    }))
    expect((await derivePatchDayState(ctx)).steps[1]).toMatchObject({ state: 'not-yet', runId: 'run-1' })
  })

  it('keeps a later skip and a usable Undo together after an interrupted run', async () => {
    const journal: JournalEntry[] = []
    const skipSetAsideAt = '2026-12-02T19:00:00.000Z'
    const { ctx, simsDir } = await makeDiskFixture({
      journal,
      patchDayJson: {
        format: 1, lastDealtWithVersion: null,
        episode: {
          fromVersion: null, toVersion: '1.131.15.1020', noticedAt: '2026-12-02T18:00:00.000Z',
          closedAt: null, acks: { skipSetAsideAt }
        }
      }
    })
    journal.push(makeJournalEntry({
      id: 'interrupted', action: 'disable-group', at: '2026-12-02T18:40:00.000Z',
      folderPath: simsDir, status: 'needs-attention'
    }))
    const state = await derivePatchDayState(ctx)
    expect(state.steps[1]).toMatchObject({ state: 'skipped', at: skipSetAsideAt, runId: 'run-1' })
    expect(state.steps[4]).toMatchObject({ state: 'blocked', blockedBy: 'set-aside' })
  })

  it.each([1, 2, 4])('routes an interrupted move %i to individual Undo when recovery found the game open', async (count) => {
    const { ctx, folder, paths, start } = await patchDayFixture()
    const run = await setAsideGroup(ctx, folder, count)
    // Recreate the journal left just after the move, before the final History write.
    const interrupted = run.entries.at(-1)!
    interrupted.status = 'in-progress'
    for (const step of interrupted.steps) step.state = 'pending'
    await writeFile(join(paths.journalDir, interrupted.id + '.json'), JSON.stringify(interrupted))

    const processes = ['TS4_x64.exe']
    const reopened = start(processes)
    expect(await reopened.startupRecovery()).toEqual({ status: 'finished', touched: [] })
    processes.pop()
    const state = () => derivePatchDayState(reopened, { ready: true })
    const pending = await state()
    expect(pending.steps[1]).toMatchObject({ runId: null, state: 'not-yet' })
    expect(pending.steps[4]).toMatchObject({ state: 'blocked', blockedBy: 'set-aside' })
    expect((await reopened.safety.listJournal()).filter((entry) => entry.status === 'done')).toHaveLength(count - 1)
    expect((await fixHandlers(reopened)['journal:undo']({ entryId: interrupted.id })).status).toBe('done')
    const after = await state()
    expect(after.steps[1]!.runId).toBe(count > 1 ? run.runId : null)
    expect(after.steps[4]!.state).toBe(count > 1 ? 'not-yet' : 'not-needed')
    if (count > 1) {
      expect((await autoFixHandlers(reopened)['autofix:undo-run']({ runId: run.runId })).status).toBe('done')
    }
    for (const entry of run.entries) {
      for (const step of entry.steps) {
        if (step.kind === 'move') expect(await sha256File(step.from)).toBe(step.sha256)
      }
    }
  })

  it('restores two real set-aside groups one at a time, newest first', async () => {
    const { ctx, folder } = await patchDayFixture()
    const earlier = await setAsideGroup(ctx, folder, 2)
    const later = await setAsideGroup(ctx, folder, 1)
    const state = () => derivePatchDayState(ctx, { ready: true })
    expect((await state()).steps[1]!.runId).toBe(later.runId)
    const undo = autoFixHandlers(ctx)['autofix:undo-run']
    expect((await undo({ runId: later.runId })).status).toBe('done')
    expect((await state()).steps[1]!.runId).toBe(earlier.runId)
    expect(await listWaitingOnMods(ctx)).toHaveLength(2)
    expect((await undo({ runId: earlier.runId })).status).toBe('done')
    expect((await state()).steps[1]!.runId).toBeNull()
    expect(await listWaitingOnMods(ctx)).toHaveLength(0)
  })

  it('keeps the older group hidden while the only entry in the newest run is in progress', async () => {
    const journal: JournalEntry[] = []
    const { ctx, simsDir } = await makeDiskFixture({ journal, exeMtime: new Date('2026-12-02T18:00:00Z') })
    journal.push(makeJournalEntry({
      id: 'new', folderPath: simsDir, action: 'disable-group', at: '2026-12-02T19:10:00.000Z',
      status: 'in-progress', origin: { by: 'auto-fix', issue: 'after-update', runId: 'latest' }
    }), makeJournalEntry({
      id: 'older', folderPath: simsDir, action: 'disable-group', at: '2026-12-02T18:40:00.000Z'
    }))
    const step = async () => (await derivePatchDayState(ctx)).steps[1]!
    expect((await step()).runId).toBeNull()
    journal[0]!.status = 'needs-attention'
    expect((await step()).runId).toBe('latest')
    journal[0]!.status = 'undone'
    expect((await step()).runId).toBe('run-1')
  })

  it.each([1, 2])('keeps step 5 blocked across restart when History Undo finds a replacement in a %i-mod run', async (count) => {
    const { ctx, folder, start } = await patchDayFixture()
    const run = await setAsideGroup(ctx, folder, count)
    const entry = run.entries[0]!
    const move = entry.steps.find((step) => step.kind === 'move')
    if (!move) throw new Error('Expected a real set-aside move')
    expect(await makeSaveCopy(ctx, folder, 'before-play')).toMatchObject({ kind: 'done', copy: { status: 'checked' } })
    const played = ctx.clock.now()
    await utimes(join(folder, 'GameVersion.txt'), played, played)
    expect((await derivePatchDayState(ctx)).steps[3]!.state).toBe('done')

    // A manual update arrived under the same name after she played.
    const original = await readFile(move.to)
    const replacement = Buffer.from(original)
    replacement[0] = replacement[0]! ^ 0xff
    await writeFile(move.from, replacement, { flag: 'wx' })
    expect(await fixHandlers(ctx)['journal:undo']({ entryId: entry.id })).toMatchObject({
      status: 'stopped-part-way', entry: { status: 'needs-attention' }
    })

    const reopened = start()
    const state = await derivePatchDayState(reopened, { ready: true })
    expect(await listWaitingOnMods(reopened)).toHaveLength(count - 1)
    expect(state.steps[1]).toMatchObject({ state: count === 1 ? 'not-yet' : 'done', runId: null })
    expect(state.steps[3]!.state).toBe('done')
    expect(await readFile(move.from)).toEqual(replacement)
    expect(await readFile(move.to)).toEqual(original)
    expect(state.steps[4]).toMatchObject({ state: 'blocked', blockedBy: 'set-aside', at: null })
  })

  it('limits put-back warnings to mod disables for this episode and folder', async () => {
    const journal: JournalEntry[] = []
    const { ctx, simsDir, root } = await makeDiskFixture({
      exeMtime: new Date('2026-12-02T18:00:00Z'),
      gameVersionTxt: { version: '1.131.15.1020', mtime: new Date('2026-12-02T19:00:00Z') },
      copies: [checkedCopy()],
      journal
    })
    const pending = makeJournalEntry({
      id: 'current', action: 'disable-group', at: '2026-12-02T18:40:00.000Z', folderPath: simsDir,
      origin: { by: 'fix' }, status: 'needs-attention'
    })
    journal.push(
      { ...pending, id: 'old', at: '2026-12-02T17:59:59.000Z' },
      { ...pending, id: 'other-folder', folderPath: join(root, 'Other') },
      { ...pending, id: 'other-action', action: 'clear-caches' },
      { ...pending, id: 'other-origin', origin: { by: 'fifty-fifty', sessionId: 'test', round: 1 } },
      { ...pending, id: 'settled', status: 'undone', undoneAt: '2026-12-02T19:15:00.000Z' }
    )
    expect((await derivePatchDayState(ctx)).steps[4]!.state).toBe('done')
    journal.push(pending)
    expect((await derivePatchDayState(ctx)).steps[4]).toMatchObject({ state: 'blocked', blockedBy: 'set-aside' })
  })

  it.each([1, 2])('checks manual replacements in a real %i-mod run, including after an interrupted Undo', async (count) => {
    const { ctx, folder } = await patchDayFixture()
    const check = await scanHandlers(ctx)['scan:run']({ folderPath: folder, symptom: 'broken-ui' })
    expect(check.status).toBe('done')
    if (check.status !== 'done') return
    const h = patchDayHandlers(ctx, { ready: true })
    const scanId = check.scan.id
    const preview = await h['patchday:set-aside-preview']({ scanId })
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    const groups = ['dir:ui_cheats', 'dir:mysterycreator'].slice(0, count)
    const stepIds = preview.value.rows.filter((row) => groups.includes(row.groupId)).map((row) => row.stepId)
    expect(stepIds).toHaveLength(count)
    const from = join(folder, 'Mods', 'UI_Cheats', 'ui_cheats_extension.package')
    const original = await readFile(from)
    const result = await h['patchday:set-aside']({ scanId, planId: preview.value.planId, stepIds })
    expect(result).toMatchObject({ ok: true, run: { status: 'done' } })
    if (!result.ok || result.run.status !== 'done') return
    const { runId } = result.run
    const undoId = async () => (await h['patchday:state'](undefined)).steps[1]!.runId
    expect(await undoId()).toBe(runId)
    const heldScan = ctx.session.scan
    ctx.session.scan = null // reopening the helper with just the selected folder
    expect(await undoId()).toBe(runId)
    ctx.session.scan = heldScan
    expect(await listWaitingOnMods(ctx)).toContainEqual(expect.objectContaining({
      groupId: 'dir:ui_cheats', state: 'not-curseforge'
    }))
    // The held check-up still shows the files gone. Recreate the exact copy, then a same-size update.
    await writeFile(from, original, { flag: 'wx' })
    expect(await undoId()).toBe(runId)
    const replacement = Buffer.alloc(original.length, 42)
    await writeFile(from, replacement)
    expect(await undoId()).toBeNull()
    // Reproduce the old UI's click directly through the real handler. No repeated Undo after that either.
    const attempt = await autoFixHandlers(ctx)['autofix:undo-run']({ runId })
    expect(attempt.status).toBe('stopped-part-way')
    expect(await ctx.safety.listJournal()).toContainEqual(expect.objectContaining({
      groupId: 'dir:ui_cheats', status: 'needs-attention'
    }))
    expect(await readFile(from)).toEqual(replacement)
    expect(await undoId()).toBeNull()
    await writeFile(from, original)
    expect(await undoId()).toBe(runId)
    expect((await autoFixHandlers(ctx)['autofix:undo-run']({ runId })).status).toBe('done')
    expect(await readFile(from)).toEqual(original)
    expect(await undoId()).toBeNull()
  })

  it('does not use a forged settings folder to probe a file outside the located Sims folders', async () => {
    const journal: JournalEntry[] = []
    const { ctx, root, simsDir } = await makeDiskFixture({ journal, exeMtime: new Date('2026-12-02T18:00:00Z') })
    const otherHost = { ...ctx.host, documentsDir: join(root, 'Different Documents') }
    // No check-up and the host cannot locate this folder, even though settings and journal agree.
    const from = join(simsDir, 'Mods', 'other.package')
    await writeFile(from, 'old')
    journal.push(makeJournalEntry({
      id: 'manual', folderPath: simsDir, action: 'disable-group', at: '2026-12-02T18:40:00.000Z',
      steps: [{ kind: 'move', from, to: 'unused', bytes: 3, sha256: await sha256File(from), state: 'applied' }]
    }))
    const hashes = vi.spyOn(fileReads, 'sha256File')
    try {
      const state = await derivePatchDayState({ ...ctx, host: otherHost })
      expect(hashes).not.toHaveBeenCalled()
      expect(state.steps[1]!.runId).toBeNull()
      expect((await derivePatchDayState(ctx)).steps[1]!.runId).toBe('run-1')
      expect(hashes).toHaveBeenCalledWith(from)
    } finally {
      hashes.mockRestore()
    }
  })

  it('never hashes an external journal path or follows a file or directory link to compare a move', async () => {
    const journal: JournalEntry[] = []
    const { ctx, root, simsDir } = await makeDiskFixture({ journal, exeMtime: new Date('2026-12-02T18:00:00Z') })
    ctx.session.scan = sampleScan({ folder: { ...sampleScan().folder, path: simsDir } })
    const outside = join(root, 'other')
    const file = join(outside, 'other.package')
    await mkdir(outside)
    await writeFile(file, 'old')
    const sha256 = await sha256File(file)
    const link = join(simsDir, 'Mods', 'link.package')
    const linkDir = join(simsDir, 'Mods', 'linked')
    // Windows requires a privilege for file symlinks. A hard link also must never be hashed.
    if (process.platform === 'win32') await hardLink(file, link)
    else await symlink(file, link)
    await symlink(outside, linkDir, 'junction')
    const hashes = vi.spyOn(fileReads, 'sha256File')
    try {
      for (const from of [file, link, join(linkDir, 'other.package')]) {
        journal[0] = makeJournalEntry({
          id: 'manual', folderPath: simsDir, action: 'disable-group', at: '2026-12-02T18:40:00.000Z',
          steps: [{ kind: 'move', from, to: file, bytes: 3, sha256, state: 'applied' }]
        })
        expect((await derivePatchDayState(ctx)).steps[1]!.runId).toBeNull()
        expect(hashes).not.toHaveBeenCalled()
      }
    } finally {
      hashes.mockRestore()
    }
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
      gameVersionTxt: { version: '1.131.15.1020', mtime: new Date('2026-12-02T19:15:00.000Z') },
      copies: [checkedCopy()],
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
