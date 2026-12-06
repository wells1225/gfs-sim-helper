// v0.10.0 CC performance check (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §3.5, §5.1).
// Reads only, under the v0.8.0 read-only check: no write, no gate, no disk cache.
// While CC_PERF_READY is false the service never calls any of this, and every `perf` is null.
import { CC_PERF_CAPS, CC_PERF_TYPES, type CcPerfFacts, type CcPerfState } from '../../../shared/ccv2.ts'
import type { ReadOnlyFile } from '../../fs-read.ts'
import type { DecodedPackageItem } from '../package/index.ts'
import type { DbpfRangeEntry } from '../package/reader.ts'
import { buildFilePerfFacts, buildItemPerfFacts } from './bands.ts'
import {
  parseDstHeader,
  parseGeomHeader,
  parseLrleHeader,
  parseMlodHeader,
  parseModlHeader,
  parseRleHeader,
  type MlodHeaderFacts,
  type ModlHeaderFacts
} from './headers.ts'
import { readResourcePrefix, type PrefixCaps } from './prefix.ts'

/** What measuring one file found: kept in memory with the snapshot, never shown as it is. */
export interface PackagePerf {
  /** The file's own facts; its weight sets the file's band, which the filter and sort act on. */
  file: CcPerfFacts
  /** Each decoded item's facts, by its index in InspectedPackage.items; null where it was not measured. */
  items: readonly (CcPerfFacts | null)[]
}

/**
 * Measures one open package after its items are decoded: the handle, its index entries and its items.
 * inspectPackageFile catches a throw and keeps null.
 */
export type MeasurePackage = (
  fh: ReadOnlyFile,
  entries: readonly DbpfRangeEntry[],
  items: readonly DecodedPackageItem[]
) => Promise<PackagePerf | null>

/** One build's measuring pass: the measure function with the build's caps and time limit, and what it ended as. */
export interface PerfRun {
  measure: MeasurePackage
  state(): CcPerfState
}

export interface PerfRunOptions extends PrefixCaps {
  maxMeasuredPerPackage?: number
  maxMeasured?: number
  maxMillis?: number
  now?: () => number
}

const PERF_TYPE_SET = new Set<number>(Object.values(CC_PERF_TYPES))
const PICTURE_TYPE_SET = new Set<number>([
  CC_PERF_TYPES.DST,
  CC_PERF_TYPES.RLE2,
  CC_PERF_TYPES.RLES,
  CC_PERF_TYPES.LRLE
])

const UNMEASURED_FILE_FACTS: CcPerfFacts = {
  weight: null,
  why: [],
  meshPoints: null,
  triangles: null,
  pictureSide: null,
  pictureBytes: null
}

function unmeasuredPackage(itemCount: number): PackagePerf {
  return {
    file: { ...UNMEASURED_FILE_FACTS, why: [] },
    items: Array.from({ length: itemCount }, () => null)
  }
}

function groupInstanceKey(group: number, instance: bigint): string {
  return `${group >>> 0}:${BigInt.asUintN(64, instance).toString(16)}`
}

function instanceKey(instance: bigint): string {
  return BigInt.asUintN(64, instance).toString(16)
}

/** Tracks an instance lookup that succeeds only when unambiguous (exact group match or unique instance). */
class KeyedMap<T> {
  private readonly byFull = new Map<string, T>()
  private readonly byInst = new Map<string, T | 'ambiguous'>()
  private readonly fullAmbiguous = new Set<string>()

  add(group: number, instance: bigint, value: T): void {
    const fk = groupInstanceKey(group, instance)
    if (this.byFull.has(fk)) {
      this.fullAmbiguous.add(fk)
    } else {
      this.byFull.set(fk, value)
    }

    const ik = instanceKey(instance)
    if (this.byInst.has(ik)) {
      this.byInst.set(ik, 'ambiguous')
    } else {
      this.byInst.set(ik, value)
    }
  }

  getUnambiguous(group: number, instance: bigint): T | null {
    const fk = groupInstanceKey(group, instance)
    if (this.byFull.has(fk)) {
      return this.fullAmbiguous.has(fk) ? null : this.byFull.get(fk)!
    }
    const inst = this.byInst.get(instanceKey(instance))
    return inst !== undefined && inst !== 'ambiguous' ? inst : null
  }
}

interface BudgetContext {
  signal: AbortSignal | null
  prefixCaps: PrefixCaps
  maxMeasuredPerPackage: number
  maxMeasured: number
  maxMillis: number
  startedAt: number
  now: () => number
  measuredCount: number
  partial: boolean
}

function resolveObjectTriangles(
  item: DecodedPackageItem,
  modls: KeyedMap<ModlHeaderFacts>,
  mlods: KeyedMap<MlodHeaderFacts>
): number | null {
  const modlRefs = item.meshRefs.filter((r) => r.type === CC_PERF_TYPES.MODL && r.instance !== 0n)
  if (modlRefs.length > 0) {
    let best: number | null = null
    for (const ref of modlRefs) {
      const modl = modls.getUnambiguous(ref.group, ref.instance)
      if (!modl) return null
      let tris: number | null = null
      if (modl.mostDetailed.kind === 'internal') {
        tris = modl.mostDetailed.mlod.triangles
      } else {
        const linked = mlods.getUnambiguous(modl.mostDetailed.key.group, modl.mostDetailed.key.instance)
        tris = linked ? linked.triangles : null
      }
      if (tris === null) return null
      best = best === null ? tris : Math.max(best, tris)
    }
    return best
  }

  // Fallback only when the object directly references a single MLOD without a MODL.
  const mlodRefs = item.meshRefs.filter((r) => r.type === CC_PERF_TYPES.MLOD && r.instance !== 0n)
  if (mlodRefs.length === 1) {
    const ref = mlodRefs[0]!
    const linked = mlods.getUnambiguous(ref.group, ref.instance)
    return linked ? linked.triangles : null
  }

  return null
}

async function measureWithBudget(
  fh: ReadOnlyFile,
  entries: readonly DbpfRangeEntry[],
  items: readonly DecodedPackageItem[],
  budget: BudgetContext
): Promise<PackagePerf | null> {
  if (budget.signal?.aborted) return null

  const perfEntries: DbpfRangeEntry[] = []
  let pictureEntryCount = 0
  let totalPictureBytes = 0
  for (const e of entries) {
    if (!PERF_TYPE_SET.has(e.type)) continue
    perfEntries.push(e)
    if (PICTURE_TYPE_SET.has(e.type)) {
      pictureEntryCount += 1
      totalPictureBytes += e.storedSize
    }
  }

  if (perfEntries.length === 0) {
    return unmeasuredPackage(items.length)
  }

  if (budget.now() - budget.startedAt >= budget.maxMillis) {
    budget.partial = true
    return unmeasuredPackage(items.length)
  }
  if (perfEntries.length > budget.maxMeasuredPerPackage) {
    budget.partial = true
    return unmeasuredPackage(items.length)
  }
  if (budget.measuredCount >= budget.maxMeasured) {
    budget.partial = true
    return unmeasuredPackage(items.length)
  }

  // Track measured GEOMs by exact (group, instance) and by instance max for CAS items.
  const geomByFull = new Map<string, number>()
  const geomByInst = new Map<string, number>()
  const modls = new KeyedMap<ModlHeaderFacts>()
  const mlods = new KeyedMap<MlodHeaderFacts>()

  let maxGeomPoints: number | null = null
  let maxMlodTriangles: number | null = null
  let maxPictureSide: number | null = null
  let maxPicturePixels: number | null = null

  for (const entry of perfEntries) {
    if (budget.signal?.aborted) return null
    if (budget.now() - budget.startedAt >= budget.maxMillis || budget.measuredCount >= budget.maxMeasured) {
      budget.partial = true
      return unmeasuredPackage(items.length)
    }
    budget.measuredCount += 1

    const prefix = await readResourcePrefix(fh, entry, budget.prefixCaps)
    if (!prefix) continue

    if (entry.type === CC_PERF_TYPES.GEOM) {
      const geom = parseGeomHeader(prefix, entry.memSize)
      if (!geom) continue
      maxGeomPoints = maxGeomPoints === null ? geom.vertexCount : Math.max(maxGeomPoints, geom.vertexCount)
      const fk = groupInstanceKey(entry.group, entry.instance)
      const prevFull = geomByFull.get(fk)
      geomByFull.set(fk, prevFull === undefined ? geom.vertexCount : Math.max(prevFull, geom.vertexCount))
      const ik = instanceKey(entry.instance)
      const prevInst = geomByInst.get(ik)
      geomByInst.set(ik, prevInst === undefined ? geom.vertexCount : Math.max(prevInst, geom.vertexCount))
    } else if (entry.type === CC_PERF_TYPES.MLOD) {
      const mlod = parseMlodHeader(prefix)
      if (!mlod) continue
      maxMlodTriangles = maxMlodTriangles === null ? mlod.triangles : Math.max(maxMlodTriangles, mlod.triangles)
      mlods.add(entry.group, entry.instance, mlod)
    } else if (entry.type === CC_PERF_TYPES.MODL) {
      const modl = parseModlHeader(prefix)
      if (!modl) continue
      modls.add(entry.group, entry.instance, modl)
      if (modl.mostDetailed.kind === 'internal') {
        const tris = modl.mostDetailed.mlod.triangles
        maxMlodTriangles = maxMlodTriangles === null ? tris : Math.max(maxMlodTriangles, tris)
      }
    } else if (entry.type === CC_PERF_TYPES.DST) {
      const pic = parseDstHeader(prefix)
      if (!pic) continue
      const side = Math.max(pic.width, pic.height)
      const pixels = pic.width * pic.height
      maxPictureSide = maxPictureSide === null ? side : Math.max(maxPictureSide, side)
      maxPicturePixels = maxPicturePixels === null ? pixels : Math.max(maxPicturePixels, pixels)
    } else if (entry.type === CC_PERF_TYPES.RLE2 || entry.type === CC_PERF_TYPES.RLES) {
      const expected = entry.type === CC_PERF_TYPES.RLE2 ? 'RLE2' : 'RLES'
      const pic = parseRleHeader(prefix, expected)
      if (!pic) continue
      const side = Math.max(pic.width, pic.height)
      const pixels = pic.width * pic.height
      maxPictureSide = maxPictureSide === null ? side : Math.max(maxPictureSide, side)
      maxPicturePixels = maxPicturePixels === null ? pixels : Math.max(maxPicturePixels, pixels)
    } else if (entry.type === CC_PERF_TYPES.LRLE) {
      const pic = parseLrleHeader(prefix)
      if (!pic) continue
      const side = Math.max(pic.width, pic.height)
      const pixels = pic.width * pic.height
      maxPictureSide = maxPictureSide === null ? side : Math.max(maxPictureSide, side)
      maxPicturePixels = maxPicturePixels === null ? pixels : Math.max(maxPicturePixels, pixels)
    }
  }

  const itemFacts: (CcPerfFacts | null)[] = items.map((item) => {
    if (item.kind === 'cas') {
      let bestPoints: number | null = null
      for (const ref of item.meshRefs) {
        if (ref.type !== CC_PERF_TYPES.GEOM || ref.instance === 0n) continue
        const pts = geomByFull.get(groupInstanceKey(ref.group, ref.instance)) ?? geomByInst.get(instanceKey(ref.instance))
        if (pts !== undefined) {
          bestPoints = bestPoints === null ? pts : Math.max(bestPoints, pts)
        }
      }
      return buildItemPerfFacts({ meshPoints: bestPoints, triangles: null })
    }

    const tris = resolveObjectTriangles(item, modls, mlods)
    return buildItemPerfFacts({ meshPoints: null, triangles: tris })
  })

  const fileFacts = buildFilePerfFacts({
    meshPoints: maxGeomPoints,
    triangles: maxMlodTriangles,
    pictureSide: maxPictureSide,
    picturePixels: maxPicturePixels,
    pictureBytes: pictureEntryCount > 0 ? totalPictureBytes : null
  })

  return { file: fileFacts, items: itemFacts }
}

/** Measures one open package with default CC_PERF_CAPS and no shared run budget. */
export const measurePackage: MeasurePackage = async (fh, entries, items) => {
  const now = Date.now
  const budget: BudgetContext = {
    signal: null,
    prefixCaps: {
      maxPrefixStoredBytes: CC_PERF_CAPS.maxPrefixStoredBytes,
      maxPrefixBytes: CC_PERF_CAPS.maxPrefixBytes
    },
    maxMeasuredPerPackage: CC_PERF_CAPS.maxMeasuredPerPackage,
    maxMeasured: CC_PERF_CAPS.maxMeasured,
    maxMillis: CC_PERF_CAPS.maxMillis,
    startedAt: now(),
    now,
    measuredCount: 0,
    partial: false
  }
  return await measureWithBudget(fh, entries, items, budget)
}

/** Starts one build's measuring pass with CC_PERF_CAPS resource and time limits and AbortSignal support. */
export function startPerfRun(signal: AbortSignal, options: PerfRunOptions = {}): PerfRun {
  const now = options.now ?? Date.now
  const budget: BudgetContext = {
    signal,
    prefixCaps: {
      maxPrefixStoredBytes: options.maxPrefixStoredBytes ?? CC_PERF_CAPS.maxPrefixStoredBytes,
      maxPrefixBytes: options.maxPrefixBytes ?? CC_PERF_CAPS.maxPrefixBytes
    },
    maxMeasuredPerPackage: options.maxMeasuredPerPackage ?? CC_PERF_CAPS.maxMeasuredPerPackage,
    maxMeasured: options.maxMeasured ?? CC_PERF_CAPS.maxMeasured,
    maxMillis: options.maxMillis ?? CC_PERF_CAPS.maxMillis,
    startedAt: now(),
    now,
    measuredCount: 0,
    partial: false
  }

  return {
    measure: (fh, entries, items) => measureWithBudget(fh, entries, items, budget),
    state(): CcPerfState {
      if (signal.aborted) return { state: 'off', why: 'cancelled' }
      return { state: 'on', partial: budget.partial }
    }
  }
}

/** A file's facts for its CcPackage (null when the performance check did not run). */
export function packagePerf(perf: PackagePerf | null): CcPerfFacts | null {
  return perf ? perf.file : null
}

/** One decoded item's facts for its CcItem (null when not measured or check is off). */
export function itemPerf(perf: PackagePerf | null, itemIndex: number): CcPerfFacts | null {
  if (!perf) return null
  return perf.items[itemIndex] ?? null
}
