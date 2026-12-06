// v0.10.0 townie fixer: the splice writer (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §5.2.3). It never rebuilds a
// package: the output is the original bytes with only each changed CAS part's stored range replaced. Fixed up, and
// nothing else: each moved entry's offset, each changed entry's stored size (top bit kept), and the header's index
// position fields that hold a value. Pure over bytes; never throws, never changes its input.
import { deflateSync, inflateSync } from 'node:zlib'
import { TOWNIE_CAPS } from '../../../shared/ccv2.ts'
import type { TownieFlagTable } from '../engine-api.ts'
import {
  HEADER_BYTES,
  STORED_COMPRESSION,
  TOP_BIT,
  caspEntries,
  decompressCasp,
  readRawPackage,
  rulesByVersion,
  storedBytesOf,
  walkCaspFlag,
  type RawEntry
} from './raw.ts'

export type PatchResult = { ok: true; data: Uint8Array; items: number } | { ok: false }

interface Replacement {
  entry: RawEntry
  start: number
  end: number
  stored: Uint8Array
}

const REFUSED: PatchResult = { ok: false }

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false
  for (let i = 0; i < a.byteLength; i += 1) if (a[i] !== b[i]) return false
  return true
}

function writeU32(out: Uint8Array, at: number, value: number): void {
  out[at] = value & 0xff
  out[at + 1] = (value >>> 8) & 0xff
  out[at + 2] = (value >>> 16) & 0xff
  out[at + 3] = (value >>> 24) & 0xff
}

/** The new stored bytes of one part with its flag bits cleared, or null when it cannot be done exactly. */
function patchedStored(stored: Uint8Array, compression: number, data: Uint8Array, flagAt: number, clearMask: number): Uint8Array | null {
  const next = new Uint8Array(data)
  next[flagAt] = next[flagAt]! & ~clearMask & 0xff
  if (compression === STORED_COMPRESSION.none) {
    return next.byteLength === stored.byteLength ? next : null
  }
  if (compression !== STORED_COMPRESSION.zlib) return null
  const deflated = deflateSync(next)
  if (deflated.byteLength > TOWNIE_CAPS.maxCaspBytes) return null
  const back = inflateSync(deflated, { maxOutputLength: TOWNIE_CAPS.maxCaspBytes })
  if (!sameBytes(new Uint8Array(back.buffer, back.byteOffset, back.byteLength), next)) return null
  return new Uint8Array(deflated.buffer, deflated.byteOffset, deflated.byteLength)
}

export function patchPackage(file: Uint8Array, table: TownieFlagTable): PatchResult {
  try {
    return patchUnsafe(file, table)
  } catch {
    return REFUSED
  }
}

function patchUnsafe(file: Uint8Array, table: TownieFlagTable): PatchResult {
  const pkg = readRawPackage(file)
  if (pkg === null || pkg.deletedEntries > 0 || pkg.overlaps) return REFUSED
  if (pkg.indexCount > TOWNIE_CAPS.maxIndexEntries) return REFUSED
  const rules = rulesByVersion(table)
  if (rules === null || rules.size === 0) return REFUSED
  const parts = caspEntries(pkg)
  if (parts.length === 0 || parts.length > TOWNIE_CAPS.maxCaspPerPackage) return REFUSED

  // Any doubt about any part refuses the whole file.
  const replacements: Replacement[] = []
  for (const entry of parts) {
    if (entry.compression !== STORED_COMPRESSION.none && entry.compression !== STORED_COMPRESSION.zlib) return REFUSED
    if (entry.storedSize > TOWNIE_CAPS.maxCaspBytes || entry.memSize > TOWNIE_CAPS.maxCaspBytes) return REFUSED
    const stored = storedBytesOf(pkg, entry)
    if (stored === null) return REFUSED
    const data = decompressCasp(stored, entry.compression, entry.memSize)
    if (data === null) return REFUSED
    const walk = walkCaspFlag(data, rules)
    if (walk === null) return REFUSED
    const rule = rules.get(walk.version)
    if (rule === undefined) return REFUSED
    if ((data[walk.flagAt]! & rule.clearMask) === 0) continue
    const next = patchedStored(stored, entry.compression, data, walk.flagAt, rule.clearMask)
    if (next === null) return REFUSED
    replacements.push({ entry, start: entry.offset, end: entry.offset + entry.storedSize, stored: next })
  }
  if (replacements.length === 0) return REFUSED
  replacements.sort((a, b) => a.start - b.start)

  // Positions are shifted by the size change of every replaced range that ends at or before them.
  const ends = replacements.map((r) => r.end)
  const runningDelta: number[] = []
  let delta = 0
  for (const r of replacements) {
    delta += r.stored.byteLength - (r.end - r.start)
    runningDelta.push(delta)
  }
  const shifted = (position: number): number => {
    let lo = 0
    let hi = ends.length - 1
    let found = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (ends[mid]! <= position) {
        found = mid
        lo = mid + 1
      } else hi = mid - 1
    }
    return position + (found >= 0 ? runningDelta[found]! : 0)
  }

  const outLength = file.byteLength + delta
  const out = new Uint8Array(outLength)
  let from = 0
  let to = 0
  for (const r of replacements) {
    out.set(file.subarray(from, r.start), to)
    to += r.start - from
    out.set(r.stored, to)
    to += r.stored.byteLength
    from = r.end
  }
  out.set(file.subarray(from), to)
  to += file.byteLength - from
  if (to !== outLength) return REFUSED

  // The index moved as a whole; fix up the offset of every live entry and the stored size of every replaced one.
  const newIndexOffset = shifted(pkg.indexOffset)
  if (newIndexOffset < HEADER_BYTES || (newIndexOffset > 0xffffffff && pkg.shortIndexOffset !== 0)) return REFUSED
  const indexMove = newIndexOffset - pkg.indexOffset
  const replaced = new Map(replacements.map((r) => [r.entry.index, r]))
  for (const entry of pkg.entries) {
    const at = entry.offsetAt + indexMove
    const newOffset = shifted(entry.offset)
    if (newOffset > 0xffffffff) return REFUSED
    if (newOffset !== entry.offset) writeU32(out, at, newOffset)
    const r = replaced.get(entry.index)
    if (r !== undefined) {
      if (r.stored.byteLength > 0x7fffffff) return REFUSED
      writeU32(out, at + 4, ((entry.rawStoredSize & TOP_BIT) | r.stored.byteLength) >>> 0)
    }
  }
  if (pkg.shortIndexOffset !== 0) writeU32(out, 40, newIndexOffset)
  if (pkg.longIndexOffset !== 0) {
    writeU32(out, 64, newIndexOffset % 0x100000000)
    writeU32(out, 68, Math.floor(newIndexOffset / 0x100000000))
  }
  return { ok: true, data: out, items: replacements.length }
}
