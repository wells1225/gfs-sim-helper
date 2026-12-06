// v0.10.0 townie fixer: the independent check of a staged copy (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §2.1
// rule 9, §5.2.4). Written without the patcher and given only the two byte arrays and the table: it re-reads both
// files, works out on its own which CAS parts had to change, walks the original's byte ranges in file order beside a
// second cursor in the staged copy, and compares field by field and byte by byte. It never imports the patcher.
// Pure over bytes; never throws. A file it cannot read, or an original the patcher should have refused, answers all
// false with no counts.
import { TOWNIE_CAPS } from '../../../shared/ccv2.ts'
import type { StagedReport, TownieFlagRule, TownieFlagTable } from '../engine-api.ts'
import {
  HEADER_BYTES,
  STORED_COMPRESSION,
  TOP_BIT,
  caspEntries,
  caspReadsFull,
  decompressCasp,
  readRawPackage,
  rulesByVersion,
  walkCaspFlag,
  type RawEntry,
  type RawPackage
} from './raw.ts'

const NOTHING_PASSES: StagedReport = {
  headerSame: false,
  sameEntries: false,
  untouchedIdentical: false,
  indexSame: false,
  patchedOnlyTheBit: false,
  sizeAddsUp: false,
  patched: 0,
  expected: 0
}

/** A CAS part of the original that had to change, as this check finds it. */
interface ToChange {
  data: Uint8Array
  flagAt: number
  tableAt: number
  rule: TownieFlagRule
}

type Region =
  | { kind: 'header'; start: number; end: number }
  | { kind: 'index'; start: number; end: number }
  | { kind: 'entry'; start: number; end: number; index: number }
  | { kind: 'gap'; start: number; end: number }

function rangeOf(bytes: Uint8Array, start: number, length: number): Uint8Array | null {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < 0 || length < 0) return null
  if (start + length > bytes.byteLength) return null
  return bytes.subarray(start, start + length)
}

function equalRanges(a: Uint8Array | null, b: Uint8Array | null): boolean {
  if (a === null || b === null || a.byteLength !== b.byteLength) return false
  for (let i = 0; i < a.byteLength; i += 1) if (a[i] !== b[i]) return false
  return true
}

function readU32(bytes: Uint8Array, at: number): number {
  return (bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)) >>> 0
}

export function verifyStaged(original: Uint8Array, staged: Uint8Array, table: TownieFlagTable): StagedReport {
  try {
    return verifyUnsafe(original, staged, table)
  } catch {
    return { ...NOTHING_PASSES }
  }
}

/** Every CAS part of the original that had to change, by entry index; null when the original is not patchable. */
function partsToChange(o: RawPackage, rules: ReadonlyMap<number, TownieFlagRule>): Map<number, ToChange> | null {
  if (o.deletedEntries !== 0 || o.overlaps || o.indexCount > TOWNIE_CAPS.maxIndexEntries) return null
  const parts = caspEntries(o)
  if (parts.length === 0 || parts.length > TOWNIE_CAPS.maxCaspPerPackage) return null
  const out = new Map<number, ToChange>()
  for (const entry of parts) {
    if (entry.compression !== STORED_COMPRESSION.none && entry.compression !== STORED_COMPRESSION.zlib) return null
    const stored = rangeOf(o.bytes, entry.offset, entry.storedSize)
    if (stored === null) return null
    const data = decompressCasp(stored, entry.compression, entry.memSize)
    if (data === null) return null
    const walk = walkCaspFlag(data, rules)
    const rule = walk === null ? undefined : rules.get(walk.version)
    if (walk === null || rule === undefined) return null
    if ((data[walk.flagAt]! & rule.clearMask) !== 0) out.set(entry.index, { data, flagAt: walk.flagAt, tableAt: walk.tableAt, rule })
  }
  return out
}

function sameEntryFields(a: RawEntry, b: RawEntry): boolean {
  return (
    a.type === b.type &&
    a.group === b.group &&
    a.instance === b.instance &&
    a.compression === b.compression &&
    a.memSize === b.memSize &&
    a.committed === b.committed &&
    a.deleted === b.deleted &&
    (a.rawStoredSize & TOP_BIT) === (b.rawStoredSize & TOP_BIT)
  )
}

/** The original's byte ranges in file order, gaps included. Empty entries are not ranges. */
function regionsOf(o: RawPackage): Region[] {
  const filled: Region[] = [
    { kind: 'header', start: 0, end: HEADER_BYTES },
    { kind: 'index', start: o.indexOffset, end: o.indexOffset + o.indexSize }
  ]
  for (const entry of o.entries) {
    if (entry.storedSize > 0) filled.push({ kind: 'entry', start: entry.offset, end: entry.offset + entry.storedSize, index: entry.index })
  }
  filled.sort((a, b) => a.start - b.start)
  const all: Region[] = []
  let at = 0
  for (const region of filled) {
    if (region.start > at) all.push({ kind: 'gap', start: at, end: region.start })
    all.push(region)
    at = region.end
  }
  if (o.bytes.byteLength > at) all.push({ kind: 'gap', start: at, end: o.bytes.byteLength })
  return all
}

/** The region holding a position (regions are contiguous and in order), or -1. */
function regionAt(regions: readonly Region[], position: number): number {
  let lo = 0
  let hi = regions.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const region = regions[mid]!
    if (position < region.start) hi = mid - 1
    else if (position >= region.end) lo = mid + 1
    else return mid
  }
  return -1
}

function patchedOnlyTheBitOf(change: ToChange, s: RawPackage, se: RawEntry, rules: ReadonlyMap<number, TownieFlagRule>): boolean {
  const stored = rangeOf(s.bytes, se.offset, se.storedSize)
  if (stored === null) return false
  const sd = decompressCasp(stored, se.compression, se.memSize)
  const od = change.data
  if (sd === null || sd.byteLength !== od.byteLength) return false
  if (!caspReadsFull(sd)) return false
  const walk = walkCaspFlag(sd, rules)
  if (walk === null || walk.flagAt !== change.flagAt || walk.tableAt !== change.tableAt) return false
  if (!equalRanges(od.subarray(change.tableAt), sd.subarray(change.tableAt))) return false
  for (let i = 0; i < od.byteLength; i += 1) {
    if (i === change.flagAt) continue
    if (od[i] !== sd[i]) return false
  }
  const before = od[change.flagAt]!
  const after = sd[change.flagAt]!
  return (before ^ after) !== 0 && (before & ~change.rule.clearMask & 0xff) === after
}

function verifyUnsafe(original: Uint8Array, staged: Uint8Array, table: TownieFlagTable): StagedReport {
  const o = readRawPackage(original)
  const s = readRawPackage(staged)
  const rules = rulesByVersion(table)
  if (o === null || s === null || rules === null || rules.size === 0) return { ...NOTHING_PASSES }
  const toChange = partsToChange(o, rules)
  if (toChange === null) return { ...NOTHING_PASSES }
  const expected = toChange.size
  const paired = o.indexCount === s.indexCount && o.entries.length === s.entries.length

  // Same entries: count, order, keys, compression, decompressed size, the field after compression, top bit, flags.
  let sameEntries =
    paired &&
    o.indexSize === s.indexSize &&
    o.constantFlags === s.constantFlags &&
    o.constType === s.constType &&
    o.constGroup === s.constGroup &&
    o.constInstanceHigh === s.constInstanceHigh
  if (sameEntries) {
    for (let i = 0; i < o.entries.length; i += 1) {
      if (!sameEntryFields(o.entries[i]!, s.entries[i]!)) {
        sameEntries = false
        break
      }
    }
  }

  // Walk the original in file order; a second cursor says where each range must sit in the staged copy.
  const regions = regionsOf(o)
  const stagedStart: number[] = []
  const expectedOffset = new Map<number, number>()
  let cursor = 0
  let gapsKept = true
  let expectedIndexAt = -1
  let walkOk = paired
  for (const region of regions) {
    stagedStart.push(cursor)
    const length = region.end - region.start
    if (region.kind === 'gap') {
      if (!equalRanges(rangeOf(original, region.start, length), rangeOf(staged, cursor, length))) gapsKept = false
      cursor += length
    } else if (region.kind === 'header') {
      cursor += length
    } else if (region.kind === 'index') {
      expectedIndexAt = cursor
      cursor += length
    } else {
      expectedOffset.set(region.index, cursor)
      const se = paired ? s.entries[region.index] : undefined
      if (se === undefined) {
        walkOk = false
        break
      }
      cursor += se.storedSize
    }
  }
  // An empty entry keeps its place: at the start of the range it sat before, or at its spot in a gap.
  if (walkOk) {
    for (const entry of o.entries) {
      if (entry.storedSize > 0) continue
      if (entry.offset === original.byteLength) {
        expectedOffset.set(entry.index, cursor)
        continue
      }
      const k = regionAt(regions, entry.offset)
      const region = regions[k]
      if (region === undefined || (region.kind !== 'gap' && region.start !== entry.offset)) {
        walkOk = false
        break
      }
      expectedOffset.set(entry.index, stagedStart[k]! + (entry.offset - region.start))
    }
  }

  // Header: every byte equal except the position fields the original uses, and those point at the staged index.
  let headerSame = walkOk && s.indexOffset === expectedIndexAt
  for (let i = 0; headerSame && i < HEADER_BYTES; i += 1) {
    if (o.shortIndexOffset !== 0 && i >= 40 && i < 44) continue
    if (o.longIndexOffset !== 0 && i >= 64 && i < 72) continue
    if (original[i] !== staged[i]) headerSame = false
  }
  if (headerSame && o.shortIndexOffset !== 0 && s.shortIndexOffset !== expectedIndexAt) headerSame = false
  if (headerSame && o.longIndexOffset !== 0 && s.longIndexOffset !== expectedIndexAt) headerSame = false

  // Index: bytes equal except offset fields, and the stored-size fields of the parts that changed; every offset is
  // exactly where the walk says that entry's bytes now start.
  let indexSame = walkOk && sameEntries && o.indexSize === s.indexSize
  if (indexSame) {
    const mayDiffer = new Uint8Array(o.indexSize)
    for (const entry of o.entries) {
      const rel = entry.offsetAt - o.indexOffset
      mayDiffer.fill(1, rel, rel + 4)
      if (toChange.has(entry.index)) mayDiffer.fill(1, rel + 4, rel + 8)
    }
    for (let j = 0; j < o.indexSize; j += 1) {
      if (mayDiffer[j] === 0 && original[o.indexOffset + j] !== staged[s.indexOffset + j]) {
        indexSame = false
        break
      }
    }
    for (const entry of s.entries) {
      if (!indexSame) break
      if (entry.offset !== expectedOffset.get(entry.index)) indexSame = false
      if (readU32(staged, entry.offsetAt) !== entry.offset) indexSame = false
    }
  }

  // Untouched: every entry that did not have to change keeps its stored size field and its stored bytes.
  let untouchedIdentical = paired
  for (let i = 0; untouchedIdentical && i < o.entries.length; i += 1) {
    if (toChange.has(i)) continue
    const oe = o.entries[i]!
    const se = s.entries[i]!
    if (oe.rawStoredSize !== se.rawStoredSize) untouchedIdentical = false
    else if (!equalRanges(rangeOf(original, oe.offset, oe.storedSize), rangeOf(staged, se.offset, se.storedSize))) {
      untouchedIdentical = false
    }
  }

  // Each part that had to change: same length, reads in full, same key table, only the masked bits of one byte.
  let patched = 0
  let patchedOnlyTheBit = paired
  if (paired) {
    for (const [index, change] of toChange) {
      if (patchedOnlyTheBitOf(change, s, s.entries[index]!, rules)) patched += 1
      else patchedOnlyTheBit = false
    }
  }

  // Size: the file grew or shrank by exactly the changed parts' stored sizes, and every gap byte stayed.
  let sizeChange = 0
  if (paired) {
    for (const index of toChange.keys()) sizeChange += s.entries[index]!.storedSize - o.entries[index]!.storedSize
  }
  const sizeAddsUp =
    paired && walkOk && gapsKept && cursor === staged.byteLength && staged.byteLength - original.byteLength === sizeChange

  return { headerSame, sameEntries, untouchedIdentical, indexSame, patchedOnlyTheBit, sizeAddsUp, patched, expected }
}
