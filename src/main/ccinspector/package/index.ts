// Package inspection entry point for v0.8.0 CC Inspector (docs/plan/v0.8.0-cc-inspector.md §4.1-§4.4).
import { CC_CAPS, CC_TYPES, type CcItemKind, type CcPackageRead } from '../../../shared/ccinspector.ts'
import type { MeasurePackage, PackagePerf } from '../perf/index.ts'
import { decodeCaspMeta, type CcResourceRef } from './casp.ts'
import { decodeCobjMeta, decodeObjdMeta } from './objects.ts'
import {
  formatInstanceHex,
  readPackageIndexFromHandle,
  readResourceRange,
  withPackageFile,
  type DbpfRangeEntry
} from './reader.ts'
import { decodeEnglishStbl, isEnglishStblInstance } from './stbl.ts'
import { findEmbeddedThumbEntry } from './thumb.ts'

export { decodeRefPack, type RefPackFailure, type RefPackResult } from './refpack.ts'
export {
  formatInstanceHex,
  mapWithReaderLimit,
  readPackageIndexFromHandle,
  readResourceRange,
  scanPackageIndexFromHandle,
  withPackageFile,
  type DbpfIndexEntryVisitor,
  type DbpfIndexReadResult,
  type DbpfIndexScanResult,
  type DbpfRangeEntry,
  type ReadResourceResult
} from './reader.ts'
export { decodeCaspMeta, type CaspDecodeResult, type CcResourceRef, type DecodedCaspMeta } from './casp.ts'
export { decodeCobjMeta, decodeObjdMeta, type DecodedCobjMeta, type DecodedObjdMeta } from './objects.ts'
export { decodeEnglishStbl, isEnglishStblInstance, sanitizeCcName } from './stbl.ts'
export { extractEmbeddedThumbImage, validateThumbImage, type ImageCheckResult, type ValidatedImage } from './image.ts'
export { LocalThumbCacheReader, ThumbLruCache } from './thumbcache.ts'
export { findEmbeddedThumbEntry, loadItemThumbnail, preferredThumbTypes } from './thumb.ts'

export interface DecodedPackageItem {
  kind: CcItemKind
  name: string | null
  group: number
  instance: bigint
  instanceHex: string
  fullDecode: boolean
  meshRefs: CcResourceRef[]
  embeddedThumb: DbpfRangeEntry | null
}

export interface DefinedKeyEntry {
  type: number
  group: number
  instance: bigint
  instanceHex: string
}

export interface InspectedPackage {
  read: CcPackageRead
  /** True only for proven damage (§6.1): bad header/index, NONE size mismatch, or ZLIB inflate/size failure. */
  damaged: boolean
  /** True when the package was truncated at CC_CAPS.maxItemsPerPackage. */
  itemsTruncated: boolean
  /** True when at least one CASP/COBJ item exists and every item decoded in full without hitting a cap. */
  allItemsDecoded: boolean
  /** Distinct DBPF resource type IDs seen in the package index. */
  resourceTypes: number[]
  /** CASP, COBJ, and OBJD keys defined by this package (for shared-key and EA override checks). */
  definedItemKeys: DefinedKeyEntry[]
  /** GEOM, MODL, and MLOD resources supplied by this package (for missing-mesh and mesh-provider checks). */
  suppliedMeshes: Array<{ type: number; instance: bigint }>
  /** Decoded CAS and Build/Buy items (at most CC_CAPS.maxItemsPerPackage). */
  items: DecodedPackageItem[]
  /** v0.10.0: what the performance check measured, or null (check off, nothing measured, or it threw). */
  perf: PackagePerf | null
}

const DEFINED_KEY_TYPES = new Set<number>([CC_TYPES.CASP, CC_TYPES.COBJ, CC_TYPES.OBJD])
const SUPPLIED_MESH_TYPES = new Set<number>([CC_TYPES.GEOM, CC_TYPES.MODL, CC_TYPES.MLOD])
export const MAX_STBL_RESOURCES_PER_PACKAGE = 64
export const MAX_STBL_STRINGS_PER_PACKAGE = 100_000
const MAX_STBL_OVERLAP_SKIPS = 64

/**
 * Inspects one Mods `.package` file selectively via range reads:
 * - Reads only the DBPF index first, then reads only English STBL, CASP, COBJ, and joined OBJD resources.
 * - Never reads thumbnail bytes during the scan (keeps only the index locator for on-demand loading).
 * - Never throws.
 */
export async function inspectPackageFile(
  filePath: string,
  options: {
    maxItems?: number
    maxResourceBytes?: number
    maxStblResources?: number
    maxStblStrings?: number
    /** v0.10.0: called once after the items are decoded, while the handle is open. A throw becomes `perf: null`. */
    measure?: MeasurePackage
  } = {}
): Promise<InspectedPackage> {
  const maxItems = options.maxItems ?? CC_CAPS.maxItemsPerPackage
  const maxResourceBytes = options.maxResourceBytes ?? CC_CAPS.maxResourceBytes
  const maxStblResources = options.maxStblResources ?? MAX_STBL_RESOURCES_PER_PACKAGE
  const maxStblStrings = options.maxStblStrings ?? MAX_STBL_STRINGS_PER_PACKAGE

  const empty = (read: CcPackageRead, damaged: boolean): InspectedPackage => ({
    read,
    damaged,
    itemsTruncated: false,
    allItemsDecoded: false,
    resourceTypes: [],
    definedItemKeys: [],
    suppliedMeshes: [],
    items: [],
    perf: null
  })

  const opened = await withPackageFile(filePath, async (fh): Promise<InspectedPackage> => {
    const indexed = await readPackageIndexFromHandle(fh)
    if (indexed.status === 'broken') return empty('broken', true)
    if (indexed.status === 'unreadable') return empty('unreadable', false)
    if (indexed.status === 'too-big') return empty('too-big', false)
    if (indexed.status === 'wrong-game') return empty('unreadable', false)

    const entries = indexed.entries
    const typeSet = new Set<number>()
    const definedItemKeys: DefinedKeyEntry[] = []
    const suppliedMeshes: Array<{ type: number; instance: bigint }> = []
    const stblEntries: DbpfRangeEntry[] = []
    const caspEntries: DbpfRangeEntry[] = []
    const cobjEntries: DbpfRangeEntry[] = []
    const objdByInstance = new Map<bigint, DbpfRangeEntry>()
    const thumbEntries: DbpfRangeEntry[] = []

    for (const e of entries) {
      typeSet.add(e.type)
      if (DEFINED_KEY_TYPES.has(e.type)) {
        definedItemKeys.push({ type: e.type, group: e.group, instance: e.instance, instanceHex: e.instanceHex })
      }
      if (SUPPLIED_MESH_TYPES.has(e.type)) {
        suppliedMeshes.push({ type: e.type, instance: e.instance })
      }
      if (e.type === CC_TYPES.STBL && isEnglishStblInstance(e.instance)) {
        stblEntries.push(e)
      } else if (e.type === CC_TYPES.CASP) {
        caspEntries.push(e)
      } else if (e.type === CC_TYPES.COBJ) {
        cobjEntries.push(e)
      } else if (e.type === CC_TYPES.OBJD) {
        if (!objdByInstance.has(e.instance)) objdByInstance.set(e.instance, e)
      } else if (
        e.type === CC_TYPES.THUM_CAS ||
        e.type === CC_TYPES.THUM_BB ||
        e.type === CC_TYPES.THUM_GENERIC
      ) {
        thumbEntries.push(e)
      }
    }

    let damaged = false
    let allItemsDecoded = true
    let itemsTruncated = false

    // 1. Decode English STBL tables for object names (only when items may be decoded; deduped, non-overlapping, capped).
    const stblMap = new Map<number, string>()
    if (maxItems > 0 && stblEntries.length > 0) {
      const seenStblKeys = new Set<string>()
      const acceptedStblRanges: Array<{ start: number; end: number }> = []
      let decodedStbls = 0
      let overlapSkips = 0
      for (const e of stblEntries) {
        const rangeKey = `${e.offset}:${e.storedSize}:${e.memSize}:${e.compression}`
        if (seenStblKeys.has(rangeKey)) {
          itemsTruncated = true
          continue
        }
        const eEnd = e.offset + e.storedSize
        if (e.storedSize > 0) {
          let overlaps = false
          for (const r of acceptedStblRanges) {
            if (e.offset < r.end && eEnd > r.start) {
              overlaps = true
              break
            }
          }
          if (overlaps) {
            itemsTruncated = true
            overlapSkips += 1
            if (overlapSkips >= MAX_STBL_OVERLAP_SKIPS) break
            continue
          }
        }
        if (decodedStbls >= maxStblResources || stblMap.size >= maxStblStrings) {
          itemsTruncated = true
          break
        }
        seenStblKeys.add(rangeKey)
        if (e.storedSize > 0) {
          acceptedStblRanges.push({ start: e.offset, end: eEnd })
        }
        decodedStbls += 1
        const read = await readResourceRange(fh, e, maxResourceBytes)
        if (!read.ok) {
          if (read.damaged) damaged = true
          continue
        }
        const decodedStbl = decodeEnglishStbl(read.bytes, stblMap, maxStblStrings)
        if (decodedStbl.ok && decodedStbl.truncated) {
          itemsTruncated = true
          break
        }
      }
    }

    // 2. Decode CASP items (up to maxItems).
    const items: DecodedPackageItem[] = []

    for (const e of caspEntries) {
      if (items.length >= maxItems) {
        itemsTruncated = true
        break
      }
      const read = await readResourceRange(fh, e, maxResourceBytes)
      const embeddedThumb = findEmbeddedThumbEntry(thumbEntries, 'cas', e.instance)
      if (!read.ok) {
        if (read.damaged) damaged = true
        allItemsDecoded = false
        items.push({
          kind: 'cas',
          name: null,
          group: e.group,
          instance: e.instance,
          instanceHex: e.instanceHex,
          fullDecode: false,
          meshRefs: [],
          embeddedThumb
        })
        continue
      }
      const meta = decodeCaspMeta(read.bytes)
      if (!meta.ok) {
        allItemsDecoded = false
        items.push({
          kind: 'cas',
          name: null,
          group: e.group,
          instance: e.instance,
          instanceHex: e.instanceHex,
          fullDecode: false,
          meshRefs: [],
          embeddedThumb
        })
        continue
      }
      const fullDecode = meta.value.read === 'full'
      if (!fullDecode) allItemsDecoded = false
      items.push({
        kind: 'cas',
        name: meta.value.name,
        group: e.group,
        instance: e.instance,
        instanceHex: e.instanceHex,
        fullDecode,
        meshRefs: meta.value.geomRefs,
        embeddedThumb
      })
    }

    // 3. Decode COBJ items and join OBJD by instance (up to maxItems).
    for (const e of cobjEntries) {
      if (items.length >= maxItems) {
        itemsTruncated = true
        break
      }
      const cobjRead = await readResourceRange(fh, e, maxResourceBytes)
      let nameHash: number | null = null
      let cobjDecoded = false
      if (!cobjRead.ok) {
        if (cobjRead.damaged) damaged = true
      } else {
        const meta = decodeCobjMeta(cobjRead.bytes)
        if (meta.ok) {
          cobjDecoded = true
          nameHash = meta.value.nameHash
        }
      }

      const objdEntry = objdByInstance.get(e.instance)
      let objdDecoded = false
      let fallbackName: string | null = null
      let meshRefs: CcResourceRef[] = []
      if (objdEntry) {
        const objdRead = await readResourceRange(fh, objdEntry, maxResourceBytes)
        if (!objdRead.ok) {
          if (objdRead.damaged) damaged = true
        } else {
          const meta = decodeObjdMeta(objdRead.bytes)
          if (meta.ok) {
            objdDecoded = true
            fallbackName = meta.value.fallbackName
            meshRefs = meta.value.meshRefs
          }
        }
      }

      const name = (nameHash !== null ? stblMap.get(nameHash) : undefined) ?? fallbackName ?? null
      const fullDecode = objdDecoded
      if (!cobjDecoded || !objdDecoded) allItemsDecoded = false

      items.push({
        kind: 'object',
        name,
        group: e.group,
        instance: e.instance,
        instanceHex: formatInstanceHex(e.instance),
        fullDecode,
        meshRefs,
        embeddedThumb: findEmbeddedThumbEntry(thumbEntries, 'object', e.instance)
      })
    }

    let perf: PackagePerf | null = null
    if (options.measure) {
      try {
        perf = await options.measure(fh, entries, items)
      } catch {
        perf = null // a measuring error never fails the inspection
      }
    }

    return {
      read: damaged ? 'broken' : 'ok',
      damaged,
      itemsTruncated,
      allItemsDecoded: items.length > 0 && allItemsDecoded && !itemsTruncated,
      resourceTypes: [...typeSet].sort((a, b) => a - b),
      definedItemKeys,
      suppliedMeshes,
      items,
      perf
    }
  })

  return opened.ok ? opened.value : empty('unreadable', false)
}
