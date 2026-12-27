// @vitest-environment node
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Progress } from '../../shared/model.ts'
import { sampleFinding, sampleJournalEntry, sampleScan } from '../../shared/testing/sample.ts'
import { appPaths } from '../app-paths.ts'
import { bumpFolderWriteEpoch, folderWriteEpoch, hasActiveFolderWrite, undoAutoFixRun } from '../autofix/index.ts'
import { beginRound, start as startFifty } from '../fiftyfifty/index.ts'
import { fixHandlers } from '../fixes/handlers.ts'
import type { Host } from '../locate/host.ts'
import type { AppContext, Gate, WriteRequest } from '../ports.ts'
import { makeRedactor } from '../redact.ts'
import { scanHandlers } from './handlers.ts'
import { runGate } from '../safety/gate.ts'
import {
  folderFingerprint,
  readScanSnapshot,
  removeScanSnapshot,
  snapshotPathFor,
  writeScanSnapshot
} from './snapshot.ts'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  }
})

async function makeFixtureEnv(): Promise<{
  root: string
  simsDir: string
  desktopDir: string
  stateDir: string
  ctx: AppContext
  gateRequests: WriteRequest[]
  emitted: Progress[]
  revealed: string[]
}> {
  // locate() returns realpath'd folders (macOS /private/var, Windows RUNNER~1 expanded)
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sims-helper-handlers-')))
  tempDirs.push(root)

  const userDir = join(root, 'Users', 'Lila')
  const documentsDir = join(userDir, 'Documents')
  const simsDir = join(documentsDir, 'Electronic Arts', 'The Sims 4')
  const desktopDir = join(userDir, 'Desktop')
  const localAppData = join(userDir, 'AppData', 'Local')
  const appData = join(userDir, 'AppData', 'Roaming')

  await Promise.all([
    mkdir(join(simsDir, 'Mods'), { recursive: true }),
    mkdir(desktopDir, { recursive: true }),
    mkdir(localAppData, { recursive: true })
  ])
  await writeFile(join(simsDir, 'Options.ini'), '[options]\nmodsdisabled = 0\n', 'utf8')

  const paths = appPaths({ localAppData, appData, desktopDir })
  const gateRequests: WriteRequest[] = []
  const emitted: Progress[] = []
  const revealed: string[] = []

  const gate: Gate = {
    async run(request) {
      gateRequests.push(request)
      for (const op of request.ops) {
        if (op.op === 'mkdir') {
          await mkdir(op.path, { recursive: true })
        } else if (op.op === 'write') {
          await writeFile(op.path, op.data)
        } else if (op.op === 'remove') {
          await rm(op.path, { recursive: true, force: true })
        }
      }
      return { status: 'done' }
    }
  }

  const host: Host = {
    documentsDir,
    env: { USERNAME: 'Lila', USERPROFILE: userDir },
    async readRegistry() {
      return undefined
    },
    async listProcesses() {
      return []
    },
    async fileVersion() {
      return undefined
    }
  }

  const base = sampleScan({
    folder: { path: simsDir, inOneDrive: false, newestFileAt: new Date('2026-11-23T22:15:00.000Z') }
  })
  const clock = { now: () => new Date('2026-11-24T12:00:00.000Z') }

  const ctx: AppContext = {
    host,
    clock,
    paths,
    newId: () => '20261124-120000-1122',
    redact: makeRedactor(host.env),
    gameState: async () => 'not-running',
    scan: {
      buildInventory: async () => base.inventory,
      readLogs: async () => [],
      readFolderFacts: async () => base.facts,
      findCulprits: async () => ({ status: 'off', why: 'not-ready' }),
      checkScripts: async () => ({ status: 'off', why: 'not-ready' }),
      readSaveSafety: async () => ({ status: 'off', why: 'not-ready' }),
      runRules: () => [sampleFinding()],
      clock,
      newId: () => '20261124-120000-1122',
      paths
    },
    gate,
    safety: {} as AppContext['safety'],
    fixes: {} as AppContext['fixes'],
    keyStore: {} as AppContext['keyStore'],
    updater: {} as AppContext['updater'],
    share: {} as AppContext['share'],
    pickFolder: async () => null,
    pickImage: async () => null,
    gpuJobRunning: () => false,
    holdGpuJob: () => () => {},
    openWeb: async () => 'refused',
    openGame: async () => {
      throw new Error('not in this test')
    },
    startupRecovery: async () => ({ status: 'finished', touched: [] }),
    busy: () => false,
    session: { scan: null },
    emit: (p) => emitted.push(p),
    reveal: (file) => revealed.push(file)
  }

  return { root, simsDir, desktopDir, stateDir: paths.stateDir, ctx, gateRequests, emitted, revealed }
}

describe('scanHandlers', () => {
  it('returns default settings when missing, writes updates through the gate, and refuses unknown folderPath', async () => {
    const { simsDir, ctx, gateRequests } = await makeFixtureEnv()
    const handlers = scanHandlers(ctx)

    expect(await handlers['settings:get']()).toEqual({ welcome: 'not-seen', folderPath: null })

    await expect(handlers['settings:update']({ folderPath: '/not/a/real/sims/folder' })).rejects.toThrow()
    expect(gateRequests).toHaveLength(0)

    const updated = await handlers['settings:update']({ welcome: 'seen', folderPath: simsDir })
    expect(updated).toEqual({ welcome: 'seen', folderPath: simsDir })
    expect(gateRequests).toHaveLength(1)
    expect(gateRequests[0]?.reason).toBe('state')
    expect(gateRequests[0]?.folderPath).toBeNull()

    expect(await handlers['settings:get']()).toEqual({ welcome: 'seen', folderPath: simsDir })
  })

  it('keeps the old settings and saves no report when the gate refuses with check-failed', async () => {
    const { simsDir, desktopDir, ctx } = await makeFixtureEnv()
    ctx.gate = {
      async run(request) {
        const first = request.ops[0]!
        return { status: 'refused', refusal: { reason: 'check-failed', path: 'path' in first ? first.path : '' } }
      }
    }
    const handlers = scanHandlers(ctx)

    // The message names the reason only, never the path the check was looking at.
    const refused = await handlers['settings:update']({ welcome: 'seen', folderPath: simsDir }).then(
      () => null,
      (err: unknown) => (err instanceof Error ? err.message : String(err))
    )
    expect(refused).toBe('Could not save settings: check-failed')
    expect(await handlers['settings:get']()).toEqual({ welcome: 'not-seen', folderPath: null })

    await handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
    const report = await handlers['report:build']()
    expect(report).toEqual({ status: 'failed', why: 'write-refused', detail: 'check-failed' })
    expect(await readdir(desktopDir)).toEqual([])
    await handlers['report:reveal']()
  })

  it('refuses scan:run for an unknown folderPath and stores the scan in ctx.session.scan when valid', async () => {
    const { simsDir, ctx, emitted } = await makeFixtureEnv()
    const handlers = scanHandlers(ctx)

    const bad = await handlers['scan:run']({ folderPath: '/nope/missing', symptom: 'closes' })
    expect(bad.status).toBe('failed')
    if (bad.status === 'failed') {
      expect(bad.why).toBe('folder-not-found')
    }
    expect(ctx.session.scan).toBeNull()

    const ok = await handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
    expect(ok.status).toBe('done')
    if (ok.status !== 'done') return
    expect(ctx.session.scan).toBe(ok.scan)
    expect(emitted.length).toBeGreaterThan(0)
  })

  it('refuses a folderPath that is not a string without writing or scanning', async () => {
    const { ctx, gateRequests } = await makeFixtureEnv()
    const handlers = scanHandlers(ctx)
    const scanSpy = vi.spyOn(ctx.scan, 'buildInventory')

    for (const req of [null, undefined, {}, { folderPath: 42 }, { folderPath: ['C:\\x'] }]) {
      const result = await handlers['scan:run'](req as unknown as { folderPath: string; symptom: 'closes' })
      expect(result.status).toBe('failed')
      if (result.status === 'failed') expect(result.why).toBe('folder-not-found')
    }
    expect(scanSpy).not.toHaveBeenCalled()
    expect(ctx.session.scan).toBeNull()

    for (const patch of [{ folderPath: 42 }, { folderPath: { path: 'x' } }, 'seen', 7]) {
      await expect(handlers['settings:update'](patch as unknown as { folderPath: string })).rejects.toThrow()
    }
    expect(gateRequests).toHaveLength(0)
  })

  it('locates folders, checks game state, builds a report after a scan, and reveals it', async () => {
    const { simsDir, desktopDir, ctx, revealed } = await makeFixtureEnv()
    const gameSpy = vi.spyOn(ctx, 'gameState')
    const handlers = scanHandlers(ctx)

    const located = await handlers['locate:run']()
    expect(located.folders.map((f) => f.path)).toEqual([simsDir])
    expect(located.gameRunning).toBe('not-running')

    expect(await handlers['game:check']()).toBe('not-running')
    expect(gameSpy).toHaveBeenCalledTimes(1)

    const beforeScan = await handlers['report:build']()
    expect(beforeScan.status).toBe('failed')
    if (beforeScan.status === 'failed') {
      expect(beforeScan.why).toBe('no-scan')
    }

    await handlers['scan:run']({ folderPath: simsDir, symptom: 'freezes' })

    const built = await handlers['report:build']()
    expect(built.status).toBe('saved')
    if (built.status !== 'saved') return

    await handlers['report:reveal']()
    expect(revealed).toEqual([join(desktopDir, built.fileName)])
  })

  it('re-check 20: report:build for a tested folder never packs the check-up of another folder', async () => {
    const { simsDir, desktopDir, ctx } = await makeFixtureEnv()
    const handlers = scanHandlers(ctx)
    const otherFolder = join(simsDir, '..', 'Die Sims 4')
    ctx.session.scan = sampleScan({
      folder: { path: otherFolder, inOneDrive: false, newestFileAt: new Date('2026-11-23T22:15:00.000Z') }
    })

    const res = await handlers['report:build']({ folderPath: simsDir })
    expect(res).toEqual({ status: 'failed', why: 'no-scan', detail: 'Run a check-up before creating a report.' })
    expect(await readdir(desktopDir)).toEqual([])

    // The tested folder, once checked (spelled with a trailing slash here), is packed.
    await handlers['scan:run']({ folderPath: simsDir, symptom: 'freezes' })
    const built = await handlers['report:build']({ folderPath: `${simsDir}/` })
    expect(built.status).toBe('saved')
  })

  it('waits for startupRecovery to finish before scanning', async () => {
    const { simsDir, ctx } = await makeFixtureEnv()
    const events: string[] = []
    let finishRecovery!: () => void
    ctx.startupRecovery = () =>
      new Promise((resolve) => {
        events.push('recovery:start')
        finishRecovery = () => {
          events.push('recovery:done')
          resolve({ status: 'finished', touched: [] })
        }
      })
    const origBuild = ctx.scan.buildInventory
    ctx.scan.buildInventory = async (...args) => {
      events.push('scan:inventory')
      return origBuild(...args)
    }

    const handlers = scanHandlers(ctx)
    const pending = handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
    await new Promise((r) => setTimeout(r, 20))
    expect(events).toEqual(['recovery:start'])

    finishRecovery()
    const result = await pending
    expect(result.status).toBe('done')
    expect(events).toEqual(['recovery:start', 'recovery:done', 'scan:inventory'])
  })

  it('report:build waits for unresolved startupRecovery before building a report', async () => {
    const { simsDir, ctx } = await makeFixtureEnv()
    ctx.session.scan = sampleScan({
      folder: { path: simsDir, inOneDrive: false, newestFileAt: new Date('2026-11-23T22:15:00.000Z') }
    })

    const events: string[] = []
    let finishRecovery!: () => void
    ctx.startupRecovery = () =>
      new Promise((resolve) => {
        events.push('recovery:start')
        finishRecovery = () => {
          events.push('recovery:done')
          resolve({ status: 'finished', touched: [] })
        }
      })

    const origGateRun = ctx.gate.run
    ctx.gate = {
      async run(req) {
        events.push('report:write')
        return origGateRun(req)
      }
    }

    const handlers = scanHandlers(ctx)
    let settled = false
    const pending = handlers['report:build']().then((res) => {
      settled = true
      return res
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(settled).toBe(false)
    expect(events).toEqual(['recovery:start'])

    finishRecovery()
    const built = await pending
    expect(built.status).toBe('saved')
    expect(events).toEqual(['recovery:start', 'recovery:done', 'report:write'])
  })

  it('prevents an older out-of-order scan from overwriting a newer snapshot, reporting reversed changes, or clobbering ctx.session.scan', async () => {
    const { simsDir, stateDir, ctx, gateRequests } = await makeFixtureEnv()
    const baseInv = sampleScan({
      folder: { path: simsDir, inOneDrive: false, newestFileAt: new Date('2026-11-23T22:15:00.000Z') }
    }).inventory
    const invA = {
      ...baseInv,
      files: [],
      groups: [
        {
          id: 'dir:mod-a',
          label: 'Mod A',
          source: 'folder' as const,
          files: [],
          bytes: 100,
          hasScript: false,
          curseForge: null
        }
      ]
    }
    const invB = {
      ...baseInv,
      files: [],
      groups: [
        ...invA.groups,
        {
          id: 'dir:mod-b',
          label: 'Mod B',
          source: 'folder' as const,
          files: [],
          bytes: 200,
          hasScript: false,
          curseForge: null
        }
      ]
    }

    let buildCall = 0
    let releaseScanA!: () => void
    const scanAStarted = new Promise<void>((resolve) => {
      ctx.scan.buildInventory = async () => {
        buildCall += 1
        if (buildCall === 1) {
          resolve()
          await new Promise<void>((r) => {
            releaseScanA = r
          })
          return invA
        }
        return invB
      }
    })

    let scanIdCounter = 0
    ctx.scan.newId = () => `20261124-120000-000${++scanIdCounter}`

    const handlers = scanHandlers(ctx)

    // Start scan A first; pause it mid-inventory
    const promiseA = handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
    await scanAStarted

    // Start scan B second and let it finish completely first
    const resultB = await handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
    expect(resultB.status).toBe('done')
    if (resultB.status !== 'done') return
    expect(ctx.session.scan).toBe(resultB.scan)
    expect(gateRequests).toHaveLength(2)

    // Now let older scan A finish second
    releaseScanA()
    const resultA = await promiseA
    expect(resultA.status).toBe('done')
    if (resultA.status !== 'done') return

    // Scan A must NOT report reversed changes, must NOT overwrite B's snapshot, and must NOT overwrite ctx.session.scan
    expect(resultA.scan.changes).toBeNull()
    expect(ctx.session.scan).toBe(resultB.scan)
    expect(gateRequests).toHaveLength(2)

    const persisted = await readScanSnapshot(stateDir, folderFingerprint(simsDir))
    expect(persisted?.groups).toHaveLength(2)
  })

  describe('a check-up that runs across a change to her files', () => {
    /** Two Sims folders; the inventory lists what is in each Mods folder on disk, and the first log read of a folder can pause. */
    async function makeTwoFolderEnv() {
      const env = await makeFixtureEnv()
      const simsB = join(env.simsDir, '..', 'Die Sims 4')
      await mkdir(join(simsB, 'Mods'), { recursive: true })
      await writeFile(join(simsB, 'Options.ini'), '[options]\nmodsdisabled = 0\n', 'utf8')
      await writeFile(join(simsB, 'Mods', 'b.package'), 'b')
      const baseInv = sampleScan().inventory
      const inventoryCalls: string[] = []
      env.ctx.scan.buildInventory = async ({ modsDir }) => {
        inventoryCalls.push(modsDir)
        const names = (await readdir(modsDir)).sort()
        return {
          ...baseInv,
          files: [],
          groups: names.map((name) => ({
            id: `file:${name}`,
            label: name,
            source: 'loose' as const,
            files: [],
            bytes: 1,
            hasScript: false,
            curseForge: null
          }))
        }
      }
      type Pause = { reached: Promise<void>; release: () => void; reach: () => void; released: Promise<void> }
      const pauses = new Map<string, Pause>()
      function pauseLogsOnce(folderPath: string): Pause {
        let reach!: () => void
        let release!: () => void
        const reached = new Promise<void>((r) => (reach = r))
        const released = new Promise<void>((r) => (release = r))
        const pause = { reached, release, reach, released }
        pauses.set(folderPath, pause)
        return pause
      }
      env.ctx.scan.readLogs = async ({ folderPath }) => {
        const pause = pauses.get(folderPath)
        if (pause) {
          pauses.delete(folderPath)
          pause.reach()
          await pause.released
        }
        return []
      }
      let ids = 0
      env.ctx.scan.newId = () => `20261124-120000-00${++ids}`
      return { ...env, simsB, inventoryCalls, pauseLogsOnce }
    }

    function undoThatRestores(ctx: AppContext, folderPath: string, file: string): void {
      const entry = sampleJournalEntry({
        folderPath,
        origin: { by: 'auto-fix', runId: 'run-1', issue: 'mods-not-showing' }
      })
      ctx.safety = {
        listJournal: async () => [entry],
        undo: async () => {
          await writeFile(file, 'restored')
          return { status: 'done', entry }
        }
      } as unknown as AppContext['safety']
    }

    it('re-checks instead of returning or publishing the look from before an undo in the same folder', async () => {
      const { simsDir, ctx, inventoryCalls, pauseLogsOnce } = await makeTwoFolderEnv()
      const handlers = scanHandlers(ctx)
      undoThatRestores(ctx, simsDir, join(simsDir, 'Mods', 'restored.package'))

      const pause = pauseLogsOnce(simsDir)
      const pending = handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      await pause.reached
      expect(inventoryCalls).toHaveLength(1)

      const undone = await undoAutoFixRun(ctx, 'run-1')
      expect(undone.status).toBe('done')
      pause.release()

      const result = await pending
      expect(result.status).toBe('done')
      if (result.status !== 'done') return
      expect(result.scan.inventory.groups.map((g) => g.id)).toEqual(['file:restored.package'])
      expect(ctx.session.scan).toBe(result.scan)
      expect(inventoryCalls).toHaveLength(2)
    })

    it('re-checks when the undo lands while the snapshot of the first look is being saved', async () => {
      const { simsDir, ctx, inventoryCalls } = await makeTwoFolderEnv()
      undoThatRestores(ctx, simsDir, join(simsDir, 'Mods', 'restored.package'))
      const realGate = ctx.gate
      let reach!: () => void
      let release!: () => void
      const reached = new Promise<void>((r) => (reach = r))
      const released = new Promise<void>((r) => (release = r))
      let gateCalls = 0
      ctx.gate = {
        async run(request) {
          gateCalls += 1
          if (gateCalls === 1) {
            reach()
            await released
          }
          return realGate.run(request)
        }
      }
      const handlers = scanHandlers(ctx)

      const pending = handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      await reached
      expect((await undoAutoFixRun(ctx, 'run-1')).status).toBe('done')
      release()

      const result = await pending
      expect(result.status).toBe('done')
      if (result.status !== 'done') return
      expect(result.scan.inventory.groups.map((g) => g.id)).toEqual(['file:restored.package'])
      expect(ctx.session.scan).toBe(result.scan)
      expect(inventoryCalls).toHaveLength(2)
    })

    it('re-check 21: an undo during the final snapshot save waits for it, then drops the look from before it', async () => {
      const { simsDir, ctx, inventoryCalls } = await makeTwoFolderEnv()
      undoThatRestores(ctx, simsDir, join(simsDir, 'Mods', 'restored.package'))
      const realGate = ctx.gate
      let reach!: () => void
      let release!: () => void
      const reached = new Promise<void>((r) => (reach = r))
      const released = new Promise<void>((r) => (release = r))
      let gateCalls = 0
      ctx.gate = {
        async run(request) {
          gateCalls += 1
          // Call 1 saves the staged look; call 2 saves it as accepted, after it was published.
          if (gateCalls === 2) {
            reach()
            await released
          }
          return realGate.run(request)
        }
      }
      const handlers = scanHandlers(ctx)

      const pending = handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      await reached
      expect(ctx.session.scan?.inventory.groups).toEqual([])
      const writer = undoAutoFixRun(ctx, 'run-1')
      await new Promise((r) => setTimeout(r, 20))
      await expect(stat(join(simsDir, 'Mods', 'restored.package'))).rejects.toThrow()
      release()

      // The look really was from before the undo: it is handed back, and the undo then drops it.
      const result = await pending
      expect(result.status).toBe('done')
      if (result.status !== 'done') return
      expect(result.scan.inventory.groups).toEqual([])
      expect((await writer).status).toBe('done')
      expect(ctx.session.scan).toBeNull()
      expect(inventoryCalls).toHaveLength(1)
    })

    it('keeps the check-up of another folder when an undo changes a different one', async () => {
      const { simsDir, simsB, ctx, inventoryCalls, pauseLogsOnce } = await makeTwoFolderEnv()
      const handlers = scanHandlers(ctx)
      undoThatRestores(ctx, simsDir, join(simsDir, 'Mods', 'restored.package'))

      const pause = pauseLogsOnce(simsB)
      const pending = handlers['scan:run']({ folderPath: simsB, symptom: 'closes' })
      await pause.reached

      expect((await undoAutoFixRun(ctx, 'run-1')).status).toBe('done')
      pause.release()

      const result = await pending
      expect(result.status).toBe('done')
      if (result.status !== 'done') return
      expect(result.scan.folder.path).toBe(simsB)
      expect(result.scan.inventory.groups.map((g) => g.id)).toEqual(['file:b.package'])
      expect(ctx.session.scan).toBe(result.scan)
      expect(inventoryCalls).toHaveLength(1)
    })

    it('re-check 15: waits for a fix that already moved files but has not returned, then publishes the look after it', async () => {
      const { simsDir, ctx, inventoryCalls, pauseLogsOnce } = await makeTwoFolderEnv()
      const modsDir = join(simsDir, 'Mods')
      await writeFile(join(modsDir, 'old.package'), 'old')
      const handlers = scanHandlers(ctx)
      const first = await handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      expect(first.status).toBe('done')
      expect(ctx.session.scan?.inventory.groups.map((g) => g.id)).toEqual(['file:old.package'])

      let reachMoved!: () => void
      let releaseApply!: () => void
      const moved = new Promise<void>((r) => (reachMoved = r))
      const applyReleased = new Promise<void>((r) => (releaseApply = r))
      const entry = sampleJournalEntry({ folderPath: simsDir })
      ctx.fixes = {
        async apply() {
          await mkdir(join(simsDir, 'Set aside'), { recursive: true })
          await rename(join(modsDir, 'old.package'), join(simsDir, 'Set aside', 'old.package'))
          reachMoved()
          // Still saving its journal entry: files already moved, the fix has not returned yet.
          await applyReleased
          return { status: 'done', entry }
        }
      } as unknown as AppContext['fixes']

      const pause = pauseLogsOnce(simsDir)
      const pendingScan = handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      await pause.reached
      const callsBefore = inventoryCalls.length
      const pendingFix = fixHandlers(ctx)['fix:apply']({ via: 'group', fix: 'disable-group', groupId: 'file:old.package' })
      await moved
      let scanSettled = false
      void pendingScan.then(() => (scanSettled = true))
      pause.release()
      await new Promise((r) => setTimeout(r, 30))
      expect(scanSettled).toBe(false)
      expect(ctx.session.scan?.inventory.groups.map((g) => g.id)).toEqual(['file:old.package'])
      releaseApply()

      expect((await pendingFix).status).toBe('done')
      const result = await pendingScan
      expect(result.status).toBe('done')
      if (result.status !== 'done') return
      expect(result.scan.inventory.groups.map((g) => g.id)).toEqual([])
      expect(ctx.session.scan).toBe(result.scan)
      expect(inventoryCalls.length).toBe(callsBefore + 1)
    })

    it('re-check 15: an undo during the snapshot save keeps the old baseline, so both new mods show as added', async () => {
      const { simsDir, stateDir, ctx } = await makeTwoFolderEnv()
      const modsDir = join(simsDir, 'Mods')
      const realGate = ctx.gate
      let gateCalls = 0
      let reach!: () => void
      let release!: () => void
      const reached = new Promise<void>((r) => (reach = r))
      const released = new Promise<void>((r) => (release = r))
      ctx.gate = {
        async run(request) {
          gateCalls += 1
          if (gateCalls === 3) {
            reach()
            await released
          }
          return realGate.run(request)
        }
      }
      const handlers = scanHandlers(ctx)
      // S0: neither mod A nor mod B.
      const baseline = await handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      expect(baseline.status).toBe('done')
      expect((await readScanSnapshot(stateDir, folderFingerprint(simsDir)))?.groups).toHaveLength(0)

      await writeFile(join(modsDir, 'a.package'), 'a')
      undoThatRestores(ctx, simsDir, join(modsDir, 'b.package'))
      const pending = handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      await reached
      expect((await undoAutoFixRun(ctx, 'run-1')).status).toBe('done')
      release()

      const result = await pending
      expect(result.status).toBe('done')
      if (result.status !== 'done') return
      expect(result.scan.inventory.groups.map((g) => g.id)).toEqual(['file:a.package', 'file:b.package'])
      expect(ctx.session.scan).toBe(result.scan)
      expect(result.scan.changes?.added.map((m) => m.groupId).sort()).toEqual(['file:a.package', 'file:b.package'])
      expect(ctx.session.scan?.changes?.added.map((m) => m.groupId).sort()).toEqual([
        'file:a.package',
        'file:b.package'
      ])
      const persisted = await readScanSnapshot(stateDir, folderFingerprint(simsDir))
      expect(persisted?.groups).toHaveLength(2)
    })

    it('re-check 15: a check-up that gives up puts the old baseline back and does not count as finished', async () => {
      const { simsDir, stateDir, ctx, pauseLogsOnce } = await makeTwoFolderEnv()
      const handlers = scanHandlers(ctx)
      // S0: no mods.
      expect((await handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })).status).toBe('done')
      await writeFile(join(simsDir, 'Mods', 'a.package'), 'a')

      const pause = pauseLogsOnce(simsDir)
      const older = handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      await pause.reached

      const realGate = ctx.gate
      ctx.gate = {
        async run(request) {
          const done = await realGate.run(request)
          // Her files change during every snapshot save of the newer check-up.
          bumpFolderWriteEpoch(ctx, simsDir)
          return done
        }
      }
      const newer = await handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      expect(newer.status).toBe('failed')
      ctx.gate = realGate
      expect((await readScanSnapshot(stateDir, folderFingerprint(simsDir)))?.groups).toHaveLength(0)

      pause.release()
      const result = await older
      expect(result.status).toBe('done')
      if (result.status !== 'done') return
      expect(result.scan.changes?.added.map((m) => m.groupId)).toEqual(['file:a.package'])
      expect(ctx.session.scan).toBe(result.scan)
    })

    it('re-check 16: an undo whose history read fails still holds back a check-up of that folder', async () => {
      const { simsDir, ctx, pauseLogsOnce } = await makeTwoFolderEnv()
      const entry = sampleJournalEntry({ id: 'e-1', folderPath: simsDir })
      let reachRestored!: () => void
      let releaseUndo!: () => void
      const restored = new Promise<void>((r) => (reachRestored = r))
      const undoReleased = new Promise<void>((r) => (releaseUndo = r))
      ctx.safety = {
        listJournal: async () => {
          throw new Error('EBUSY')
        },
        undo: async () => {
          await writeFile(join(simsDir, 'Mods', 'restored.package'), 'restored')
          reachRestored()
          await undoReleased
          return { status: 'done', entry }
        }
      } as unknown as AppContext['safety']
      const handlers = scanHandlers(ctx)

      const pause = pauseLogsOnce(simsDir)
      const pendingScan = handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      await pause.reached
      const pendingUndo = fixHandlers(ctx)['journal:undo']({ entryId: 'e-1' })
      await restored
      expect(hasActiveFolderWrite(ctx, simsDir)).toBe(true)
      let scanSettled = false
      void pendingScan.then(() => (scanSettled = true))
      pause.release()
      await new Promise((r) => setTimeout(r, 30))
      expect(scanSettled).toBe(false)
      expect(ctx.session.scan).toBeNull()
      releaseUndo()

      expect((await pendingUndo).status).toBe('done')
      const result = await pendingScan
      expect(result.status).toBe('done')
      if (result.status !== 'done') return
      expect(result.scan.inventory.groups.map((g) => g.id)).toEqual(['file:restored.package'])
      expect(ctx.session.scan).toBe(result.scan)
    })

    it('re-check 16: a newer check-up queued behind a thrown-away save compares against the real baseline', async () => {
      const { simsDir, stateDir, ctx } = await makeTwoFolderEnv()
      const modsDir = join(simsDir, 'Mods')
      const realGate = ctx.gate
      let gateCalls = 0
      let reach!: () => void
      let release!: () => void
      const reached = new Promise<void>((r) => (reach = r))
      const released = new Promise<void>((r) => (release = r))
      ctx.gate = {
        async run(request) {
          gateCalls += 1
          if (gateCalls === 3) {
            reach()
            await released
          }
          return realGate.run(request)
        }
      }
      const handlers = scanHandlers(ctx)
      // S0: neither mod A nor mod B.
      expect((await handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })).status).toBe('done')

      await writeFile(join(modsDir, 'a.package'), 'a')
      undoThatRestores(ctx, simsDir, join(modsDir, 'b.package'))
      const first = handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      await reached
      expect((await undoAutoFixRun(ctx, 'run-1')).status).toBe('done')
      // The second check-up sees A and B and queues for the snapshot before the first one tries again.
      const second = handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      await new Promise((r) => setTimeout(r, 30))
      release()

      const secondResult = await second
      expect(secondResult.status).toBe('done')
      if (secondResult.status !== 'done') return
      expect(secondResult.scan.changes?.added.map((m) => m.groupId).sort()).toEqual([
        'file:a.package',
        'file:b.package'
      ])
      expect((await first).status).toBe('done')
      expect((await readScanSnapshot(stateDir, folderFingerprint(simsDir)))?.groups).toHaveLength(2)
    })

    it('re-check 16: a first check-up that gives up leaves no snapshot behind', async () => {
      const { simsDir, stateDir, ctx } = await makeTwoFolderEnv()
      await writeFile(join(simsDir, 'Mods', 'a.package'), 'a')
      expect(await readScanSnapshot(stateDir, folderFingerprint(simsDir))).toBeNull()
      const realGate = ctx.gate
      ctx.gate = {
        async run(request) {
          const done = await realGate.run(request)
          // Her files change during every snapshot save.
          if (request.ops.some((op) => op.op === 'write')) bumpFolderWriteEpoch(ctx, simsDir)
          return done
        }
      }
      const handlers = scanHandlers(ctx)
      const failed = await handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      expect(failed.status).toBe('failed')
      expect(await readScanSnapshot(stateDir, folderFingerprint(simsDir))).toBeNull()

      ctx.gate = realGate
      const next = await handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      expect(next.status).toBe('done')
      if (next.status !== 'done') return
      expect(next.scan.changes).toBeNull()
    })

    it('re-check 16: the real gate lets a thrown-away first snapshot be removed from app data', async () => {
      const { simsDir, stateDir, ctx } = await makeTwoFolderEnv()
      const gate: Gate = {
        run: (request) =>
          runGate(
            {
              paths: ctx.paths,
              gameState: async () => 'not-running',
              backupStatus: async () => {
                throw new Error('not asked for app data')
              },
              shareRoot: async () => null,
              modFolderRoot: () => null
            },
            request
          )
      }
      const hash = folderFingerprint(simsDir)
      const snapshot = { format: 1 as const, folderHash: hash, at: '2026-11-24T12:00:00.000Z', gameVersion: null, groups: [] }
      expect(await writeScanSnapshot(gate, stateDir, snapshot)).toBe(true)
      expect(await readScanSnapshot(stateDir, hash)).not.toBeNull()
      expect(
        await gate.run({ reason: 'state', folderPath: null, ops: [{ op: 'remove', path: join(stateDir, 'nothing.json') }] })
      ).toEqual({ status: 'done' })
      await removeScanSnapshot(gate, stateDir, hash)
      expect(await readScanSnapshot(stateDir, hash)).toBeNull()
    })

    it('re-check 16: a look that failed because her files were moving is tried again', async () => {
      const { simsDir, ctx, inventoryCalls } = await makeTwoFolderEnv()
      const listMods = ctx.scan.buildInventory
      let calls = 0
      ctx.scan.buildInventory = async (input) => {
        calls += 1
        if (calls === 1) {
          // A change to her files moves a mod out from under the look.
          bumpFolderWriteEpoch(ctx, simsDir)
          throw new Error('ENOENT: no such file or directory')
        }
        return listMods(input)
      }
      const handlers = scanHandlers(ctx)
      const result = await handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      expect(result.status).toBe('done')
      if (result.status !== 'done') return
      expect(ctx.session.scan).toBe(result.scan)
      expect(calls).toBe(2)
      expect(inventoryCalls).toHaveLength(1)
    })

    it('re-check 17: a folder sitting where the snapshot goes is never removed when a thrown-away look is put back', async () => {
      const { simsDir, stateDir, ctx } = await makeTwoFolderEnv()
      const realGate: Gate = {
        run: (request) =>
          runGate(
            {
              paths: ctx.paths,
              gameState: async () => 'not-running',
              backupStatus: async () => {
                throw new Error('not asked for app data')
              },
              shareRoot: async () => null,
              modFolderRoot: () => null
            },
            request
          )
      }
      const snapshotPath = snapshotPathFor(stateDir, folderFingerprint(simsDir))
      await mkdir(snapshotPath, { recursive: true })
      await writeFile(join(snapshotPath, 'keep.txt'), 'keep')
      let gateCalls = 0
      ctx.gate = {
        async run(request) {
          gateCalls += 1
          const res = await realGate.run(request)
          // Her files change during the first snapshot save.
          if (gateCalls === 1) bumpFolderWriteEpoch(ctx, simsDir)
          return res
        }
      }
      const handlers = scanHandlers(ctx)
      const result = await handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      expect(result.status).toBe('done')
      expect((await stat(snapshotPath)).isDirectory()).toBe(true)
      expect(await readFile(join(snapshotPath, 'keep.txt'), 'utf8')).toBe('keep')
    })

    /** Lets the first save of each kind through, fails the put-back, and pauses one save so an undo can land in it. */
    function gateFailingRollback(ctx: AppContext, pauseAt: number, failAt: number) {
      const realGate = ctx.gate
      let gateCalls = 0
      let reach!: () => void
      let release!: () => void
      const reached = new Promise<void>((r) => (reach = r))
      const released = new Promise<void>((r) => (release = r))
      ctx.gate = {
        async run(request) {
          gateCalls += 1
          if (gateCalls === pauseAt) {
            reach()
            await released
          }
          if (gateCalls === failAt) return { status: 'failed', opsDone: 0, detail: 'disk busy' }
          return realGate.run(request)
        }
      }
      return { reached, release }
    }

    it('re-check 17: a put-back of the old baseline that fails still compares the retry against the old baseline', async () => {
      const { simsDir, stateDir, ctx } = await makeTwoFolderEnv()
      const modsDir = join(simsDir, 'Mods')
      // Calls 1 and 2 save S0 (staged, then accepted), call 3 saves the thrown-away look (S_A), call 4 is the
      // put-back of S0, which fails.
      const { reached, release } = gateFailingRollback(ctx, 3, 4)
      const handlers = scanHandlers(ctx)
      expect((await handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })).status).toBe('done')

      await writeFile(join(modsDir, 'a.package'), 'a')
      undoThatRestores(ctx, simsDir, join(modsDir, 'b.package'))
      const pending = handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      await reached
      expect((await undoAutoFixRun(ctx, 'run-1')).status).toBe('done')
      release()

      const result = await pending
      expect(result.status).toBe('done')
      if (result.status !== 'done') return
      expect(result.scan.changes?.added.map((m) => m.groupId).sort()).toEqual(['file:a.package', 'file:b.package'])
      expect(ctx.session.scan).toBe(result.scan)
      expect((await readScanSnapshot(stateDir, folderFingerprint(simsDir)))?.groups).toHaveLength(2)
    })

    it('re-check 17: a first look whose removal fails leaves the retry with no changes to show', async () => {
      const { simsDir, ctx } = await makeTwoFolderEnv()
      const modsDir = join(simsDir, 'Mods')
      // Call 1 saves the thrown-away first look (S_A), call 2 removes it, which fails.
      const { reached, release } = gateFailingRollback(ctx, 1, 2)
      const handlers = scanHandlers(ctx)

      await writeFile(join(modsDir, 'a.package'), 'a')
      undoThatRestores(ctx, simsDir, join(modsDir, 'b.package'))
      const pending = handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      await reached
      expect((await undoAutoFixRun(ctx, 'run-1')).status).toBe('done')
      release()

      const result = await pending
      expect(result.status).toBe('done')
      if (result.status !== 'done') return
      expect(result.scan.inventory.groups.map((g) => g.id)).toEqual(['file:a.package', 'file:b.package'])
      expect(result.scan.changes).toBeNull()

      // The next check-up compares against the accepted look, not the thrown-away one.
      await writeFile(join(modsDir, 'c.package'), 'c')
      const next = await handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      expect(next.status).toBe('done')
      if (next.status !== 'done') return
      expect(next.scan.changes?.added.map((m) => m.groupId)).toEqual(['file:c.package'])
    })

    /** Starts an undo while a save is paused and checks it has not touched her files or the folder's count yet. */
    async function undoWaitsBehindSave(ctx: AppContext, simsDir: string, restored: string) {
      const epochBefore = folderWriteEpoch(ctx, simsDir)
      const writer = undoAutoFixRun(ctx, 'run-1')
      await new Promise((r) => setTimeout(r, 20))
      await expect(stat(restored)).rejects.toThrow()
      expect(folderWriteEpoch(ctx, simsDir)).toBe(epochBefore)
      expect(hasActiveFolderWrite(ctx, simsDir)).toBe(false)
      // Wrapped, since an async function handed back the bare promise would wait for the undo itself.
      return { writer }
    }

    it('re-check 21: an undo during the final save waits for it, and a restart compares against that accepted look', async () => {
      const { simsDir, stateDir, ctx } = await makeTwoFolderEnv()
      const modsDir = join(simsDir, 'Mods')
      // Calls 1 and 2 save S0, call 3 saves the next look as staged and call 4, its final save, pauses.
      const { reached, release } = gateFailingRollback(ctx, 4, Number.POSITIVE_INFINITY)
      const handlers = scanHandlers(ctx)
      expect((await handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })).status).toBe('done')

      await writeFile(join(modsDir, 'a.package'), 'a')
      undoThatRestores(ctx, simsDir, join(modsDir, 'b.package'))
      const pending = handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      await reached
      const { writer } = await undoWaitsBehindSave(ctx, simsDir, join(modsDir, 'b.package'))
      release()

      // The look from before the undo is accepted cleanly; then the undo runs and drops it.
      const result = await pending
      expect(result.status).toBe('done')
      if (result.status !== 'done') return
      expect(result.scan.inventory.groups.map((g) => g.id)).toEqual(['file:a.package'])
      expect(result.scan.changes?.added.map((m) => m.groupId)).toEqual(['file:a.package'])
      expect((await writer).status).toBe('done')
      expect(await readFile(join(modsDir, 'b.package'), 'utf8')).toBe('restored')
      expect(ctx.session.scan).toBeNull()
      expect((await readScanSnapshot(stateDir, folderFingerprint(simsDir)))?.groups).toHaveLength(1)

      // The app restarts: the accepted look is the baseline, so only the restored mod shows as added.
      const restarted = scanHandlers(ctx)
      const next = await restarted['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      expect(next.status).toBe('done')
      if (next.status !== 'done') return
      expect(next.scan.changes?.added.map((m) => m.groupId)).toEqual(['file:b.package'])
    })

    it('re-check 21: a first look whose final save an undo waits for is the baseline after a restart', async () => {
      const { simsDir, stateDir, ctx } = await makeTwoFolderEnv()
      const modsDir = join(simsDir, 'Mods')
      // Call 1 saves the first look as staged and call 2, its final save, pauses.
      const { reached, release } = gateFailingRollback(ctx, 2, Number.POSITIVE_INFINITY)
      const handlers = scanHandlers(ctx)

      await writeFile(join(modsDir, 'a.package'), 'a')
      undoThatRestores(ctx, simsDir, join(modsDir, 'b.package'))
      const pending = handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      await reached
      const { writer } = await undoWaitsBehindSave(ctx, simsDir, join(modsDir, 'b.package'))
      release()

      const result = await pending
      expect(result.status).toBe('done')
      if (result.status !== 'done') return
      expect(result.scan.inventory.groups.map((g) => g.id)).toEqual(['file:a.package'])
      expect(result.scan.changes).toBeNull()
      expect((await writer).status).toBe('done')
      expect(ctx.session.scan).toBeNull()
      expect((await readScanSnapshot(stateDir, folderFingerprint(simsDir)))?.groups).toHaveLength(1)

      const restarted = scanHandlers(ctx)
      const next = await restarted['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      expect(next.status).toBe('done')
      if (next.status !== 'done') return
      expect(next.scan.changes?.added.map((m) => m.groupId)).toEqual(['file:b.package'])
    })

    it('re-check 21: a final save that fails while an undo waits leaves the old baseline after a restart', async () => {
      const { simsDir, ctx } = await makeTwoFolderEnv()
      const modsDir = join(simsDir, 'Mods')
      // Calls 1 and 2 save S0, call 3 saves the next look as staged, and call 4, its final save, pauses and fails.
      const { reached, release } = gateFailingRollback(ctx, 4, 4)
      const handlers = scanHandlers(ctx)
      expect((await handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })).status).toBe('done')

      await writeFile(join(modsDir, 'a.package'), 'a')
      undoThatRestores(ctx, simsDir, join(modsDir, 'b.package'))
      const pending = handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      await reached
      const { writer } = await undoWaitsBehindSave(ctx, simsDir, join(modsDir, 'b.package'))
      release()

      const result = await pending
      expect(result.status).toBe('done')
      if (result.status !== 'done') return
      expect(result.scan.changes?.added.map((m) => m.groupId)).toEqual(['file:a.package'])
      expect((await writer).status).toBe('done')

      // Still staged on disk, so a restart compares against S0: both mods show as added.
      const restarted = scanHandlers(ctx)
      const next = await restarted['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      expect(next.status).toBe('done')
      if (next.status !== 'done') return
      expect(next.scan.changes?.added.map((m) => m.groupId).sort()).toEqual(['file:a.package', 'file:b.package'])
    })

    /** The real gate in app data, wrapped: one save pauses so an undo can land in it, and later calls can fail. */
    function realGatePausingAt(ctx: AppContext, pauseAt: number, failFrom: number) {
      const realGate: Gate = {
        run: (request) =>
          runGate(
            {
              paths: ctx.paths,
              gameState: async () => 'not-running',
              backupStatus: async () => {
                throw new Error('not asked for app data')
              },
              shareRoot: async () => null,
              modFolderRoot: () => null
            },
            request
          )
      }
      let gateCalls = 0
      let failing = true
      let reach!: () => void
      let release!: () => void
      const reached = new Promise<void>((r) => (reach = r))
      const released = new Promise<void>((r) => (release = r))
      ctx.gate = {
        async run(request) {
          gateCalls += 1
          if (gateCalls === pauseAt) {
            reach()
            await released
          }
          if (failing && gateCalls >= failFrom) return { status: 'failed', opsDone: 0, detail: 'disk busy' }
          return realGate.run(request)
        }
      }
      return {
        reached,
        release,
        heal: () => {
          failing = false
        }
      }
    }

    it('re-check 18: a damaged snapshot file replaced by a thrown-away look leaves the retry with no changes', async () => {
      const { simsDir, stateDir, ctx } = await makeTwoFolderEnv()
      const modsDir = join(simsDir, 'Mods')
      await mkdir(stateDir, { recursive: true })
      await writeFile(snapshotPathFor(stateDir, folderFingerprint(simsDir)), '{broken')
      // Call 1 saves the thrown-away look over the damaged file; nothing fails.
      const { reached, release } = realGatePausingAt(ctx, 1, Number.POSITIVE_INFINITY)
      const handlers = scanHandlers(ctx)

      await writeFile(join(modsDir, 'a.package'), 'a')
      undoThatRestores(ctx, simsDir, join(modsDir, 'b.package'))
      const pending = handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      await reached
      expect((await undoAutoFixRun(ctx, 'run-1')).status).toBe('done')
      release()

      const result = await pending
      expect(result.status).toBe('done')
      if (result.status !== 'done') return
      expect(result.scan.inventory.groups.map((g) => g.id)).toEqual(['file:a.package', 'file:b.package'])
      expect(result.scan.changes).toBeNull()
    })

    it('re-check 18: a put-back that fails keeps the old baseline after the app restarts', async () => {
      const { simsDir, stateDir, ctx } = await makeTwoFolderEnv()
      const modsDir = join(simsDir, 'Mods')
      // Calls 1 and 2 save S0. Call 3 saves the thrown-away look and pauses; every save after it fails.
      const { reached, release, heal } = realGatePausingAt(ctx, 3, 4)
      const handlers = scanHandlers(ctx)
      expect((await handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })).status).toBe('done')
      expect((await readScanSnapshot(stateDir, folderFingerprint(simsDir)))?.groups).toHaveLength(0)

      await writeFile(join(modsDir, 'a.package'), 'a')
      undoThatRestores(ctx, simsDir, join(modsDir, 'b.package'))
      const pending = handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      await reached
      expect((await undoAutoFixRun(ctx, 'run-1')).status).toBe('done')
      release()
      expect((await pending).status).toBe('done')

      // The app restarts: fresh handlers, and saves work again.
      heal()
      const restarted = scanHandlers(ctx)
      const next = await restarted['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      expect(next.status).toBe('done')
      if (next.status !== 'done') return
      expect(next.scan.changes?.added.map((m) => m.groupId).sort()).toEqual(['file:a.package', 'file:b.package'])
    })

    it('re-check 18: a first look whose removal fails shows no changes after the app restarts', async () => {
      const { simsDir, ctx } = await makeTwoFolderEnv()
      const modsDir = join(simsDir, 'Mods')
      // Call 1 saves the thrown-away first look and pauses; every save after it fails.
      const { reached, release, heal } = realGatePausingAt(ctx, 1, 2)
      const handlers = scanHandlers(ctx)

      await writeFile(join(modsDir, 'a.package'), 'a')
      undoThatRestores(ctx, simsDir, join(modsDir, 'b.package'))
      const pending = handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      await reached
      expect((await undoAutoFixRun(ctx, 'run-1')).status).toBe('done')
      release()
      expect((await pending).status).toBe('done')

      heal()
      const restarted = scanHandlers(ctx)
      const next = await restarted['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      expect(next.status).toBe('done')
      if (next.status !== 'done') return
      expect(next.scan.changes).toBeNull()
    })

    it('re-check 18: a check-up waits for a 50/50 round that is part way through moving mods', async () => {
      const { simsDir, ctx } = await makeTwoFolderEnv()
      const modsDir = join(simsDir, 'Mods')
      await writeFile(join(modsDir, 'a.package'), 'a')
      const handlers = scanHandlers(ctx)
      const baseline = await handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      expect(baseline.status).toBe('done')
      if (baseline.status !== 'done') return

      // The round's first move takes a.package out of Mods, then pauses before the rest of the round.
      const holding = join(ctx.paths.holdingDir, 'a.package')
      let reach!: () => void
      let release!: () => void
      const reached = new Promise<void>((r) => (reach = r))
      const released = new Promise<void>((r) => (release = r))
      let paused = false
      const firstMove = async () => {
        if (paused) return
        paused = true
        await mkdir(ctx.paths.holdingDir, { recursive: true })
        await rename(join(modsDir, 'a.package'), holding)
        reach()
        await released
      }
      ctx.fixes = {
        disabledGroups: async () => [],
        setAside: async () => {
          await firstMove()
          return { status: 'done', entries: [] }
        },
        putBack: async () => {
          await firstMove()
          return { status: 'done', entries: [] }
        },
        clearCaches: async () => {
          await firstMove()
          return { status: 'done', entry: sampleJournalEntry({ action: 'clear-caches' }) }
        }
      } as unknown as AppContext['fixes']

      expect((await startFifty(ctx, baseline.scan)).status).toBe('ok')
      const round = beginRound(ctx)
      await reached
      expect(hasActiveFolderWrite(ctx, simsDir)).toBe(true)

      let scanSettled = false
      const pendingScan = handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      void pendingScan.then(() => (scanSettled = true))
      await new Promise((r) => setTimeout(r, 30))
      expect(scanSettled).toBe(false)
      expect(ctx.session.scan).toBe(baseline.scan)

      release()
      expect((await round).status).toBe('ok')
      const result = await pendingScan
      expect(result.status).toBe('done')
      if (result.status !== 'done') return
      expect(result.scan.inventory.groups.map((g) => g.id)).toEqual([])
      expect(ctx.session.scan).toBe(result.scan)
    })

    it('gives up without publishing when her files keep changing on every try', async () => {
      const { simsDir, ctx, inventoryCalls } = await makeTwoFolderEnv()
      ctx.scan.readLogs = async () => {
        bumpFolderWriteEpoch(ctx, simsDir)
        return []
      }
      const handlers = scanHandlers(ctx)

      const result = await handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      expect(result).toEqual({
        status: 'failed',
        why: 'unexpected',
        detail: 'Your Mods folder changed while the check-up was running. Try checking again.'
      })
      expect(ctx.session.scan).toBeNull()
      expect(inventoryCalls).toHaveLength(3)
    })
  })

  describe('choosing another Sims 4 folder (setup guide or folder picker)', () => {
    /** Adds a second, OneDrive Sims 4 folder next to the local one, so locate() finds both. */
    async function makeLocalAndOneDriveEnv() {
      const env = await makeFixtureEnv()
      const oneDriveRoot = join(env.root, 'Users', 'Lila', 'OneDrive')
      const oneDriveSims = join(oneDriveRoot, 'Documents', 'Electronic Arts', 'The Sims 4')
      await mkdir(join(oneDriveSims, 'Mods'), { recursive: true })
      await writeFile(join(oneDriveSims, 'Options.ini'), '[options]\nmodsdisabled = 0\n', 'utf8')
      env.ctx.host = { ...env.ctx.host, env: { ...env.ctx.host.env, OneDrive: oneDriveRoot } }
      return { ...env, oneDriveSims: await realpath(oneDriveSims) }
    }

    /** Pauses the next buildInventory call until the returned release() is called. */
    function pauseNextInventory(ctx: AppContext): { started: Promise<void>; release: () => void } {
      const original = ctx.scan.buildInventory
      let release!: () => void
      let markStarted!: () => void
      const started = new Promise<void>((resolve) => {
        markStarted = resolve
      })
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      let paused = false
      ctx.scan.buildInventory = async (...args) => {
        if (!paused) {
          paused = true
          markStarted()
          await gate
        }
        return await original(...args)
      }
      return { started, release }
    }

    it('drops the check-up of the old folder when she saves the other one, and keeps it when the folder is the same', async () => {
      const { simsDir, oneDriveSims, ctx } = await makeLocalAndOneDriveEnv()
      const handlers = scanHandlers(ctx)

      const local = await handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      expect(local.status).toBe('done')
      if (local.status !== 'done') return
      expect(ctx.session.scan).toBe(local.scan)

      // Saving the same folder again keeps the check-up that is already right.
      await handlers['settings:update']({ folderPath: simsDir })
      expect(ctx.session.scan).toBe(local.scan)

      // Saving the OneDrive folder means nothing may act on the local folder's check-up any more.
      expect(await handlers['settings:update']({ folderPath: oneDriveSims })).toEqual({
        welcome: 'not-seen',
        folderPath: oneDriveSims
      })
      expect(ctx.session.scan).toBeNull()
    })

    it('keeps the check-up when the folder change could not be saved', async () => {
      const { simsDir, oneDriveSims, ctx } = await makeLocalAndOneDriveEnv()
      const handlers = scanHandlers(ctx)
      const local = await handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      if (local.status !== 'done') throw new Error('scan failed')

      const realGate = ctx.gate
      ctx.gate = {
        async run(request) {
          if (request.reason === 'state') return { status: 'failed', opsDone: 0, detail: 'disk full' }
          return await realGate.run(request)
        }
      }
      await expect(handlers['settings:update']({ folderPath: oneDriveSims })).rejects.toThrow(/disk full/)
      expect(ctx.session.scan).toBe(local.scan)

      // A folder that is not one of hers is refused before anything changes.
      await expect(handlers['settings:update']({ folderPath: '/not/a/sims/folder' })).rejects.toThrow()
      expect(ctx.session.scan).toBe(local.scan)
    })

    it('never publishes a check-up of the old folder that was still running when she chose the other one', async () => {
      const { simsDir, oneDriveSims, ctx } = await makeLocalAndOneDriveEnv()
      const handlers = scanHandlers(ctx)

      const paused = pauseNextInventory(ctx)
      const oldLook = handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      await paused.started

      await handlers['settings:update']({ folderPath: oneDriveSims })
      paused.release()

      const result = await oldLook
      expect(result.status).toBe('failed')
      expect(ctx.session.scan).toBeNull()

      // A check-up she starts afterwards is published as usual, even of the old folder (an explicit re-check).
      const again = await handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      expect(again.status).toBe('done')
      if (again.status !== 'done') return
      expect(ctx.session.scan).toBe(again.scan)
    })

    it('does not return the old scan if the folder changes during the final snapshot write', async () => {
      const { simsDir, oneDriveSims, ctx } = await makeLocalAndOneDriveEnv()
      const handlers = scanHandlers(ctx)
      const gate = ctx.gate
      let switched = false
      ctx.gate = {
        async run(request) {
          // The accepted snapshot is saved after the session is updated, before the IPC call returns.
          if (!switched && ctx.session.scan?.folder.path === simsDir) {
            switched = true
            await handlers['settings:update']({ folderPath: oneDriveSims })
          }
          return gate.run(request)
        }
      }

      const result = await handlers['scan:run']({ folderPath: simsDir, symptom: 'closes' })
      expect(switched).toBe(true)
      expect(ctx.session.scan).toBeNull()
      expect(result.status).toBe('failed')
    })

    it('still publishes a running check-up of the folder she just chose', async () => {
      const { oneDriveSims, ctx } = await makeLocalAndOneDriveEnv()
      const handlers = scanHandlers(ctx)

      const paused = pauseNextInventory(ctx)
      const look = handlers['scan:run']({ folderPath: oneDriveSims, symptom: 'closes' })
      await paused.started

      await handlers['settings:update']({ folderPath: oneDriveSims })
      paused.release()

      const result = await look
      expect(result.status).toBe('done')
      if (result.status !== 'done') return
      expect(ctx.session.scan).toBe(result.scan)
    })
  })

  describe('settings saved one after another', () => {
    it('never loses welcome=seen saved while a folder save is still looking for her folders', async () => {
      const { simsDir, ctx } = await makeFixtureEnv()
      let releaseLocate!: () => void
      const locateHeld = new Promise<void>((resolve) => {
        releaseLocate = resolve
      })
      let markLocating!: () => void
      const locating = new Promise<void>((resolve) => {
        markLocating = resolve
      })
      let held = false
      ctx.host = {
        ...ctx.host,
        async listProcesses() {
          if (!held) {
            held = true
            markLocating()
            await locateHeld
          }
          return []
        }
      }
      const handlers = scanHandlers(ctx)

      const folderSave = handlers['settings:update']({ folderPath: simsDir })
      await locating
      // She clicks Skip while the folder save is still finding her folders: this save must not wait on that look.
      const skipSave = await handlers['settings:update']({ welcome: 'seen' })
      expect(skipSave.welcome).toBe('seen')
      releaseLocate()
      expect(await folderSave).toEqual({ welcome: 'seen', folderPath: simsDir })

      expect(await handlers['settings:get']()).toEqual({ welcome: 'seen', folderPath: simsDir })
    })

    it('a save that fails does not hold up the next one', async () => {
      const { simsDir, ctx } = await makeFixtureEnv()
      const realGate = ctx.gate
      let calls = 0
      ctx.gate = {
        async run(request) {
          calls += 1
          if (calls === 1) throw new Error('gate crashed')
          return await realGate.run(request)
        }
      }
      const handlers = scanHandlers(ctx)

      await expect(handlers['settings:update']({ welcome: 'seen' })).rejects.toThrow('gate crashed')
      expect(await handlers['settings:update']({ folderPath: simsDir })).toEqual({
        welcome: 'not-seen',
        folderPath: simsDir
      })
      expect(await handlers['settings:update']({ welcome: 'seen' })).toEqual({ welcome: 'seen', folderPath: simsDir })
    })
  })
})
