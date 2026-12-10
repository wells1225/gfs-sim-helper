// @vitest-environment node
// PR 1 + PR 4 handler & four-places read-boundary tests (docs/plan/v0.8.0-cc-inspector.md §2, §5, §8).
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateFixture, loadSpec } from '../../../scripts/fixtures/make-fixture.ts'
import { CC_CAPS } from '../../shared/ccinspector.ts'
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

describe('ccInspectorHandlers v0.10.0 seams (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §3.5)', () => {
  async function builtFixture(options: { perfEnabled?: boolean } = {}) {
    const dir = await makeTempDir('cc-v010-')
    const specPath = join(import.meta.dirname, '../../../scripts/fixtures/specs/v08-cc-inspector.json')
    await generateFixture(await loadSpec(specPath), dir)
    const simsFolder = join(dir, 'Users', 'Player', 'Documents', 'Electronic Arts', 'The Sims 4')
    const gameInstall = join(dir, 'Program Files', 'EA Games', 'The Sims 4')
    const inv = await buildInventory({ modsDir: join(simsFolder, 'Mods'), curseForgeInstanceFile: null })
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
    // createContext attaches the app's own service with the shipped flags. A test that sets the check explicitly drops
    // it, so the handlers attach a service of their own with that setting and every channel answers from it.
    if (options.perfEnabled !== undefined) ctx.ccInspector = undefined
    const handlers = ccInspectorHandlers(ctx, { enabled: true, perfEnabled: options.perfEnabled })
    const baseScan = sampleScan()
    ctx.session.scan = {
      ...baseScan,
      id: 'scan-v010',
      folder: { ...baseScan.folder, path: simsFolder },
      game: { path: gameInstall, version: '1.130.60.1030', packs: ['EP01', 'GP02'] },
      inventory: inv
    }
    const built = await handlers['ccinspector:build']({})
    if (built.status !== 'done') throw new Error(`build answered ${built.status}`)
    return { ctx, handlers, progressEvents, summary: built.snapshot }
  }

  it('with the check off: summary.perf is off, nothing is heavy, and a weight filter or the heaviest sort is bad-request', async () => {
    const { handlers, progressEvents, summary } = await builtFixture({ perfEnabled: false })
    const snapshotId = summary.snapshotId
    expect(summary.perf).toEqual({ state: 'off', why: 'not-ready' })
    expect(summary.heavyPackages).toBe(0)
    expect(summary.veryHeavyPackages).toBe(0)
    expect(progressEvents.some((p) => p.task === 'cc-inspector' && p.stage === 'mods')).toBe(true)
    expect(progressEvents.some((p) => p.task === 'cc-inspector' && p.stage === 'measuring')).toBe(false)

    const page = await handlers['ccinspector:items']({ snapshotId, page: 0, pageSize: 50 })
    expect(page.status).toBe('ok')
    if (page.status === 'ok') {
      expect(page.items.every((i) => i.perf === null)).toBe(true)
      expect(page.packages.every((p) => p.perf === null)).toBe(true)
    }
    const status = await handlers['ccinspector:status'](undefined)
    expect(status.status === 'ok' && status.snapshot).toMatchObject({ heavyPackages: 0, veryHeavyPackages: 0 })

    for (const weight of ['heavy', 'very-heavy'] as const) {
      expect(await handlers['ccinspector:items']({ snapshotId, page: 0, pageSize: 10, filter: { weight } })).toEqual({
        status: 'bad-request'
      })
    }
    expect(await handlers['ccinspector:items']({ snapshotId, page: 0, pageSize: 10, sort: 'heaviest' })).toEqual({
      status: 'bad-request'
    })
    // The default sort, said out loud, is the same as leaving it out.
    const sortedDefault = await handlers['ccinspector:items']({ snapshotId, page: 0, pageSize: 50, sort: 'default' })
    expect(sortedDefault).toEqual(page)
    // Values main never accepts, whatever perf says.
    for (const bad of [{ sort: 'lightest' }, { sort: 1 }, { sort: null }, { filter: { weight: 'normal' } }, { filter: { weight: true } }]) {
      expect(await handlers['ccinspector:items']({ snapshotId, page: 0, pageSize: 10, ...bad } as never), JSON.stringify(bad)).toEqual({
        status: 'bad-request'
      })
    }
  })

  it('with the shipped default (CC_PERF_READY, on since v0.10.0) it reports the measuring stage and turns perf on', async () => {
    const { progressEvents, summary } = await builtFixture()
    expect(progressEvents.some((p) => p.task === 'cc-inspector' && p.stage === 'measuring')).toBe(true)
    expect(progressEvents.some((p) => p.task === 'cc-inspector' && p.stage === 'mods')).toBe(false)
    expect(summary.perf).toEqual({ state: 'on', partial: false })
    expect(summary.heavyPackages).toBe(0)
  })

  it('casPackages lists files holding a CAS item in snapshot order, leaves set-aside ones out, and refuses unknown ids', async () => {
    const { ctx, handlers, summary } = await builtFixture()
    const snapshotId = summary.snapshotId
    const port = ctx.ccInspector!
    const all = await handlers['ccinspector:items']({ snapshotId, page: 0, pageSize: CC_CAPS.maxPageSize })
    if (all.status !== 'ok') throw new Error('items')
    expect(all.total).toBeLessThanOrEqual(CC_CAPS.maxPageSize)
    const casIds = new Set(all.items.filter((i) => i.kind === 'cas').map((i) => i.packageId))
    const objectOnly = all.packages.filter((p) => !casIds.has(p.id))

    const listed = port.casPackages(snapshotId)!
    expect(listed.length).toBe(casIds.size)
    expect(listed.map((p) => p.packageId)).toEqual(
      [...listed.map((p) => p.packageId)].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))
    )
    for (const entry of listed) {
      const pkg = all.packages.find((p) => p.id === entry.packageId)!
      expect(entry).toEqual({ packageId: pkg.id, relPath: pkg.relPath, bytes: pkg.bytes })
    }
    if (objectOnly.length > 0) expect(port.casPackages(snapshotId, [objectOnly[0]!.id])).toEqual([])

    const first = listed[0]!
    expect(port.casPackages(snapshotId, [first.packageId])).toEqual([first])
    expect(port.casPackages(snapshotId, ['p9999999'])).toBeNull()
    expect(port.casPackages('20261203-000000-0000', [first.packageId])).toBeNull()

    port.markSetAside(snapshotId, [first.packageId])
    expect(port.casPackages(snapshotId)!.some((p) => p.packageId === first.packageId)).toBe(false)
    expect(port.casPackages(snapshotId, [first.packageId])).toEqual([])
  })

  it('eaIndex answers the index the snapshot was checked against, and unavailable for any other snapshot', async () => {
    const { ctx, summary } = await builtFixture()
    expect(summary.meshCheck).toEqual({ state: 'on' })
    const check = ctx.ccInspector!.eaIndex(summary.snapshotId)
    expect(check.state).toBe('complete')
    if (check.state === 'complete') expect(check.has(0x015a1849, 0n)).toBe(false)
    expect(ctx.ccInspector!.eaIndex('20261203-000000-0000')).toEqual({ state: 'unavailable' })

    ctx.session.scan = { ...ctx.session.scan!, id: 'scan-newer' }
    expect(ctx.ccInspector!.eaIndex(summary.snapshotId)).toEqual({ state: 'unavailable' })
    expect(ctx.ccInspector!.casPackages(summary.snapshotId)).toBeNull()
  })

  it('enforces the global maxItems cap early during build so later packages do not materialize unbounded items', async () => {
    const dir = await makeTempDir('cc-global-cap-')
    const specPath = join(import.meta.dirname, '../../../scripts/fixtures/specs/v08-cc-inspector.json')
    await generateFixture(await loadSpec(specPath), dir)

    const simsFolder = join(dir, 'Users', 'Player', 'Documents', 'Electronic Arts', 'The Sims 4')
    const gameInstall = join(dir, 'Program Files', 'EA Games', 'The Sims 4')
    const modsDir = join(simsFolder, 'Mods')
    const inv = await buildInventory({ modsDir, curseForgeInstanceFile: null })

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

    const baseScan = sampleScan()
    ctx.session.scan = {
      ...baseScan,
      id: 'scan-cap',
      folder: { ...baseScan.folder, path: simsFolder },
      game: { path: gameInstall, version: '1.130.60.1030', packs: ['EP01', 'GP02'] },
      inventory: inv
    }

    ctx.ccInspector = undefined
    const handlers = ccInspectorHandlers(ctx, { enabled: true, maxItems: 2 })
    const built = await handlers['ccinspector:build']({})
    expect(built.status).toBe('done')
    if (built.status !== 'done') return

    expect(built.snapshot.items).toBe(2)
    expect(built.snapshot.truncated).toBe(true)
    expect(built.snapshot.meshCheck).toEqual({ state: 'off', why: 'too-many' })

    const page = await handlers['ccinspector:items']({
      snapshotId: built.snapshot.snapshotId,
      page: 0,
      pageSize: 50
    })
    expect(page.status).toBe('ok')
    if (page.status !== 'ok') return
    expect(page.total).toBe(2)
    expect(page.items).toHaveLength(2)
  })
})
