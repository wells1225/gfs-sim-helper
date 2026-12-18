// v0.8.0 CC Inspector session service: build, cancel, pagination, Library detail, thumbnails, and opaque set-aside port
// (docs/plan/v0.8.0-cc-inspector.md §2, §5, §7). Strictly read-only on disk; zero disk cache.
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  CC_CAPS,
  CC_ID_PATTERN,
  CC_SNAPSHOT_ID_PATTERN,
  type CcBuildResult,
  type CcItemFilter,
  type CcItemsPage,
  type CcStatus,
  type CcThumbOf,
  type CcThumbResult,
  type CcTrayResult
} from '../../shared/ccinspector.ts'
import { CC_PERF_READY, type CcItemSort } from '../../shared/ccv2.ts'
import type { RelPath } from '../../shared/model.ts'
import type { AppContext } from '../ports.ts'
import type { EaCheck } from '../towniefixer/engine-api.ts'
import { analyzeCcCollection, type PackageAnalysisInput } from './analyze.ts'
import { EaKeyIndexCache, hasEaKey } from './ea-index.ts'
import { startPerfRun } from './perf/index.ts'
import {
  inspectPackageFile,
  loadItemThumbnail,
  LocalThumbCacheReader,
  mapWithReaderLimit,
  ThumbLruCache,
  type InspectedPackage
} from './package/index.ts'
import {
  assembleSnapshot,
  heavyCounts,
  PERF_OFF,
  querySnapshotItems,
  querySnapshotTrayDetail,
  querySnapshotTrayList,
  type CcSnapshot
} from './snapshot.ts'
import { loadTrayThumbnail, scanTrayFolder } from './tray/index.ts'

const ITEM_ID_PATTERN = /^i[0-9]{1,7}$/
const TRAY_ID_PATTERN = /^t[0-9]{1,7}$/
const VALID_KINDS = new Set(['cas', 'object'])
const VALID_HEALTH = new Set(['broken-package', 'missing-mesh', 'shared-key'])
const VALID_WEIGHTS = new Set(['heavy', 'very-heavy'])
const VALID_SORTS = new Set(['default', 'heaviest'])

export interface CcInspectorServiceOptions {
  /** Override for fast unit tests (defaults to CC_CAPS.minEaGeomKeys). */
  minEaGeomKeys?: number
  /** Optional global item cap override for fast unit tests (defaults to CC_CAPS.maxItems). */
  maxItems?: number
  /** Optional Tray scanner override for deterministic unit tests (defaults to scanTrayFolder). */
  scanTray?: typeof scanTrayFolder
  /** Optional EA key index cache override for deterministic unit tests. */
  eaCache?: EaKeyIndexCache
  /** v0.10.0: defaults to CC_PERF_READY; unit tests switch the performance check on without flipping the flag. */
  perfEnabled?: boolean
}

export class CcInspectorService {
  private readonly ctx: AppContext
  private readonly options: CcInspectorServiceOptions
  private readonly eaCache: EaKeyIndexCache
  private readonly scanTray: typeof scanTrayFolder
  private readonly localThumbCache = new LocalThumbCacheReader()
  private readonly thumbLru = new ThumbLruCache()
  private snapshot: CcSnapshot | null = null
  private activeBuild: AbortController | null = null

  constructor(ctx: AppContext, options: CcInspectorServiceOptions = {}) {
    this.ctx = ctx
    this.options = options
    this.eaCache = options.eaCache ?? new EaKeyIndexCache()
    this.scanTray = options.scanTray ?? scanTrayFolder
  }

  private currentSnapshot(): CcSnapshot | null {
    const scan = this.ctx.session.scan
    if (!scan || !this.snapshot) return null
    if (this.snapshot.summary.scanId !== scan.id) return null
    return this.snapshot
  }

  status(): CcStatus {
    const snap = this.currentSnapshot()
    return {
      status: 'ok',
      building: this.activeBuild !== null,
      snapshot: snap ? this.liveSummary(snap) : null
    }
  }

  private liveSummary(snap: CcSnapshot): CcSnapshot['summary'] {
    let activePackages = 0
    let activeItems = 0
    let notInTrayPackages = 0
    const health = { 'broken-package': 0, 'missing-mesh': 0, 'shared-key': 0 }
    for (const pkg of snap.packages) {
      if (pkg.setAside) continue
      activePackages += 1
      for (const h of pkg.health) health[h] += 1
      if (snap.summary.notInTray.state === 'on' && pkg.trayUse === 'not-used') {
        notInTrayPackages += 1
      }
    }
    for (const item of snap.items) {
      const pkg = snap.packageById.get(item.packageId)
      if (pkg && !pkg.setAside) activeItems += 1
    }
    return {
      ...snap.summary,
      packages: activePackages,
      items: activeItems,
      health,
      notInTrayPackages,
      ...heavyCounts(snap.packages)
    }
  }

  cancel(): { status: 'cancelled' | 'nothing-running' } {
    if (!this.activeBuild || this.activeBuild.signal.aborted) {
      return { status: 'nothing-running' }
    }
    this.activeBuild.abort()
    return { status: 'cancelled' }
  }

  async build(refresh: boolean): Promise<CcBuildResult> {
    const scan = this.ctx.session.scan
    if (!scan) return { status: 'no-scan' }

    const existing = this.currentSnapshot()
    if (!refresh && existing) {
      return { status: 'done', snapshot: this.liveSummary(existing) }
    }

    if (this.activeBuild) {
      return { status: 'busy' }
    }

    const controller = new AbortController()
    this.activeBuild = controller
    const signal = controller.signal

    try {
      const modsDir = join(scan.folder.path, 'Mods')
      const groupById = new Map(scan.inventory.groups.map((g) => [g.id, g]))
      const allPackages = scan.inventory.files.filter((f) => f.kind === 'package')

      let skipped = 0
      let truncated = false
      const limitedPackages =
        allPackages.length > CC_CAPS.maxPackages
          ? ((truncated = true), (skipped += allPackages.length - CC_CAPS.maxPackages), allPackages.slice(0, CC_CAPS.maxPackages))
          : allPackages

      this.ctx.emit({
        task: 'cc-inspector',
        stage: 'counting',
        done: 0,
        total: limitedPackages.length
      })

      // v0.10.0: the performance check measures each file while it is open; with the check off nothing is measured.
      const perfRun = (this.options.perfEnabled ?? CC_PERF_READY) ? startPerfRun(signal) : null
      const fileStage = perfRun ? 'measuring' : 'mods'
      const maxGlobalItems = Math.max(0, this.options.maxItems ?? CC_CAPS.maxItems)
      let remainingItemBudget = maxGlobalItems
      let doneMods = 0
      const packageFullPaths: string[] = []
      const packageInputs: PackageAnalysisInput[] = []

      const inspectedList = await mapWithReaderLimit(
        limitedPackages,
        async (file) => {
          if (signal.aborted) return null
          const fullPath = join(modsDir, file.relPath)
          let info: { isFile(): boolean; isSymbolicLink(): boolean }
          try {
            info = await lstat(fullPath)
          } catch {
            doneMods += 1
            this.ctx.emit({ task: 'cc-inspector', stage: fileStage, done: doneMods, total: limitedPackages.length })
            return {
              skippedLink: false as const,
              fullPath,
              file,
              inspected: unreadablePackage()
            }
          }
          if (info.isSymbolicLink() || !info.isFile()) {
            doneMods += 1
            this.ctx.emit({ task: 'cc-inspector', stage: fileStage, done: doneMods, total: limitedPackages.length })
            return { skippedLink: true as const }
          }

          const perPkgAllowance = Math.min(CC_CAPS.maxItemsPerPackage, Math.max(0, remainingItemBudget))
          const inspected = await inspectPackageFile(fullPath, {
            maxItems: perPkgAllowance,
            ...(perfRun ? { measure: perfRun.measure } : {})
          })
          remainingItemBudget = Math.max(0, remainingItemBudget - inspected.items.length)
          doneMods += 1
          this.ctx.emit({ task: 'cc-inspector', stage: fileStage, done: doneMods, total: limitedPackages.length })
          return { skippedLink: false as const, fullPath, file, inspected }
        },
        { signal }
      )

      if (signal.aborted) return { status: 'cancelled' }

      let keptItems = 0
      for (const entry of inspectedList) {
        if (!entry) return { status: 'cancelled' }
        if (entry.skippedLink) {
          skipped += 1
          continue
        }
        const inspected = entry.inspected
        if (inspected.itemsTruncated) {
          truncated = true
        }
        if (keptItems + inspected.items.length > maxGlobalItems) {
          const allow = Math.max(0, maxGlobalItems - keptItems)
          skipped += inspected.items.length - allow
          inspected.items.length = allow
          inspected.itemsTruncated = true
          inspected.allItemsDecoded = false
          truncated = true
        }
        keptItems += inspected.items.length

        const group = groupById.get(entry.file.groupId)
        packageFullPaths.push(entry.fullPath)
        packageInputs.push({
          relPath: entry.file.relPath,
          groupId: entry.file.groupId,
          groupLabel: group?.label ?? entry.file.relPath,
          groupFileCount: group?.files.length ?? 1,
          groupHasScript: group?.hasScript ?? false,
          bytes: entry.file.bytes,
          hash: entry.file.hash,
          inspected
        })
      }

      this.ctx.emit({ task: 'cc-inspector', stage: 'checking', done: 0, total: 2 })
      const tray = await this.scanTray(scan.folder.path, { signal })
      if (signal.aborted) return { status: 'cancelled' }

      this.ctx.emit({ task: 'cc-inspector', stage: 'checking', done: 1, total: 2 })
      const eaIndex = await this.eaCache.getOrBuild(scan.game?.path ?? null, scan.game?.version ?? '', {
        signal,
        ...(this.options.minEaGeomKeys !== undefined ? { minEaGeomKeys: this.options.minEaGeomKeys } : {})
      })
      if (signal.aborted) return { status: 'cancelled' }

      const analysis = analyzeCcCollection({
        packages: packageInputs,
        tray,
        eaIndex,
        truncated,
        maxItems: maxGlobalItems
      })

      const nextSnapshot = assembleSnapshot({
        snapshotId: this.ctx.newId(),
        scanId: scan.id,
        builtAt: this.ctx.clock.now().toISOString(),
        simsFolderPath: scan.folder.path,
        packageFullPaths,
        packageInputs,
        tray,
        analysis,
        skippedCount: skipped + tray.skipped,
        truncated,
        perf: perfRun ? perfRun.state() : PERF_OFF,
        eaIndex,
        maxItems: maxGlobalItems
      })

      // Ensure the session scan did not change while building.
      if (this.ctx.session.scan?.id !== scan.id) {
        return { status: 'cancelled' }
      }

      this.snapshot = nextSnapshot
      this.thumbLru.clear()
      this.ctx.emit({ task: 'cc-inspector', stage: 'checking', done: 2, total: 2 })
      return { status: 'done', snapshot: nextSnapshot.summary }
    } catch {
      return { status: 'failed' }
    } finally {
      if (this.activeBuild === controller) {
        this.activeBuild = null
      }
    }
  }

  items(req: unknown): CcItemsPage {
    if (!req || typeof req !== 'object') return { status: 'bad-request' }
    const r = req as Record<string, unknown>
    if (typeof r.snapshotId !== 'string' || !CC_SNAPSHOT_ID_PATTERN.test(r.snapshotId)) {
      return { status: 'bad-request' }
    }
    if (typeof r.page !== 'number' || !Number.isInteger(r.page) || r.page < 0) {
      return { status: 'bad-request' }
    }
    if (
      typeof r.pageSize !== 'number' ||
      !Number.isInteger(r.pageSize) ||
      r.pageSize < 1 ||
      r.pageSize > CC_CAPS.maxPageSize
    ) {
      return { status: 'bad-request' }
    }

    const filter = parseFilter(r.filter)
    if (filter === 'bad') return { status: 'bad-request' }
    if (r.sort !== undefined && (typeof r.sort !== 'string' || !VALID_SORTS.has(r.sort))) {
      return { status: 'bad-request' }
    }
    const sort = (r.sort ?? 'default') as CcItemSort

    const snap = this.currentSnapshot()
    if (!snap || snap.summary.snapshotId !== r.snapshotId) {
      return { status: 'stale' }
    }

    // Null also answers a weight filter or the heaviest sort while summary.perf.state is not 'on'.
    const pageRes = querySnapshotItems(snap, r.page, r.pageSize, filter ?? undefined, sort)
    if (!pageRes) return { status: 'bad-request' }
    return { status: 'ok', ...pageRes }
  }

  tray(req: unknown): CcTrayResult {
    if (!req || typeof req !== 'object') return { status: 'bad-request' }
    const r = req as Record<string, unknown>
    if (typeof r.snapshotId !== 'string' || !CC_SNAPSHOT_ID_PATTERN.test(r.snapshotId)) {
      return { status: 'bad-request' }
    }
    if (r.trayId !== undefined && (typeof r.trayId !== 'string' || !TRAY_ID_PATTERN.test(r.trayId))) {
      return { status: 'bad-request' }
    }

    const snap = this.currentSnapshot()
    if (!snap || snap.summary.snapshotId !== r.snapshotId) {
      return { status: 'stale' }
    }

    if (r.trayId === undefined) {
      return { status: 'ok', trayItems: querySnapshotTrayList(snap) }
    }
    const detail = querySnapshotTrayDetail(snap, r.trayId)
    if (!detail) return { status: 'bad-request' }
    return { status: 'ok', ...detail }
  }

  async thumbnail(req: unknown): Promise<CcThumbResult> {
    if (!req || typeof req !== 'object') return { status: 'bad-request' }
    const r = req as Record<string, unknown>
    if (typeof r.snapshotId !== 'string' || !CC_SNAPSHOT_ID_PATTERN.test(r.snapshotId)) {
      return { status: 'bad-request' }
    }
    const parsed = parseThumbOf(r)
    if (!parsed) return { status: 'bad-request' }

    const snap = this.currentSnapshot()
    if (!snap || snap.summary.snapshotId !== r.snapshotId) {
      return { status: 'stale' }
    }

    if (parsed.of === 'item') {
      const locator = snap.itemThumbById.get(parsed.itemId)
      if (!locator) return { status: 'bad-request' }
      const cacheKey = `${snap.summary.snapshotId}:item:${parsed.itemId}`
      const hit = this.thumbLru.get(cacheKey)
      if (hit.hit) {
        return hit.value === null ? { status: 'none' } : { status: 'ok', dataUrl: hit.value }
      }
      const dataUrl = await loadItemThumbnail({
        packagePath: locator.packagePath,
        embeddedEntry: locator.embeddedEntry,
        kind: locator.kind,
        instance: locator.instance,
        simsFolderPath: snap.simsFolderPath,
        thumbCache: this.localThumbCache
      })
      this.thumbLru.set(cacheKey, dataUrl)
      return dataUrl === null ? { status: 'none' } : { status: 'ok', dataUrl }
    }

    const thumbPaths = snap.trayThumbPathsById.get(parsed.trayId)
    if (!thumbPaths) return { status: 'bad-request' }
    if (parsed.index < 0 || parsed.index >= thumbPaths.length) {
      return { status: 'none' }
    }
    const cacheKey = `${snap.summary.snapshotId}:tray:${parsed.trayId}:${parsed.index}`
    const hit = this.thumbLru.get(cacheKey)
    if (hit.hit) {
      return hit.value === null ? { status: 'none' } : { status: 'ok', dataUrl: hit.value }
    }
    const dataUrl = await loadTrayThumbnail(thumbPaths[parsed.index]!)
    this.thumbLru.set(cacheKey, dataUrl)
    return dataUrl === null ? { status: 'none' } : { status: 'ok', dataUrl }
  }

  /**
   * Resolves opaque package IDs from main's own current snapshot (plan §7 step 3).
   * Exact string lookup only (never parsed as integers).
   */
  resolveSetAside(snapshotId: string, packageIds: string[]): RelPath[] | null {
    const snap = this.currentSnapshot()
    if (!snap || snap.summary.snapshotId !== snapshotId) return null
    const relPaths: RelPath[] = []
    for (const id of packageIds) {
      const pkg = snap.packageById.get(id)
      const rel = snap.packageRelPathById.get(id)
      if (!pkg || !rel || pkg.setAside) return null
      relPaths.push(rel)
    }
    return relPaths
  }

  /** Marks packages set aside in the current snapshot after a successful fix:apply (plan §7 step 5). */
  markSetAside(snapshotId: string, packageIds: string[]): void {
    const snap = this.currentSnapshot()
    if (!snap || snap.summary.snapshotId !== snapshotId) return
    for (const id of packageIds) {
      const pkg = snap.packageById.get(id)
      if (pkg) pkg.setAside = true
    }
  }

  /**
   * v0.10.0 (plan §3.5), read-only: the files of the current snapshot that hold a CAS item, in snapshot order, with
   * set-aside files left out. With `packageIds`, only those files (an id the snapshot does not have answers null).
   * Null when `snapshotId` is not the current snapshot.
   */
  casPackages(snapshotId: string, packageIds?: string[]): { packageId: string; relPath: RelPath; bytes: number }[] | null {
    const snap = this.currentSnapshot()
    if (!snap || snap.summary.snapshotId !== snapshotId) return null
    let wanted: Set<string> | null = null
    if (packageIds !== undefined) {
      wanted = new Set(packageIds)
      for (const id of wanted) if (!snap.packageById.has(id)) return null
    }
    const withCas = new Set<string>()
    for (const item of snap.items) if (item.kind === 'cas') withCas.add(item.packageId)
    const out: { packageId: string; relPath: RelPath; bytes: number }[] = []
    for (const pkg of snap.packages) {
      if (pkg.setAside || !withCas.has(pkg.id) || (wanted && !wanted.has(pkg.id))) continue
      const relPath = snap.packageRelPathById.get(pkg.id)
      if (relPath !== undefined) out.push({ packageId: pkg.id, relPath, bytes: pkg.bytes })
    }
    return out
  }

  /** v0.10.0, read-only: the EA index the current snapshot was checked against, or unavailable. */
  eaIndex(snapshotId: string): EaCheck {
    const snap = this.currentSnapshot()
    if (!snap || snap.summary.snapshotId !== snapshotId) return { state: 'unavailable' }
    const ea = snap.eaIndex
    if (ea?.status !== 'complete') return { state: 'unavailable' }
    const tables = ea.tables
    return { state: 'complete', has: (type, instance) => hasEaKey(tables, type, instance) }
  }

  /** Returns whether `snapshotId` matches the current snapshot for the current scan. */
  isCurrentSnapshot(snapshotId: string): boolean {
    const snap = this.currentSnapshot()
    return snap !== null && snap.summary.snapshotId === snapshotId
  }
}

function unreadablePackage(): InspectedPackage {
  return {
    read: 'unreadable',
    damaged: false,
    itemsTruncated: false,
    allItemsDecoded: false,
    resourceTypes: [],
    definedItemKeys: [],
    suppliedMeshes: [],
    items: [],
    perf: null
  }
}

function parseFilter(raw: unknown): CcItemFilter | null | 'bad' {
  if (raw === undefined) return null
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'bad'
  const f = raw as Record<string, unknown>
  const out: CcItemFilter = {}
  if (f.text !== undefined) {
    if (typeof f.text !== 'string' || f.text.length > CC_CAPS.maxFilterTextChars) return 'bad'
    out.text = f.text
  }
  if (f.kind !== undefined) {
    if (typeof f.kind !== 'string' || !VALID_KINDS.has(f.kind)) return 'bad'
    out.kind = f.kind as CcItemFilter['kind']
  }
  if (f.health !== undefined) {
    if (typeof f.health !== 'string' || !VALID_HEALTH.has(f.health)) return 'bad'
    out.health = f.health as CcItemFilter['health']
  }
  if (f.tray !== undefined) {
    if (f.tray !== 'not-in-tray') return 'bad'
    out.tray = 'not-in-tray'
  }
  if (f.weight !== undefined) {
    if (typeof f.weight !== 'string' || !VALID_WEIGHTS.has(f.weight)) return 'bad'
    out.weight = f.weight as CcItemFilter['weight']
  }
  return out
}

function parseThumbOf(r: Record<string, unknown>): CcThumbOf | null {
  if (r.of === 'item') {
    if (typeof r.itemId !== 'string' || !ITEM_ID_PATTERN.test(r.itemId) || !CC_ID_PATTERN.test(r.itemId)) {
      return null
    }
    return { of: 'item', itemId: r.itemId }
  }
  if (r.of === 'tray') {
    if (typeof r.trayId !== 'string' || !TRAY_ID_PATTERN.test(r.trayId) || !CC_ID_PATTERN.test(r.trayId)) {
      return null
    }
    if (typeof r.index !== 'number' || !Number.isInteger(r.index) || r.index < 0) {
      return null
    }
    return { of: 'tray', trayId: r.trayId, index: r.index }
  }
  return null
}

const SERVICE_BY_PORT = new WeakMap<NonNullable<AppContext['ccInspector']>, CcInspectorService>()

/**
 * Attaches one CcInspectorService to `ctx` and wires `ctx.ccInspector` without touching disk.
 * Safe to call repeatedly; returns the existing service if already attached.
 */
export function attachCcInspector(
  ctx: AppContext,
  options: CcInspectorServiceOptions = {}
): CcInspectorService {
  const existing = ctx.ccInspector ? SERVICE_BY_PORT.get(ctx.ccInspector) : undefined
  if (existing) return existing
  const service = new CcInspectorService(ctx, options)
  const port: NonNullable<AppContext['ccInspector']> = {
    resolveSetAside: (snapshotId, packageIds) => service.resolveSetAside(snapshotId, packageIds),
    markSetAside: (snapshotId, packageIds) => service.markSetAside(snapshotId, packageIds),
    casPackages: (snapshotId, packageIds) => service.casPackages(snapshotId, packageIds),
    eaIndex: (snapshotId) => service.eaIndex(snapshotId)
  }
  SERVICE_BY_PORT.set(port, service)
  ctx.ccInspector = port
  return service
}

export function getCcInspectorService(ctx: AppContext): CcInspectorService | undefined {
  return ctx.ccInspector ? SERVICE_BY_PORT.get(ctx.ccInspector) : undefined
}
