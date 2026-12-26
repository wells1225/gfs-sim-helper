// @vitest-environment node
// PR 2 decoder tests: DBPF indexFlags 0..7, compressions, caps, Unicode/long paths, CASP/COBJ/OBJD/STBL, thumbnails.
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { CC_CAPS, CC_COMPRESSION, CC_TYPES } from '../../../shared/ccinspector.ts'
import { encodeCobj } from '../../studio3d/package/cobj.ts'
import { encodeObjd } from '../../studio3d/package/objd.ts'
import { shippedDonorProfile } from '../../studio3d/package/templates/donors-1128.ts'
import {
  decodeCaspMeta,
  decodeCobjMeta,
  decodeEnglishStbl,
  decodeObjdMeta,
  extractEmbeddedThumbImage,
  inspectPackageFile,
  isEnglishStblInstance,
  loadItemThumbnail,
  LocalThumbCacheReader,
  mapWithReaderLimit,
  readPackageIndexFromHandle,
  readResourceRange,
  sanitizeCcName,
  scanPackageIndexFromHandle,
  ThumbLruCache,
  validateThumbImage,
  withPackageFile
} from './index.ts'
import type { PackagePerf } from '../perf/index.ts'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

interface SyntheticEntry {
  type: number
  group: number
  instance: bigint
  rawBytes: Uint8Array
  memSize?: number
  compression?: number
}

/** Builds a valid DBPF 2.1 package with arbitrary indexFlags (0..7) and compression codes. */
function buildDbpf(entries: SyntheticEntry[], indexFlags: number = 0): Uint8Array {
  const hasConstType = (indexFlags & 0x01) !== 0
  const hasConstGroup = (indexFlags & 0x02) !== 0
  const hasConstInstHigh = (indexFlags & 0x04) !== 0
  const constType = entries[0]?.type ?? 0
  const constGroup = entries[0]?.group ?? 0
  const constInstHigh = Number((BigInt.asUintN(64, entries[0]?.instance ?? 0n) >> 32n) & 0xffffffffn)

  const headerSize = 96
  let payloadTotal = 0
  for (const e of entries) payloadTotal += e.rawBytes.byteLength

  const k = (hasConstType ? 1 : 0) + (hasConstGroup ? 1 : 0) + (hasConstInstHigh ? 1 : 0)
  const indexSize = 4 + 4 * k + entries.length * (32 - 4 * k)
  const indexOffset = headerSize + payloadTotal
  const out = new Uint8Array(indexOffset + indexSize)
  const view = new DataView(out.buffer)

  // Magic 'DBPF', version 2.1
  out.set([0x44, 0x42, 0x50, 0x46], 0)
  view.setUint32(4, 2, true)
  view.setUint32(8, 1, true)
  view.setUint32(36, entries.length, true)
  view.setUint32(40, indexOffset, true)
  view.setUint32(44, indexSize, true)
  view.setBigUint64(64, BigInt(indexOffset), true)

  const offsets: number[] = []
  let dataPos = headerSize
  for (const e of entries) {
    offsets.push(dataPos)
    out.set(e.rawBytes, dataPos)
    dataPos += e.rawBytes.byteLength
  }

  let idxPos = indexOffset
  view.setUint32(idxPos, indexFlags, true)
  idxPos += 4
  if (hasConstType) {
    view.setUint32(idxPos, constType >>> 0, true)
    idxPos += 4
  }
  if (hasConstGroup) {
    view.setUint32(idxPos, constGroup >>> 0, true)
    idxPos += 4
  }
  if (hasConstInstHigh) {
    view.setUint32(idxPos, constInstHigh >>> 0, true)
    idxPos += 4
  }

  for (let i = 0; i < entries.length; i += 1) {
    const e = entries[i]!
    const uInst = BigInt.asUintN(64, e.instance)
    const instHigh = Number((uInst >> 32n) & 0xffffffffn)
    const instLow = Number(uInst & 0xffffffffn)
    if (!hasConstType) {
      view.setUint32(idxPos, e.type >>> 0, true)
      idxPos += 4
    }
    if (!hasConstGroup) {
      view.setUint32(idxPos, e.group >>> 0, true)
      idxPos += 4
    }
    if (!hasConstInstHigh) {
      view.setUint32(idxPos, instHigh >>> 0, true)
      idxPos += 4
    }
    view.setUint32(idxPos, instLow >>> 0, true)
    view.setUint32(idxPos + 4, offsets[i]!, true)
    view.setUint32(idxPos + 8, (e.rawBytes.byteLength >>> 0) | 0x80000000, true)
    view.setUint32(idxPos + 12, (e.memSize ?? e.rawBytes.byteLength) >>> 0, true)
    view.setUint16(idxPos + 16, e.compression ?? CC_COMPRESSION.NONE, true)
    view.setUint16(idxPos + 18, 1, true)
    idxPos += 20
  }

  return out
}

function buildRefPackLiteral(payload: Uint8Array): Uint8Array {
  // Valid RefPack stream using 0xE0..0xFB (4-byte blocks) + 0xFC..0xFF stop for remainder
  const out: number[] = [0x10, 0xfb, (payload.byteLength >>> 16) & 0xff, (payload.byteLength >>> 8) & 0xff, payload.byteLength & 0xff]
  let pos = 0
  while (payload.byteLength - pos >= 4) {
    const blocks = Math.min(28, Math.floor((payload.byteLength - pos) / 4))
    out.push(0xe0 + (blocks - 1))
    for (let i = 0; i < blocks * 4; i += 1) out.push(payload[pos + i]!)
    pos += blocks * 4
  }
  const rem = payload.byteLength - pos
  out.push(0xfc + rem)
  for (let i = 0; i < rem; i += 1) out.push(payload[pos + i]!)
  return new Uint8Array(out)
}

function buildSyntheticCasp(opts: {
  version?: number
  name: string
  keys: Array<{ type: number; group: number; instance: bigint }>
  order?: 'itg' | 'igt'
  trailingGarbage?: number
}): Uint8Array {
  const utf16 = new Uint8Array(opts.name.length * 2)
  for (let i = 0; i < opts.name.length; i += 1) {
    const cu = opts.name.charCodeAt(i)
    utf16[i * 2] = (cu >>> 8) & 0xff
    utf16[i * 2 + 1] = cu & 0xff
  }
  // 7-bit length (single byte for test names < 128 bytes)
  const nameLen = utf16.byteLength
  const bodySize = 4 + 1 + nameLen + 8 // presetCount + len + utf16 + 8 dummy body bytes
  const tgiOffset = bodySize // relative to byte 8
  const keyTableSize = 1 + opts.keys.length * 16
  const total = 8 + tgiOffset + keyTableSize + (opts.trailingGarbage ?? 0)
  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)
  view.setUint32(0, opts.version ?? 0x2f, true)
  view.setUint32(4, tgiOffset, true)
  view.setUint32(8, 0, true) // presetCount
  out[12] = nameLen
  out.set(utf16, 13)

  const tablePos = 8 + tgiOffset
  out[tablePos] = opts.keys.length
  let pos = tablePos + 1
  for (const k of opts.keys) {
    if (opts.order === 'igt') {
      view.setBigUint64(pos, k.instance, true)
      view.setUint32(pos + 8, k.group >>> 0, true)
      view.setUint32(pos + 12, k.type >>> 0, true)
    } else {
      view.setBigUint64(pos, k.instance, true)
      view.setUint32(pos + 8, k.type >>> 0, true)
      view.setUint32(pos + 12, k.group >>> 0, true)
    }
    pos += 16
  }
  return out
}

function buildMinimalJpeg(width: number, height: number, opts: { sofMarker?: number; withAlfaApp0?: boolean } = {}): Uint8Array {
  const parts: number[] = [0xff, 0xd8]
  if (opts.withAlfaApp0) {
    // APP0 segment containing 'ALFA' marker + 4 dummy bytes (length = 2 + 8 = 10)
    parts.push(0xff, 0xe0, 0x00, 0x0a, 0x41, 0x4c, 0x46, 0x41, 0x89, 0x50, 0x4e, 0x47)
  }
  const sof = opts.sofMarker ?? 0xc0
  // SOF segment: len=11 (2 + 1 precision + 2 height + 2 width + 1 components + 3 comp)
  parts.push(0xff, sof, 0x00, 0x0b, 0x08, (height >>> 8) & 0xff, height & 0xff, (width >>> 8) & 0xff, width & 0xff, 0x01, 0x01, 0x11, 0x00)
  // SOS segment: len=8
  parts.push(0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00)
  // Minimal scan byte + EOI
  parts.push(0x00, 0xff, 0xd9)
  return new Uint8Array(parts)
}

function buildMinimalPng(width: number, height: number): Uint8Array {
  const out = new Uint8Array(8 + 25 + 12)
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  const view = new DataView(out.buffer)
  // IHDR chunk
  view.setUint32(8, 13, false)
  out.set([0x49, 0x48, 0x44, 0x52], 12)
  view.setUint32(16, width, false)
  view.setUint32(20, height, false)
  out[24] = 8 // bit depth
  out[25] = 6 // RGBA
  // IEND chunk
  view.setUint32(33, 0, false)
  out.set([0x49, 0x45, 0x4e, 0x44], 37)
  return out
}

function buildTestStbl(entries: Array<{ key: number; text: string }>): Uint8Array {
  const encoded = entries.map((e) => ({ key: e.key >>> 0, utf8: Buffer.from(e.text, 'utf8') }))
  let strBytes = 0
  let bodyBytes = 0
  for (const e of encoded) {
    strBytes += e.utf8.byteLength + 1
    bodyBytes += 4 + 1 + 2 + e.utf8.byteLength
  }
  const out = new Uint8Array(21 + bodyBytes)
  const view = new DataView(out.buffer)
  out.set([0x53, 0x54, 0x42, 0x4c], 0) // STBL
  view.setUint16(4, 5, true)
  out[6] = 0
  view.setBigUint64(7, BigInt(encoded.length), true)
  view.setUint16(15, 0, true)
  view.setUint32(17, strBytes, true)
  let pos = 21
  for (const e of encoded) {
    view.setUint32(pos, e.key, true)
    out[pos + 4] = 0
    view.setUint16(pos + 5, e.utf8.byteLength, true)
    out.set(e.utf8, pos + 7)
    pos += 7 + e.utf8.byteLength
  }
  return out
}

describe('DBPF selective range reader (§4.1)', () => {
  it('reads every indexFlags layout from 0 to 7 cleanly', async () => {
    const dir = await makeTempDir('cc-flags-')
    const payloadA = Buffer.from('hello-world-A')
    const payloadB = Buffer.from('hello-world-B')

    for (let flags = 0; flags <= 7; flags += 1) {
      const pkg = buildDbpf(
        [
          { type: CC_TYPES.STBL, group: 0x80000000, instance: 0x0011223300000001n, rawBytes: payloadA },
          { type: CC_TYPES.STBL, group: 0x80000000, instance: 0x0011223300000002n, rawBytes: payloadB }
        ],
        flags
      )
      const file = join(dir, `flags-${flags}.package`)
      await writeFile(file, pkg)

      const res = await withPackageFile(file, async (fh) => {
        const idx = await readPackageIndexFromHandle(fh)
        expect(idx.status).toBe('ok')
        if (idx.status !== 'ok') return null
        expect(idx.entries).toHaveLength(2)
        const r0 = await readResourceRange(fh, idx.entries[0]!)
        const r1 = await readResourceRange(fh, idx.entries[1]!)
        return { r0, r1 }
      })
      expect(res.ok).toBe(true)
      if (res.ok && res.value) {
        expect(res.value.r0.ok).toBe(true)
        expect(res.value.r1.ok).toBe(true)
        if (res.value.r0.ok) expect(Buffer.from(res.value.r0.bytes).toString()).toBe('hello-world-A')
        if (res.value.r1.ok) expect(Buffer.from(res.value.r1.bytes).toString()).toBe('hello-world-B')
      }
    }
  })

  it('handles NONE, ZLIB, REFPACK, DELETED, STREAMABLE, and damage rules (§6.1)', async () => {
    const dir = await makeTempDir('cc-comp-')
    const plain = Buffer.from('sims-4-resource-payload!')
    const zlibBytes = deflateSync(plain)
    const refpackBytes = buildRefPackLiteral(plain)

    const pkg = buildDbpf([
      { type: CC_TYPES.STBL, group: 0, instance: 1n, rawBytes: plain, memSize: plain.byteLength, compression: CC_COMPRESSION.NONE },
      { type: CC_TYPES.STBL, group: 0, instance: 2n, rawBytes: zlibBytes, memSize: plain.byteLength, compression: CC_COMPRESSION.ZLIB },
      { type: CC_TYPES.STBL, group: 0, instance: 3n, rawBytes: refpackBytes, memSize: plain.byteLength, compression: CC_COMPRESSION.REFPACK },
      { type: CC_TYPES.STBL, group: 0, instance: 4n, rawBytes: plain, memSize: plain.byteLength, compression: CC_COMPRESSION.DELETED },
      { type: CC_TYPES.STBL, group: 0, instance: 5n, rawBytes: plain, memSize: plain.byteLength, compression: CC_COMPRESSION.STREAMABLE },
      // NONE with size mismatch -> damaged: true
      { type: CC_TYPES.STBL, group: 0, instance: 6n, rawBytes: plain, memSize: plain.byteLength + 1, compression: CC_COMPRESSION.NONE },
      // Corrupt ZLIB -> damaged: true
      { type: CC_TYPES.STBL, group: 0, instance: 7n, rawBytes: new Uint8Array([0x78, 0x9c, 0x00, 0xff]), memSize: 10, compression: CC_COMPRESSION.ZLIB },
      // Bad RefPack -> damaged: false (§6.1)
      { type: CC_TYPES.STBL, group: 0, instance: 8n, rawBytes: new Uint8Array([0x10, 0x00, 0x00, 0x00, 0x04]), memSize: 4, compression: CC_COMPRESSION.REFPACK }
    ])
    const file = join(dir, 'comp.package')
    await writeFile(file, pkg)

    const opened = await withPackageFile(file, async (fh) => {
      const idx = await readPackageIndexFromHandle(fh)
      expect(idx.status).toBe('ok')
      if (idx.status !== 'ok') return
      // Deleted entry (instance 4) is omitted from entries
      expect(idx.entries.map((e) => e.instance)).toEqual([1n, 2n, 3n, 5n, 6n, 7n, 8n])

      const rNone = await readResourceRange(fh, idx.entries[0]!)
      expect(rNone.ok && Buffer.from(rNone.bytes).toString()).toBe(plain.toString())

      const rZlib = await readResourceRange(fh, idx.entries[1]!)
      expect(rZlib.ok && Buffer.from(rZlib.bytes).toString()).toBe(plain.toString())

      const rRef = await readResourceRange(fh, idx.entries[2]!)
      expect(rRef.ok && Buffer.from(rRef.bytes).toString()).toBe(plain.toString())

      expect(await readResourceRange(fh, idx.entries[3]!)).toEqual({ ok: false, why: 'unsupported', damaged: false })
      expect(await readResourceRange(fh, idx.entries[4]!)).toEqual({ ok: false, why: 'size-mismatch', damaged: true })
      expect(await readResourceRange(fh, idx.entries[5]!)).toEqual({ ok: false, why: 'zlib-error', damaged: true })
      expect(await readResourceRange(fh, idx.entries[6]!)).toEqual({ ok: false, why: 'refpack-error', damaged: false })
    })
    expect(opened.ok).toBe(true)
  })

  it('enforces maxResourceBytes, maxIndexEntriesPerPackage, maxItemsPerPackage, and concurrency/cancel caps', async () => {
    const dir = await makeTempDir('cc-caps-')
    const exact16 = new Uint8Array(16).fill(0x41)
    const over17 = new Uint8Array(17).fill(0x42)
    const file = join(dir, 'caps.package')
    await writeFile(
      file,
      buildDbpf([
        { type: CC_TYPES.STBL, group: 0, instance: 1n, rawBytes: exact16 },
        { type: CC_TYPES.STBL, group: 0, instance: 2n, rawBytes: over17 }
      ])
    )

    await withPackageFile(file, async (fh) => {
      // maxIndexEntriesPerPackage: at cap (2) passes, one past (1) returns too-big
      expect((await readPackageIndexFromHandle(fh, 2)).status).toBe('ok')
      expect(await readPackageIndexFromHandle(fh, 1)).toEqual({ status: 'too-big', entryCount: 2 })

      const idx = await readPackageIndexFromHandle(fh, 2)
      if (idx.status !== 'ok') return
      // maxResourceBytes: at cap (16) passes, one past (17) returns too-big without reading
      expect((await readResourceRange(fh, idx.entries[0]!, 16)).ok).toBe(true)
      expect(await readResourceRange(fh, idx.entries[1]!, 16)).toEqual({ ok: false, why: 'too-big', damaged: false })
    })

    // Concurrency cap (clamped to CC_CAPS.maxConcurrentReaders = 2) and AbortSignal cancellation
    let inFlight = 0
    let peak = 0
    const ac = new AbortController()
    const ran: number[] = []
    await mapWithReaderLimit(
      [0, 1, 2, 3, 4, 5],
      async (n) => {
        inFlight += 1
        peak = Math.max(peak, inFlight)
        await new Promise((r) => setTimeout(r, 10))
        ran.push(n)
        if (n === 1) ac.abort()
        inFlight -= 1
        return n
      },
      { concurrency: 8, signal: ac.signal }
    )
    expect(peak).toBeLessThanOrEqual(CC_CAPS.maxConcurrentReaders)
    expect(ran.length).toBeLessThan(6)
  })

  it('handles Unicode filenames (♡, emoji, CJK, combining marks) and paths over 240 characters', async () => {
    const dir = await makeTempDir('cc-uni-')
    const caspBytes = buildSyntheticCasp({
      name: 'Heart Hair',
      keys: [{ type: CC_TYPES.GEOM, group: 0, instance: 0x1122334455667788n }]
    })
    const pkgBytes = buildDbpf([
      { type: CC_TYPES.CASP, group: 0, instance: 0x0000000100000001n, rawBytes: caspBytes }
    ])

    const trickyNames = [
      'cute ♡ hair.package',
      'sparkle ✨ dress.package',
      '发型_头发.package',
      'cafe\u0301_top.package'
    ]
    for (const name of trickyNames) {
      const p = join(dir, name)
      await writeFile(p, pkgBytes)
      const inspected = await inspectPackageFile(p)
      expect(inspected.read).toBe('ok')
      expect(inspected.items[0]?.name).toBe('Heart Hair')
    }

    // Path > 240 chars via nested folders
    const deep = join(dir, 'a'.repeat(60), 'b'.repeat(60), 'c'.repeat(60), 'd'.repeat(60))
    await mkdir(deep, { recursive: true })
    const longPath = join(deep, 'long_♡.package')
    expect(longPath.length).toBeGreaterThan(240)
    await writeFile(longPath, pkgBytes)
    const inspectedLong = await inspectPackageFile(longPath)
    expect(inspectedLong.read).toBe('ok')
    expect(inspectedLong.items).toHaveLength(1)
  })

  it('scanPackageIndexFromHandle matches readPackageIndexFromHandle across indexFlags 0..7, deleted entries, errors, and maxEntries caps', async () => {
    const dir = await makeTempDir('cc-scan-parity-')
    const payloadA = Buffer.from('payload-alpha')
    const payloadB = Buffer.from('payload-beta-123')
    const payloadDel = Buffer.from('deleted-payload')

    // 1. Constant-flags 0..7 + high-bit-set uint32/uint64 fields + deleted entry omission
    for (let flags = 0; flags <= 7; flags += 1) {
      const entries: SyntheticEntry[] = [
        {
          type: CC_TYPES.OBJD, // 0xC0DB5AE7 (high bit set)
          group: 0x80000001,
          instance: 0xfedcba9887654321n, // both halves have high bit set
          rawBytes: payloadA
        },
        {
          type: CC_TYPES.OBJD,
          group: 0x80000001,
          instance: 0xfedcba9800000002n,
          rawBytes: payloadDel,
          compression: CC_COMPRESSION.DELETED
        },
        {
          type: CC_TYPES.OBJD,
          group: 0x80000001,
          instance: 0xfedcba98ffffffffn,
          rawBytes: payloadB,
          memSize: 64,
          compression: CC_COMPRESSION.ZLIB
        }
      ]
      const file = join(dir, `parity-flags-${flags}.package`)
      await writeFile(file, buildDbpf(entries, flags))

      await withPackageFile(file, async (fh) => {
        const readRes = await readPackageIndexFromHandle(fh)
        const scannedEntries: Array<{
          type: number
          group: number
          instance: bigint
          offset: number
          storedSize: number
          memSize: number
          compression: number
        }> = []
        const scanRes = await scanPackageIndexFromHandle(
          fh,
          (type, group, instHigh, instLow, offset, storedSize, memSize, compression) => {
            scannedEntries.push({
              type,
              group,
              instance: (BigInt(instHigh) << 32n) | BigInt(instLow),
              offset,
              storedSize,
              memSize,
              compression
            })
          }
        )
        expect(readRes.status).toBe('ok')
        expect(scanRes).toEqual({ status: 'ok', entryCount: 3 })
        if (readRes.status === 'ok') {
          expect(scannedEntries).toEqual(
            readRes.entries.map(({ instanceHex: _hex, ...rest }) => rest)
          )
        }
        // maxEntries cap parity: exact count (3) passes, one under (2) returns too-big
        expect(await scanPackageIndexFromHandle(fh, () => {}, 3)).toEqual({ status: 'ok', entryCount: 3 })
        expect(await scanPackageIndexFromHandle(fh, () => {}, 2)).toEqual({ status: 'too-big', entryCount: 3 })
      })
    }

    // 2. Empty package (entryCount === 0)
    const emptyFile = join(dir, 'empty.package')
    await writeFile(emptyFile, buildDbpf([]))
    await withPackageFile(emptyFile, async (fh) => {
      let count = 0
      const scanRes = await scanPackageIndexFromHandle(fh, () => {
        count += 1
      })
      const readRes = await readPackageIndexFromHandle(fh)
      expect(scanRes).toEqual({ status: 'ok', entryCount: 0 })
      expect(readRes).toEqual({ status: 'ok', entries: [], entryCount: 0 })
      expect(count).toBe(0)
    })

    // 3. Error parity: too-short, bad-magic, wrong-game, bad-flags, truncated index, out-of-bounds resource
    const badCases: Array<{ name: string; bytes: Uint8Array }> = [
      { name: 'too-short.package', bytes: new Uint8Array(40) },
      { name: 'bad-magic.package', bytes: new Uint8Array(96).fill(0x58) },
      {
        name: 'wrong-game.package',
        bytes: (() => {
          const b = new Uint8Array(96)
          b.set([0x44, 0x42, 0x50, 0x46], 0)
          const v = new DataView(b.buffer)
          v.setUint32(4, 2, true)
          v.setUint32(8, 0, true)
          return b
        })()
      },
      {
        name: 'bad-flags.package',
        bytes: (() => {
          const b = buildDbpf([{ type: CC_TYPES.STBL, group: 0, instance: 1n, rawBytes: payloadA }])
          const v = new DataView(b.buffer)
          const idxOff = v.getUint32(40, true)
          v.setUint32(idxOff, 0x08, true) // invalid flag bit
          return b
        })()
      },
      {
        name: 'truncated-index.package',
        bytes: buildDbpf([{ type: CC_TYPES.STBL, group: 0, instance: 1n, rawBytes: payloadA }]).slice(0, -8)
      },
      {
        name: 'oob-resource.package',
        bytes: (() => {
          const b = buildDbpf([{ type: CC_TYPES.STBL, group: 0, instance: 1n, rawBytes: payloadA }])
          const v = new DataView(b.buffer)
          const idxOff = v.getUint32(40, true)
          v.setUint32(idxOff + 4 + 16, b.byteLength + 100, true) // resource offset past EOF
          return b
        })()
      }
    ]

    for (const tc of badCases) {
      const p = join(dir, tc.name)
      await writeFile(p, tc.bytes)
      await withPackageFile(p, async (fh) => {
        const readRes = await readPackageIndexFromHandle(fh)
        const scanRes = await scanPackageIndexFromHandle(fh, () => {})
        expect(scanRes, tc.name).toEqual(readRes)
      })
    }
  })
})

describe('CASP, COBJ/OBJD, STBL metadata decoders (§4.3)', () => {
  it('decodes CASP full (unknown future version, ITG and IGT), partial, and malformed inputs without throwing', () => {
    const geomInst = 0xaabbccdd11223344n
    const fullItg = decodeCaspMeta(
      buildSyntheticCasp({
        version: 0x99,
        name: '  yfTop_Cozy\x07Sweater  ',
        keys: [
          { type: CC_TYPES.GEOM, group: 0, instance: geomInst },
          { type: 0x3453cf95, group: 0, instance: 0x1234n }
        ]
      })
    )
    expect(fullItg.ok).toBe(true)
    if (fullItg.ok) {
      expect(fullItg.value.read).toBe('full')
      expect(fullItg.value.name).toBe('yfTop_Cozy Sweater')
      expect(fullItg.value.geomRefs).toHaveLength(1)
      expect(fullItg.value.geomRefs[0]!.instance).toBe(geomInst)
    }

    const fullIgt = decodeCaspMeta(
      buildSyntheticCasp({
        name: 'IGT Hair',
        order: 'igt',
        keys: [{ type: CC_TYPES.GEOM, group: 0, instance: geomInst }]
      })
    )
    expect(fullIgt.ok && fullIgt.value.read).toBe('full')

    // Trailing garbage past TGI table => partial
    const partialTrailing = decodeCaspMeta(
      buildSyntheticCasp({
        name: 'Partial Part',
        keys: [{ type: CC_TYPES.GEOM, group: 0, instance: geomInst }],
        trailingGarbage: 4
      })
    )
    expect(partialTrailing.ok && partialTrailing.value.read).toBe('partial')

    // Unknown key types only => partial
    const partialUnknown = decodeCaspMeta(
      buildSyntheticCasp({
        name: 'No Known Keys',
        keys: [{ type: 0xdeadbeef, group: 0, instance: geomInst }]
      })
    )
    expect(partialUnknown.ok && partialUnknown.value.read).toBe('partial')

    // Truncated / empty never throws
    expect(decodeCaspMeta(new Uint8Array(0)).ok).toBe(false)
    expect(decodeCaspMeta(new Uint8Array(5)).ok).toBe(false)
  })

  it('decodes COBJ + OBJD + English STBL inside a real DBPF package and ignores non-English STBL', async () => {
    const dir = await makeTempDir('cc-obj-')
    const itemInst = 0x123456789abcdef0n
    const modlInst = 0x0fedcba987654321n
    const nameHash = 0x11223344

    const enStbl = buildTestStbl([{ key: nameHash, text: 'Cozy Reading Lamp' }])
    const frStbl = buildTestStbl([{ key: nameHash, text: 'Lampe Francaise' }])
    const donor = shippedDonorProfile('lamp')
    const cobj = encodeCobj({
      config: donor.cobj,
      nameHash,
      descriptionHash: 0,
      price: 75,
      catalogGroup: itemInst,
      colors: [0xffeeddcc],
      swatchColorsSortPriority: 0
    })
    const objd = encodeObjd({
      name: 'fallback_lamp_name',
      tuning: 'object_tableLamp',
      tuningId: 12345n,
      model: [{ type: CC_TYPES.MODL, group: 0, instance: modlInst }],
      rig: [],
      slot: [],
      footprint: [],
      components: [],
      materialVariant: '',
      unknown1: 0,
      simoleonPrice: 75,
      positiveEnvironmentScore: 0,
      negativeEnvironmentScore: 0,
      thumbnailGeometryState: 0,
      unknown2: 0,
      unknown3: 0n
    })

    const pkg = buildDbpf([
      // French STBL (top byte 0x07) must be ignored
      { type: CC_TYPES.STBL, group: 0x80000000, instance: 0x0700000000000001n, rawBytes: frStbl },
      // English STBL (top byte 0x00)
      { type: CC_TYPES.STBL, group: 0x80000000, instance: 0x0000000000000002n, rawBytes: enStbl },
      { type: CC_TYPES.COBJ, group: 0, instance: itemInst, rawBytes: cobj },
      { type: CC_TYPES.OBJD, group: 0, instance: itemInst, rawBytes: objd }
    ])

    const file = join(dir, 'lamp.package')
    await writeFile(file, pkg)

    const inspected = await inspectPackageFile(file)
    expect(inspected.read).toBe('ok')
    expect(inspected.damaged).toBe(false)
    expect(inspected.items).toHaveLength(1)
    expect(inspected.items[0]!.kind).toBe('object')
    expect(inspected.items[0]!.name).toBe('Cozy Reading Lamp')
    expect(inspected.items[0]!.fullDecode).toBe(true)
    expect(inspected.items[0]!.meshRefs).toHaveLength(1)
    expect(inspected.items[0]!.meshRefs[0]!.instance).toBe(modlInst)

    // Cap check: maxItems = 1 vs 2 items -> truncated
    const pkgTwo = buildDbpf([
      { type: CC_TYPES.COBJ, group: 0, instance: itemInst, rawBytes: cobj },
      { type: CC_TYPES.COBJ, group: 0, instance: itemInst + 1n, rawBytes: cobj }
    ])
    const fileTwo = join(dir, 'two.package')
    await writeFile(fileTwo, pkgTwo)
    expect((await inspectPackageFile(fileTwo, { maxItems: 2 })).itemsTruncated).toBe(false)
    const trunc = await inspectPackageFile(fileTwo, { maxItems: 1 })
    expect(trunc.itemsTruncated).toBe(true)
    expect(trunc.items).toHaveLength(1)

    // Malformed COBJ/OBJD/STBL never throw
    expect(decodeCobjMeta(new Uint8Array([1, 2, 3])).ok).toBe(false)
    expect(decodeObjdMeta(new Uint8Array([1, 2, 3])).ok).toBe(false)
    expect(decodeEnglishStbl(new Uint8Array([1, 2, 3])).ok).toBe(false)
    expect(isEnglishStblInstance(0x00abcdef12345678n)).toBe(true)
    expect(isEnglishStblInstance(0x07abcdef12345678n)).toBe(false)
    expect(sanitizeCcName('a'.repeat(200))?.length).toBe(CC_CAPS.maxNameChars)
    expect(sanitizeCcName(' \x00\x1f ')).toBeNull()
  })
})

describe('Thumbnail validation, embedded extraction, localthumbcache, and LRU (§4.4)', () => {
  it('validates JPEG (SOF0, SOF2, APP0 ALFA) and PNG and rejects oversized or malformed images', () => {
    const jpg0 = validateThumbImage(buildMinimalJpeg(64, 64, { withAlfaApp0: true }))
    expect(jpg0.ok).toBe(true)
    if (jpg0.ok) expect(jpg0.image.dataUrl.startsWith('data:image/jpeg;base64,')).toBe(true)

    const jpg2 = validateThumbImage(buildMinimalJpeg(1024, 1024, { sofMarker: 0xc2 }))
    expect(jpg2.ok).toBe(true)

    const png = validateThumbImage(buildMinimalPng(128, 128))
    expect(png.ok).toBe(true)
    if (png.ok) expect(png.image.dataUrl.startsWith('data:image/png;base64,')).toBe(true)

    // Dimensions out of range (1025 > maxThumbSide 1024)
    expect(validateThumbImage(buildMinimalJpeg(1025, 64)).ok).toBe(false)
    expect(validateThumbImage(buildMinimalPng(64, 1025)).ok).toBe(false)
    // Byte size cap (at cap passes, +1 rejected)
    const exactPng = buildMinimalPng(32, 32)
    expect(validateThumbImage(exactPng, exactPng.byteLength).ok).toBe(true)
    expect(validateThumbImage(exactPng, exactPng.byteLength - 1).ok).toBe(false)
    // Missing EOI / truncated / random garbage
    const noEoi = buildMinimalJpeg(32, 32).slice(0, -1)
    expect(validateThumbImage(noEoi).ok).toBe(false)
    expect(validateThumbImage(new Uint8Array([0x00, 0x01, 0x02, 0x03])).ok).toBe(false)

    // Embedded extraction behind a 24-byte Tray header
    const withHeader = new Uint8Array(24 + exactPng.byteLength)
    withHeader.set(exactPng, 24)
    expect(extractEmbeddedThumbImage(withHeader).ok).toBe(true)
    // Signature past 1024-byte scan window is rejected
    const tooDeep = new Uint8Array(1030 + exactPng.byteLength)
    tooDeep.set(exactPng, 1030)
    expect(extractEmbeddedThumbImage(tooDeep).ok).toBe(false)
  })

  it('resolves package thumbnail first, falls back to localthumbcache.package, invalidates on mtime change, and bounds LRU', async () => {
    const dir = await makeTempDir('cc-thumb-')
    const itemInst = 0x0000000100000099n
    const pkgJpg = buildMinimalJpeg(32, 32)
    const cachePng = buildMinimalPng(48, 48)

    const cacheFile = join(dir, 'localthumbcache.package')
    await writeFile(
      cacheFile,
      buildDbpf([{ type: CC_TYPES.THUM_CAS, group: 0, instance: itemInst, rawBytes: cachePng }])
    )
    const pkgFile = join(dir, 'hair.package')
    await writeFile(
      pkgFile,
      buildDbpf([{ type: CC_TYPES.THUM_CAS, group: 0, instance: itemInst, rawBytes: pkgJpg }])
    )

    const thumbCache = new LocalThumbCacheReader()
    const inspected = await inspectPackageFile(pkgFile)
    // Case 1: embedded thumbnail wins over localthumbcache
    const idxOpened = await withPackageFile(pkgFile, (fh) => readPackageIndexFromHandle(fh))
    const embeddedEntry = idxOpened.ok && idxOpened.value.status === 'ok' ? idxOpened.value.entries[0]! : null
    const fromPkg = await loadItemThumbnail({
      packagePath: pkgFile,
      embeddedEntry,
      kind: 'cas',
      instance: itemInst,
      simsFolderPath: dir,
      thumbCache
    })
    expect(fromPkg?.startsWith('data:image/jpeg;base64,')).toBe(true)
    expect(inspected.read).toBe('ok')

    // Case 2: missing embedded thumbnail falls back to localthumbcache.package
    const fromCache = await loadItemThumbnail({
      packagePath: pkgFile,
      embeddedEntry: null,
      kind: 'cas',
      instance: itemInst,
      simsFolderPath: dir,
      thumbCache
    })
    expect(fromCache?.startsWith('data:image/png;base64,')).toBe(true)

    // Case 3: cache invalidates when localthumbcache.package is rewritten
    const newJpg = buildMinimalJpeg(64, 64)
    await writeFile(
      cacheFile,
      buildDbpf([{ type: CC_TYPES.THUM_CAS, group: 0, instance: itemInst, rawBytes: newJpg }])
    )
    const future = new Date(Date.now() + 5000)
    await utimes(cacheFile, future, future)
    const refreshed = await loadItemThumbnail({
      packagePath: pkgFile,
      embeddedEntry: null,
      kind: 'cas',
      instance: itemInst,
      simsFolderPath: dir,
      thumbCache
    })
    expect(refreshed?.startsWith('data:image/jpeg;base64,')).toBe(true)

    // Case 4: bounded ThumbLruCache evicts by entry count and byte count
    const lru = new ThumbLruCache(2, 10)
    lru.set('a', '12345')
    lru.set('b', '67890')
    expect(lru.size).toBe(2)
    expect(lru.bytesUsed).toBe(10)
    // Touch 'a', then add 'c' -> 'b' evicted
    expect(lru.get('a')).toEqual({ hit: true, value: '12345' })
    lru.set('c', '12345')
    expect(lru.get('b')).toEqual({ hit: false })
    expect(lru.get('a')).toEqual({ hit: true, value: '12345' })
    expect(lru.bytesUsed).toBe(10)

    // Finding 4: concurrent lookups and negative fingerprint caching on corrupt cache
    const corruptDir = await makeTempDir('cc-thumb-bad-')
    await writeFile(join(corruptDir, 'localthumbcache.package'), Buffer.from('not-a-dbpf'))
    const badReader = new LocalThumbCacheReader()
    const [c1, c2] = await Promise.all([
      badReader.lookup(corruptDir, 1n, [CC_TYPES.THUM_CAS]),
      badReader.lookup(corruptDir, 2n, [CC_TYPES.THUM_CAS])
    ])
    expect(c1).toBeNull()
    expect(c2).toBeNull()
    // Repeated lookup hits remembered negative fingerprint cleanly
    expect(await badReader.lookup(corruptDir, 3n, [CC_TYPES.THUM_CAS])).toBeNull()
  })

  it('enforces PR #88 review hardening: worker drain, withPackageFile catch, corrupt entryCount, CC_READ_TYPES, and surrogate slicing', async () => {
    const dir = await makeTempDir('cc-hard-')
    const file = join(dir, 'sample.package')
    await writeFile(
      file,
      buildDbpf([{ type: CC_TYPES.GEOM, group: 0, instance: 1n, rawBytes: new Uint8Array([1, 2, 3, 4]) }])
    )

    // Finding 5: readResourceRange refuses non-CC_READ_TYPES (GEOM)
    const nonRead = await withPackageFile(file, async (fh) => {
      const idx = await readPackageIndexFromHandle(fh)
      if (idx.status !== 'ok') return null
      return await readResourceRange(fh, idx.entries[0]!)
    })
    expect(nonRead).toEqual({ ok: true, value: { ok: false, why: 'unsupported', damaged: false } })

    // Finding 2: withPackageFile catches errors from fn and closes the file
    const caught = await withPackageFile(file, async () => {
      throw new Error('boom inside callback')
    })
    expect(caught).toEqual({ ok: false, detail: 'boom inside callback' })

    // Finding 3: corrupt entryCount = 0xFFFFFFFF returns broken/bad-index, never too-big
    const bogus = new Uint8Array(128)
    bogus.set([0x44, 0x42, 0x50, 0x46], 0)
    const bv = new DataView(bogus.buffer)
    bv.setUint32(4, 2, true)
    bv.setUint32(8, 1, true)
    bv.setUint32(36, 0xffffffff, true)
    bv.setUint32(40, 96, true)
    bv.setUint32(44, 32, true)
    const bogusFile = join(dir, 'bogus.package')
    await writeFile(bogusFile, bogus)
    const bogusIdx = await withPackageFile(bogusFile, (fh) => readPackageIndexFromHandle(fh))
    expect(bogusIdx.ok && bogusIdx.value.status).toBe('broken')

    // Finding 1: mapWithReaderLimit drains in-flight workers before rejecting and tolerates NaN concurrency
    let stillRunningAfterReject = 0
    let finishedBeforeReject = false
    const started: number[] = []
    await expect(
      mapWithReaderLimit([0, 1, 2, 3, 4], async (n) => {
        started.push(n)
        if (n === 0) throw new Error('worker-fail')
        stillRunningAfterReject += 1
        await new Promise((r) => setTimeout(r, 25))
        stillRunningAfterReject -= 1
        finishedBeforeReject = true
        return n
      })
    ).rejects.toThrow('worker-fail')
    expect(stillRunningAfterReject).toBe(0)
    expect(finishedBeforeReject).toBe(true)
    expect(started.length).toBeLessThanOrEqual(2)

    const nanRun = await mapWithReaderLimit([10, 20], async (n) => n * 2, { concurrency: Number.NaN })
    expect(nanRun).toEqual([20, 40])

    // Finding 7: sanitizeCcName does not leave a trailing lone high surrogate when slicing an emoji
    const boundary = `${'a'.repeat(CC_CAPS.maxNameChars - 1)}🌸tail`
    const clean = sanitizeCcName(boundary)
    expect(clean).toBe('a'.repeat(CC_CAPS.maxNameChars - 1))
  })

  it('prefers highest resolution sizeIdx (group & 0xf) in localthumbcache and resolves 32-bit EA BB low32 variant keys', async () => {
    const dir = await makeTempDir('cc-thumb-res-')
    const makeJpegWithWidth = (w: number): Uint8Array =>
      new Uint8Array([
        0xff, 0xd8,
        0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, w & 0xff, 0x00, w & 0xff, 0x01, 0x01, 0x11, 0x00,
        0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
        0x00, 0xff, 0xd9
      ])
    const jpg32 = makeJpegWithWidth(32)
    const jpg116 = makeJpegWithWidth(116)
    const exactInst = 0x8000000100001234n
    const variantInst = 0x7ad72d2300003dd5n // low 32 bits match EA object 0x3dd5

    await writeFile(
      join(dir, 'localthumbcache.package'),
      buildDbpf([
        // sizeIdx 0 (32px) appears BEFORE sizeIdx 3 (116px) — reader must prefer sizeIdx 3
        { type: CC_TYPES.THUM_BB, group: 0x00012340, instance: exactInst, rawBytes: jpg32 },
        { type: CC_TYPES.THUM_BB, group: 0x00012343, instance: exactInst, rawBytes: jpg116 },
        // Variant-hashed EA object key (low32 = 0x3dd5)
        { type: CC_TYPES.THUM_BB, group: 0x0003dd51, instance: variantInst, rawBytes: jpg116 }
      ])
    )

    const cache = new LocalThumbCacheReader()
    const exactUrl = await cache.lookup(dir, exactInst, [CC_TYPES.THUM_BB])
    expect(exactUrl).toBe(`data:image/jpeg;base64,${Buffer.from(jpg116).toString('base64')}`)

    const eaVariantUrl = await cache.lookup(dir, 0x3dd5n, [CC_TYPES.THUM_BB])
    expect(eaVariantUrl).toBe(`data:image/jpeg;base64,${Buffer.from(jpg116).toString('base64')}`)
  })
})

describe('inspectPackageFile measure option (v0.10.0 §3.5)', () => {
  it('calls measure once after the items are decoded, with the open handle, and returns its answer as perf', async () => {
    const dir = await makeTempDir('cc-measure-')
    const file = join(dir, 'sign.package')
    await writeFile(
      file,
      buildDbpf([
        { type: CC_TYPES.STBL, group: 0x80000000, instance: 0x0000000000000002n, rawBytes: new Uint8Array(16) },
        { type: CC_TYPES.GEOM, group: 0, instance: 0x10n, rawBytes: new Uint8Array(32) }
      ])
    )

    // Without measure, perf is null.
    expect((await inspectPackageFile(file)).perf).toBeNull()

    const seen: { entries: number; items: number; bytesRead: number }[] = []
    const answer: PackagePerf = {
      file: { weight: 'heavy', why: ['mesh'], meshPoints: 90_000, triangles: null, pictureSide: null, pictureBytes: null },
      items: []
    }
    const inspected = await inspectPackageFile(file, {
      measure: async (fh, entries, items) => {
        const bytesRead = await fh.read(new Uint8Array(4), 0, 4)
        seen.push({ entries: entries.length, items: items.length, bytesRead })
        return answer
      }
    })
    expect(seen).toEqual([{ entries: 2, items: inspected.items.length, bytesRead: 4 }])
    expect(inspected.perf).toBe(answer)
    expect(inspected.read).toBe('ok')

    // A throw in measuring never fails the inspection.
    const thrown = await inspectPackageFile(file, {
      measure: async () => {
        throw new Error('bad prefix')
      }
    })
    expect(thrown.perf).toBeNull()
    expect(thrown.read).toBe('ok')

    // A file that is not a package is never measured.
    const junk = join(dir, 'junk.package')
    await writeFile(junk, new Uint8Array([1, 2, 3, 4]))
    let calls = 0
    const junkInspected = await inspectPackageFile(junk, {
      measure: async () => {
        calls += 1
        return null
      }
    })
    expect(calls).toBe(0)
    expect(junkInspected.perf).toBeNull()
  })

  it('deduplicates aliased English STBL ranges, rejects overlapping STBL ranges, and caps decoded STBL count', async () => {
    const dir = await makeTempDir('cc-stbl-cap-')
    const nameHash = 0x12345678
    const enStbl = buildTestStbl([{ key: nameHash, text: 'Aliased Lamp' }])
    const itemInst = 0x00000001000000a1n
    const donor = shippedDonorProfile('lamp')
    const cobj = encodeCobj({
      config: donor.cobj,
      nameHash,
      descriptionHash: 0,
      price: 50,
      catalogGroup: itemInst,
      colors: [0xffeeddcc],
      swatchColorsSortPriority: 0
    })

    // Build a DBPF with 120 distinct English STBL index entries ALL pointing at the exact same stored byte range.
    const stblCount = 120
    const totalEntries = stblCount + 1
    const stblOffset = 96
    const cobjOffset = stblOffset + enStbl.byteLength
    const indexOffset = cobjOffset + cobj.byteLength
    const indexSize = 4 + totalEntries * 32
    const aliasedBuf = new Uint8Array(indexOffset + indexSize)
    aliasedBuf.set([0x44, 0x42, 0x50, 0x46], 0)
    const hdr = new DataView(aliasedBuf.buffer)
    hdr.setUint32(4, 2, true)
    hdr.setUint32(8, 1, true)
    hdr.setUint32(36, totalEntries, true)
    hdr.setUint32(40, indexOffset, true)
    hdr.setUint32(44, indexSize, true)
    hdr.setBigUint64(64, BigInt(indexOffset), true)
    aliasedBuf.set(enStbl, stblOffset)
    aliasedBuf.set(cobj, cobjOffset)
    const idxView = new DataView(aliasedBuf.buffer, indexOffset, indexSize)
    idxView.setUint32(0, 0, true)
    let pos = 4
    for (let i = 0; i < stblCount; i += 1) {
      idxView.setUint32(pos, CC_TYPES.STBL, true)
      idxView.setUint32(pos + 4, 0x80000000, true)
      idxView.setUint32(pos + 8, 0x00000000, true)
      idxView.setUint32(pos + 12, i + 1, true)
      idxView.setUint32(pos + 16, stblOffset, true)
      idxView.setUint32(pos + 20, enStbl.byteLength | 0x80000000, true)
      idxView.setUint32(pos + 24, enStbl.byteLength, true)
      idxView.setUint16(pos + 28, CC_COMPRESSION.NONE, true)
      idxView.setUint16(pos + 30, 1, true)
      pos += 32
    }
    idxView.setUint32(pos, CC_TYPES.COBJ, true)
    idxView.setUint32(pos + 4, 0, true)
    idxView.setUint32(pos + 8, Number((itemInst >> 32n) & 0xffffffffn), true)
    idxView.setUint32(pos + 12, Number(itemInst & 0xffffffffn), true)
    idxView.setUint32(pos + 16, cobjOffset, true)
    idxView.setUint32(pos + 20, cobj.byteLength | 0x80000000, true)
    idxView.setUint32(pos + 24, cobj.byteLength, true)
    idxView.setUint16(pos + 28, CC_COMPRESSION.NONE, true)
    idxView.setUint16(pos + 30, 1, true)

    const aliasedPath = join(dir, 'aliased-stbl.package')
    await writeFile(aliasedPath, aliasedBuf)
    const aliasedInspected = await inspectPackageFile(aliasedPath)
    expect(aliasedInspected.read).toBe('ok')
    expect(aliasedInspected.items[0]?.name).toBe('Aliased Lamp')
    expect(aliasedInspected.itemsTruncated).toBe(true)

    // Overlapping (partially intersecting) STBL ranges must be rejected and mark itemsTruncated.
    const overlapBuf = new Uint8Array(aliasedBuf.byteLength)
    overlapBuf.set(aliasedBuf)
    const ovIdx = new DataView(overlapBuf.buffer, indexOffset, indexSize)
    // Shift second STBL entry by +1 byte so it partially overlaps the first STBL range.
    ovIdx.setUint32(4 + 32 + 16, stblOffset + 1, true)
    ovIdx.setUint32(4 + 32 + 20, (enStbl.byteLength - 1) | 0x80000000, true)
    ovIdx.setUint32(4 + 32 + 24, enStbl.byteLength - 1, true)
    const overlapPath = join(dir, 'overlap-stbl.package')
    await writeFile(overlapPath, overlapBuf)
    const overlapInspected = await inspectPackageFile(overlapPath)
    expect(overlapInspected.itemsTruncated).toBe(true)

    // Distinct non-overlapping STBL resources past maxStblResources are capped and mark itemsTruncated.
    const manyStbls = Array.from({ length: 5 }, (_, i) => ({
      type: CC_TYPES.STBL,
      group: 0x80000000,
      instance: BigInt(i + 1),
      rawBytes: buildTestStbl([{ key: 0x100 + i, text: `Name ${i}` }])
    }))
    const cappedPath = join(dir, 'many-stbl.package')
    await writeFile(cappedPath, buildDbpf(manyStbls))
    expect((await inspectPackageFile(cappedPath, { maxStblResources: 5 })).itemsTruncated).toBe(false)
    expect((await inspectPackageFile(cappedPath, { maxStblResources: 2 })).itemsTruncated).toBe(true)
  })
})
