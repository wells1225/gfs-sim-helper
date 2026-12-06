// Pure snapshot assembly, filtering, pagination, and opaque-ID lookup for CC Inspector (docs/plan/v0.8.0-cc-inspector.md §3, §5, §7).
import {
  CC_CAPS,
  type CcHealthKind,
  type CcItem,
  type CcItemFilter,
  type CcItemKind,
  type CcPackage,
  type CcSnapshotSummary,
  type CcTrayItem
} from '../../shared/ccinspector.ts'
import type { CcItemSort, CcPerfState, CcWeight } from '../../shared/ccv2.ts'
import type { RelPath } from '../../shared/model.ts'
import type { AnalysisOutput, PackageAnalysisInput } from './analyze.ts'
import type { EaIndexResult } from './ea-index.ts'
import { itemPerf, packagePerf } from './perf/index.ts'
import type { DbpfRangeEntry } from './package/reader.ts'
import type { TrayScanResult } from './tray/index.ts'

export interface ItemThumbLocator {
  packageId: string
  packagePath: string
  embeddedEntry: DbpfRangeEntry | null
  kind: CcItemKind
  instance: bigint
}

export interface CcSnapshot {
  readonly summary: CcSnapshotSummary
  readonly simsFolderPath: string
  readonly packages: CcPackage[]
  readonly items: CcItem[]
  readonly trayItems: CcTrayItem[]
  readonly packageById: ReadonlyMap<string, CcPackage>
  readonly packageRelPathById: ReadonlyMap<string, RelPath>
  readonly itemThumbById: ReadonlyMap<string, ItemThumbLocator>
  readonly trayThumbPathsById: ReadonlyMap<string, readonly string[]>
  readonly trayItemIdsById: ReadonlyMap<string, { itemIds: readonly string[]; truncated: boolean }>
  /** v0.10.0: the EA index this snapshot was checked against, for the townie fixer's ctx.ccInspector.eaIndex. */
  readonly eaIndex: EaIndexResult | null
}

/** v0.10.0: the summary's perf while the check did not run. */
export const PERF_OFF: CcPerfState = { state: 'off', why: 'not-ready' }

/** Files in each band, set-aside ones left out: `heavy` counts both bands, as the filter does. */
export function heavyCounts(packages: readonly CcPackage[]): { heavyPackages: number; veryHeavyPackages: number } {
  let heavyPackages = 0
  let veryHeavyPackages = 0
  for (const pkg of packages) {
    if (pkg.setAside) continue
    const weight = pkg.perf?.weight ?? null
    if (weight === 'heavy' || weight === 'very-heavy') heavyPackages += 1
    if (weight === 'very-heavy') veryHeavyPackages += 1
  }
  return { heavyPackages, veryHeavyPackages }
}

function fileNameOf(relPath: string): string {
  const slash = relPath.lastIndexOf('/')
  return slash >= 0 ? relPath.slice(slash + 1) : relPath
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Assembles an immutable in-memory CC Inspector snapshot from analyzed packages and Tray items.
 * Enforces CC_CAPS.maxItems and CC_CAPS.maxItemsPerTrayItem, and sorts items deterministically (§5).
 */
export function assembleSnapshot(input: {
  snapshotId: string
  scanId: string
  builtAt: string
  simsFolderPath: string
  packageFullPaths: readonly string[]
  packageInputs: readonly PackageAnalysisInput[]
  tray: TrayScanResult
  analysis: AnalysisOutput
  skippedCount: number
  truncated: boolean
  /** v0.10.0: how the measuring pass ended; left out, the check is off. */
  perf?: CcPerfState
  /** v0.10.0: the EA index the analysis used, kept for the townie fixer's read-only port. */
  eaIndex?: EaIndexResult
  maxItems?: number
  maxItemsPerTrayItem?: number
}): CcSnapshot {
  const maxItems = input.maxItems ?? CC_CAPS.maxItems
  const maxItemsPerTrayItem = input.maxItemsPerTrayItem ?? CC_CAPS.maxItemsPerTrayItem

  const packages: CcPackage[] = []
  const packageById = new Map<string, CcPackage>()
  const packageRelPathById = new Map<string, RelPath>()

  const healthCounts: Record<CcHealthKind, number> = {
    'broken-package': 0,
    'missing-mesh': 0,
    'shared-key': 0
  }
  let notInTrayPackages = 0

  for (let p = 0; p < input.packageInputs.length; p += 1) {
    const pkgIn = input.packageInputs[p]!
    const pkgAn = input.analysis.packages[p]!
    const id = `p${p}`
    const ccPkg: CcPackage = {
      id,
      relPath: pkgIn.relPath,
      groupId: pkgIn.groupId,
      groupLabel: pkgIn.groupLabel,
      groupFileCount: pkgIn.groupFileCount,
      bytes: pkgIn.bytes,
      read: pkgIn.inspected.read,
      itemCount: pkgIn.inspected.items.length,
      health: pkgAn.health,
      trayUse: pkgAn.trayUse,
      setAside: false,
      perf: packagePerf(pkgIn.inspected.perf)
    }
    packages.push(ccPkg)
    packageById.set(id, ccPkg)
    packageRelPathById.set(id, pkgIn.relPath)

    for (const h of pkgAn.health) {
      healthCounts[h] += 1
    }
    if (input.analysis.notInTray.state === 'on' && pkgAn.trayUse === 'not-used') {
      notInTrayPackages += 1
    }
  }

  // Build item list with deterministic sort (§5: name or file name, then relPath, then instance).
  const rawItems: Array<{
    analysisIdx: number
    pkgIdx: number
    sortLabel: string
    relPath: string
    instanceHex: string
    item: Omit<CcItem, 'id'>
    thumbLocator: ItemThumbLocator
  }> = []

  let itemsTruncated = false
  for (let idx = 0; idx < input.analysis.items.length; idx += 1) {
    const an = input.analysis.items[idx]!
    const pkgIn = input.packageInputs[an.packageIndex]!
    const decoded = pkgIn.inspected.items[an.itemIndexInPackage]!
    const pkgId = `p${an.packageIndex}`
    const sortLabel = (decoded.name ?? fileNameOf(pkgIn.relPath)).toLowerCase()

    rawItems.push({
      analysisIdx: idx,
      pkgIdx: an.packageIndex,
      sortLabel,
      relPath: pkgIn.relPath,
      instanceHex: decoded.instanceHex,
      item: {
        kind: decoded.kind,
        name: decoded.name,
        instance: decoded.instanceHex,
        packageId: pkgId,
        health: an.health,
        trayUse: an.trayUse,
        hasThumb: decoded.embeddedThumb !== null,
        perf: itemPerf(pkgIn.inspected.perf, an.itemIndexInPackage)
      },
      thumbLocator: {
        packageId: pkgId,
        packagePath: input.packageFullPaths[an.packageIndex]!,
        embeddedEntry: decoded.embeddedThumb,
        kind: decoded.kind,
        instance: decoded.instance
      }
    })
  }

  rawItems.sort(
    (a, b) =>
      compareStrings(a.sortLabel, b.sortLabel) ||
      compareStrings(a.relPath, b.relPath) ||
      compareStrings(a.instanceHex, b.instanceHex)
  )

  let skipped = input.skippedCount
  if (rawItems.length > maxItems) {
    skipped += rawItems.length - maxItems
    rawItems.length = maxItems
    itemsTruncated = true
  }

  const items: CcItem[] = []
  const itemThumbById = new Map<string, ItemThumbLocator>()
  const analysisIdxToItemId = new Map<number, string>()

  for (let i = 0; i < rawItems.length; i += 1) {
    const r = rawItems[i]!
    const id = `i${i}`
    items.push({ id, ...r.item })
    itemThumbById.set(id, r.thumbLocator)
    analysisIdxToItemId.set(r.analysisIdx, id)
  }

  // Assemble Library (Tray) items and cap CC items per Library item at maxItemsPerTrayItem.
  const trayItems: CcTrayItem[] = []
  const trayThumbPathsById = new Map<string, readonly string[]>()
  const trayItemIdsById = new Map<string, { itemIds: readonly string[]; truncated: boolean }>()

  for (let t = 0; t < input.tray.items.length; t += 1) {
    const src = input.tray.items[t]!
    const id = `t${t}`
    const matchedAnalysisIndices = input.analysis.trayMatchedItemIndices[t] ?? []
    const matchedIds: string[] = []
    for (const aIdx of matchedAnalysisIndices) {
      const itemId = analysisIdxToItemId.get(aIdx)
      if (itemId !== undefined) matchedIds.push(itemId)
    }
    const capped = matchedIds.length > maxItemsPerTrayItem
    const keptIds = capped ? matchedIds.slice(0, maxItemsPerTrayItem) : matchedIds

    trayItems.push({
      id,
      kind: src.kind,
      title: src.title,
      creator: src.creator,
      modifiedAt: src.modifiedAt,
      thumbCount: src.thumbPaths.length,
      ccItemCount: matchedIds.length,
      read: src.read
    })
    trayThumbPathsById.set(id, src.thumbPaths)
    trayItemIdsById.set(id, { itemIds: keptIds, truncated: capped })
  }

  const summary: CcSnapshotSummary = {
    snapshotId: input.snapshotId,
    scanId: input.scanId,
    builtAt: input.builtAt,
    packages: packages.length,
    items: items.length,
    trayItems: trayItems.length,
    skipped,
    truncated: input.truncated || itemsTruncated || input.tray.truncated,
    health: healthCounts,
    meshCheck: input.analysis.meshCheck,
    notInTray: input.analysis.notInTray,
    notInTrayPackages,
    perf: input.perf ?? PERF_OFF,
    ...heavyCounts(packages)
  }

  return {
    summary,
    simsFolderPath: input.simsFolderPath,
    packages,
    items,
    trayItems,
    packageById,
    packageRelPathById,
    itemThumbById,
    trayThumbPathsById,
    trayItemIdsById,
    eaIndex: input.eaIndex ?? null
  }
}

const BAND_RANK: Record<CcWeight, number> = { 'very-heavy': 0, heavy: 1, normal: 2 }
const NOT_MEASURED_RANK = 3

/**
 * Queries one page of items from a snapshot, excluding set-aside packages and applying optional filters (§5).
 * Returns null if the filter requests `not-in-tray` while summary.notInTray.state !== 'on', or (v0.10.0) a weight
 * filter or the heaviest sort while summary.perf.state !== 'on'. Weight and sort act on the item's file.
 */
export function querySnapshotItems(
  snapshot: CcSnapshot,
  page: number,
  pageSize: number,
  filter?: CcItemFilter,
  sort: CcItemSort = 'default'
): { total: number; page: number; items: CcItem[]; packages: CcPackage[] } | null {
  if (filter?.tray === 'not-in-tray' && snapshot.summary.notInTray.state !== 'on') {
    return null
  }
  const perfOn = snapshot.summary.perf.state === 'on'
  if ((filter?.weight !== undefined || sort === 'heaviest') && !perfOn) {
    return null
  }
  const needle = filter?.text ? filter.text.trim().toLowerCase() : ''

  const matched: CcItem[] = []
  for (const item of snapshot.items) {
    const pkg = snapshot.packageById.get(item.packageId)
    if (!pkg || pkg.setAside) continue
    if (filter?.kind && item.kind !== filter.kind) continue
    if (filter?.health && !item.health.includes(filter.health)) continue
    if (filter?.tray === 'not-in-tray' && item.trayUse !== 'not-used') continue
    if (filter?.weight === 'heavy' && pkg.perf?.weight !== 'heavy' && pkg.perf?.weight !== 'very-heavy') continue
    if (filter?.weight === 'very-heavy' && pkg.perf?.weight !== 'very-heavy') continue
    if (needle.length > 0) {
      const nameHit = item.name !== null && item.name.toLowerCase().includes(needle)
      const fileHit = fileNameOf(pkg.relPath).toLowerCase().includes(needle)
      const groupHit = pkg.groupLabel.toLowerCase().includes(needle)
      if (!nameHit && !fileHit && !groupHit) continue
    }
    matched.push(item)
  }

  if (sort === 'heaviest') {
    // File band first (very heavy, heavy, normal, not measured), then the file's size, largest first, then the
    // existing order: Array.prototype.sort is stable.
    const rank = (item: CcItem): number => {
      const weight = snapshot.packageById.get(item.packageId)?.perf?.weight ?? null
      return weight === null ? NOT_MEASURED_RANK : BAND_RANK[weight]
    }
    const bytes = (item: CcItem): number => snapshot.packageById.get(item.packageId)?.bytes ?? 0
    matched.sort((a, b) => rank(a) - rank(b) || bytes(b) - bytes(a))
  }

  const start = page * pageSize
  const slice = matched.slice(start, start + pageSize)
  const pagePackages: CcPackage[] = []
  const seenPkg = new Set<string>()
  for (const item of slice) {
    if (seenPkg.has(item.packageId)) continue
    seenPkg.add(item.packageId)
    const pkg = snapshot.packageById.get(item.packageId)
    if (pkg) pagePackages.push(pkg)
  }

  return {
    total: matched.length,
    page,
    items: slice,
    packages: pagePackages
  }
}

/**
 * Returns the Library list with active `ccItemCount` matching `querySnapshotTrayDetail` (excluding set-aside packages).
 */
export function querySnapshotTrayList(snapshot: CcSnapshot): CcTrayItem[] {
  const itemById = new Map<string, CcItem>()
  for (const it of snapshot.items) itemById.set(it.id, it)

  return snapshot.trayItems.map((trayItem) => {
    const entry = snapshot.trayItemIdsById.get(trayItem.id)
    if (!entry) return { ...trayItem, ccItemCount: 0 }
    let count = 0
    for (const id of entry.itemIds) {
      const item = itemById.get(id)
      if (!item) continue
      const pkg = snapshot.packageById.get(item.packageId)
      if (pkg && !pkg.setAside) count += 1
    }
    return { ...trayItem, ccItemCount: count }
  })
}

/**
 * Resolves a snapshot's Library detail view for `trayId`, excluding set-aside packages.
 */
export function querySnapshotTrayDetail(
  snapshot: CcSnapshot,
  trayId: string
): { trayItem: CcTrayItem; items: CcItem[]; packages: CcPackage[]; truncated: boolean } | null {
  const trayItem = snapshot.trayItems.find((t) => t.id === trayId)
  const entry = snapshot.trayItemIdsById.get(trayId)
  if (!trayItem || !entry) return null

  const itemById = new Map<string, CcItem>()
  for (const it of snapshot.items) itemById.set(it.id, it)

  const items: CcItem[] = []
  const packages: CcPackage[] = []
  const seenPkg = new Set<string>()
  for (const id of entry.itemIds) {
    const item = itemById.get(id)
    if (!item) continue
    const pkg = snapshot.packageById.get(item.packageId)
    if (!pkg || pkg.setAside) continue
    items.push(item)
    if (!seenPkg.has(pkg.id)) {
      seenPkg.add(pkg.id)
      packages.push(pkg)
    }
  }

  return {
    trayItem: { ...trayItem, ccItemCount: items.length },
    items,
    packages,
    truncated: entry.truncated
  }
}
