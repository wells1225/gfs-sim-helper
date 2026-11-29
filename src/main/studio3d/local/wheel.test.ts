// @vitest-environment node
import { createHash } from 'node:crypto'
import { deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import type { ReadOnlyFile } from '../../fs-read.ts'
import { treeSha256 } from '../addon/verify.ts'
import { readZipListing, type ZipEntry } from '../addon/zip.ts'
import {
  parseWheelRecord,
  streamExtractWheel,
  validateWheelListing,
  type WheelPlannedFile,
  type WheelWriteSink
} from './wheel.ts'

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

interface BuildEntry {
  name: string
  data: Uint8Array
  method?: 0 | 8
  flags?: number
  externalAttributes?: number
  forceZip64Extra?: boolean
}

/** Builds a real ZIP or ZIP64 archive in memory (supporting ZIP64 EOCD + Locator + per-entry extra 0x0001). */
function buildZipBytes(items: readonly BuildEntry[], options: { forceZip64Eocd?: boolean } = {}): Uint8Array {
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0

  for (const item of items) {
    const method = item.method ?? 8
    const flags = (item.flags ?? 0) | 0x0800
    const nameBytes = new TextEncoder().encode(item.name)
    const payload = method === 8 ? new Uint8Array(deflateRawSync(item.data)) : item.data
    const sum = crc32(item.data)

    const local = new Uint8Array(30 + nameBytes.length + payload.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 45, true)
    lv.setUint16(6, flags, true)
    lv.setUint16(8, method, true)
    lv.setUint32(14, sum, true)
    lv.setUint32(18, payload.length, true)
    lv.setUint32(22, item.data.length, true)
    lv.setUint16(26, nameBytes.length, true)
    lv.setUint16(28, 0, true)
    local.set(nameBytes, 30)
    local.set(payload, 30 + nameBytes.length)
    localParts.push(local)

    const zip64Extra = item.forceZip64Extra === true ? new Uint8Array(4 + 24) : new Uint8Array(0)
    if (item.forceZip64Extra === true) {
      const zv = new DataView(zip64Extra.buffer)
      zv.setUint16(0, 0x0001, true)
      zv.setUint16(2, 24, true)
      zv.setBigUint64(4, BigInt(item.data.length), true)
      zv.setBigUint64(12, BigInt(payload.length), true)
      zv.setBigUint64(20, BigInt(offset), true)
    }

    const central = new Uint8Array(46 + nameBytes.length + zip64Extra.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, (3 << 8) | 45, true)
    cv.setUint16(6, 45, true)
    cv.setUint16(8, flags, true)
    cv.setUint16(10, method, true)
    cv.setUint32(16, sum, true)
    cv.setUint32(20, item.forceZip64Extra ? 0xffffffff : payload.length, true)
    cv.setUint32(24, item.forceZip64Extra ? 0xffffffff : item.data.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint16(30, zip64Extra.length, true)
    cv.setUint16(32, 0, true)
    cv.setUint16(34, 0, true)
    cv.setUint32(38, item.externalAttributes ?? (0o100644 << 16), true)
    cv.setUint32(42, item.forceZip64Extra ? 0xffffffff : offset, true)
    central.set(nameBytes, 46)
    central.set(zip64Extra, 46 + nameBytes.length)
    centralParts.push(central)

    offset += local.length
  }

  const centralOffset = offset
  const centralSize = centralParts.reduce((s, p) => s + p.length, 0)
  const tailParts: Uint8Array[] = []

  if (options.forceZip64Eocd === true) {
    const zip64EocdOffset = centralOffset + centralSize
    const z64 = new Uint8Array(56)
    const zv = new DataView(z64.buffer)
    zv.setUint32(0, 0x06064b50, true)
    zv.setBigUint64(4, 44n, true)
    zv.setUint16(12, 45, true)
    zv.setUint16(14, 45, true)
    zv.setUint32(16, 0, true)
    zv.setUint32(20, 0, true)
    zv.setBigUint64(24, BigInt(items.length), true)
    zv.setBigUint64(32, BigInt(items.length), true)
    zv.setBigUint64(40, BigInt(centralSize), true)
    zv.setBigUint64(48, BigInt(centralOffset), true)
    tailParts.push(z64)

    const locator = new Uint8Array(20)
    const lov = new DataView(locator.buffer)
    lov.setUint32(0, 0x07064b50, true)
    lov.setUint32(4, 0, true)
    lov.setBigUint64(8, BigInt(zip64EocdOffset), true)
    lov.setUint32(16, 1, true)
    tailParts.push(locator)
  }

  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, options.forceZip64Eocd ? 0xffff : items.length, true)
  ev.setUint16(10, options.forceZip64Eocd ? 0xffff : items.length, true)
  ev.setUint32(12, options.forceZip64Eocd ? 0xffffffff : centralSize, true)
  ev.setUint32(16, options.forceZip64Eocd ? 0xffffffff : centralOffset, true)
  tailParts.push(eocd)

  const all = [...localParts, ...centralParts, ...tailParts]
  const total = all.reduce((s, p) => s + p.length, 0)
  const out = new Uint8Array(total)
  let pos = 0
  for (const part of all) {
    out.set(part, pos)
    pos += part.length
  }
  return out
}

function memoryReader(bytes: Uint8Array): ReadOnlyFile {
  return {
    size: bytes.byteLength,
    async read(buffer: Uint8Array, position: number, length: number = buffer.byteLength): Promise<number> {
      const want = Math.min(length, buffer.byteLength, Math.max(0, bytes.byteLength - position))
      if (want <= 0) return 0
      buffer.set(bytes.subarray(position, position + want), 0)
      return want
    },
    async close(): Promise<void> {}
  }
}

function fakeEntry(overrides: Partial<ZipEntry> & { name: string }): ZipEntry {
  return {
    nameBytes: new TextEncoder().encode(overrides.name),
    versionMadeBy: 3 << 8,
    flags: 0x0800,
    method: 8,
    crc32: 0,
    compressedSize: 100,
    uncompressedSize: 200,
    externalAttributes: 0o100644 << 16,
    localHeaderOffset: 0,
    ...overrides
  }
}

describe('streaming ZIP64 wheel validator and extractor', () => {
  it('streams a ZIP64 wheel in bounded chunks, maps purelib/platlib, skips scripts, and computes treeSha256', async () => {
    // Include a >512 KB entry so unpackEntry delivers multiple 256 KB streaming chunks.
    const bigPayload = new Uint8Array(600 * 1024)
    for (let i = 0; i < bigPayload.length; i += 1) bigPayload[i] = (i * 31) & 0xff
    const wheelMeta = new TextEncoder().encode('Wheel-Version: 1.0\nTag: cp311-cp311-win_amd64\n')
    const initPy = new TextEncoder().encode('__version__ = "2.11.0+cu128"\n')
    const helperPy = new TextEncoder().encode('VALUE = 42\n')
    const scriptSh = new TextEncoder().encode('#!/bin/sh\necho skip\n')

    const zipBytes = buildZipBytes(
      [
        { name: 'torch/__init__.py', data: initPy, forceZip64Extra: true },
        { name: 'torch/lib/torch_cuda.bin', data: bigPayload, method: 0, forceZip64Extra: true },
        { name: 'torch-2.11.0.data/purelib/torch_extra/helper.py', data: helperPy },
        { name: 'torch-2.11.0.data/scripts/torchrun', data: scriptSh },
        { name: 'torch-2.11.0.dist-info/WHEEL', data: wheelMeta }
      ],
      { forceZip64Eocd: true }
    )

    const writtenDirs: string[] = []
    const writtenFiles = new Map<string, { chunks: number; data: Uint8Array; sha256: string }>()
    const sink: WheelWriteSink = {
      async onDirs(dirs) {
        writtenDirs.push(...dirs)
      },
      async openFile(file: WheelPlannedFile) {
        const parts: Uint8Array[] = []
        return {
          async write(chunk) {
            parts.push(new Uint8Array(chunk))
          },
          async finish(result) {
            const merged = new Uint8Array(result.bytes)
            let off = 0
            for (const p of parts) {
              merged.set(p, off)
              off += p.byteLength
            }
            writtenFiles.set(file.targetPath, { chunks: parts.length, data: merged, sha256: result.sha256 })
          }
        }
      }
    }

    const result = await streamExtractWheel(memoryReader(zipBytes), sink, { kind: 'wheel' })
    expect(result.files.map((f) => f.path).sort()).toEqual([
      'torch-2.11.0.dist-info/WHEEL',
      'torch/__init__.py',
      'torch/lib/torch_cuda.bin',
      'torch_extra/helper.py'
    ])
    // scripts/ was skipped cleanly
    expect(writtenFiles.has('torch-2.11.0.data/scripts/torchrun')).toBe(false)
    // Multi-chunk streaming verified (600 KB / 256 KB = 3 chunks)
    const bigWritten = writtenFiles.get('torch/lib/torch_cuda.bin')!
    expect(bigWritten.chunks).toBeGreaterThanOrEqual(3)
    expect(bigWritten.data).toEqual(bigPayload)
    expect(bigWritten.sha256).toBe(createHash('sha256').update(bigPayload).digest('hex'))
    expect(result.treeHash).toBe(treeSha256(result.files))
    // Parents come before children
    expect(writtenDirs.indexOf('torch')).toBeLessThan(writtenDirs.indexOf('torch/lib'))
  })

  it('accepts pure-Python repacked zips (like antlr4-python3-runtime) when kind is zip', async () => {
    const zipBytes = buildZipBytes([
      { name: 'antlr4/__init__.py', data: new TextEncoder().encode('# antlr4\n') }
    ])
    const entries = await readZipListing(memoryReader(zipBytes))
    expect(validateWheelListing(entries, { kind: 'wheel' })).toMatchObject({ ok: false, why: 'bad-wheel' })
    expect(validateWheelListing(entries, { kind: 'zip' })).toMatchObject({ ok: true })
  })

  it('detects ZIP64 entries cleanly when sizes/offsets cross 4 GiB', () => {
    const verdict = validateWheelListing([
      fakeEntry({ name: 'pkg-1.0.dist-info/WHEEL', compressedSize: 50, uncompressedSize: 50 }),
      fakeEntry({
        name: 'pkg/weights.bin',
        method: 0,
        compressedSize: 1_500_000_000,
        uncompressedSize: 1_500_000_000,
        localHeaderOffset: 0x1_0000_0000
      })
    ])
    expect(verdict.ok).toBe(true)
    if (verdict.ok) {
      expect(verdict.plan.usesZip64).toBe(true)
      expect(verdict.plan.files[1]!.isZip64).toBe(true)
    }
  })

  it.each([
    ['../escape.py', 'invalid-path'],
    ['pkg/../../escape.py', 'invalid-path'],
    ['/etc/passwd', 'invalid-path'],
    ['pkg\\win.py', 'invalid-path'],
    ['C:drive.py', 'invalid-path'],
    ['pkg/CON.py', 'invalid-path'],
    ['pkg/nul.txt', 'invalid-path'],
    ['pkg./file.py', 'invalid-path'],
    ['pkg /file.py', 'invalid-path']
  ])('rejects unsafe path %s (%s)', (badName, expectedWhy) => {
    const entries = [
      fakeEntry({ name: 'ok-1.0.dist-info/WHEEL' }),
      fakeEntry({ name: badName })
    ]
    const verdict = validateWheelListing(entries)
    expect(verdict).toMatchObject({ ok: false, why: expectedWhy })
  })

  it('rejects NTFS case-insensitive collisions, symlinks, reparse points, and encrypted entries', () => {
    const wheelMeta = fakeEntry({ name: 'pkg-1.0.dist-info/WHEEL' })
    expect(
      validateWheelListing([wheelMeta, fakeEntry({ name: 'pkg/Mod.py' }), fakeEntry({ name: 'pkg/mod.py' })])
    ).toMatchObject({ ok: false, why: 'invalid-path' })
    expect(
      validateWheelListing([wheelMeta, fakeEntry({ name: 'pkg/link.py', externalAttributes: 0o120777 << 16 })])
    ).toMatchObject({ ok: false, why: 'unsafe-entry' })
    expect(
      validateWheelListing([wheelMeta, fakeEntry({ name: 'pkg/junc.py', externalAttributes: 0x400 })])
    ).toMatchObject({ ok: false, why: 'unsafe-entry' })
    expect(
      validateWheelListing([wheelMeta, fakeEntry({ name: 'pkg/enc.py', flags: 0x0001 })])
    ).toMatchObject({ ok: false, why: 'unsafe-entry' })
  })

  it('rejects zip bombs by entry count, single-entry size, total unpacked size, and compression ratio', () => {
    const wheelMeta = fakeEntry({ name: 'pkg-1.0.dist-info/WHEEL' })
    expect(
      validateWheelListing(
        [wheelMeta, fakeEntry({ name: 'pkg/a.py' }), fakeEntry({ name: 'pkg/b.py' })],
        { limits: { maxEntries: 2 } }
      )
    ).toMatchObject({ ok: false, why: 'zip-bomb' })

    expect(
      validateWheelListing(
        [wheelMeta, fakeEntry({ name: 'pkg/huge.bin', uncompressedSize: 5000, compressedSize: 5000, method: 0 })],
        { limits: { maxEntryBytes: 1000 } }
      )
    ).toMatchObject({ ok: false, why: 'zip-bomb' })

    expect(
      validateWheelListing(
        [
          wheelMeta,
          fakeEntry({ name: 'pkg/a.bin', uncompressedSize: 600, compressedSize: 600, method: 0 }),
          fakeEntry({ name: 'pkg/b.bin', uncompressedSize: 600, compressedSize: 600, method: 0 })
        ],
        { limits: { maxTotalBytes: 1000 } }
      )
    ).toMatchObject({ ok: false, why: 'zip-bomb' })

    // 10 MB deflated from 10 KB -> 1000x ratio > 200x cap
    expect(
      validateWheelListing([
        wheelMeta,
        fakeEntry({ name: 'pkg/bomb.bin', method: 8, compressedSize: 10_000, uncompressedSize: 10_000_000 })
      ])
    ).toMatchObject({ ok: false, why: 'zip-bomb' })
  })

  it('stops streaming cleanly when AbortSignal aborts', async () => {
    const zipBytes = buildZipBytes([
      { name: 'pkg-1.0.dist-info/WHEEL', data: new TextEncoder().encode('Wheel-Version: 1.0\n') },
      { name: 'pkg/a.py', data: new TextEncoder().encode('x = 1\n') }
    ])
    const controller = new AbortController()
    controller.abort()
    const sink: WheelWriteSink = {
      async onDirs() {},
      async openFile() {
        return { async write() {}, async finish() {} }
      }
    }
    await expect(streamExtractWheel(memoryReader(zipBytes), sink, { signal: controller.signal })).rejects.toThrow(
      /stopped/
    )
  })

  it('rejects overlapping zip entries and calls sink abort on mid-stream failure', async () => {
    const wheelMeta = fakeEntry({ name: 'pkg-1.0.dist-info/WHEEL', localHeaderOffset: 0, compressedSize: 100, uncompressedSize: 100 })
    const overlap = fakeEntry({ name: 'pkg/a.py', localHeaderOffset: 50, compressedSize: 100, uncompressedSize: 100 })
    expect(validateWheelListing([wheelMeta, overlap], { archiveSize: 500 })).toMatchObject({
      ok: false,
      why: 'zip-bomb'
    })

    // Exceeding archiveSize
    const oversize = fakeEntry({ name: 'pkg/b.py', localHeaderOffset: 300, compressedSize: 400, uncompressedSize: 400 })
    expect(validateWheelListing([wheelMeta, oversize], { archiveSize: 500 })).toMatchObject({
      ok: false,
      why: 'zip-bomb'
    })

    // Mid-stream error invokes abort() on the open file writer
    const zipBytes = buildZipBytes([
      { name: 'pkg-1.0.dist-info/WHEEL', data: new TextEncoder().encode('Wheel-Version: 1.0\n') },
      { name: 'pkg/a.py', data: new TextEncoder().encode('x = 1\n') }
    ])
    const aborted: string[] = []
    const sink: WheelWriteSink = {
      async onDirs() {},
      async openFile(file) {
        return {
          async write() {
            throw new Error('disk full')
          },
          async finish() {},
          async abort() {
            aborted.push(file.targetPath)
          }
        }
      }
    }
    await expect(streamExtractWheel(memoryReader(zipBytes), sink)).rejects.toThrow(/disk full/)
    expect(aborted).toEqual(['pkg-1.0.dist-info/WHEEL'])
  })

  it('parses PEP 427 RECORD rows including escaped CSV quotes cleanly', () => {
    const rows = parseWheelRecord(
      [
        'pkg/__init__.py,sha256=abcdef012345,42',
        '"pkg/space ""q"" name.py",sha256=xyz789,128',
        'pkg-1.0.dist-info/RECORD,,'
      ].join('\n')
    )
    expect(rows).toEqual([
      { path: 'pkg/__init__.py', sha256Base64Url: 'abcdef012345', bytes: 42 },
      { path: 'pkg/space "q" name.py', sha256Base64Url: 'xyz789', bytes: 128 },
      { path: 'pkg-1.0.dist-info/RECORD', sha256Base64Url: null, bytes: null }
    ])
  })
})
