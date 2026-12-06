// @vitest-environment node
// Prefix reader tests for v0.10.0 PR-1 (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §5.1.1, §7).
import { deflateSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { CC_COMPRESSION } from '../../../shared/ccinspector.ts'
import type { ReadOnlyFile } from '../../fs-read.ts'
import type { DbpfRangeEntry } from '../package/reader.ts'
import { inflatePrefix, readResourcePrefix } from './prefix.ts'

function memoryFile(bytes: Uint8Array, onRead?: (pos: number, len: number) => void): ReadOnlyFile {
  return {
    size: bytes.byteLength,
    async read(buffer: Uint8Array, position: number, length: number = buffer.byteLength): Promise<number> {
      onRead?.(position, length)
      if (position < 0 || position >= bytes.byteLength) return 0
      const avail = Math.min(length, buffer.byteLength, bytes.byteLength - position)
      buffer.set(bytes.subarray(position, position + avail), 0)
      return avail
    },
    async close(): Promise<void> {}
  }
}

function makeEntry(overrides: Partial<DbpfRangeEntry>): DbpfRangeEntry {
  return {
    type: 0x015a1849,
    group: 0,
    instance: 1n,
    instanceHex: '0x0000000000000001',
    offset: 0,
    storedSize: 0,
    memSize: 0,
    compression: CC_COMPRESSION.NONE,
    ...overrides
  }
}

describe('perf/prefix', () => {
  it('reads uncompressed resources up to maxPrefixBytes without loading the rest of the payload', async () => {
    const payload = new Uint8Array(1024)
    for (let i = 0; i < payload.length; i += 1) payload[i] = i & 0xff
    const reads: Array<{ pos: number; len: number }> = []
    const fh = memoryFile(payload, (pos, len) => reads.push({ pos, len }))

    const full = await readResourcePrefix(
      fh,
      makeEntry({ offset: 16, storedSize: 128, memSize: 128, compression: CC_COMPRESSION.NONE }),
      { maxPrefixBytes: 256 }
    )
    expect(full).toEqual(payload.subarray(16, 144))

    const capped = await readResourcePrefix(
      fh,
      makeEntry({ offset: 32, storedSize: 512, memSize: 512, compression: CC_COMPRESSION.NONE }),
      { maxPrefixBytes: 64 }
    )
    expect(capped).toEqual(payload.subarray(32, 96))
    expect(reads[1]).toEqual({ pos: 32, len: 64 })
  })

  it('returns null for uncompressed resources with mismatched memSize or unreadable/short reads', async () => {
    const payload = new Uint8Array(64)
    const fh = memoryFile(payload)
    expect(
      await readResourcePrefix(
        fh,
        makeEntry({ offset: 0, storedSize: 32, memSize: 64, compression: CC_COMPRESSION.NONE })
      )
    ).toBeNull()

    const failing: ReadOnlyFile = {
      size: 128,
      async read() {
        throw new Error('EIO')
      },
      async close() {}
    }
    expect(
      await readResourcePrefix(
        failing,
        makeEntry({ offset: 0, storedSize: 32, memSize: 32, compression: CC_COMPRESSION.NONE })
      )
    ).toBeNull()
  })

  it('inflates a cut zlib stream cleanly and preserves the exact leading bytes', async () => {
    // Build a 400 KiB buffer with pseudo-random data so its zlib stream exceeds 64 KiB and gets cut mid-stream.
    const original = new Uint8Array(400 * 1024)
    const header = Buffer.from('RCOL-CUT-STREAM-TEST-HEADER!')
    original.set(header, 0)
    let state = 0x12345678
    for (let i = header.length; i < original.length; i += 1) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      original[i] = (state >>> 24) & 0xff
    }

    const compressed = deflateSync(original)
    expect(compressed.byteLength).toBeGreaterThan(64 * 1024)

    const fh = memoryFile(compressed)
    const prefix = await readResourcePrefix(
      fh,
      makeEntry({
        offset: 0,
        storedSize: compressed.byteLength,
        memSize: original.byteLength,
        compression: CC_COMPRESSION.ZLIB
      })
    )

    expect(prefix).not.toBeNull()
    expect(prefix!.byteLength).toBeGreaterThan(32 * 1024)
    expect(prefix!.byteLength).toBeLessThanOrEqual(256 * 1024)
    expect(prefix!).toEqual(original.subarray(0, prefix!.byteLength))
  })

  it('halves the input and still yields a valid prefix when the first 64 KiB inflate past the 256 KiB output limit', async () => {
    // 10 MiB of mostly zeros with a distinct header: 10 MiB compresses to ~10 KiB (< 64 KiB), so a single inflate
    // exceeds 256 KiB and triggers ERR_BUFFER_TOO_LARGE; halving recovers a clean prefix with the header intact.
    const original = new Uint8Array(10 * 1024 * 1024)
    const magic = Buffer.from('GEOM-HIGH-RATIO-HEADER-0123456789')
    original.set(magic, 0)
    const compressed = deflateSync(original)
    expect(compressed.byteLength).toBeLessThan(64 * 1024)

    const fh = memoryFile(compressed)
    const prefix = await readResourcePrefix(
      fh,
      makeEntry({
        offset: 0,
        storedSize: compressed.byteLength,
        memSize: original.byteLength,
        compression: CC_COMPRESSION.ZLIB
      })
    )

    expect(prefix).not.toBeNull()
    expect(prefix!.byteLength).toBeGreaterThanOrEqual(magic.byteLength)
    expect(prefix!.byteLength).toBeLessThanOrEqual(256 * 1024)
    expect(prefix!.subarray(0, magic.byteLength)).toEqual(new Uint8Array(magic))
  })

  it('returns null on corrupt zlib bytes without throwing', () => {
    const garbage = new Uint8Array([0x78, 0x9c, 0xff, 0xee, 0xdd, 0xcc, 0xbb, 0xaa, 0x00, 0x01])
    expect(inflatePrefix(garbage)).toBeNull()
    expect(inflatePrefix(new Uint8Array([0x00]))).toBeNull()
  })

  it('refuses RefPack, streamable, deleted, and unknown compressions without reading the handle', async () => {
    const readSpy = vi.fn()
    const fh = memoryFile(new Uint8Array(256), readSpy)

    for (const compression of [CC_COMPRESSION.REFPACK, CC_COMPRESSION.STREAMABLE, CC_COMPRESSION.DELETED, 0x1234]) {
      const res = await readResourcePrefix(
        fh,
        makeEntry({ offset: 0, storedSize: 64, memSize: 128, compression })
      )
      expect(res).toBeNull()
    }
    expect(readSpy).not.toHaveBeenCalled()
  })
})
