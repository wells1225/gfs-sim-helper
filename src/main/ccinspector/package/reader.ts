// Selective, range-based DBPF 2.1 reader via openForRead (docs/plan/v0.8.0-cc-inspector.md §4.1).
// Never loads a whole package into memory; validates header and index across all indexFlags 0..7.
import { inflateSync } from 'node:zlib'
import { CC_CAPS, CC_COMPRESSION, CC_READ_TYPES } from '../../../shared/ccinspector.ts'
import { openForRead, type ReadOnlyFile } from '../../fs-read.ts'
import { decodeRefPack } from './refpack.ts'

const DBPF_HEADER_SIZE = 96
const MAX_INDEX_BYTES = 64 * 1024 * 1024
const EXTENDED_SIZE_BIT = 0x80000000
const READ_TYPE_SET = new Set<number>(CC_READ_TYPES)

export interface DbpfRangeEntry {
  type: number
  group: number
  instance: bigint
  instanceHex: string
  offset: number
  storedSize: number
  memSize: number
  compression: number
}

export type DbpfIndexReadResult =
  | { status: 'ok'; entries: DbpfRangeEntry[]; entryCount: number }
  | { status: 'too-big'; entryCount: number }
  | { status: 'wrong-game'; major: number; minor: number }
  | { status: 'broken'; problem: 'too-short' | 'bad-magic' | 'bad-index'; detail: string }
  | { status: 'unreadable'; detail: string }

export type DbpfIndexScanResult =
  | { status: 'ok'; entryCount: number }
  | { status: 'too-big'; entryCount: number }
  | { status: 'wrong-game'; major: number; minor: number }
  | { status: 'broken'; problem: 'too-short' | 'bad-magic' | 'bad-index'; detail: string }
  | { status: 'unreadable'; detail: string }

export type DbpfIndexEntryVisitor = (
  type: number,
  group: number,
  instHigh: number,
  instLow: number,
  offset: number,
  storedSize: number,
  memSize: number,
  compression: number
) => void

export type ReadResourceResult =
  | { ok: true; bytes: Uint8Array; compression: number }
  | {
      ok: false
      why: 'too-big' | 'deleted' | 'unsupported' | 'unreadable' | 'size-mismatch' | 'zlib-error' | 'refpack-error'
      /** True only for proven damage (§6.1): NONE size mismatch or ZLIB error/length mismatch. */
      damaged: boolean
    }

export function formatInstanceHex(instance: bigint): string {
  const unsigned = BigInt.asUintN(64, instance)
  return `0x${unsigned.toString(16).toUpperCase().padStart(16, '0')}`
}

function hex8(value: number): string {
  return (value >>> 0).toString(16).toUpperCase().padStart(8, '0')
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function validateIndexFlagsAndSize(
  flags: number,
  entryCount: number,
  indexSize: number
):
  | { ok: true; hasConstType: boolean; hasConstGroup: boolean; hasConstInstHigh: boolean }
  | { ok: false; detail: string } {
  if ((flags & ~0x07) !== 0) {
    return { ok: false, detail: `Unsupported DBPF constant flags 0x${hex8(flags)}` }
  }
  const hasConstType = (flags & 0x01) !== 0
  const hasConstGroup = (flags & 0x02) !== 0
  const hasConstInstHigh = (flags & 0x04) !== 0
  const k = (hasConstType ? 1 : 0) + (hasConstGroup ? 1 : 0) + (hasConstInstHigh ? 1 : 0)
  const expectedSize = 4n + 4n * BigInt(k) + BigInt(entryCount) * BigInt(32 - 4 * k)
  if (BigInt(indexSize) !== expectedSize) {
    return {
      ok: false,
      detail: `Index size ${indexSize} does not match expected ${expectedSize} for ${entryCount} entries (k=${k})`
    }
  }
  return { ok: true, hasConstType, hasConstGroup, hasConstInstHigh }
}

/**
 * Scans and validates the DBPF 2.1 header and index from an already-open ReadOnlyFile, invoking `onEntry`
 * with raw numeric fields for each non-deleted entry without per-entry object, BigInt, or string allocations.
 * Never loads resource payloads. Deleted entries (0xFFE0) are skipped.
 */
export async function scanPackageIndexFromHandle(
  fh: ReadOnlyFile,
  onEntry: DbpfIndexEntryVisitor,
  maxEntries: number = CC_CAPS.maxIndexEntriesPerPackage
): Promise<DbpfIndexScanResult> {
  if (fh.size < DBPF_HEADER_SIZE) {
    return {
      status: 'broken',
      problem: 'too-short',
      detail: `Package is ${fh.size} bytes (minimum header is ${DBPF_HEADER_SIZE} bytes)`
    }
  }

  const header = new Uint8Array(DBPF_HEADER_SIZE)
  let bytesRead: number
  try {
    bytesRead = await fh.read(header, 0, DBPF_HEADER_SIZE)
  } catch (err) {
    return { status: 'unreadable', detail: formatError(err) }
  }
  if (bytesRead < DBPF_HEADER_SIZE) {
    return {
      status: 'broken',
      problem: 'too-short',
      detail: `Read only ${bytesRead} bytes of ${DBPF_HEADER_SIZE}-byte header`
    }
  }

  if (header[0] !== 0x44 || header[1] !== 0x42 || header[2] !== 0x50 || header[3] !== 0x46) {
    return {
      status: 'broken',
      problem: 'bad-magic',
      detail: 'File does not start with DBPF magic bytes'
    }
  }

  const view = new DataView(header.buffer, header.byteOffset, header.byteLength)
  const major = view.getUint32(4, true)
  const minor = view.getUint32(8, true)
  if (major !== 2 || minor !== 1) {
    return { status: 'wrong-game', major, minor }
  }

  const entryCount = view.getUint32(36, true)
  if (entryCount === 0) {
    return { status: 'ok', entryCount: 0 }
  }

  const shortOffset = view.getUint32(40, true)
  const indexSize = view.getUint32(44, true)
  const longOffset = view.getBigUint64(64, true)
  const indexOffset = shortOffset !== 0 ? BigInt(shortOffset) : longOffset

  if (indexSize > MAX_INDEX_BYTES || indexSize < 4) {
    return {
      status: 'broken',
      problem: 'bad-index',
      detail: `Index size ${indexSize} is out of valid bounds`
    }
  }

  const fileSize = BigInt(fh.size)
  if (indexOffset < BigInt(DBPF_HEADER_SIZE) || indexOffset + BigInt(indexSize) > fileSize) {
    return {
      status: 'broken',
      problem: 'bad-index',
      detail: `Index range [${indexOffset}, ${indexOffset + BigInt(indexSize)}) falls outside ${fh.size}-byte file`
    }
  }

  // Smallest possible DBPF 2.1 index layout is k=3 constant fields (4 + 12 + entryCount * 20).
  const minIndexSize = 16n + BigInt(entryCount) * 20n
  if (BigInt(indexSize) < minIndexSize) {
    return {
      status: 'broken',
      problem: 'bad-index',
      detail: `Index size ${indexSize} is smaller than minimum ${minIndexSize} for ${entryCount} entries`
    }
  }

  if (entryCount > maxEntries) {
    return { status: 'too-big', entryCount }
  }

  const indexBuf = new Uint8Array(indexSize)
  try {
    bytesRead = await fh.read(indexBuf, Number(indexOffset), indexSize)
  } catch (err) {
    return { status: 'unreadable', detail: formatError(err) }
  }
  if (bytesRead < indexSize) {
    return {
      status: 'broken',
      problem: 'bad-index',
      detail: `Read only ${bytesRead} of ${indexSize} index bytes`
    }
  }

  const idxView = new DataView(indexBuf.buffer, indexBuf.byteOffset, indexBuf.byteLength)
  const validated = validateIndexFlagsAndSize(idxView.getUint32(0, true), entryCount, indexBuf.byteLength)
  if (!validated.ok) {
    return { status: 'broken', problem: 'bad-index', detail: validated.detail }
  }

  const { hasConstType, hasConstGroup, hasConstInstHigh } = validated
  let cursor = 4
  let constType = 0
  let constGroup = 0
  let constInstHigh = 0
  if (hasConstType) {
    constType = idxView.getUint32(cursor, true)
    cursor += 4
  }
  if (hasConstGroup) {
    constGroup = idxView.getUint32(cursor, true)
    cursor += 4
  }
  if (hasConstInstHigh) {
    constInstHigh = idxView.getUint32(cursor, true)
    cursor += 4
  }

  const fhSize = fh.size
  for (let i = 0; i < entryCount; i += 1) {
    let type: number
    if (hasConstType) {
      type = constType
    } else {
      type = idxView.getUint32(cursor, true)
      cursor += 4
    }
    let group: number
    if (hasConstGroup) {
      group = constGroup
    } else {
      group = idxView.getUint32(cursor, true)
      cursor += 4
    }
    let instHigh: number
    if (hasConstInstHigh) {
      instHigh = constInstHigh
    } else {
      instHigh = idxView.getUint32(cursor, true)
      cursor += 4
    }
    const instLow = idxView.getUint32(cursor, true)
    const offset = idxView.getUint32(cursor + 4, true)
    const storedSize = (idxView.getUint32(cursor + 8, true) & ~EXTENDED_SIZE_BIT) >>> 0
    const memSize = idxView.getUint32(cursor + 12, true)
    const compression = idxView.getUint16(cursor + 16, true)
    cursor += 20

    if (compression === CC_COMPRESSION.DELETED) {
      continue
    }

    if (storedSize > 0) {
      if (offset < DBPF_HEADER_SIZE || offset + storedSize > fhSize) {
        return {
          status: 'broken',
          problem: 'bad-index',
          detail: `Resource ${i} range [${offset}, ${offset + storedSize}) falls outside ${fhSize}-byte file`
        }
      }
    }

    onEntry(type, group, instHigh, instLow, offset, storedSize, memSize, compression)
  }

  return { status: 'ok', entryCount }
}

/**
 * Reads and validates the DBPF 2.1 header and index from an already-open ReadOnlyFile.
 * Never loads resource payloads. Deleted entries (0xFFE0) are omitted from `entries`.
 */
export async function readPackageIndexFromHandle(
  fh: ReadOnlyFile,
  maxEntries: number = CC_CAPS.maxIndexEntriesPerPackage
): Promise<DbpfIndexReadResult> {
  const entries: DbpfRangeEntry[] = []
  const scanned = await scanPackageIndexFromHandle(
    fh,
    (type, group, instHigh, instLow, offset, storedSize, memSize, compression) => {
      const instance = (BigInt(instHigh) << 32n) | BigInt(instLow)
      entries.push({
        type,
        group,
        instance,
        instanceHex: formatInstanceHex(instance),
        offset,
        storedSize,
        memSize,
        compression
      })
    },
    maxEntries
  )
  if (scanned.status !== 'ok') return scanned
  return { status: 'ok', entries, entryCount: scanned.entryCount }
}

/**
 * Reads and decompresses a single DBPF resource by byte range. Never throws.
 */
export async function readResourceRange(
  fh: ReadOnlyFile,
  entry: DbpfRangeEntry,
  maxBytes: number = CC_CAPS.maxResourceBytes
): Promise<ReadResourceResult> {
  if (!READ_TYPE_SET.has(entry.type)) {
    return { ok: false, why: 'unsupported', damaged: false }
  }
  if (entry.compression === CC_COMPRESSION.DELETED) {
    return { ok: false, why: 'deleted', damaged: false }
  }
  if (entry.storedSize > maxBytes || entry.memSize > maxBytes) {
    return { ok: false, why: 'too-big', damaged: false }
  }
  if (
    entry.compression !== CC_COMPRESSION.NONE &&
    entry.compression !== CC_COMPRESSION.ZLIB &&
    entry.compression !== CC_COMPRESSION.REFPACK
  ) {
    return { ok: false, why: 'unsupported', damaged: false }
  }

  if (entry.compression === CC_COMPRESSION.NONE && entry.storedSize !== entry.memSize) {
    return { ok: false, why: 'size-mismatch', damaged: true }
  }

  if (entry.storedSize === 0) {
    if (entry.memSize !== 0) {
      return {
        ok: false,
        why: entry.compression === CC_COMPRESSION.REFPACK ? 'refpack-error' : 'size-mismatch',
        damaged: entry.compression !== CC_COMPRESSION.REFPACK
      }
    }
    return { ok: true, bytes: new Uint8Array(0), compression: entry.compression }
  }

  const raw = new Uint8Array(entry.storedSize)
  let bytesRead: number
  try {
    bytesRead = await fh.read(raw, entry.offset, entry.storedSize)
  } catch {
    return { ok: false, why: 'unreadable', damaged: false }
  }
  if (bytesRead < entry.storedSize) {
    return { ok: false, why: 'unreadable', damaged: false }
  }

  if (entry.compression === CC_COMPRESSION.NONE) {
    return { ok: true, bytes: raw, compression: entry.compression }
  }

  if (entry.compression === CC_COMPRESSION.ZLIB) {
    try {
      const out = inflateSync(raw, { maxOutputLength: entry.memSize })
      if (out.byteLength !== entry.memSize) {
        return { ok: false, why: 'zlib-error', damaged: true }
      }
      return { ok: true, bytes: new Uint8Array(out.buffer, out.byteOffset, out.byteLength), compression: entry.compression }
    } catch {
      return { ok: false, why: 'zlib-error', damaged: true }
    }
  }

  // RefPack (0xFFFF): a failure never sets damaged = true (§6.1).
  const decoded = decodeRefPack(raw, entry.memSize, maxBytes)
  if (!decoded.ok) {
    return { ok: false, why: 'refpack-error', damaged: false }
  }
  return { ok: true, bytes: decoded.bytes, compression: entry.compression }
}

/**
 * Opens a package read-only, runs `fn` with its handle, catches any error from `fn`, and guarantees closing the handle.
 */
export async function withPackageFile<T>(
  filePath: string,
  fn: (fh: ReadOnlyFile) => Promise<T>
): Promise<{ ok: true; value: T } | { ok: false; detail: string }> {
  let fh: ReadOnlyFile
  try {
    fh = await openForRead(filePath)
  } catch (err) {
    return { ok: false, detail: formatError(err) }
  }
  try {
    return { ok: true, value: await fn(fh) }
  } catch (err) {
    return { ok: false, detail: formatError(err) }
  } finally {
    await fh.close().catch(() => {})
  }
}

/**
 * Runs an async worker over `items` with at most `concurrency` (clamped to CC_CAPS.maxConcurrentReaders) in flight.
 * Stops starting new items when `signal?.aborted` becomes true or a worker throws, and waits for every in-flight
 * worker to finish before returning or rethrowing so no file handles outlive the call.
 */
export async function mapWithReaderLimit<T, R>(
  items: readonly T[],
  fn: (item: T, index: number) => Promise<R>,
  options: { concurrency?: number; signal?: AbortSignal } = {}
): Promise<Array<R | undefined>> {
  const raw = options.concurrency ?? CC_CAPS.maxConcurrentReaders
  const parsed = Number.isFinite(raw) ? Math.floor(raw) : CC_CAPS.maxConcurrentReaders
  const limit = Math.max(1, Math.min(parsed, CC_CAPS.maxConcurrentReaders))
  const results = new Array<R | undefined>(items.length)
  let nextIndex = 0
  let stopped = false
  let hasErr = false
  let firstErr: unknown

  async function worker(): Promise<void> {
    while (!stopped && !options.signal?.aborted) {
      const idx = nextIndex
      if (idx >= items.length) return
      nextIndex += 1
      try {
        results[idx] = await fn(items[idx]!, idx)
      } catch (err) {
        stopped = true
        if (!hasErr) {
          hasErr = true
          firstErr = err
        }
        return
      }
    }
  }

  const workers: Promise<void>[] = []
  const count = Math.min(limit, items.length)
  for (let i = 0; i < count; i += 1) {
    workers.push(worker())
  }
  await Promise.all(workers)
  if (hasErr) throw firstErr
  return results
}
