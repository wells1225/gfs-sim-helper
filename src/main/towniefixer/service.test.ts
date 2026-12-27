// @vitest-environment node
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { generateFixture, loadSpec } from '../../../scripts/fixtures/make-fixture.ts'
import { TOWNIE_CAPS, type TowniePreview } from '../../shared/ccv2.ts'
import type { GameRunState, Progress, RelPath, Scan } from '../../shared/model.ts'
import { folderWriteEpoch } from '../autofix/index.ts'
import type { AppContext, AppPaths, GateDeps, GateResult, SafetyDeps, WriteRequest } from '../ports.ts'
import { runGate } from '../safety/gate.ts'
import { backupStatus, createBackup, listJournal, recover, runAction, undo } from '../safety/index.ts'
import { snapshotTree } from '../safety/testing/harness.ts'
import type { EaCheck, StagedReport, TownieEngine, TownieFileFacts, TownieFlagTable } from './engine-api.ts'
import { townieFixerHandlers, type TownieFixerHandlerOptions } from './handlers.ts'
import { TownieFixerService } from './service.ts'
import { patchedRoot, readPendingEntryId, stagePatchedFile, writePendingEntryId } from './store.ts'

const SPECS = join(dirname(fileURLToPath(import.meta.url)), '../../../scripts/fixtures/specs')
const SIMS_REL = ['Users', 'Player', 'Documents', 'Electronic Arts', 'The Sims 4'] as const
const TEST_TABLE: TownieFlagTable = [{ version: 0x2f, flagOffsetAfterName: 14, clearMask: 0x44 }]

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

/**
 * Compact test package encoding for deterministic PR-3 service tests (PR-2 builds the real DBPF engine in parallel).
 * Layout: JSON header + newline + payload marker so patch changes bytes cleanly and verify checks independently.
 * Format: "TFKG\n" + JSON({ header, deleted, overlaps, parts: [{ version, read, compression, flagByte, instance }] })
 */
interface TestPartSpec {
  version?: number
  read?: 'full' | 'partial'
  compression?: number
  flagByte?: number | null
  instance?: string
}

interface TestPkgSpec {
  header?: 'ok' | 'bad'
  deleted?: number
  overlaps?: boolean
  parts: TestPartSpec[]
}

const MAGIC = 'TFKG\n'

function makeTestPkg(spec: TestPkgSpec): Uint8Array {
  return new TextEncoder().encode(`${MAGIC}${JSON.stringify(spec)}`)
}

function parseTestPkg(data: Uint8Array): TestPkgSpec | null {
  const text = new TextDecoder().decode(data)
  if (!text.startsWith(MAGIC)) return null
  try {
    return JSON.parse(text.slice(MAGIC.length)) as TestPkgSpec
  } catch {
    return null
  }
}

function makeFakeEngine(hooks?: {
  onFacts?: (bytes: Uint8Array) => void | Promise<void>
  corruptVerify?: boolean
  wrongExpected?: boolean
  failPatch?: boolean
}): TownieEngine {
  return {
    facts(file: Uint8Array, ea: EaCheck, _table: TownieFlagTable): TownieFileFacts {
      hooks?.onFacts?.(file)
      const parsed = parseTestPkg(file)
      if (!parsed || parsed.header === 'bad') {
        return { header: 'bad', indexEntries: 0, deletedEntries: 0, overlaps: false, casp: [], eaIndex: ea.state }
      }
      const casp = parsed.parts.map((p) => {
        const inst = p.instance ? BigInt(p.instance) : 0x1000000000000001n
        return {
          version: p.version ?? 0x2f,
          read: p.read ?? 'full',
          compression: p.compression ?? 0x0000,
          storedBytes: 256,
          memBytes: 256,
          flagByte: p.flagByte === undefined ? 0x44 : p.flagByte,
          inEaIndex: ea.state === 'complete' ? ea.has(0x034aeecb, inst) : null
        }
      })
      return {
        header: 'ok',
        indexEntries: Math.max(casp.length, 1),
        deletedEntries: parsed.deleted ?? 0,
        overlaps: parsed.overlaps ?? false,
        casp,
        eaIndex: ea.state
      }
    },

    patch(file: Uint8Array, table: TownieFlagTable): { ok: true; data: Uint8Array; items: number } | { ok: false } {
      if (hooks?.failPatch) return { ok: false }
      const parsed = parseTestPkg(file)
      if (!parsed || parsed.header === 'bad') return { ok: false }
      const rules = new Map(table.map((r) => [r.version, r]))
      let items = 0
      const nextParts = parsed.parts.map((p) => {
        const rule = rules.get(p.version ?? 0x2f)
        const fb = p.flagByte === undefined ? 0x44 : p.flagByte
        if (rule && fb !== null && (fb & rule.clearMask) !== 0) {
          items += 1
          return { ...p, flagByte: fb & ~rule.clearMask }
        }
        return p
      })
      if (items === 0) return { ok: false }
      return { ok: true, data: makeTestPkg({ ...parsed, parts: nextParts }), items }
    },

    verify(original: Uint8Array, staged: Uint8Array, table: TownieFlagTable): StagedReport {
      const fail: StagedReport = {
        headerSame: false,
        sameEntries: false,
        untouchedIdentical: false,
        indexSame: false,
        patchedOnlyTheBit: false,
        sizeAddsUp: false,
        patched: 0,
        expected: 0
      }
      if (hooks?.corruptVerify) return fail
      const a = parseTestPkg(original)
      const b = parseTestPkg(staged)
      if (!a || !b || a.parts.length !== b.parts.length) return fail
      const rules = new Map(table.map((r) => [r.version, r]))
      let expected = 0
      let patched = 0
      let onlyBit = true
      for (let i = 0; i < a.parts.length; i += 1) {
        const pa = a.parts[i]!
        const pb = b.parts[i]!
        const rule = rules.get(pa.version ?? 0x2f)
        const fba = pa.flagByte === undefined ? 0x44 : pa.flagByte
        const fbb = pb.flagByte === undefined ? 0x44 : pb.flagByte
        if (!rule || fba === null || fbb === null) {
          onlyBit = false
          continue
        }
        if ((fba & rule.clearMask) !== 0) {
          expected += 1
          if (fbb === (fba & ~rule.clearMask)) patched += 1
          else onlyBit = false
        } else if (fbb !== fba) {
          onlyBit = false
        }
      }
      return {
        headerSame: true,
        sameEntries: true,
        untouchedIdentical: true,
        indexSame: true,
        patchedOnlyTheBit: onlyBit,
        sizeAddsUp: true,
        patched,
        expected: hooks?.wrongExpected ? expected + 1 : expected
      }
    }
  }
}

interface TestEnv {
  root: string
  simsFolder: string
  modsDir: string
  paths: AppPaths
  ctx: AppContext
  progress: Progress[]
  snapshotId: string
  casList: { packageId: string; relPath: RelPath; bytes: number }[]
  ea: { current: EaCheck }
  game: { state: GameRunState }
  gpu: { running: boolean }
  recovery: { status: 'finished' | 'failed' }
  nowMs: { value: number }
  gateInterceptor: { beforeRun?: (req: WriteRequest) => Promise<GateResult | null> | GateResult | null }
  setCasFile(packageId: string, relPath: RelPath, content: Uint8Array): Promise<string>
}

async function createTestEnv(options: { withBackup?: boolean; spec?: string } = {}): Promise<TestEnv> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sims-helper-townie-svc-')))
  roots.push(root)
  const fixtureRoot = join(root, 'fixture')
  await generateFixture(await loadSpec(join(SPECS, `${options.spec ?? 'clean'}.json`)), fixtureRoot)
  const simsFolder = join(fixtureRoot, ...SIMS_REL)
  const modsDir = join(simsFolder, 'Mods')
  const dataDir = join(root, 'LocalAppData', 'SimsHelper')
  const desktopDir = join(root, 'Desktop')
  await mkdir(join(root, 'LocalAppData'), { recursive: true })
  await mkdir(desktopDir, { recursive: true })

  const paths: AppPaths = {
    dataDir,
    backupsDir: join(dataDir, 'backups'),
    holdingDir: join(dataDir, 'holding'),
    journalDir: join(dataDir, 'journal'),
    stateDir: join(dataDir, 'state'),
    keyFile: join(dataDir, 'assist', 'key.bin'),
    oldSavesDir: join(dataDir, 'old-saves'),
    shareDir: join(dataDir, 'share'),
    saveCopiesDir: join(dataDir, 'save-copies'),
    desktopDir,
    oneDriveRoots: [],
    curseForgeInstanceFile: null
  }

  // Write saved folder path in state/settings.json
  await mkdir(paths.stateDir, { recursive: true })
  await writeFile(join(paths.stateDir, 'settings.json'), JSON.stringify({ welcome: 'seen', folderPath: simsFolder }))

  const game: { state: GameRunState } = { state: 'not-running' }
  const gpu = { running: false }
  const recovery: { status: 'finished' | 'failed' } = { status: 'finished' }
  const nowMs = { value: Date.UTC(2026, 11, 6, 12, 0, 0) }
  const gateInterceptor: TestEnv['gateInterceptor'] = {}
  const progress: Progress[] = []
  let idSeq = 0
  const newId = (): string => `20261206-120000-${String(++idSeq).padStart(4, '0')}`
  const clock = { now: () => new Date(nowMs.value) }

  let safetyDeps!: SafetyDeps
  const gateDeps: GateDeps = {
    paths,
    gameState: async () => game.state,
    backupStatus: (fp) => backupStatus(safetyDeps, fp),
    shareRoot: async () => null,
    modFolderRoot: () => null
  }
  const gate = {
    run: async (req: WriteRequest): Promise<GateResult> => {
      const intercepted = await gateInterceptor.beforeRun?.(req)
      if (intercepted) return intercepted
      return runGate(gateDeps, req)
    }
  }
  safetyDeps = { gate, paths, clock, newId, gameState: async () => game.state }

  const safety: AppContext['safety'] = {
    backupStatus: (fp) => backupStatus(safetyDeps, fp),
    backupSummary: async () => ({
      status: { state: 'none' },
      verifiedCount: 0,
      totalBytes: 0,
      reclaimableBytes: 0,
      reclaimableBackups: 0,
      canPrune: false
    }),
    pruneBackups: async () => ({ status: 'refused', why: 'nothing-to-prune' }),
    createBackup: (fp, onP) => createBackup(safetyDeps, fp, onP),
    runAction: (plan, onP) => runAction(safetyDeps, plan, onP),
    undo: (entryId, onP) => undo(safetyDeps, entryId, onP),
    listJournal: () => listJournal(safetyDeps),
    recover: (onP) => recover(safetyDeps, onP),
    closeUndo: async () => undefined
  }

  const snapshotId = '20261206-120000-sn01'
  const casList: { packageId: string; relPath: RelPath; bytes: number }[] = []
  const ea: { current: EaCheck } = { current: { state: 'complete', has: () => false } }

  const scan = {
    id: 'scan-1',
    folder: { path: simsFolder, inOneDrive: false, newestFileAt: new Date(nowMs.value) }
  } as unknown as Scan

  const ctx = {
    clock,
    paths,
    newId,
    gameState: async () => game.state,
    gate,
    safety,
    startupRecovery: async () =>
      recovery.status === 'finished' ? { status: 'finished', touched: [] } : { status: 'failed' },
    busy: () => false,
    gpuJobRunning: () => gpu.running,
    holdGpuJob: () => () => undefined,
    session: { scan },
    emit: (p: Progress) => progress.push(p),
    ccInspector: {
      resolveSetAside: () => null,
      markSetAside: () => undefined,
      casPackages: (sid: string, packageIds?: string[]) => {
        if (ctx.session.scan === null || sid !== snapshotId) return null
        if (!packageIds) return [...casList]
        const wanted = new Set(packageIds)
        for (const id of wanted) {
          if (!casList.some((c) => c.packageId === id)) return null
        }
        return casList.filter((c) => wanted.has(c.packageId))
      },
      eaIndex: (sid: string) => (ctx.session.scan !== null && sid === snapshotId ? ea.current : { state: 'unavailable' })
    }
  } as unknown as AppContext

  const setCasFile = async (packageId: string, relPath: RelPath, content: Uint8Array): Promise<string> => {
    const full = join(modsDir, ...relPath.split('/'))
    await mkdir(dirname(full), { recursive: true })
    await writeFile(full, content)
    casList.push({ packageId, relPath, bytes: content.byteLength })
    return full
  }

  if (options.withBackup !== false) {
    const backed = await createBackup(safetyDeps, simsFolder)
    if (backed.status !== 'verified') throw new Error(`Backup failed: ${JSON.stringify(backed)}`)
  }

  return {
    root,
    simsFolder,
    modsDir,
    paths,
    ctx,
    progress,
    snapshotId,
    casList,
    ea,
    game,
    gpu,
    recovery,
    nowMs,
    gateInterceptor,
    setCasFile
  }
}

function makeHandlers(env: TestEnv, over: TownieFixerHandlerOptions = {}) {
  return townieFixerHandlers(env.ctx, {
    enabled: true,
    table: TEST_TABLE,
    engine: makeFakeEngine(),
    ...over
  })
}

async function exists(p: string): Promise<boolean> {
  try {
    await lstat(p)
    return true
  } catch {
    return false
  }
}

describe('towniefixer service & handlers (PR-3)', () => {
  it('apply -> undo round-trip through real runGate restores the entire Mods/ tree byte-for-byte', async () => {
    const env = await createTestEnv({ withBackup: false })
    const hairA = await env.setCasFile('p0', 'CAS/Hair/wavy.package', makeTestPkg({ parts: [{ flagByte: 0x44 }, { flagByte: 0x04 }] }))
    const topB = await env.setCasFile('p1', 'CAS/Tops/sweater.package', makeTestPkg({ parts: [{ flagByte: 0x40 }] }))
    await env.setCasFile('p2', 'CAS/AlreadyOff.package', makeTestPkg({ parts: [{ flagByte: 0x00 }] }))

    const backed = await env.ctx.safety.createBackup(env.simsFolder)
    expect(backed.status).toBe('verified')

    const modsBefore = await snapshotTree(env.modsDir)
    const handlers = makeHandlers(env)

    expect(await handlers['towniefix:state'](undefined)).toEqual({ ready: true, busy: false, lastEntryId: null })

    const prevRes = await handlers['towniefix:preview']({ snapshotId: env.snapshotId })
    expect(prevRes.ok).toBe(true)
    if (!prevRes.ok) return
    expect(prevRes.value.files.map((f) => [f.packageId, f.items])).toEqual([
      ['p0', 2],
      ['p1', 1]
    ])
    expect(prevRes.value.leftAlone).toEqual([{ packageId: 'p2', relPath: 'CAS/AlreadyOff.package', why: 'already-off' }])
    expect(prevRes.value.more).toBe(false)

    const epochBefore = folderWriteEpoch(env.ctx, env.simsFolder)
    const applyRes = await handlers['towniefix:apply']({
      snapshotId: env.snapshotId,
      previewId: prevRes.value.previewId
    })
    expect(applyRes.ok).toBe(true)
    if (!applyRes.ok) return
    expect(applyRes.status).toBe('done')
    expect(applyRes.files).toBe(2)
    expect(applyRes.items).toBe(3)
    expect(applyRes.leftAlone).toEqual([])
    expect(applyRes.entry.action).toBe('townie-fix')
    expect(applyRes.entry.origin).toEqual({ by: 'fix' })
    expect(applyRes.entry.summary).toBe('Kept 3 items in 2 files off townies')
    expect(applyRes.entry.status).toBe('done')

    // Progress emitted checking, copying, verifying stages
    const townieStages = new Set(env.progress.filter((p) => p.task === 'townie-fix').map((p) => p.stage))
    expect(townieStages).toEqual(new Set(['checking', 'copying', 'verifying']))

    // Scan was invalidated and folder write epoch advanced
    expect(env.ctx.session.scan).toBeNull()
    expect(folderWriteEpoch(env.ctx, env.simsFolder)).toBeGreaterThan(epochBefore)
    // Pending note cleared, holding originals preserved
    expect(await readPendingEntryId(env.paths.stateDir)).toBeNull()
    expect(await exists(join(env.paths.holdingDir, applyRes.entry.id, 'original', 'CAS', 'Hair', 'wavy.package'))).toBe(true)

    // Files in Mods are actually patched (flags cleared)
    expect(parseTestPkg(new Uint8Array(await readFile(hairA)))?.parts.map((p) => p.flagByte)).toEqual([0, 0])
    expect(parseTestPkg(new Uint8Array(await readFile(topB)))?.parts.map((p) => p.flagByte)).toEqual([0])

    // State reports the newest undoable entry id
    expect(await handlers['towniefix:state'](undefined)).toEqual({
      ready: true,
      busy: false,
      lastEntryId: applyRes.entry.id
    })

    // Undo through real safety restores Mods/ byte-for-byte
    const undone = await env.ctx.safety.undo(applyRes.entry.id)
    expect(undone.status).toBe('done')
    const modsAfterUndo = await snapshotTree(env.modsDir)
    expect(modsAfterUndo).toEqual(modsBefore)

    // After undo, lastEntryId is null
    expect(await handlers['towniefix:state'](undefined)).toEqual({ ready: true, busy: false, lastEntryId: null })
  })

  it('enforces mayPatch order through preview and omits not-cas from leftAlone', async () => {
    const env = await createTestEnv()
    const outside = join(env.root, 'outside.package')
    await writeFile(outside, makeTestPkg({ parts: [{ flagByte: 0x44 }] }))

    await env.setCasFile('p0', 'Sims Helper - Gifts/a.package', makeTestPkg({ parts: [{ flagByte: 0x44 }] }))
    await env.setCasFile('p1', 'From Tyler - Hat/b.package', makeTestPkg({ parts: [{ flagByte: 0x44 }] }))

    // Symlink
    const linkFull = join(env.modsDir, 'CAS', 'link.package')
    await mkdir(dirname(linkFull), { recursive: true })
    await symlink(outside, linkFull)
    env.casList.push({ packageId: 'p2', relPath: 'CAS/link.package', bytes: 64 })

    // Too big (via small test cap)
    await env.setCasFile('p3', 'CAS/big.package', makeTestPkg({ parts: [{ flagByte: 0x44 }] }))
    // Missing -> unreadable
    env.casList.push({ packageId: 'p4', relPath: 'CAS/missing.package', bytes: 64 })
    // Damaged
    await env.setCasFile('p5', 'CAS/damaged.package', makeTestPkg({ header: 'bad', parts: [{ flagByte: 0x44 }] }))
    // Deleted entries -> packed-differently
    await env.setCasFile('p6', 'CAS/deleted.package', makeTestPkg({ deleted: 1, parts: [{ flagByte: 0x44 }] }))
    // Not CAS -> omitted from leftAlone
    await env.setCasFile('p7', 'CAS/notcas.package', makeTestPkg({ parts: [] }))
    // Unknown version -> unknown-layout
    await env.setCasFile('p8', 'CAS/unknown.package', makeTestPkg({ parts: [{ version: 0x99, flagByte: 0x44 }] }))
    // RefPack compression -> packed-differently
    await env.setCasFile('p9', 'CAS/refpack.package', makeTestPkg({ parts: [{ compression: 0xffff, flagByte: 0x44 }] }))
    // Default replacement -> replaces-game-item
    const eaInstance = '0x0000000500000001'
    env.ea.current = { state: 'complete', has: (_t, inst) => inst === BigInt(eaInstance) }
    await env.setCasFile('p10', 'CAS/override.package', makeTestPkg({ parts: [{ instance: eaInstance, flagByte: 0x44 }] }))
    // Already off -> already-off
    await env.setCasFile('p11', 'CAS/off.package', makeTestPkg({ parts: [{ flagByte: 0x00 }] }))
    // Good file
    await env.setCasFile('p12', 'CAS/good.package', makeTestPkg({ parts: [{ flagByte: 0x44 }] }))

    // Make p3 slightly bigger than our custom maxPackageBytes by padding it
    const bigPath = join(env.modsDir, 'CAS', 'big.package')
    await writeFile(bigPath, new Uint8Array(2048))

    const handlers = makeHandlers(env, { caps: { maxPackageBytes: 1024 } })
    const res = await handlers['towniefix:preview']({ snapshotId: env.snapshotId })
    expect(res.ok).toBe(true)
    if (!res.ok) return

    expect(res.value.files.map((f) => f.packageId)).toEqual(['p12'])
    expect(res.value.leftAlone).toEqual([
      { packageId: 'p0', relPath: 'Sims Helper - Gifts/a.package', why: 'helper-folder' },
      { packageId: 'p1', relPath: 'From Tyler - Hat/b.package', why: 'helper-folder' },
      { packageId: 'p2', relPath: 'CAS/link.package', why: 'link' },
      { packageId: 'p3', relPath: 'CAS/big.package', why: 'too-big' },
      { packageId: 'p4', relPath: 'CAS/missing.package', why: 'unreadable' },
      { packageId: 'p5', relPath: 'CAS/damaged.package', why: 'damaged' },
      { packageId: 'p6', relPath: 'CAS/deleted.package', why: 'packed-differently' },
      // p7 (not-cas) MUST NOT appear!
      { packageId: 'p8', relPath: 'CAS/unknown.package', why: 'unknown-layout' },
      { packageId: 'p9', relPath: 'CAS/refpack.package', why: 'packed-differently' },
      { packageId: 'p10', relPath: 'CAS/override.package', why: 'replaces-game-item' },
      { packageId: 'p11', relPath: 'CAS/off.package', why: 'already-off' }
    ])

    // When EA index is unavailable, eligible files report game-files-unknown
    env.ea.current = { state: 'unavailable' }
    const resNoEa = await handlers['towniefix:preview']({ snapshotId: env.snapshotId, packageIds: ['p12'] })
    expect(resNoEa.ok).toBe(true)
    if (!resNoEa.ok) return
    expect(resNoEa.value.files).toEqual([])
    expect(resNoEa.value.leftAlone).toEqual([{ packageId: 'p12', relPath: 'CAS/good.package', why: 'game-files-unknown' }])
  })

  it('caps preview at maxPackagesPerRun and maxRunBytes and sets more: true', async () => {
    const env = await createTestEnv()
    const payload = makeTestPkg({ parts: [{ flagByte: 0x44 }] })
    await env.setCasFile('p0', 'CAS/a.package', payload)
    await env.setCasFile('p1', 'CAS/b.package', payload)
    await env.setCasFile('p2', 'CAS/c.package', payload)

    const byCount = makeHandlers(env, { caps: { maxPackagesPerRun: 2 } })
    const r1 = await byCount['towniefix:preview']({ snapshotId: env.snapshotId })
    expect(r1.ok).toBe(true)
    if (r1.ok) {
      expect(r1.value.files.map((f) => f.packageId)).toEqual(['p0', 'p1'])
      expect(r1.value.more).toBe(true)
    }

    const byBytes = makeHandlers(env, { caps: { maxRunBytes: payload.byteLength } })
    const r2 = await byBytes['towniefix:preview']({ snapshotId: env.snapshotId })
    expect(r2.ok).toBe(true)
    if (r2.ok) {
      expect(r2.value.files.map((f) => f.packageId)).toEqual(['p0'])
      expect(r2.value.more).toBe(true)
    }
  })

  it('returns every refusal cleanly', async () => {
    const env = await createTestEnv()
    await env.setCasFile('p0', 'CAS/a.package', makeTestPkg({ parts: [{ flagByte: 0x44 }] }))

    // recovering
    env.recovery.status = 'failed'
    const h = makeHandlers(env)
    expect(await h['towniefix:preview']({ snapshotId: env.snapshotId })).toEqual({ ok: false, refusal: { why: 'recovering' } })
    expect(await h['towniefix:apply']({ snapshotId: env.snapshotId, previewId: '20261206-120000-0001' })).toEqual({
      ok: false,
      refusal: { why: 'recovering' }
    })
    env.recovery.status = 'finished'

    // bad-request
    expect(await h['towniefix:preview']({ snapshotId: 'BAD' })).toEqual({ ok: false, refusal: { why: 'bad-request' } })
    expect(await h['towniefix:apply']({ snapshotId: env.snapshotId, previewId: 'BAD' })).toEqual({
      ok: false,
      refusal: { why: 'bad-request' }
    })

    // fifty-fifty-running
    const fiftyFile = join(env.paths.stateDir, 'fiftyfifty.json')
    await writeFile(fiftyFile, JSON.stringify({ phase: 'awaiting-answer' }))
    expect(await h['towniefix:apply']({ snapshotId: env.snapshotId, previewId: '20261206-120000-0001' })).toEqual({
      ok: false,
      refusal: { why: 'fifty-fifty-running' }
    })
    await rm(fiftyFile)

    // stale (no held preview yet)
    expect(await h['towniefix:apply']({ snapshotId: env.snapshotId, previewId: '20261206-120000-0001' })).toEqual({
      ok: false,
      refusal: { why: 'stale' }
    })

    // Build a valid preview
    const prev = await h['towniefix:preview']({ snapshotId: env.snapshotId })
    expect(prev.ok).toBe(true)
    if (!prev.ok) return
    const req = { snapshotId: env.snapshotId, previewId: prev.value.previewId }

    // game-running & game-state-unknown
    env.game.state = 'running'
    expect(await h['towniefix:apply'](req)).toEqual({ ok: false, refusal: { why: 'game-running' } })
    env.game.state = 'unknown'
    expect(await h['towniefix:apply'](req)).toEqual({ ok: false, refusal: { why: 'game-state-unknown' } })
    env.game.state = 'not-running'

    // no-space (too little & unknown/null)
    const lowSpace = makeHandlers(env, { freeBytes: async () => 1 })
    const pLow = (await lowSpace['towniefix:preview']({ snapshotId: env.snapshotId })) as { ok: true; value: TowniePreview }
    expect(await lowSpace['towniefix:apply']({ snapshotId: env.snapshotId, previewId: pLow.value.previewId })).toEqual({
      ok: false,
      refusal: { why: 'no-space' }
    })

    const unknownSpace = makeHandlers(env, { freeBytes: async () => null })
    const pUnk = (await unknownSpace['towniefix:preview']({ snapshotId: env.snapshotId })) as { ok: true; value: TowniePreview }
    expect(await unknownSpace['towniefix:apply']({ snapshotId: env.snapshotId, previewId: pUnk.value.previewId })).toEqual({
      ok: false,
      refusal: { why: 'no-space' }
    })

    // busy (gpuJobRunning)
    env.gpu.running = true
    expect(await h['towniefix:apply'](req)).toEqual({ ok: false, refusal: { why: 'busy' } })
    env.gpu.running = false

    // expired preview TTL -> stale
    env.nowMs.value += TOWNIE_CAPS.previewTtlMillis + 1
    expect(await h['towniefix:apply'](req)).toEqual({ ok: false, refusal: { why: 'stale' } })
  })

  it('drops a file changed between preview and apply as changed, and refuses when a file fails verify', async () => {
    const env = await createTestEnv({ withBackup: false })
    const fileA = await env.setCasFile('p0', 'CAS/a.package', makeTestPkg({ parts: [{ flagByte: 0x44 }] }))
    await env.setCasFile('p1', 'CAS/b.package', makeTestPkg({ parts: [{ flagByte: 0x44 }] }))
    await env.ctx.safety.createBackup(env.simsFolder)

    const h = makeHandlers(env)
    const prev = await h['towniefix:preview']({ snapshotId: env.snapshotId })
    expect(prev.ok).toBe(true)
    if (!prev.ok) return

    // Modify fileA after preview (change both content and mtime)
    await writeFile(fileA, makeTestPkg({ parts: [{ flagByte: 0x44 }, { flagByte: 0x04 }] }))
    const later = new Date(Date.now() + 5000)
    await utimes(fileA, later, later)

    const outcome = await h['towniefix:apply']({ snapshotId: env.snapshotId, previewId: prev.value.previewId })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.status).toBe('done')
    expect(outcome.files).toBe(1)
    expect(outcome.leftAlone).toEqual([{ packageId: 'p0', relPath: 'CAS/a.package', why: 'changed' }])

    // If verify fails (or patched.items !== report.expected), file is dropped and staging is cleaned up
    const env2 = await createTestEnv()
    await env2.setCasFile('p0', 'CAS/only.package', makeTestPkg({ parts: [{ flagByte: 0x44 }] }))
    const badVerify = makeHandlers(env2, { engine: makeFakeEngine({ wrongExpected: true }) })
    const p2 = await badVerify['towniefix:preview']({ snapshotId: env2.snapshotId })
    expect(p2.ok).toBe(true)
    if (!p2.ok) return
    const res2 = await badVerify['towniefix:apply']({ snapshotId: env2.snapshotId, previewId: p2.value.previewId })
    expect(res2).toEqual({ ok: false, refusal: { why: 'nothing-to-do' } })
    expect(await readPendingEntryId(env2.paths.stateDir)).toBeNull()
  })

  it('refuses the whole run and clears staging when a file changes between staging and runAction', async () => {
    const env = await createTestEnv({ withBackup: false })
    const fileA = await env.setCasFile('p0', 'CAS/a.package', makeTestPkg({ parts: [{ flagByte: 0x44 }] }))
    await env.ctx.safety.createBackup(env.simsFolder)

    let stagedEntryId: string | null = null
    const origRunAction = env.ctx.safety.runAction
    env.ctx.safety.runAction = async (plan, onP) => {
      stagedEntryId = plan.entryId
      // Mutate file in Mods AFTER staging and right BEFORE runAction hashes it
      await writeFile(fileA, makeTestPkg({ parts: [{ flagByte: 0x44 }, { flagByte: 0x44 }] }))
      return origRunAction(plan, onP)
    }

    const h = makeHandlers(env)
    const prev = await h['towniefix:preview']({ snapshotId: env.snapshotId })
    expect(prev.ok).toBe(true)
    if (!prev.ok) return

    const res = await h['towniefix:apply']({ snapshotId: env.snapshotId, previewId: prev.value.previewId })
    expect(res).toEqual({
      ok: false,
      refusal: { why: 'fix', refusal: { why: 'out-of-date', detail: 'file-changed' } }
    })
    expect(stagedEntryId).not.toBeNull()
    expect(await exists(patchedRoot(env.paths.holdingDir, stagedEntryId!))).toBe(false)
    expect(await readPendingEntryId(env.paths.stateDir)).toBeNull()
  })

  it('cancels during preview and during staging, and returns nothing-running once runAction starts', async () => {
    const env = await createTestEnv({ withBackup: false })
    await env.setCasFile('p0', 'CAS/a.package', makeTestPkg({ parts: [{ flagByte: 0x44 }] }))
    await env.setCasFile('p1', 'CAS/b.package', makeTestPkg({ parts: [{ flagByte: 0x44 }] }))
    await env.ctx.safety.createBackup(env.simsFolder)

    // Cancel during preview (on first file read)
    let cancelNow: (() => void) | null = null
    const hPrev = makeHandlers(env, {
      engine: makeFakeEngine({
        onFacts: () => {
          cancelNow?.()
        }
      })
    })
    cancelNow = () => {
      void hPrev['towniefix:cancel'](undefined)
    }
    const prevCancelled = await hPrev['towniefix:preview']({ snapshotId: env.snapshotId })
    expect(prevCancelled).toEqual({ ok: false, refusal: { why: 'cancelled' } })
    expect(await hPrev['towniefix:cancel'](undefined)).toEqual({ status: 'nothing-running' })

    // Cancel during staging (between file 0 and file 1)
    const hStage = makeHandlers(env)
    const prevOk = await hStage['towniefix:preview']({ snapshotId: env.snapshotId })
    expect(prevOk.ok).toBe(true)
    if (!prevOk.ok) return

    let stagingEntryId: string | null = null
    env.gateInterceptor.beforeRun = async (req) => {
      if (req.reason === 'state' && req.ops.some((o) => o.op === 'write' && o.path.includes('patched'))) {
        stagingEntryId = await readPendingEntryId(env.paths.stateDir)
        const c = await hStage['towniefix:cancel'](undefined)
        expect(c).toEqual({ status: 'cancelled' })
      }
      return null
    }
    const stageCancelled = await hStage['towniefix:apply']({
      snapshotId: env.snapshotId,
      previewId: prevOk.value.previewId
    })
    expect(stageCancelled).toEqual({ ok: false, refusal: { why: 'cancelled' } })
    expect(stagingEntryId).not.toBeNull()
    expect(await exists(patchedRoot(env.paths.holdingDir, stagingEntryId!))).toBe(false)
    expect(await readPendingEntryId(env.paths.stateDir)).toBeNull()

    // Cancel once runAction has started returns nothing-running
    env.gateInterceptor.beforeRun = undefined
    const prevOk2 = await hStage['towniefix:preview']({ snapshotId: env.snapshotId })
    expect(prevOk2.ok).toBe(true)
    if (!prevOk2.ok) return
    let cancelDuringSwap: { status: string } | null = null
    const origRun = env.ctx.safety.runAction
    env.ctx.safety.runAction = async (plan, onP) => {
      cancelDuringSwap = await hStage['towniefix:cancel'](undefined)
      return origRun(plan, onP)
    }
    const done = await hStage['towniefix:apply']({ snapshotId: env.snapshotId, previewId: prevOk2.value.previewId })
    expect(done.ok).toBe(true)
    expect(cancelDuringSwap).toEqual({ status: 'nothing-running' })
  })

  it('cleans up abandoned staging on apply while NEVER touching a holding folder with original/ or unreadable journal', async () => {
    const env = await createTestEnv({ withBackup: false })
    await env.setCasFile('p0', 'CAS/a.package', makeTestPkg({ parts: [{ flagByte: 0x44 }] }))
    await env.ctx.safety.createBackup(env.simsFolder)

    // Abandoned pending staging (no journal entry, no original/) -> MUST be cleared
    const abandonedId = '20261205-100000-ab01'
    await stagePatchedFile(env.ctx, abandonedId, 'CAS/old.package', new Uint8Array([9]))
    await writePendingEntryId(env.ctx, abandonedId)

    // Holding folder WITH original/ and no journal entry -> MUST NOT be touched
    const protectedId = '20261205-100000-pr01'
    await mkdir(join(env.paths.holdingDir, protectedId, 'original'), { recursive: true })
    await writeFile(join(env.paths.holdingDir, protectedId, 'original', 'keep.package'), 'original')
    await stagePatchedFile(env.ctx, protectedId, 'CAS/keep.package', new Uint8Array([8]))

    const h = makeHandlers(env)
    const prev = await h['towniefix:preview']({ snapshotId: env.snapshotId })
    expect(prev.ok).toBe(true)
    if (!prev.ok) return

    // Preview writes nothing and runs NO cleanup!
    expect(await exists(patchedRoot(env.paths.holdingDir, abandonedId))).toBe(true)

    const applied = await h['towniefix:apply']({ snapshotId: env.snapshotId, previewId: prev.value.previewId })
    expect(applied.ok).toBe(true)

    // Abandoned staging was cleared; protected folder was never touched
    expect(await exists(patchedRoot(env.paths.holdingDir, abandonedId))).toBe(false)
    expect(await exists(patchedRoot(env.paths.holdingDir, protectedId))).toBe(true)
    expect(await exists(join(env.paths.holdingDir, protectedId, 'original', 'keep.package'))).toBe(true)
  })

  it('undoes immediately on gate failure between a pair moves -> stopped-put-back and Mods restored byte-for-byte', async () => {
    const env = await createTestEnv({ withBackup: false })
    await env.setCasFile('p0', 'CAS/a.package', makeTestPkg({ parts: [{ flagByte: 0x44 }] }))
    await env.ctx.safety.createBackup(env.simsFolder)
    const modsBefore = await snapshotTree(env.modsDir)

    const h = makeHandlers(env)
    const prev = await h['towniefix:preview']({ snapshotId: env.snapshotId })
    expect(prev.ok).toBe(true)
    if (!prev.ok) return

    // Fail the swap right after the first move (out: Mods -> original/) completes, before the second move (in: patched -> Mods) runs!
    let swapEntryId: string | null = null
    env.gateInterceptor.beforeRun = async (req) => {
      if (req.reason === 'fix') {
        const moveOutIdx = req.ops.findIndex((o) => o.op === 'move')
        const firstHalf = req.ops.slice(0, moveOutIdx + 1)
        const firstRes = await runGate(
          {
            paths: env.paths,
            gameState: async () => env.game.state,
            backupStatus: (fp) => env.ctx.safety.backupStatus(fp),
            shareRoot: async () => null,
            modFolderRoot: () => null
          },
          { ...req, ops: firstHalf }
        )
        expect(firstRes.status).toBe('done')
        swapEntryId = await readPendingEntryId(env.paths.stateDir)
        return { status: 'failed', opsDone: moveOutIdx + 1, detail: 'simulated disk error between moves' }
      }
      return null
    }

    const res = await h['towniefix:apply']({ snapshotId: env.snapshotId, previewId: prev.value.previewId })
    expect(res).toEqual({ ok: false, refusal: { why: 'stopped-put-back' } })
    expect(await snapshotTree(env.modsDir)).toEqual(modsBefore)
    expect(swapEntryId).not.toBeNull()
    expect(await exists(patchedRoot(env.paths.holdingDir, swapEntryId!))).toBe(false)
    expect(await readPendingEntryId(env.paths.stateDir)).toBeNull()
  })

  it('returns needs-attention when swap stops part way AND immediate undo also fails', async () => {
    const env = await createTestEnv({ withBackup: false })
    await env.setCasFile('p0', 'CAS/a.package', makeTestPkg({ parts: [{ flagByte: 0x44 }] }))
    await env.ctx.safety.createBackup(env.simsFolder)

    const h = makeHandlers(env)
    const prev = await h['towniefix:preview']({ snapshotId: env.snapshotId })
    expect(prev.ok).toBe(true)
    if (!prev.ok) return

    let swapEntryId: string | null = null
    env.gateInterceptor.beforeRun = async (req) => {
      if (req.reason === 'fix') {
        const moveOutIdx = req.ops.findIndex((o) => o.op === 'move')
        const firstHalf = req.ops.slice(0, moveOutIdx + 1)
        await runGate(
          {
            paths: env.paths,
            gameState: async () => env.game.state,
            backupStatus: (fp) => env.ctx.safety.backupStatus(fp),
            shareRoot: async () => null,
            modFolderRoot: () => null
          },
          { ...req, ops: firstHalf }
        )
        swapEntryId = await readPendingEntryId(env.paths.stateDir)
        return { status: 'failed', opsDone: moveOutIdx + 1, detail: 'simulated failure during swap' }
      }
      if (req.reason === 'undo') {
        return { status: 'failed', opsDone: 0, detail: 'simulated failure during undo' }
      }
      return null
    }

    const res = await h['towniefix:apply']({ snapshotId: env.snapshotId, previewId: prev.value.previewId })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.status).toBe('needs-attention')
    expect(res.entry.status).toBe('needs-attention')
    expect(env.ctx.session.scan).toBeNull()
    // Holding folder is preserved when entry needs attention!
    expect(await exists(join(env.paths.holdingDir, swapEntryId!, 'original', 'CAS', 'a.package'))).toBe(true)
    expect(await exists(patchedRoot(env.paths.holdingDir, swapEntryId!))).toBe(true)
  })

  it('claims busy and the cancel handle before its first await, so a second preview or apply cannot clobber them', async () => {
    const env = await createTestEnv()
    await env.setCasFile('p0', 'CAS/a.package', makeTestPkg({ parts: [{ flagByte: 0x44 }] }))
    const h = makeHandlers(env)

    let release: (() => void) | null = null
    const origRecovery = env.ctx.startupRecovery
    let paused = false
    env.ctx.startupRecovery = async () => {
      if (!paused) {
        paused = true
        await new Promise<void>((resolve) => {
          release = resolve
        })
      }
      return origRecovery()
    }

    const first = h['towniefix:preview']({ snapshotId: env.snapshotId })
    await Promise.resolve()
    expect(release).not.toBeNull()
    // While the first preview is still awaiting, a second preview is refused as busy.
    expect(await h['towniefix:preview']({ snapshotId: env.snapshotId })).toEqual({ ok: false, refusal: { why: 'busy' } })
    // ...and cancel reaches the first preview's own controller.
    expect(await h['towniefix:cancel'](undefined)).toEqual({ status: 'cancelled' })
    release!()
    expect(await first).toEqual({ ok: false, refusal: { why: 'cancelled' } })
    expect(await h['towniefix:cancel'](undefined)).toEqual({ status: 'nothing-running' })

    // The lock is released afterwards: a fresh preview works.
    expect((await h['towniefix:preview']({ snapshotId: env.snapshotId })).ok).toBe(true)
  })

  it('fails closed when gpuJobRunning answers anything but false, or throws', async () => {
    const env = await createTestEnv()
    await env.setCasFile('p0', 'CAS/a.package', makeTestPkg({ parts: [{ flagByte: 0x44 }] }))
    const h = makeHandlers(env)
    const prev = await h['towniefix:preview']({ snapshotId: env.snapshotId })
    expect(prev.ok).toBe(true)
    if (!prev.ok) return
    const req = { snapshotId: env.snapshotId, previewId: prev.value.previewId }

    env.ctx.gpuJobRunning = (() => undefined) as unknown as AppContext['gpuJobRunning']
    expect(await h['towniefix:apply'](req)).toEqual({ ok: false, refusal: { why: 'busy' } })
    env.ctx.gpuJobRunning = (() => 'unknown') as unknown as AppContext['gpuJobRunning']
    expect(await h['towniefix:apply'](req)).toEqual({ ok: false, refusal: { why: 'busy' } })
    env.ctx.gpuJobRunning = () => {
      throw new Error('gpu port down')
    }
    expect(await h['towniefix:apply'](req)).toEqual({ ok: false, refusal: { why: 'busy' } })
  })

  it('keeps pendingEntryId when staging cleanup fails, so the next run retries it', async () => {
    const env = await createTestEnv()
    await env.setCasFile('p0', 'CAS/only.package', makeTestPkg({ parts: [{ flagByte: 0x44 }] }))
    const h = makeHandlers(env, { engine: makeFakeEngine({ wrongExpected: true }) })
    const prev = await h['towniefix:preview']({ snapshotId: env.snapshotId })
    expect(prev.ok).toBe(true)
    if (!prev.ok) return

    let failedEntryId: string | null = null
    env.gateInterceptor.beforeRun = async (req) => {
      const op = req.ops[0]
      if (req.reason === 'state' && op?.op === 'remove' && /[\\/]patched$/.test(op.path)) {
        failedEntryId = await readPendingEntryId(env.paths.stateDir)
        return { status: 'failed', opsDone: 0, detail: 'disk said no' }
      }
      return null
    }
    const res = await h['towniefix:apply']({ snapshotId: env.snapshotId, previewId: prev.value.previewId })
    expect(res).toEqual({ ok: false, refusal: { why: 'nothing-to-do' } })
    expect(failedEntryId).not.toBeNull()
    expect(await readPendingEntryId(env.paths.stateDir)).toBe(failedEntryId)

    // Next run clears the leftover staging and only then clears the note.
    env.gateInterceptor.beforeRun = undefined
    const prev2 = await h['towniefix:preview']({ snapshotId: env.snapshotId })
    expect(prev2.ok).toBe(true)
    if (!prev2.ok) return
    await h['towniefix:apply']({ snapshotId: env.snapshotId, previewId: prev2.value.previewId })
    expect(await exists(patchedRoot(env.paths.holdingDir, failedEntryId!))).toBe(false)
    expect(await readPendingEntryId(env.paths.stateDir)).toBeNull()
  })

  it('answers not-ready on preview and cancel when the flag table is empty, without asking recovery', async () => {
    const env = await createTestEnv()
    let recoveryAsked = false
    env.ctx.startupRecovery = async () => {
      recoveryAsked = true
      return { status: 'finished', touched: [] }
    }
    const h = makeHandlers(env, { table: [] })
    expect(await h['towniefix:preview']({ snapshotId: env.snapshotId })).toEqual({ ok: false, refusal: { why: 'not-ready' } })
    // Request shape is still checked first, as the frozen contract pins.
    expect(await h['towniefix:preview']({ snapshotId: 'BAD' })).toEqual({ ok: false, refusal: { why: 'bad-request' } })
    expect(await h['towniefix:cancel'](undefined)).toEqual({ status: 'not-ready' })
    expect(recoveryAsked).toBe(false)
  })

  it('generates and operates cleanly on the v010-townie fixture spec', async () => {
    const env = await createTestEnv({ spec: 'v010-townie', withBackup: true })
    expect(await exists(join(env.modsDir, 'CAS', 'Hair', 'UncompressedHair.package'))).toBe(true)
    expect(await exists(join(env.modsDir, 'CAS', 'Tops', 'ZlibSweater.package'))).toBe(true)
    expect(await exists(join(env.modsDir, 'Sims Helper - Gift', 'HelperDress.package'))).toBe(true)
    expect(await exists(join(env.modsDir, 'From Tyler - Gift', 'TylerHat.package'))).toBe(true)
  })

  it('does not wedge busy when beginFolderWrite throws, and returns a typed refusal', async () => {
    const env = await createTestEnv({ withBackup: true })
    await env.setCasFile('p0', 'CAS/a.package', makeTestPkg({ parts: [{ flagByte: 0x44 }] }))
    const h = makeHandlers(env)
    const prev = await h['towniefix:preview']({ snapshotId: env.snapshotId })
    expect(prev.ok).toBe(true)
    if (!prev.ok) return

    const origDescriptor = Object.getOwnPropertyDescriptor(env.ctx.session, 'activeSnapshotCommits')
    Object.defineProperty(env.ctx.session, 'activeSnapshotCommits', {
      configurable: true,
      get() {
        throw new Error('session state broken')
      }
    })
    try {
      const res = await h['towniefix:apply']({ snapshotId: env.snapshotId, previewId: prev.value.previewId })
      expect(res).toEqual({ ok: false, refusal: { why: 'fix', refusal: { why: 'not-started' } } })
    } finally {
      if (origDescriptor) {
        Object.defineProperty(env.ctx.session, 'activeSnapshotCommits', origDescriptor)
      } else {
        delete (env.ctx.session as Record<string, unknown>).activeSnapshotCommits
      }
    }

    // Service must NOT be wedged busy afterwards.
    expect((await h['towniefix:state'](undefined)).busy).toBe(false)
    expect((await h['towniefix:preview']({ snapshotId: env.snapshotId })).ok).toBe(true)
  })

  it('catches emit and copyBeforeChange throws cleanly into typed refusals with staging cleanup', async () => {
    const env = await createTestEnv({ withBackup: true })
    await env.setCasFile('p0', 'CAS/a.package', makeTestPkg({ parts: [{ flagByte: 0x44 }] }))

    // Case 1: ctx.emit throws during staging
    env.ctx.emit = () => {
      throw new Error('ipc listener boom')
    }
    const hEmit = makeHandlers(env)
    const prev1 = await hEmit['towniefix:preview']({ snapshotId: env.snapshotId })
    expect(prev1.ok).toBe(true)
    if (!prev1.ok) return
    const res1 = await hEmit['towniefix:apply']({ snapshotId: env.snapshotId, previewId: prev1.value.previewId })
    expect(res1).toEqual({ ok: false, refusal: { why: 'fix', refusal: { why: 'not-started' } } })
    expect((await hEmit['towniefix:state'](undefined)).busy).toBe(false)
    expect(await readPendingEntryId(env.paths.stateDir)).toBeNull()

    // Case 2: copyBeforeChange throws after staging -> settles staging & clears pending note
    env.ctx.emit = () => {}
    const svcCopy = new TownieFixerService(env.ctx, {
      enabled: true,
      engine: makeFakeEngine(),
      table: TEST_TABLE,
      freeBytes: async () => 10_000_000_000,
      copyBeforeChange: async () => {
        throw new Error('save copy exploded')
      }
    })
    const prev2 = await svcCopy.preview({ snapshotId: env.snapshotId })
    expect(prev2.ok).toBe(true)
    if (!prev2.ok) return
    const res2 = await svcCopy.apply({ snapshotId: env.snapshotId, previewId: prev2.value.previewId })
    expect(res2).toEqual({ ok: false, refusal: { why: 'fix', refusal: { why: 'not-started' } } })
    expect((await svcCopy.state()).busy).toBe(false)
    expect(await readPendingEntryId(env.paths.stateDir)).toBeNull()
  })

  it('retries clearing the pending note once if the first clear fails after apply succeeds', async () => {
    const env = await createTestEnv({ withBackup: true })
    await env.setCasFile('p0', 'CAS/a.package', makeTestPkg({ parts: [{ flagByte: 0x44 }] }))
    const h = makeHandlers(env)
    const prev = await h['towniefix:preview']({ snapshotId: env.snapshotId })
    expect(prev.ok).toBe(true)
    if (!prev.ok) return

    let clearAttempts = 0
    env.gateInterceptor.beforeRun = async (req) => {
      const writeOp = req.ops.find((op) => op.op === 'write' && op.path.endsWith('towniefix.json'))
      if (writeOp && writeOp.op === 'write' && typeof writeOp.data === 'string' && writeOp.data.includes('null')) {
        clearAttempts += 1
        if (clearAttempts === 1) {
          return { status: 'failed', opsDone: 0, detail: 'transient write error' }
        }
      }
      return null
    }

    const res = await h['towniefix:apply']({ snapshotId: env.snapshotId, previewId: prev.value.previewId })
    expect(res.ok).toBe(true)
    expect(clearAttempts).toBe(2)
    expect(await readPendingEntryId(env.paths.stateDir)).toBeNull()
  })

  it('clears old staging from an undone run BEFORE checking free space (Amendment 5), without clearing on game-running/busy refusals', async () => {
    const env = await createTestEnv({ withBackup: false })
    const payload = makeTestPkg({ parts: [{ flagByte: 0x44 }] })
    await env.setCasFile('p0', 'CAS/a.package', payload)
    await env.ctx.safety.createBackup(env.simsFolder)

    // 1. Run 1 applies and then is undone, leaving holding/<run1>/patched/ on disk.
    const h1 = makeHandlers(env)
    const prev1 = await h1['towniefix:preview']({ snapshotId: env.snapshotId })
    expect(prev1.ok).toBe(true)
    if (!prev1.ok) return
    const run1 = await h1['towniefix:apply']({ snapshotId: env.snapshotId, previewId: prev1.value.previewId })
    expect(run1.ok).toBe(true)
    if (!run1.ok) return
    const run1Id = run1.entry.id

    const undone = await env.ctx.safety.undo(run1Id)
    expect(undone.status).toBe('done')
    const stalePatchedDir = patchedRoot(env.paths.holdingDir, run1Id)
    expect(await exists(stalePatchedDir)).toBe(true)

    // Re-establish a fresh scan (apply invalidated the previous scan).
    env.ctx.session.scan = {
      id: 'scan-2',
      folder: { path: env.simsFolder, inOneDrive: false, newestFileAt: new Date(env.nowMs.value) }
    } as unknown as Scan

    // 2. Simulate a tight disk where room is below neededBytes UNTIL stalePatchedDir is cleared.
    const needed = TOWNIE_CAPS.spaceFactor * payload.byteLength
    const tightFreeBytes = async (): Promise<number> => ((await exists(stalePatchedDir)) ? needed - 1 : needed)
    const h2 = makeHandlers(env, { freeBytes: tightFreeBytes })

    const prev2 = await h2['towniefix:preview']({ snapshotId: env.snapshotId })
    expect(prev2.ok).toBe(true)
    if (!prev2.ok) return
    const req2 = { snapshotId: env.snapshotId, previewId: prev2.value.previewId }

    // Refusals before staging cleanup (game-running and busy) must STILL write nothing and leave stalePatchedDir alone.
    env.game.state = 'running'
    expect(await h2['towniefix:apply'](req2)).toEqual({ ok: false, refusal: { why: 'game-running' } })
    expect(await exists(stalePatchedDir)).toBe(true)
    env.game.state = 'not-running'

    env.gpu.running = true
    expect(await h2['towniefix:apply'](req2)).toEqual({ ok: false, refusal: { why: 'busy' } })
    expect(await exists(stalePatchedDir)).toBe(true)
    env.gpu.running = false

    // 3. Now apply runs: old staging is cleared BEFORE the free-space check, freeing enough room so Run 2 succeeds!
    const run2 = await h2['towniefix:apply'](req2)
    expect(run2.ok).toBe(true)
    if (!run2.ok) return
    expect(run2.status).toBe('done')
    expect(await exists(stalePatchedDir)).toBe(false)
  })
})
