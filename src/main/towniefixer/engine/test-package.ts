// Test support for the townie engine's unit tests (not loaded by the app). A DBPF 2.1 writer that covers what
// scripts/fixtures/dbpf.ts writeRawDbpf leaves fixed: the index before the data, index constant fields, the top bit of
// each stored size, the 16-bit field after the compression code, gaps between ranges, either index position field,
// and non-zero header bytes. Self-contained on purpose: it shares no code with the reader, writer or check it tests.
import { deflateSync, type ZlibOptions } from 'node:zlib'

export const CASP = 0x034aeecb
export const RLE2 = 0x3453cf95
export const ZLIB = 0x5a42

export interface TestEntry {
  type: number
  group?: number
  instance: bigint
  /** The bytes as stored in the file. */
  stored: Uint8Array
  /** The decompressed size. Default: stored length. */
  memSize?: number
  compression?: number
  /** The 16-bit field after the compression code. Default 1. */
  committed?: number
  /** Whether the stored-size field has its top bit set. Default true. */
  topBit?: boolean
  /** Bytes of filler written before this entry's data. Default 0. */
  gapBefore?: number
}

export interface TestPackageOptions {
  entries: readonly TestEntry[]
  /** Write the index right after the header (and its gap), before every data range. */
  indexFirst?: boolean
  /** Filler bytes before the index. Default 0. */
  gapBeforeIndex?: number
  /** Filler bytes at the very end. Default 0. */
  trailing?: number
  /** 0..7: constant type (1), group (2), instance high (4), taken from the first entry. Default 0. */
  constantFlags?: number
  /** Which header field holds the index position. Default 'long'. */
  position?: 'short' | 'long' | 'both'
  /** Fill the header bytes no reader uses with a non-zero pattern. Default true. */
  headerNoise?: boolean
}

export interface TestPackage {
  bytes: Uint8Array
  offsets: number[]
  indexOffset: number
  /** File position of each entry's offset field (its stored-size field is at +4). */
  offsetFieldAt: number[]
}

export function zlibStored(payload: Uint8Array, options?: ZlibOptions): Uint8Array {
  return new Uint8Array(deflateSync(payload, options))
}

function filler(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i += 1) out[i] = (seed * 31 + i * 7 + 0x5b) & 0xff || 0xa5
  return out
}

export function buildPackage(options: TestPackageOptions): TestPackage {
  const entries = options.entries
  const flags = options.constantFlags ?? 0
  const hasType = (flags & 1) !== 0
  const hasGroup = (flags & 2) !== 0
  const hasHigh = (flags & 4) !== 0
  const k = (hasType ? 1 : 0) + (hasGroup ? 1 : 0) + (hasHigh ? 1 : 0)
  const indexSize = 4 + 4 * k + entries.length * (32 - 4 * k)

  const parts: Uint8Array[] = []
  let cursor = 96
  const push = (bytes: Uint8Array): void => {
    parts.push(bytes)
    cursor += bytes.byteLength
  }
  const offsets: number[] = []
  let indexOffset = -1
  const placeIndex = (): void => {
    push(filler(options.gapBeforeIndex ?? 0, 99))
    indexOffset = cursor
    push(new Uint8Array(indexSize))
  }
  if (options.indexFirst) placeIndex()
  entries.forEach((entry, i) => {
    push(filler(entry.gapBefore ?? 0, i))
    offsets.push(cursor)
    push(entry.stored)
  })
  if (!options.indexFirst) placeIndex()
  push(filler(options.trailing ?? 0, 77))

  const bytes = new Uint8Array(cursor)
  let at = 96
  for (const part of parts) {
    bytes.set(part, at)
    at += part.byteLength
  }
  const view = new DataView(bytes.buffer)
  if (options.headerNoise ?? true) {
    for (const [from, to] of [[12, 36], [48, 60], [72, 96]] as const) {
      for (let i = from; i < to; i += 1) bytes[i] = (i * 13 + 1) & 0xff
    }
  }
  bytes.set([0x44, 0x42, 0x50, 0x46], 0)
  view.setUint32(4, 2, true)
  view.setUint32(8, 1, true)
  view.setUint32(36, entries.length, true)
  const position = options.position ?? 'long'
  view.setUint32(40, position === 'long' ? 0 : indexOffset, true)
  view.setUint32(44, indexSize, true)
  view.setUint32(60, 3, true)
  view.setBigUint64(64, position === 'short' ? 0n : BigInt(indexOffset), true)

  let pos = indexOffset
  view.setUint32(pos, flags, true)
  pos += 4
  const first = entries[0]
  if (hasType) {
    view.setUint32(pos, first?.type ?? 0, true)
    pos += 4
  }
  if (hasGroup) {
    view.setUint32(pos, first?.group ?? 0, true)
    pos += 4
  }
  if (hasHigh) {
    view.setUint32(pos, Number(((first?.instance ?? 0n) >> 32n) & 0xffffffffn), true)
    pos += 4
  }
  const offsetFieldAt: number[] = []
  entries.forEach((entry, i) => {
    if (!hasType) {
      view.setUint32(pos, entry.type, true)
      pos += 4
    }
    if (!hasGroup) {
      view.setUint32(pos, entry.group ?? 0, true)
      pos += 4
    }
    if (!hasHigh) {
      view.setUint32(pos, Number((entry.instance >> 32n) & 0xffffffffn), true)
      pos += 4
    }
    view.setUint32(pos, Number(entry.instance & 0xffffffffn), true)
    offsetFieldAt.push(pos + 4)
    view.setUint32(pos + 4, offsets[i]!, true)
    const size = entry.stored.byteLength & 0x7fffffff
    view.setUint32(pos + 8, ((entry.topBit ?? true) ? (size | 0x80000000) : size) >>> 0, true)
    view.setUint32(pos + 12, entry.memSize ?? entry.stored.byteLength, true)
    view.setUint16(pos + 16, entry.compression ?? 0, true)
    view.setUint16(pos + 18, entry.committed ?? 1, true)
    pos += 20
  })
  return { bytes, offsets, indexOffset, offsetFieldAt }
}

export interface TestCaspInput {
  version?: number // default 0x2F
  name: string
  presetCount?: number // written at 8; default 0
  presetBytes?: number // bytes between the preset count and the name; default 0
  flagOffsetAfterName?: number // default 14
  flagByte?: number // default 0x44
  bytesAfterFlag?: number // default 16
  keys?: readonly { type: number; group: number; instance: bigint }[] // default one RLE2 key
}

/** A CAS part: version, key-table offset (from 8), preset count, name (7-bit length, big-endian UTF-16), body, keys. */
export function buildCasp(input: TestCaspInput): { bytes: Uint8Array; layout: { nameAt: number; flagAt: number; tableAt: number } } {
  const keys = input.keys ?? [{ type: RLE2, group: 0, instance: 0x0000000100000001n }]
  const nameBytes = input.name.length * 2
  if (nameBytes === 0 || nameBytes > 127) throw new Error('name of 1 to 63 characters')
  const nameAt = 12 + (input.presetBytes ?? 0)
  const flagAt = nameAt + 1 + nameBytes + (input.flagOffsetAfterName ?? 14)
  const tableAt = flagAt + 1 + (input.bytesAfterFlag ?? 16)
  const bytes = new Uint8Array(tableAt + 1 + keys.length * 16)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, input.version ?? 0x2f, true)
  view.setUint32(4, tableAt - 8, true)
  view.setUint32(8, input.presetCount ?? 0, true)
  bytes[nameAt] = nameBytes
  for (let i = 0; i < input.name.length; i += 1) view.setUint16(nameAt + 1 + i * 2, input.name.charCodeAt(i), false)
  bytes[flagAt] = input.flagByte ?? 0x44
  bytes[tableAt] = keys.length
  keys.forEach((key, i) => {
    const at = tableAt + 1 + i * 16
    view.setBigUint64(at, key.instance, true)
    view.setUint32(at + 8, key.type, true)
    view.setUint32(at + 12, key.group, true)
  })
  return { bytes, layout: { nameAt, flagAt, tableAt } }
}
