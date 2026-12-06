// Bounded prefix reader for v0.10.0 CC performance check (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §5.1.1).
// Reads only the leading bytes of a DBPF resource via the already-open ReadOnlyFile handle. Never throws.
import { constants, inflateSync } from 'node:zlib'
import { CC_COMPRESSION } from '../../../shared/ccinspector.ts'
import { CC_PERF_CAPS } from '../../../shared/ccv2.ts'
import type { ReadOnlyFile } from '../../fs-read.ts'
import type { DbpfRangeEntry } from '../package/reader.ts'

const MAX_HALVING_RETRIES = 8
const MIN_ZLIB_BYTES = 2

export interface PrefixCaps {
  maxPrefixStoredBytes?: number
  maxPrefixBytes?: number
}

function isOutputLimitError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const code = (err as { code?: unknown }).code
  if (code === 'ERR_BUFFER_TOO_LARGE') return true
  return err instanceof RangeError && /maxOutputLength|larger than/i.test(err.message)
}

/**
 * Inflates the leading prefix of a (possibly truncated) zlib stream using Z_SYNC_FLUSH with a strict output cap.
 * If the input expands past `maxOutputBytes`, halves the input slice and retries up to 8 times so highly compressible
 * resources still yield a valid prefix. Any other inflate error returns null. Never throws.
 */
export function inflatePrefix(
  raw: Uint8Array,
  maxOutputBytes: number = CC_PERF_CAPS.maxPrefixBytes
): Uint8Array | null {
  if (raw.byteLength < MIN_ZLIB_BYTES || maxOutputBytes <= 0) return null
  let len = raw.byteLength

  for (let attempt = 0; attempt <= MAX_HALVING_RETRIES; attempt += 1) {
    if (len < MIN_ZLIB_BYTES) return null
    const slice = len === raw.byteLength ? raw : raw.subarray(0, len)
    try {
      const out = inflateSync(slice, {
        finishFlush: constants.Z_SYNC_FLUSH,
        maxOutputLength: maxOutputBytes
      })
      if (out.byteLength === 0) return null
      return new Uint8Array(out.buffer, out.byteOffset, out.byteLength)
    } catch (err) {
      if (isOutputLimitError(err) && attempt < MAX_HALVING_RETRIES) {
        len = Math.floor(len / 2)
        continue
      }
      return null
    }
  }
  return null
}

/**
 * Reads a bounded decompressed prefix of one DBPF resource entry from an open ReadOnlyFile.
 * - Uncompressed (0x0000): reads at most `maxPrefixBytes` bytes.
 * - zlib (0x5A42): reads at most `maxPrefixStoredBytes` stored bytes and inflates with `inflatePrefix`.
 * - RefPack (0xFFFF), streamable (0xFFFE), deleted (0xFFE0), and any other code: returns null (never full-decodes).
 * Never throws.
 */
export async function readResourcePrefix(
  fh: ReadOnlyFile,
  entry: DbpfRangeEntry,
  caps: PrefixCaps = {}
): Promise<Uint8Array | null> {
  const maxPrefixStoredBytes = caps.maxPrefixStoredBytes ?? CC_PERF_CAPS.maxPrefixStoredBytes
  const maxPrefixBytes = caps.maxPrefixBytes ?? CC_PERF_CAPS.maxPrefixBytes

  if (entry.storedSize <= 0 || entry.offset < 0 || entry.offset >= fh.size) return null

  if (entry.compression === CC_COMPRESSION.NONE) {
    if (entry.storedSize !== entry.memSize) return null
    const want = Math.min(entry.storedSize, maxPrefixBytes)
    if (want <= 0 || entry.offset + want > fh.size) return null
    const buf = new Uint8Array(want)
    try {
      const bytesRead = await fh.read(buf, entry.offset, want)
      return bytesRead === want ? buf : null
    } catch {
      return null
    }
  }

  if (entry.compression === CC_COMPRESSION.ZLIB) {
    const want = Math.min(entry.storedSize, maxPrefixStoredBytes)
    if (want < MIN_ZLIB_BYTES || entry.offset + want > fh.size) return null
    const raw = new Uint8Array(want)
    let bytesRead: number
    try {
      bytesRead = await fh.read(raw, entry.offset, want)
    } catch {
      return null
    }
    if (bytesRead < want) return null
    return inflatePrefix(raw, maxPrefixBytes)
  }

  return null
}
