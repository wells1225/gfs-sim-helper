// v0.10.0 townie fixer: the engine's own byte-exact DBPF 2.1 reader and the strict CAS part flag walk
// (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §5.2.2). The CC Inspector's reader drops deleted entries, the top
// bit of the stored size, the 16-bit field after the compression code, the index flags and the header fields; a
// writer that must leave every other byte alone needs all of them, so this reader keeps them.
//
// Pure functions over bytes. Nothing here throws to its caller: a file this reader cannot vouch for is answered as
// null (header 'bad'), and a CAS part it cannot read in full is answered as 'partial' with no flag byte.
import { inflateSync } from 'node:zlib'
import { CC_TYPES } from '../../../shared/ccinspector.ts'
import { TOWNIE_CAPS } from '../../../shared/ccv2.ts'
import { decodeCaspMeta } from '../../ccinspector/package/casp.ts'
import type { EaCheck, TownieCaspFact, TownieFileFacts, TownieFlagRule, TownieFlagTable } from '../engine-api.ts'

export const HEADER_BYTES = 96
export const CASP_TYPE: number = CC_TYPES.CASP
export const STORED_COMPRESSION = { none: 0x0000, zlib: 0x5a42, deleted: 0xffe0 } as const
export const TOP_BIT = 0x80000000

/** One index entry exactly as written, with where its fields sit in the file. */
export interface RawEntry {
  /** Place in the index, from 0. */
  index: number
  type: number
  group: number
  instance: bigint
  offset: number
  /** The whole 32-bit stored-size field, top bit included. */
  rawStoredSize: number
  /** The low 31 bits of that field. */
  storedSize: number
  memSize: number
  compression: number
  /** The 16-bit field after the compression code. */
  committed: number
  deleted: boolean
  /** File position of this entry's offset field (its stored-size field follows at +4). */
  offsetAt: number
}

export interface RawPackage {
  bytes: Uint8Array
  /** The 32-bit index position at 40 (0 when the file uses only the long field). */
  shortIndexOffset: number
  /** The 64-bit index position at 64 (0 when the file uses only the short field). */
  longIndexOffset: number
  /** Where the index starts: the short field when non-zero, else the long field. */
  indexOffset: number
  indexSize: number
  indexCount: number
  constantFlags: number
  constType: number | null
  constGroup: number | null
  constInstanceHigh: number | null
  /** Every entry in index order; empty when indexCount is past TOWNIE_CAPS.maxIndexEntries (none is read). */
  entries: RawEntry[]
  deletedEntries: number
  /**
   * True when two live data ranges overlap, a live range overlaps the header or the index, a range runs past the
   * end of the file, or an empty entry points inside another range.
   */
  overlaps: boolean
}

function u32(bytes: Uint8Array, at: number): number {
  return (bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)) >>> 0
}

function u16(bytes: Uint8Array, at: number): number {
  return bytes[at]! | (bytes[at + 1]! << 8)
}

function u64(bytes: Uint8Array, at: number): bigint {
  return (BigInt(u32(bytes, at + 4)) << 32n) | BigInt(u32(bytes, at))
}

/** Reads the header and the whole index, keeping every field. Null when the header or index cannot be trusted. */
export function readRawPackage(bytes: Uint8Array): RawPackage | null {
  try {
    return readRawUnsafe(bytes)
  } catch {
    return null
  }
}

function readRawUnsafe(bytes: Uint8Array): RawPackage | null {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < HEADER_BYTES) return null
  if (bytes[0] !== 0x44 || bytes[1] !== 0x42 || bytes[2] !== 0x50 || bytes[3] !== 0x46) return null
  if (u32(bytes, 4) !== 2 || u32(bytes, 8) !== 1) return null
  const indexCount = u32(bytes, 36)
  const shortIndexOffset = u32(bytes, 40)
  const indexSize = u32(bytes, 44)
  const long = u64(bytes, 64)
  if (long > BigInt(Number.MAX_SAFE_INTEGER)) return null
  const longIndexOffset = Number(long)
  // Two position fields that disagree leave no single answer for where the index is.
  if (shortIndexOffset !== 0 && longIndexOffset !== 0 && shortIndexOffset !== longIndexOffset) return null
  const indexOffset = shortIndexOffset !== 0 ? shortIndexOffset : longIndexOffset
  const length = bytes.byteLength
  if (indexOffset < HEADER_BYTES || indexSize < 4 || indexOffset + indexSize > length) return null

  const constantFlags = u32(bytes, indexOffset)
  if ((constantFlags & ~0x07) !== 0) return null
  const hasType = (constantFlags & 0x01) !== 0
  const hasGroup = (constantFlags & 0x02) !== 0
  const hasHigh = (constantFlags & 0x04) !== 0
  const k = (hasType ? 1 : 0) + (hasGroup ? 1 : 0) + (hasHigh ? 1 : 0)
  if (indexSize !== 4 + 4 * k + indexCount * (32 - 4 * k)) return null

  let cursor = indexOffset + 4
  const readConst = (present: boolean): number | null => {
    if (!present) return null
    const value = u32(bytes, cursor)
    cursor += 4
    return value
  }
  const constType = readConst(hasType)
  const constGroup = readConst(hasGroup)
  const constInstanceHigh = readConst(hasHigh)
  const perEntry = (constant: number | null): number => {
    if (constant !== null) return constant
    const value = u32(bytes, cursor)
    cursor += 4
    return value
  }

  const entries: RawEntry[] = []
  let deletedEntries = 0
  // Past the cap no entry is read: the count alone skips the file, and patch and verify refuse it.
  const readEntries = indexCount <= TOWNIE_CAPS.maxIndexEntries ? indexCount : 0
  for (let index = 0; index < readEntries; index += 1) {
    const type = perEntry(constType)
    const group = perEntry(constGroup)
    const high = perEntry(constInstanceHigh)
    const low = u32(bytes, cursor)
    const offsetAt = cursor + 4
    const offset = u32(bytes, cursor + 4)
    const rawStoredSize = u32(bytes, cursor + 8)
    const memSize = u32(bytes, cursor + 12)
    const compression = u16(bytes, cursor + 16)
    const committed = u16(bytes, cursor + 18)
    cursor += 20
    const deleted = compression === STORED_COMPRESSION.deleted
    if (deleted) deletedEntries += 1
    entries.push({
      index,
      type,
      group,
      instance: (BigInt(high) << 32n) | BigInt(low),
      offset,
      rawStoredSize,
      storedSize: (rawStoredSize & 0x7fffffff) >>> 0,
      memSize,
      compression,
      committed,
      deleted,
      offsetAt
    })
  }

  return {
    bytes,
    shortIndexOffset,
    longIndexOffset,
    indexOffset,
    indexSize,
    indexCount,
    constantFlags,
    constType,
    constGroup,
    constInstanceHigh,
    entries,
    deletedEntries,
    overlaps: findOverlaps(length, indexOffset, indexSize, entries)
  }
}

/** Ranges are [start, end). Deleted entries are not looked at: a file that has any is never patched. */
function findOverlaps(length: number, indexOffset: number, indexSize: number, entries: readonly RawEntry[]): boolean {
  const starts: number[] = [0, indexOffset]
  const ends: number[] = [HEADER_BYTES, indexOffset + indexSize]
  const points: number[] = []
  for (const entry of entries) {
    if (entry.deleted) continue
    const end = entry.offset + entry.storedSize
    if (end > length) return true
    if (entry.storedSize === 0) points.push(entry.offset)
    else {
      starts.push(entry.offset)
      ends.push(end)
    }
  }
  const order = starts.map((_, i) => i).sort((a, b) => starts[a]! - starts[b]! || ends[a]! - ends[b]!)
  const sortedStarts = order.map((i) => starts[i]!)
  const sortedEnds = order.map((i) => ends[i]!)
  for (let i = 1; i < order.length; i += 1) {
    if (sortedStarts[i]! < sortedEnds[i - 1]!) return true
  }
  // An empty entry may sit at the start or end of a range, or in a gap, but not inside a range.
  for (const p of points) {
    let lo = 0
    let hi = sortedStarts.length - 1
    let found = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (sortedStarts[mid]! < p) {
        found = mid
        lo = mid + 1
      } else hi = mid - 1
    }
    if (found >= 0 && p < sortedEnds[found]!) return true
  }
  return false
}

/** The flag table as rules by version, or null when it is not a usable table (the same shape rules as the guard). */
export function rulesByVersion(table: unknown): Map<number, TownieFlagRule> | null {
  try {
    if (!Array.isArray(table)) return null
    const rules = new Map<number, TownieFlagRule>()
    for (const raw of table as unknown[]) {
      if (raw === null || typeof raw !== 'object') return null
      const { version, flagOffsetAfterName, clearMask } = raw as Partial<TownieFlagRule>
      if (!isCount(version) || !isCount(flagOffsetAfterName)) return null
      if (!isCount(clearMask) || clearMask < 1 || clearMask > 0xff) return null
      if (rules.has(version)) return null
      rules.set(version, { version, flagOffsetAfterName, clearMask })
    }
    return rules
  } catch {
    return null
  }
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** The stored bytes of one entry, or null when its range is not inside the file. */
export function storedBytesOf(pkg: RawPackage, entry: RawEntry): Uint8Array | null {
  const end = entry.offset + entry.storedSize
  if (end > pkg.bytes.byteLength) return null
  return pkg.bytes.subarray(entry.offset, end)
}

/**
 * The resource as the game reads it, for a part stored as it is or with zlib, within maxCaspBytes both ways and
 * exactly memSize long. Null for anything else; never throws.
 */
export function decompressCasp(stored: Uint8Array, compression: number, memSize: number): Uint8Array | null {
  try {
    if (stored.byteLength > TOWNIE_CAPS.maxCaspBytes || memSize > TOWNIE_CAPS.maxCaspBytes) return null
    if (compression === STORED_COMPRESSION.none) {
      return stored.byteLength === memSize ? stored : null
    }
    if (compression === STORED_COMPRESSION.zlib) {
      const out = inflateSync(stored, { maxOutputLength: TOWNIE_CAPS.maxCaspBytes })
      if (out.byteLength !== memSize) return null
      return new Uint8Array(out.buffer, out.byteOffset, out.byteLength)
    }
    return null
  } catch {
    return null
  }
}

/** Where the walk found a CAS part's flag byte, in its decompressed bytes. */
export interface CaspWalk {
  version: number
  /** Position of the key table (its count byte): 8 + the stored key-table offset. */
  tableAt: number
  flagAt: number
}

/** A .NET 7-bit length, at most 5 bytes, as casp.ts reads it. */
function read7BitLength(bytes: Uint8Array, at: number): { length: number; next: number } | null {
  let value = 0
  let shift = 0
  let pos = at
  for (let i = 0; i < 5; i += 1) {
    if (pos >= bytes.byteLength) return null
    const byte = bytes[pos]!
    pos += 1
    value |= (byte & 0x7f) << shift
    if ((byte & 0x80) === 0) return value >= 0 ? { length: value, next: pos } : null
    shift += 7
  }
  return null
}

/**
 * The strict flag walk on one decompressed CAS part: version at 0, key-table offset at 4 (the table starts at 8 plus
 * it), preset count at 8 (must be 0), the name at 12 (7-bit byte length, big-endian UTF-16, as casp.ts reads it), then
 * flagOffsetAfterName bytes on. The flag byte must lie before the key table, and decodeCaspMeta must answer 'full'.
 * Null for anything else.
 */
export function walkCaspFlag(data: Uint8Array, rules: ReadonlyMap<number, TownieFlagRule> | null): CaspWalk | null {
  try {
    if (rules === null || data.byteLength < 12) return null
    const version = u32(data, 0)
    const rule = rules.get(version)
    if (rule === undefined || rule.version !== version) return null
    const tableAt = 8 + u32(data, 4)
    if (tableAt <= 12 || tableAt >= data.byteLength) return null
    if (u32(data, 8) !== 0) return null
    const name = read7BitLength(data, 12)
    if (name === null) return null
    if (name.length === 0 || name.length % 2 !== 0 || name.length > 1024) return null
    const nameEnd = name.next + name.length
    if (nameEnd > tableAt) return null
    const flagAt = nameEnd + rule.flagOffsetAfterName
    if (!Number.isSafeInteger(flagAt) || flagAt >= tableAt || flagAt >= data.byteLength) return null
    const meta = decodeCaspMeta(data)
    if (!meta.ok || meta.value.read !== 'full' || meta.value.version !== version) return null
    return { version, tableAt, flagAt }
  } catch {
    return null
  }
}

/** Whether decodeCaspMeta reads these decompressed bytes in full. */
export function caspReadsFull(data: Uint8Array): boolean {
  try {
    const meta = decodeCaspMeta(data)
    return meta.ok && meta.value.read === 'full'
  } catch {
    return false
  }
}

/** The version field of a decompressed part, or 0 when it is too short to hold one. */
export function caspVersion(data: Uint8Array): number {
  return data.byteLength >= 4 ? u32(data, 0) : 0
}

/** The live CAS part entries of a package, in index order. */
export function caspEntries(pkg: RawPackage): RawEntry[] {
  return pkg.entries.filter((entry) => !entry.deleted && entry.type === CASP_TYPE)
}

function eaAnswer(ea: EaCheck, instance: bigint): boolean | null {
  try {
    if (ea.state !== 'complete') return null
    const answer: unknown = ea.has(CASP_TYPE, instance)
    return typeof answer === 'boolean' ? answer : null
  } catch {
    return null
  }
}

function eaState(ea: EaCheck): 'complete' | 'unavailable' {
  try {
    return ea !== null && typeof ea === 'object' && ea.state === 'complete' && typeof ea.has === 'function'
      ? 'complete'
      : 'unavailable'
  } catch {
    return 'unavailable'
  }
}

/** One CAS part's facts. Past the per-file cap a part is listed but not decompressed. */
function caspFact(pkg: RawPackage, entry: RawEntry, rules: ReadonlyMap<number, TownieFlagRule> | null, ea: EaCheck, read: boolean): TownieCaspFact {
  const fact: TownieCaspFact = {
    version: 0,
    read: 'partial',
    compression: entry.compression,
    storedBytes: entry.storedSize,
    memBytes: entry.memSize,
    flagByte: null,
    inEaIndex: eaAnswer(ea, entry.instance)
  }
  if (!read) return fact
  const stored = storedBytesOf(pkg, entry)
  const data = stored === null ? null : decompressCasp(stored, entry.compression, entry.memSize)
  if (data === null) return fact
  fact.version = caspVersion(data)
  if (!caspReadsFull(data)) return fact
  fact.read = 'full'
  const walk = walkCaspFlag(data, rules)
  if (walk !== null) fact.flagByte = data[walk.flagAt]!
  return fact
}

/** What the engine can say about one whole file. Never throws. */
export function fileFacts(file: Uint8Array, ea: EaCheck, table: TownieFlagTable): TownieFileFacts {
  const eaIndex = eaState(ea)
  try {
    const pkg = readRawPackage(file)
    if (pkg === null) return { header: 'bad', indexEntries: 0, deletedEntries: 0, overlaps: false, casp: [], eaIndex }
    const rules = rulesByVersion(table)
    const parts = caspEntries(pkg)
    const casp = parts.map((entry, i) => caspFact(pkg, entry, rules, ea, i < TOWNIE_CAPS.maxCaspPerPackage))
    return {
      header: 'ok',
      indexEntries: pkg.indexCount,
      deletedEntries: pkg.deletedEntries,
      overlaps: pkg.overlaps,
      casp,
      eaIndex
    }
  } catch {
    return { header: 'bad', indexEntries: 0, deletedEntries: 0, overlaps: false, casp: [], eaIndex }
  }
}
