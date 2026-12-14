import { openForRead } from '../fs-read.ts'
import type { ReadOnlyFile } from '../fs-read.ts'
import type { DbpfIndex, DbpfSummary, ResourceKey } from '../../shared/model.ts'

const DBPF_HEADER_SIZE = 96
const MAX_INDEX_BYTES = 64 * 1024 * 1024

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function hex8(value: number): string {
  return (value >>> 0).toString(16).toUpperCase().padStart(8, '0')
}

function classifyWrongGame(major: number, minor: number): 'sims2' | 'sims3' | 'simcity' | 'unknown' {
  if (major === 1 && minor === 1) return 'sims2'
  if (major === 2 && minor === 0) return 'sims3'
  if (major === 3 && minor === 0) return 'simcity'
  return 'unknown'
}

type HeaderCheckResult =
  | {
      status: 'needs-index'
      entryCount: number
      indexOffset: bigint
      indexSize: number
    }
  | { status: 'empty-ok' }
  | Exclude<DbpfIndex, { status: 'ok' }>

async function readAndCheckHeader(fh: ReadOnlyFile): Promise<HeaderCheckResult> {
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
    return {
      status: 'wrong-game',
      major,
      minor,
      game: classifyWrongGame(major, minor)
    }
  }

  const entryCount = view.getUint32(36, true)
  const shortOffset = view.getUint32(40, true)
  const indexSize = view.getUint32(44, true)
  const longOffset = view.getBigUint64(64, true)
  const indexOffset = shortOffset !== 0 ? BigInt(shortOffset) : longOffset

  if (entryCount === 0 && indexSize === 0) {
    return { status: 'empty-ok' }
  }

  if (indexSize > MAX_INDEX_BYTES) {
    return {
      status: 'broken',
      problem: 'bad-index',
      detail: `Index size ${indexSize} exceeds 64 MB limit`
    }
  }

  if (indexSize < 4) {
    return {
      status: 'broken',
      problem: 'bad-index',
      detail: `Index size ${indexSize} is smaller than 4-byte flags field`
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

  if (entryCount === 0) {
    return { status: 'empty-ok' }
  }

  return {
    status: 'needs-index',
    entryCount,
    indexOffset,
    indexSize
  }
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

const DELETED_RECORD = 0xffe0
const EXTENDED_SIZE_BIT = 0x80000000

type IndexWalk = { ok: true; keys: ResourceKey[] } | { ok: false; detail: string }

/**
 * Reads every index entry and checks that each resource's bytes lie inside the file. A deleted record or a
 * zero-length resource carries no bytes, so its offset is never checked. Keys are kept only when asked for.
 */
function walkIndex(indexBuf: Uint8Array, entryCount: number, fileSize: number, keepKeys: boolean): IndexWalk {
  const view = new DataView(indexBuf.buffer, indexBuf.byteOffset, indexBuf.byteLength)
  const validated = validateIndexFlagsAndSize(view.getUint32(0, true), entryCount, indexBuf.byteLength)
  if (!validated.ok) return validated

  let cursor = 4
  const constant = (present: boolean): number => {
    if (!present) return 0
    const value = view.getUint32(cursor, true)
    cursor += 4
    return value
  }
  const constType = constant(validated.hasConstType)
  const constGroup = constant(validated.hasConstGroup)
  const constInstHigh = constant(validated.hasConstInstHigh)
  const perEntry = (present: boolean, fallback: number): number => {
    if (present) return fallback
    const value = view.getUint32(cursor, true)
    cursor += 4
    return value
  }

  const keys: ResourceKey[] = keepKeys ? new Array(entryCount) : []
  for (let i = 0; i < entryCount; i += 1) {
    const typeVal = perEntry(validated.hasConstType, constType)
    const groupVal = perEntry(validated.hasConstGroup, constGroup)
    const instHighVal = perEntry(validated.hasConstInstHigh, constInstHigh)
    const instLowVal = view.getUint32(cursor, true)
    const offset = view.getUint32(cursor + 4, true)
    const storedSize = (view.getUint32(cursor + 8, true) & ~EXTENDED_SIZE_BIT) >>> 0
    const compression = view.getUint16(cursor + 16, true)
    // instanceLow (4) + offset (4) + stored size (4) + memory size (4) + compression (2) + committed (2)
    cursor += 20

    if (compression !== DELETED_RECORD && storedSize > 0) {
      if (offset < DBPF_HEADER_SIZE || offset + storedSize > fileSize) {
        return {
          ok: false,
          detail: `Resource ${i} range [${offset}, ${offset + storedSize}) falls outside ${fileSize}-byte file`
        }
      }
    }

    if (keepKeys) {
      keys[i] = {
        type: `0x${hex8(typeVal)}`,
        group: `0x${hex8(groupVal)}`,
        instance: `0x${hex8(instHighVal)}${hex8(instLowVal)}`
      }
    }
  }
  return { ok: true, keys }
}

type IndexRead =
  | { ok: true; keys: ResourceKey[]; entryCount: number }
  | { ok: false; result: Exclude<DbpfIndex, { status: 'ok' }> }

async function readIndex(file: string, keepKeys: boolean): Promise<IndexRead> {
  let fh: ReadOnlyFile
  try {
    fh = await openForRead(file)
  } catch (err) {
    return { ok: false, result: { status: 'unreadable', detail: formatError(err) } }
  }

  try {
    const check = await readAndCheckHeader(fh)
    if (check.status === 'empty-ok') {
      return { ok: true, keys: [], entryCount: 0 }
    }
    if (check.status !== 'needs-index') {
      return { ok: false, result: check }
    }

    const indexBuf = new Uint8Array(check.indexSize)
    let bytesRead: number
    try {
      bytesRead = await fh.read(indexBuf, Number(check.indexOffset), check.indexSize)
    } catch (err) {
      return { ok: false, result: { status: 'unreadable', detail: formatError(err) } }
    }

    if (bytesRead < check.indexSize) {
      return {
        ok: false,
        result: { status: 'broken', problem: 'bad-index', detail: `Read only ${bytesRead} of ${check.indexSize} index bytes` }
      }
    }

    const walk = walkIndex(indexBuf, check.entryCount, fh.size, keepKeys)
    if (!walk.ok) {
      return { ok: false, result: { status: 'broken', problem: 'bad-index', detail: walk.detail } }
    }
    return { ok: true, keys: walk.keys, entryCount: check.entryCount }
  } finally {
    await fh.close()
  }
}

export async function readDbpfIndex(file: string): Promise<DbpfIndex> {
  const read = await readIndex(file, true)
  return read.ok ? { status: 'ok', keys: read.keys } : read.result
}

/** What the scan reads: the whole index is checked, as in readDbpfIndex, but only the count is kept. */
export async function readDbpfSummary(file: string): Promise<DbpfSummary> {
  const read = await readIndex(file, false)
  return read.ok ? { status: 'ok', keyCount: read.entryCount } : read.result
}
