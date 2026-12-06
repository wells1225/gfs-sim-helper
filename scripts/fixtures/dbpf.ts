import { deflateSync } from 'node:zlib'
import { createRng } from './prng.ts'

export interface ResourceKey {
  type: number
  group: number
  instance: bigint
}

export type DbpfVariant =
  | 'valid'
  | 'bad-magic'
  | 'truncated-index'
  | 'sims3'
  | 'truncated-header'

export interface WriteDbpfOptions {
  keys: readonly ResourceKey[]
  payloads?: readonly (Buffer | undefined)[]
  variant?: DbpfVariant
  constantFlags?: number
  seed?: number
}

const DBPF_HEADER_SIZE = 96
const DBPF_MAGIC = Buffer.from('DBPF', 'ascii')
const BAD_MAGIC = Buffer.from('BAD!', 'ascii')
const COMPRESSION_NONE = 0x0000
const COMMITTED_FLAG = 0x0001
const EXTENDED_SIZE_BIT = 0x80000000

export function parseHexUint32(value: string): number {
  const normalized = value.trim()
  // Number() rejects trailing junk that parseInt would silently drop.
  const parsed = normalized === '' ? Number.NaN : Number(normalized)
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 0xffffffff) {
    throw new Error(`Invalid uint32 string: ${value}`)
  }
  return parsed >>> 0
}

export function parseHexUint64(value: string): bigint {
  const normalized = value.trim()
  if (normalized === '') {
    throw new Error('Invalid uint64 string: empty')
  }
  const parsed = BigInt(normalized)
  if (parsed < 0n || parsed > 0xffffffffffffffffn) {
    throw new Error(`Uint64 out of range: ${value.toString()}`)
  }
  return parsed
}

function countConstantFlags(flags: number): number {
  let count = 0
  if ((flags & 0x01) !== 0) count += 1
  if ((flags & 0x02) !== 0) count += 1
  if ((flags & 0x04) !== 0) count += 1
  return count
}

export function makeDefaultPayload(key: ResourceKey, index: number, seed: number): Buffer {
  const rng = createRng((seed ^ (index * 2654435761) ^ key.type ^ key.group) >>> 0)
  const payload = Buffer.alloc(16)
  payload.writeUInt32LE(key.type >>> 0, 0)
  payload.writeUInt32LE(key.group >>> 0, 4)
  payload.writeUInt32LE(rng.nextUint32(), 8)
  payload.writeUInt32LE(rng.nextUint32(), 12)
  return payload
}

/**
 * Writes a DBPF 2.1 (Sims 4) package buffer, or one of the broken variants used for tests.
 * Layout follows docs/research/fable-files-logs-safety.md section 4.
 */
export function writeDbpf(options: WriteDbpfOptions): Buffer {
  const { keys, payloads, variant = 'valid', constantFlags = 0, seed = 1 } = options

  if ((constantFlags & ~0x07) !== 0) {
    throw new Error(`Unsupported DBPF constant flags: 0x${constantFlags.toString(16)}`)
  }

  const hasConstType = (constantFlags & 0x01) !== 0
  const hasConstGroup = (constantFlags & 0x02) !== 0
  const hasConstInstanceHigh = (constantFlags & 0x04) !== 0

  if (constantFlags !== 0 && keys.length === 0) {
    throw new Error('Cannot set constantFlags with zero keys')
  }

  const firstKey = keys[0]
  const constType = firstKey ? firstKey.type >>> 0 : 0
  const constGroup = firstKey ? firstKey.group >>> 0 : 0
  const constInstanceHigh = firstKey ? Number((firstKey.instance >> 32n) & 0xffffffffn) >>> 0 : 0

  for (const key of keys) {
    if (hasConstType && (key.type >>> 0) !== constType) {
      throw new Error('constantFlags bit 0 requires all keys to share type')
    }
    if (hasConstGroup && (key.group >>> 0) !== constGroup) {
      throw new Error('constantFlags bit 1 requires all keys to share group')
    }
    const high = Number((key.instance >> 32n) & 0xffffffffn) >>> 0
    if (hasConstInstanceHigh && high !== constInstanceHigh) {
      throw new Error('constantFlags bit 2 requires all keys to share instance high half')
    }
  }

  const entryPayloads: Buffer[] = keys.map((key, idx) => payloads?.[idx] ?? makeDefaultPayload(key, idx, seed))

  const entryOffsets: number[] = []
  let payloadCursor = DBPF_HEADER_SIZE
  for (const payload of entryPayloads) {
    entryOffsets.push(payloadCursor)
    payloadCursor += payload.length
  }

  const indexOffset = payloadCursor
  const k = countConstantFlags(constantFlags)
  const entryStride = 32 - 4 * k
  const indexSize = 4 + 4 * k + keys.length * entryStride
  const totalSize = indexOffset + indexSize

  const buf = Buffer.alloc(totalSize)

  // 96-byte DBPF header (all little-endian)
  const magic = variant === 'bad-magic' ? BAD_MAGIC : DBPF_MAGIC
  magic.copy(buf, 0)
  buf.writeUInt32LE(2, 4) // major version
  buf.writeUInt32LE(variant === 'sims3' ? 0 : 1, 8) // minor version: 1 = Sims 4, 0 = Sims 3
  buf.writeUInt32LE(keys.length, 36) // index entry count
  buf.writeUInt32LE(0, 40) // index offset short form (Maxis always writes 0)
  buf.writeUInt32LE(indexSize, 44) // index size in bytes
  buf.writeUInt32LE(3, 60) // constant 3
  buf.writeBigUInt64LE(BigInt(indexOffset), 64) // index offset long form (absolute)

  // Resource payloads
  for (let i = 0; i < entryPayloads.length; i += 1) {
    const payload = entryPayloads[i] as Buffer
    const offset = entryOffsets[i] as number
    payload.copy(buf, offset)
  }

  // Index block
  let cursor = indexOffset
  buf.writeUInt32LE(constantFlags >>> 0, cursor)
  cursor += 4

  if (hasConstType) {
    buf.writeUInt32LE(constType, cursor)
    cursor += 4
  }
  if (hasConstGroup) {
    buf.writeUInt32LE(constGroup, cursor)
    cursor += 4
  }
  if (hasConstInstanceHigh) {
    buf.writeUInt32LE(constInstanceHigh, cursor)
    cursor += 4
  }

  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i] as ResourceKey
    const payload = entryPayloads[i] as Buffer
    const offset = entryOffsets[i] as number
    const instanceHigh = Number((key.instance >> 32n) & 0xffffffffn) >>> 0
    const instanceLow = Number(key.instance & 0xffffffffn) >>> 0

    if (!hasConstType) {
      buf.writeUInt32LE(key.type >>> 0, cursor)
      cursor += 4
    }
    if (!hasConstGroup) {
      buf.writeUInt32LE(key.group >>> 0, cursor)
      cursor += 4
    }
    if (!hasConstInstanceHigh) {
      buf.writeUInt32LE(instanceHigh, cursor)
      cursor += 4
    }

    buf.writeUInt32LE(instanceLow, cursor)
    cursor += 4
    buf.writeUInt32LE(offset >>> 0, cursor)
    cursor += 4
    buf.writeUInt32LE(((payload.length & 0x7fffffff) | EXTENDED_SIZE_BIT) >>> 0, cursor)
    cursor += 4
    buf.writeUInt32LE(payload.length >>> 0, cursor)
    cursor += 4
    buf.writeUInt16LE(COMPRESSION_NONE, cursor)
    cursor += 2
    buf.writeUInt16LE(COMMITTED_FLAG, cursor)
    cursor += 2
  }

  if (variant === 'truncated-header') {
    return buf.subarray(0, 32)
  }

  if (variant === 'truncated-index') {
    const cutLength = Math.max(DBPF_HEADER_SIZE, indexOffset + Math.floor(indexSize / 2))
    return buf.subarray(0, cutLength)
  }

  return buf
}

// v0.10.0 (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §5.1.1, §5.2.3): a package writer with per-entry storage, for
// fixtures that need a zlib or other-coded resource, a deleted index entry, or two entries over the same bytes.
// writeDbpf above is left exactly as it was, so every existing fixture stays byte for byte the same.

export const DBPF_COMPRESSION = {
  none: 0x0000,
  zlib: 0x5a42,
  refpack: 0xffff,
  streamable: 0xfffe,
  deleted: 0xffe0
} as const

export interface RawDbpfEntry {
  key: ResourceKey
  /** The resource as the game reads it (decompressed). */
  payload: Buffer
  /**
   * How it is stored. 'zlib' deflates the payload and writes its real decompressed size; a number writes that code
   * with the payload stored as given (for "stored some other way"). Default 'none'.
   */
  compression?: 'none' | 'zlib' | number
  /** Marks the index entry deleted (code 0xFFE0); its bytes are still written. */
  deleted?: boolean
  /** Index of an earlier entry: this entry's offset and stored size point at that entry's bytes (an overlap). */
  sameBytesAs?: number
}

export interface RawDbpfEntryLayout {
  offset: number
  storedSize: number
  memSize: number
  compression: number
}

/** Writes a Sims 4 DBPF 2.1 package entry by entry; the index (no constant fields) follows the data. */
export function writeRawDbpf(entries: readonly RawDbpfEntry[]): { bytes: Buffer; layout: RawDbpfEntryLayout[] } {
  const stored: Buffer[] = []
  const layout: RawDbpfEntryLayout[] = []
  let cursor = DBPF_HEADER_SIZE
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i] as RawDbpfEntry
    const code = entry.deleted
      ? DBPF_COMPRESSION.deleted
      : entry.compression === undefined || entry.compression === 'none'
        ? DBPF_COMPRESSION.none
        : entry.compression === 'zlib'
          ? DBPF_COMPRESSION.zlib
          : entry.compression
    if (!Number.isInteger(code) || code < 0 || code > 0xffff) throw new Error(`Invalid compression code: ${code}`)
    if (entry.sameBytesAs !== undefined) {
      const earlier = layout[entry.sameBytesAs]
      if (entry.sameBytesAs >= i || earlier === undefined) throw new Error(`sameBytesAs ${entry.sameBytesAs} must name an earlier entry`)
      stored.push(Buffer.alloc(0))
      layout.push({ ...earlier, compression: code })
      continue
    }
    const data = code === DBPF_COMPRESSION.zlib ? deflateSync(entry.payload) : entry.payload
    stored.push(data)
    layout.push({ offset: cursor, storedSize: data.length, memSize: entry.payload.length, compression: code })
    cursor += data.length
  }

  const indexOffset = cursor
  const indexSize = 4 + entries.length * 32
  const buf = Buffer.alloc(indexOffset + indexSize)
  DBPF_MAGIC.copy(buf, 0)
  buf.writeUInt32LE(2, 4)
  buf.writeUInt32LE(1, 8)
  buf.writeUInt32LE(entries.length, 36)
  buf.writeUInt32LE(0, 40)
  buf.writeUInt32LE(indexSize, 44)
  buf.writeUInt32LE(3, 60)
  buf.writeBigUInt64LE(BigInt(indexOffset), 64)
  for (let i = 0; i < stored.length; i += 1) {
    const data = stored[i] as Buffer
    if (data.length > 0) data.copy(buf, (layout[i] as RawDbpfEntryLayout).offset)
  }

  let pos = indexOffset
  buf.writeUInt32LE(0, pos)
  pos += 4
  for (let i = 0; i < entries.length; i += 1) {
    const key = (entries[i] as RawDbpfEntry).key
    const at = layout[i] as RawDbpfEntryLayout
    buf.writeUInt32LE(key.type >>> 0, pos)
    buf.writeUInt32LE(key.group >>> 0, pos + 4)
    buf.writeUInt32LE(Number((key.instance >> 32n) & 0xffffffffn) >>> 0, pos + 8)
    buf.writeUInt32LE(Number(key.instance & 0xffffffffn) >>> 0, pos + 12)
    buf.writeUInt32LE(at.offset >>> 0, pos + 16)
    buf.writeUInt32LE(((at.storedSize & 0x7fffffff) | EXTENDED_SIZE_BIT) >>> 0, pos + 20)
    buf.writeUInt32LE(at.memSize >>> 0, pos + 24)
    buf.writeUInt16LE(at.compression, pos + 28)
    buf.writeUInt16LE(COMMITTED_FLAG, pos + 30)
    pos += 32
  }
  return { bytes: buf, layout }
}
