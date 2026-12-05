// @vitest-environment node
// PR 1 + PR 4 handler & four-places read-boundary tests (docs/plan/v0.8.0-cc-inspector.md §2, §5, §8).
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateFixture, loadSpec } from '../../../scripts/fixtures/make-fixture.ts'
import type { Progress } from '../../shared/model.ts'
import { sampleScan } from '../../shared/testing/sample.ts'
import { appPaths } from '../app-paths.ts'
import * as fsRead from '../fs-read.ts'
import { buildInventory } from '../inventory/index.ts'
import type { Host } from '../locate/host.ts'
import type { AppContext } from '../ports.ts'
import { createContext } from '../services.ts'
import { EaKeyIndexCache } from './ea-index.ts'
import { ccInspectorHandlers } from './handlers.ts'
import { scanTrayFolder } from './tray/index.ts'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function untouchableContext(): AppContext {
  return new Proxy({} as AppContext, {
    get(_target, prop) {
      throw new Error(`ccInspectorHandlers touched ctx.${String(prop)} while CC_INSPECTOR_READY is false`)
    }
  })
}

function makeFakeHost(root: string): Host {
  return {
    env: { USERPROFILE: root, LOCALAPPDATA: join(root, 'local'), APPDATA: join(root, 'roaming') },
    documentsDir: join(root, 'Documents'),
    async fileVersion() {
      return undefined
    },
    async readRegistry() {
      return undefined
    },
    async listProcesses() {
      return []
    }
  }
}

describe('ccInspectorHandlers (disabled guard & default enabled)', () => {
  it('returns { status: "not-ready" } on every channel without touching any port on ctx when disabled', async () => {
    const handlers = ccInspectorHandlers(untouchableContext(), { enabled: false })

    expect(await handlers['ccinspector:status'](undefined)).toEqual({ status: 'not-ready' })
    expect(await handlers['ccinspector:build']({})).toEqual({ status: 'not-ready' })
    expect(await handlers['ccinspector:cancel'](undefined)).toEqual({ status: 'not-ready' })
    expect(
      await handlers['ccinspector:items']({ snapshotId: '20261203-080000-0001', page: 0, pageSize: 20 })
    ).toEqual({ status: 'not-ready' })
    expect(await handlers['ccinspector:tray']({ snapshotId: '20261203-080000-0001' })).toEqual({
      status: 'not-ready'
    })
    expect(
      await handlers['ccinspector:thumbnail']({
        snapshotId: '20261203-080000-0001',
        of: 'item',
        itemId: 'i1'
      })
    ).toEqual({ status: 'not-ready' })
  })

  it('defaults to enabled when options.enabled is omitted', async () => {
    const dir = await makeTempDir('cc-default-on-')
    const ctx = createContext({
      host: makeFakeHost(dir),
      paths: appPaths({
        localAppData: join(dir, 'local'),
        appData: join(dir, 'roaming'),
        desktopDir: join(dir, 'desktop'),
        env: {}
      }),
      safeStorage: {
        isEncryptionAvailable: () => false,
        encryptString: (t) => Buffer.from(t, 'utf8'),
        decryptString: (d) => Buffer.from(d).toString('utf8')
      },
      emit: () => {},
      reveal: () => {}
    })
    const handlers = ccInspectorHandlers(ctx)
    expect(await handlers['ccinspector:status'](undefined)).toEqual({
      status: 'ok',
      building: false,
      snapshot: null
    })
  })
})

describe('ccInspectorHandlers (PR 4 enabled service & four-places read boundary)', () => {
  it('builds a snapshot from the last scan, opens files only inside the four allowed places, serves pages/tray/thumbs, and enforces stale/bad-request', async () => {
    const dir = await makeTempDir('cc-hdl-')
    const specPath = join(import.meta.dirname, '../../../scripts/fixtures/specs/v08-cc-inspector.json')
    await generateFixture(await loadSpec(specPath), dir)

    const simsFolder = join(dir, 'Users', 'Player', 'Documents', 'Electronic Arts', 'The Sims 4')
    const gameInstall = join(dir, 'Program Files', 'EA Games', 'The Sims 4')
    const modsDir = join(simsFolder, 'Mods')
    const inv = await buildInventory({ modsDir, curseForgeInstanceFile: null })

    const progressEvents: Progress[] = []
    const ctx = createContext({
      host: makeFakeHost(dir),
      paths: appPaths({ localAppData: join(dir, 'local'), appData: join(dir, 'roaming'), desktopDir: join(dir, 'desktop'), env: {} }),
      safeStorage: {
        isEncryptionAvailable: () => false,
        encryptString: (t) => Buffer.from(t, 'utf8'),
        decryptString: (d) => Buffer.from(d).toString('utf8')
      },
      emit: (p) => progressEvents.push(p),
      reveal: () => {}
    })

    const handlers = ccInspectorHandlers(ctx, { enabled: true })

    // No scan yet -> no-scan
    expect(await handlers['ccinspector:status'](undefined)).toEqual({ status: 'ok', building: false, snapshot: null })
    expect(await handlers['ccinspector:build']({})).toEqual({ status: 'no-scan' })
    expect(await handlers['ccinspector:cancel'](undefined)).toEqual({ status: 'nothing-running' })

    const baseScan = sampleScan()
    ctx.session.scan = {
      ...baseScan,
      id: 'scan-v08',
      folder: { ...baseScan.folder, path: simsFolder },
      game: { path: gameInstall, version: '1.130.60.1030', packs: ['EP01', 'GP02'] },
      inventory: inv
    }

    // Spy on every file opened via openForRead to enforce the §2 four-places rule
    const openedPaths: string[] = []
    const realOpen = fsRead.openForRead
    vi.spyOn(fsRead, 'openForRead').mockImplementation(async (filePath: string) => {
      openedPaths.push(resolve(filePath))
      return await realOpen(filePath)
    })

    const built = await handlers['ccinspector:build']({})
    expect(built.status).toBe('done')
    if (built.status !== 'done') return

    const snapId = built.snapshot.snapshotId
    expect(built.snapshot.packages).toBeGreaterThan(0)
    expect(built.snapshot.items).toBeGreaterThan(0)
    expect(built.snapshot.trayItems).toBe(4)
    expect(built.snapshot.meshCheck).toEqual({ state: 'on' })
    expect(progressEvents.some((p) => p.task === 'cc-inspector')).toBe(true)

    // Repeat build without refresh reuses same snapshotId
    const reused = await handlers['ccinspector:build']({})
    expect(reused.status === 'done' && reused.snapshot.snapshotId).toBe(snapId)

    // Query items page & item thumbnail
    const page0 = await handlers['ccinspector:items']({ snapshotId: snapId, page: 0, pageSize: 10 })
    expect(page0.status).toBe('ok')
    if (page0.status !== 'ok') return
    expect(page0.items.length).toBeGreaterThan(0)

    const withThumb = page0.items.find((i) => i.hasThumb)!
    const itemThumb = await handlers['ccinspector:thumbnail']({
      snapshotId: snapId,
      of: 'item',
      itemId: withThumb.id
    })
    expect(itemThumb.status).toBe('ok')
    if (itemThumb.status === 'ok') {
      expect(itemThumb.dataUrl.startsWith('data:image/jpeg;base64,')).toBe(true)
    }

    // Query Library list, detail, and tray thumbnail
    const trayList = await handlers['ccinspector:tray']({ snapshotId: snapId })
    expect(trayList.status).toBe('ok')
    if (trayList.status !== 'ok' || !('trayItems' in trayList)) return
    const sunny = trayList.trayItems.find((t) => t.title === 'Sunny Family')!
    const trayDetail = await handlers['ccinspector:tray']({ snapshotId: snapId, trayId: sunny.id })
    expect(trayDetail.status).toBe('ok')
    const trayThumb = await handlers['ccinspector:thumbnail']({
      snapshotId: snapId,
      of: 'tray',
      trayId: sunny.id,
      index: 0
    })
    expect(trayThumb.status).toBe('ok')

    // Verify EVERY opened file stayed strictly inside the four allowed places (§2 rule 2)
    const allowedRoots = [
      resolve(simsFolder, 'Mods'),
      resolve(simsFolder, 'Tray'),
      resolve(simsFolder, 'localthumbcache.package'),
      resolve(gameInstall)
    ]
    expect(openedPaths.length).toBeGreaterThan(0)
    for (const p of openedPaths) {
      const ok = allowedRoots.some((root) => p === root || p.startsWith(`${root}/`) || p.startsWith(`${root}\\`))
      expect(ok, `unexpected opened path outside the four allowed places: ${p}`).toBe(true)
      expect(p.toLowerCase()).not.toContain('saves')
    }

    // Verify resolveSetAside + markSetAside hide set-aside packages from items and update live status() counts
    const firstPkgId = page0.packages[0]!.id
    const resolved = ctx.ccInspector!.resolveSetAside(snapId, [firstPkgId])
    expect(resolved).toEqual([page0.packages[0]!.relPath])
    // Wrong snapshotId returns null
    expect(ctx.ccInspector!.resolveSetAside('wrong-snap', [firstPkgId])).toBeNull()
    ctx.ccInspector!.markSetAside(snapId, [firstPkgId])
    // Already set aside -> resolveSetAside returns null
    expect(ctx.ccInspector!.resolveSetAside(snapId, [firstPkgId])).toBeNull()
    const afterSetAsidePage = await handlers['ccinspector:items']({ snapshotId: snapId, page: 0, pageSize: 50 })
    expect(afterSetAsidePage.status).toBe('ok')
    if (afterSetAsidePage.status === 'ok') {
      expect(afterSetAsidePage.packages.some((p) => p.id === firstPkgId)).toBe(false)
    }
    const liveStatus = await handlers['ccinspector:status'](undefined)
    expect(liveStatus.status === 'ok' && liveStatus.snapshot!.packages).toBe(built.snapshot.packages - 1)

    // Bad-request validation
    expect(await handlers['ccinspector:items']({ snapshotId: 'BAD_ID!', page: 0, pageSize: 10 })).toEqual({
      status: 'bad-request'
    })
    expect(await handlers['ccinspector:items']({ snapshotId: snapId, page: -1, pageSize: 10 })).toEqual({
      status: 'bad-request'
    })
    expect(await handlers['ccinspector:tray']({ snapshotId: snapId, trayId: 't9999' })).toEqual({
      status: 'bad-request'
    })

    // Concurrent build answers 'busy', and cancel mid-build answers 'cancelled'
    let releaseRead: (() => void) | null = null
    const slowedOpen = fsRead.openForRead
    vi.spyOn(fsRead, 'openForRead').mockImplementationOnce(async (p) => {
      await new Promise<void>((resolveWait) => {
        releaseRead = resolveWait
      })
      return await slowedOpen(p)
    })
    const firstBuildPromise = handlers['ccinspector:build']({ refresh: true })
    await new Promise((r) => setTimeout(r, 15))
    expect(await handlers['ccinspector:build']({ refresh: true })).toEqual({ status: 'busy' })
    expect(await handlers['ccinspector:cancel'](undefined)).toEqual({ status: 'cancelled' })
    if (releaseRead) (releaseRead as () => void)()
    expect(await firstBuildPromise).toEqual({ status: 'cancelled' })

    // New scan makes previous snapshot stale
    ctx.session.scan = { ...ctx.session.scan, id: 'scan-newer' }
    expect(await handlers['ccinspector:items']({ snapshotId: snapId, page: 0, pageSize: 10 })).toEqual({
      status: 'stale'
    })
    expect(ctx.ccInspector!.resolveSetAside(snapId, [page0.packages[1]!.id])).toBeNull()
  })

  it('cancels cleanly during scanTrayFolder without publishing a snapshot', async () => {
    const dir = await makeTempDir('cc-cancel-tray-')
    const specPath = join(import.meta.dirname, '../../../scripts/fixtures/specs/v08-cc-inspector.json')
    await generateFixture(await loadSpec(specPath), dir)
    const simsFolder = join(dir, 'Users', 'Player', 'Documents', 'Electronic Arts', 'The Sims 4')
    const gameInstall = join(dir, 'Program Files', 'EA Games', 'The Sims 4')
    const inv = await buildInventory({ modsDir: join(simsFolder, 'Mods'), curseForgeInstanceFile: null })

    const ctx = createContext({
      host: makeFakeHost(dir),
      paths: appPaths({ localAppData: join(dir, 'local'), appData: join(dir, 'roaming'), desktopDir: join(dir, 'desktop'), env: {} }),
      safeStorage: {
        isEncryptionAvailable: () => false,
        encryptString: (t) => Buffer.from(t, 'utf8'),
        decryptString: (d) => Buffer.from(d).toString('utf8')
      },
      emit: () => {},
      reveal: () => {}
    })
    ctx.ccInspector = undefined
    const baseScan = sampleScan()
    ctx.session.scan = {
      ...baseScan,
      id: 'scan-cancel-tray',
      folder: { ...baseScan.folder, path: simsFolder },
      game: { path: gameInstall, version: '1.130.60.1030', packs: ['EP01'] },
      inventory: inv
    }

    let enteredTray!: () => void
    const trayEntered = new Promise<void>((r) => {
      enteredTray = r
    })
    let releaseTray!: () => void
    const trayGate = new Promise<void>((r) => {
      releaseTray = r
    })
    let observedAborted = false
    const pausedScanTray: typeof scanTrayFolder = async (folderPath, opts) => {
      enteredTray()
      await trayGate
      observedAborted = opts?.signal?.aborted === true
      return await scanTrayFolder(folderPath, opts)
    }

    const handlers = ccInspectorHandlers(ctx, { enabled: true, scanTray: pausedScanTray })
    const buildPromise = handlers['ccinspector:build']({ refresh: true })
    await trayEntered
    expect(await handlers['ccinspector:cancel'](undefined)).toEqual({ status: 'cancelled' })
    releaseTray()

    expect(await buildPromise).toEqual({ status: 'cancelled' })
    expect(observedAborted).toBe(true)
    expect(await handlers['ccinspector:status'](undefined)).toEqual({
      status: 'ok',
      building: false,
      snapshot: null
    })
  })

  it('cancels cleanly during EA key index build without publishing a snapshot', async () => {
    const dir = await makeTempDir('cc-cancel-ea-')
    const specPath = join(import.meta.dirname, '../../../scripts/fixtures/specs/v08-cc-inspector.json')
    await generateFixture(await loadSpec(specPath), dir)
    const simsFolder = join(dir, 'Users', 'Player', 'Documents', 'Electronic Arts', 'The Sims 4')
    const gameInstall = join(dir, 'Program Files', 'EA Games', 'The Sims 4')
    const inv = await buildInventory({ modsDir: join(simsFolder, 'Mods'), curseForgeInstanceFile: null })

    const ctx = createContext({
      host: makeFakeHost(dir),
      paths: appPaths({ localAppData: join(dir, 'local'), appData: join(dir, 'roaming'), desktopDir: join(dir, 'desktop'), env: {} }),
      safeStorage: {
        isEncryptionAvailable: () => false,
        encryptString: (t) => Buffer.from(t, 'utf8'),
        decryptString: (d) => Buffer.from(d).toString('utf8')
      },
      emit: () => {},
      reveal: () => {}
    })
    ctx.ccInspector = undefined
    const baseScan = sampleScan()
    ctx.session.scan = {
      ...baseScan,
      id: 'scan-cancel-ea',
      folder: { ...baseScan.folder, path: simsFolder },
      game: { path: gameInstall, version: '1.130.60.1030', packs: ['EP01'] },
      inventory: inv
    }

    let enteredEa!: () => void
    const eaEntered = new Promise<void>((r) => {
      enteredEa = r
    })
    let releaseEa!: () => void
    const eaGate = new Promise<void>((r) => {
      releaseEa = r
    })
    let observedAborted = false
    const eaCache = new EaKeyIndexCache()
    const realGetOrBuild = eaCache.getOrBuild.bind(eaCache)
    vi.spyOn(eaCache, 'getOrBuild').mockImplementation(async (gamePath, gameVersion, opts) => {
      enteredEa()
      await eaGate
      observedAborted = opts?.signal?.aborted === true
      return await realGetOrBuild(gamePath, gameVersion, opts)
    })

    const handlers = ccInspectorHandlers(ctx, { enabled: true, eaCache })
    const buildPromise = handlers['ccinspector:build']({ refresh: true })
    await eaEntered
    expect(await handlers['ccinspector:cancel'](undefined)).toEqual({ status: 'cancelled' })
    releaseEa()

    expect(await buildPromise).toEqual({ status: 'cancelled' })
    expect(observedAborted).toBe(true)
    expect(await handlers['ccinspector:status'](undefined)).toEqual({
      status: 'ok',
      building: false,
      snapshot: null
    })
  })
})
