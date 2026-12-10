// @vitest-environment node
// PR 3 tests for protobuf wire walker and read-only Tray/ scanner (docs/plan/v0.8.0-cc-inspector.md §4.5).
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadTrayThumbnail, scanTrayFolder, walkProtobufWire } from './index.ts'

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

function encodeVarint(value: bigint): number[] {
  let v = BigInt.asUintN(64, value)
  const out: number[] = []
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n))
    v >>= 7n
  }
  out.push(Number(v))
  return out
}

function fieldVarint(field: number, val: bigint): Uint8Array {
  return new Uint8Array([...encodeVarint(BigInt((field << 3) | 0)), ...encodeVarint(val)])
}

function fieldFixed64(field: number, val: bigint): Uint8Array {
  const tag = encodeVarint(BigInt((field << 3) | 1))
  const out = new Uint8Array(tag.length + 8)
  out.set(tag, 0)
  new DataView(out.buffer).setBigUint64(tag.length, val, true)
  return out
}

function fieldBytes(field: number, payload: Uint8Array): Uint8Array {
  const tag = encodeVarint(BigInt((field << 3) | 2))
  const len = encodeVarint(BigInt(payload.byteLength))
  const out = new Uint8Array(tag.length + len.length + payload.byteLength)
  out.set(tag, 0)
  out.set(len, tag.length)
  out.set(payload, tag.length + len.length)
  return out
}

function fieldFixed32(field: number, val: number): Uint8Array {
  const tag = encodeVarint(BigInt((field << 3) | 5))
  const out = new Uint8Array(tag.length + 4)
  out.set(tag, 0)
  new DataView(out.buffer).setUint32(tag.length, val >>> 0, true)
  return out
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((s, c) => s + c.byteLength, 0)
  const out = new Uint8Array(total)
  let pos = 0
  for (const c of chunks) {
    out.set(c, pos)
    pos += c.byteLength
  }
  return out
}

function minimalJpeg(): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x20, 0x00, 0x20, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    0x00, 0xff, 0xd9
  ])
}

describe('walkProtobufWire (§4.5)', () => {
  it('collects >32-bit candidates from varint, fixed64, nested messages, packed varints, and packed fixed64, plus top strings', () => {
    const id1 = 0x1000000100000001n
    const id2 = 0x1000000200000002n
    const id3 = 0x1000000300000003n
    const id4 = 0x1000000400000004n
    const id5 = 0x1000000500000005n

    const nested = fieldVarint(2, id3)
    const packedVarints = new Uint8Array([...encodeVarint(id4), ...encodeVarint(42n)])
    const packedFixed = new Uint8Array(8)
    new DataView(packedFixed.buffer).setBigUint64(0, id5, true)

    const msg = concatBytes(
      fieldVarint(1, 0xffffffffn), // <= 32-bit, must NOT be collected
      fieldVarint(2, id1),
      fieldFixed64(4, id2),
      fieldFixed32(5, 0x12345678),
      fieldBytes(3, Buffer.from('Sunny Household')),
      fieldBytes(6, nested),
      fieldBytes(7, packedVarints),
      fieldBytes(8, packedFixed)
    )

    const res = walkProtobufWire(msg)
    expect(res.status).toBe('ok')
    expect(res.hitCap).toBe(false)
    expect(res.topStrings.get(3)).toBe('Sunny Household')
    expect(res.candidates.has(0xffffffffn)).toBe(false)
    expect(res.candidates.has(id1)).toBe(true)
    expect(res.candidates.has(id2)).toBe(true)
    expect(res.candidates.has(id3)).toBe(true)
    expect(res.candidates.has(id4)).toBe(true)
    expect(res.candidates.has(id5)).toBe(true)
  })

  it('marks truncated, unknown-wire-type, overlong-varint, and value-capped inputs as partial without throwing', () => {
    // Empty buffer -> partial
    expect(walkProtobufWire(new Uint8Array(0)).status).toBe('partial')
    // Unknown wire type 3 (start group)
    expect(walkProtobufWire(new Uint8Array([(1 << 3) | 3])).status).toBe('partial')
    // Overlong varint (>10 bytes)
    expect(walkProtobufWire(new Uint8Array([0x08, ...new Array<number>(11).fill(0x80)])).status).toBe('partial')
    // Truncated length-delimited payload
    expect(walkProtobufWire(new Uint8Array([(1 << 3) | 2, 10, 1, 2])).status).toBe('partial')

    // maxValues cap: at cap passes, one past sets hitCap & partial
    const two = concatBytes(fieldVarint(1, 0x1000000100000001n), fieldVarint(2, 0x1000000100000002n))
    expect(walkProtobufWire(two, { maxValues: 2 }).status).toBe('ok')
    const capped = walkProtobufWire(two, { maxValues: 1 })
    expect(capped.status).toBe('partial')
    expect(capped.hitCap).toBe(true)
    expect(capped.candidates.size).toBe(1)

    // Deep nesting past maxDepth stays safe and never overflows the call stack.
    // Include a fixed32 field (odd total length with high bytes) so only nested-message walking could decode it.
    let deep: Uint8Array = concatBytes(fieldFixed64(1, 0x2000000100000001n), fieldFixed32(2, 0xffffffff))
    for (let i = 0; i < 20; i += 1) deep = fieldBytes(1, deep)
    const deepRes = walkProtobufWire(deep, { maxDepth: 4 })
    expect(deepRes.status).toBe('ok')
    expect(deepRes.candidates.has(0x2000000100000001n)).toBe(false)

    // Overlong top-level string (> maxNameChars after trim) is rejected rather than truncated (§4.5)
    const overlong = fieldBytes(3, Buffer.from('A'.repeat(121)))
    expect(walkProtobufWire(overlong).topStrings.has(3)).toBe(false)
  })

  it('bounds nested packed-varint walks with a global work budget and enforces maxValues incrementally', () => {
    // 16 nested length-delimited wrappers around a 16 KiB zero run (valid packed varints at every level).
    let nestedZeros: Uint8Array = new Uint8Array(16_384)
    for (let i = 0; i < 16; i += 1) {
      nestedZeros = fieldBytes(1, nestedZeros)
    }
    const budgeted = walkProtobufWire(nestedZeros, { maxWorkSteps: 50_000 })
    expect(budgeted.status).toBe('partial')
    expect(budgeted.hitCap).toBe(true)
    expect(budgeted.candidates.size).toBe(0)

    // Packed varints exceeding maxValues stop incrementally without collecting beyond the cap.
    const packedIds: number[] = []
    for (let i = 0; i < 500; i += 1) {
      packedIds.push(...encodeVarint(0x1000000100000000n + BigInt(i)))
    }
    const packedMsg = fieldBytes(7, new Uint8Array(packedIds))
    const capped = walkProtobufWire(packedMsg, { maxValues: 10 })
    expect(capped.status).toBe('partial')
    expect(capped.hitCap).toBe(true)
    expect(capped.candidates.size).toBe(10)
  })
})

describe('scanTrayFolder & loadTrayThumbnail (§4.5, §4.4)', () => {
  it('groups household/lot/room sets, orders thumbnails (.hhi then sorted .sgi), skips symlinks & non-data sets, and respects caps', async () => {
    const root = await makeTempDir('cc-tray-')
    const trayDir = join(root, 'Tray')
    await mkdir(trayDir, { recursive: true })

    const hhInst = '0x0001020304050001'
    const lotInst = '0x0001020304050002'
    const orphanInst = '0x0001020304050009'
    const hhRef = 0x1000000100000001n
    const lotRef = 0x1000000200000001n

    // Household with .trayitem, .householdbinary, .hhi, and two .sgi thumbnails
    await writeFile(
      join(trayDir, `0x00000001!${hhInst}.trayitem`),
      concatBytes(fieldBytes(3, Buffer.from('Heart ♡ Family')), fieldBytes(27, Buffer.from('CreatorOne')))
    )
    await writeFile(join(trayDir, `0x00000001!${hhInst}.householdbinary`), fieldVarint(10, hhRef))
    const thumbWithHeader = concatBytes(new Uint8Array(24), minimalJpeg())
    await writeFile(join(trayDir, `0x00000001!${hhInst}.hhi`), thumbWithHeader)
    await writeFile(join(trayDir, `0x00000012!${hhInst}.sgi`), thumbWithHeader)
    await writeFile(join(trayDir, `0x00000011!${hhInst}.sgi`), thumbWithHeader)

    // Lot with .blueprint
    await writeFile(join(trayDir, `0x00000002!${lotInst}.blueprint`), fieldVarint(10, lotRef))

    // Orphan .trayitem with no data file -> dropped
    await writeFile(join(trayDir, `0x00000001!${orphanInst}.trayitem`), fieldBytes(3, Buffer.from('Orphan')))

    // Symlink inside Tray -> skipped & counted
    const outside = join(root, 'outside.bin')
    await writeFile(outside, fieldVarint(1, 0x1000000900000009n))
    await symlink(outside, join(trayDir, '0x00000003!0x0001020304050005.room'))

    const scanned = await scanTrayFolder(root)
    expect(scanned.status).toBe('ok')
    expect(scanned.truncated).toBe(false)
    expect(scanned.skipped).toBe(1)
    expect(scanned.items).toHaveLength(2)

    const hh = scanned.items.find((i) => i.kind === 'household')!
    expect(hh.title).toBe('Heart ♡ Family')
    expect(hh.creator).toBe('CreatorOne')
    expect(hh.read).toBe('ok')
    expect(hh.candidates.has(hhRef)).toBe(true)
    expect(hh.thumbPaths).toHaveLength(3)
    expect(hh.thumbPaths[0]!.endsWith('.hhi')).toBe(true)
    expect(hh.thumbPaths[1]!.includes('0x00000011')).toBe(true)
    expect(hh.thumbPaths[2]!.includes('0x00000012')).toBe(true)

    const thumbUrl = await loadTrayThumbnail(hh.thumbPaths[0]!)
    expect(thumbUrl?.startsWith('data:image/jpeg;base64,')).toBe(true)
    // Symlink thumbnail is refused
    expect(await loadTrayThumbnail(join(trayDir, '0x00000003!0x0001020304050005.room'))).toBeNull()

    // Cap enforcement: maxTrayItems = 1 sets truncated = true
    const capped = await scanTrayFolder(root, { maxTrayItems: 1 })
    expect(capped.truncated).toBe(true)
    expect(capped.items.length).toBeLessThanOrEqual(1)

    // Pre-aborted scan returns status: 'unreadable' (never 'ok')
    const ac = new AbortController()
    ac.abort()
    const aborted = await scanTrayFolder(root, { signal: ac.signal })
    expect(aborted.status).toBe('unreadable')
  })

  it('decodes live 1.130 framed .trayitem (8-byte hdr, field 4/7), .householdbinary (16-byte hdr + trailer + packed fixed64 EA CASPs), XOR .hhi/.sgi, multi-.hhi, and Sim-ID-linked .sgi', async () => {
    const root = await makeTempDir('cc-tray-1130-')
    const trayDir = join(root, 'Tray')
    await mkdir(trayDir, { recursive: true })

    const hhInstHex = '0x002416b81ad4001a'
    const simInstBig = 0x0c2416b81ad4001bn
    const simInstHex = '0x0c2416b81ad4001b'

    // 1. Framed .trayitem: 8-byte header [u32 0, u32 bodyLen], field 3 = 16 zero bytes, field 4 = title, field 7 = creator, nested Sim ID
    const trayMetaBody = concatBytes(
      fieldVarint(1, 0x002416b81ad4001an),
      fieldBytes(3, new Uint8Array(16)), // 16 zero bytes like live 1.130
      fieldBytes(4, Buffer.from('Brenner')),
      fieldBytes(7, Buffer.from('firehot44s')),
      fieldBytes(10, fieldBytes(2, fieldBytes(2, fieldVarint(5, simInstBig))))
    )
    const trayMetaHdr = new Uint8Array(8)
    new DataView(trayMetaHdr.buffer).setUint32(0, 0, true)
    new DataView(trayMetaHdr.buffer).setUint32(4, trayMetaBody.byteLength, true)
    await writeFile(join(trayDir, `0x00000001!${hhInstHex}.trayitem`), concatBytes(trayMetaHdr, trayMetaBody))

    // 2. Framed .householdbinary: 16-byte header [2, total-4, 0, bodyLen] + protobuf + 5-byte trailer
    //    Includes packed fixed64 EA CASP IDs <= 0xFFFFFFFF at measured path 1.6.21.1.5.1,
    //    plus 1,000 unrelated 32-bit numbers at a non-outfit path (which must NOT enter eaCandidates).
    const eaCaspPacked = new Uint8Array(24)
    const pv = new DataView(eaCaspPacked.buffer)
    pv.setBigUint64(0, 0x0001f416n, true)
    pv.setBigUint64(8, 0x00024237n, true)
    pv.setBigUint64(16, 0x00069ca3n, true)
    const randomNoise = new Uint8Array(1000 * 8)
    const nv = new DataView(randomNoise.buffer)
    for (let i = 0; i < 1000; i += 1) {
      nv.setBigUint64(i * 8, BigInt(0x10000 + i), true)
    }
    const hhProto = concatBytes(
      fieldBytes(
        1,
        fieldBytes(
          6,
          concatBytes(
            fieldFixed64(1, simInstBig),
            fieldBytes(18, fieldBytes(2, randomNoise)), // unrelated nested path -> must be ignored
            fieldBytes(21, fieldBytes(1, fieldBytes(5, fieldBytes(1, eaCaspPacked)))),
            fieldBytes(28, fieldBytes(5, fieldBytes(1, fieldVarint(1, 0x00001b41n)))) // measured 1.6.28.5.1.1 base CASP path
          )
        )
      ),
      fieldVarint(3, simInstBig)
    )
    const trailer = new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05])
    const hhHdr = new Uint8Array(16)
    const hv = new DataView(hhHdr.buffer)
    hv.setUint32(0, 2, true)
    hv.setUint32(4, 12 + hhProto.byteLength + trailer.byteLength, true)
    hv.setUint32(8, 0, true)
    hv.setUint32(12, hhProto.byteLength, true)
    await writeFile(
      join(trayDir, `0x00000000!${hhInstHex}.householdbinary`),
      concatBytes(hhHdr, hhProto, trailer)
    )

    // 3. XOR-obfuscated .hhi (two sizes) + standalone .sgi keyed by Sim ID
    const xorKey = [0x41, 0x25, 0xe6, 0xcd, 0x47, 0xba, 0xb2, 0x1a]
    const makeXorThumb = (extraPadBytes: number): Uint8Array => {
      const jpg = minimalJpeg()
      const plain = concatBytes(jpg, new Uint8Array(extraPadBytes)) // trailing 0-padding after FFD9
      const masked = new Uint8Array(plain.byteLength)
      for (let i = 0; i < plain.byteLength; i += 1) {
        masked[i] = plain[i]! ^ xorKey[i % 8]!
      }
      const hdr = new Uint8Array(24)
      const tv = new DataView(hdr.buffer)
      tv.setUint32(0, masked.byteLength, true)
      tv.setUint32(4, 0, true)
      hdr.set([0x8e, 0xfc, 0x24, 0x48, 0x9b, 0x78, 0x0e, 0x3c], 8)
      tv.setUint32(16, 2, true)
      tv.setUint32(20, 0, true)
      return concatBytes(hdr, masked)
    }

    await writeFile(join(trayDir, `0x29ee4102!${hhInstHex}.hhi`), makeXorThumb(4)) // smaller
    await writeFile(join(trayDir, `0x29ee4103!${hhInstHex}.hhi`), makeXorThumb(20)) // larger -> preferred first
    await writeFile(join(trayDir, `0x00000013!${simInstHex}.sgi`), makeXorThumb(8)) // linked via Sim ID!

    const scanned = await scanTrayFolder(root)
    expect(scanned.status).toBe('ok')
    expect(scanned.items).toHaveLength(1)
    const hh = scanned.items[0]!
    expect(hh.read).toBe('ok')
    expect(hh.title).toBe('Brenner')
    expect(hh.creator).toBe('firehot44s')
    expect(hh.candidates.has(simInstBig)).toBe(true)
    expect(hh.eaCandidates?.size).toBe(4)
    expect(hh.eaCandidates?.has(0x0001f416n)).toBe(true)
    expect(hh.eaCandidates?.has(0x00024237n)).toBe(true)
    expect(hh.eaCandidates?.has(0x00069ca3n)).toBe(true)
    expect(hh.eaCandidates?.has(0x00001b41n)).toBe(true)
    expect(hh.eaCandidates?.has(0x10000n)).toBe(false)

    // eaCandidates hitting maxValues fails closed (status: 'partial', hitCap: true)
    const eaCapped = walkProtobufWire(hhProto, { maxValues: 2 })
    expect(eaCapped.status).toBe('partial')
    expect(eaCapped.hitCap).toBe(true)
    // All 3 thumbnails attached: larger .hhi first, then smaller .hhi, then Sim-ID-linked .sgi
    expect(hh.thumbPaths).toHaveLength(3)
    expect(hh.thumbPaths[0]!.includes('0x29ee4103')).toBe(true)
    expect(hh.thumbPaths[1]!.includes('0x29ee4102')).toBe(true)
    expect(hh.thumbPaths[2]!.includes(simInstHex)).toBe(true)

    for (const tp of hh.thumbPaths) {
      const url = await loadTrayThumbnail(tp)
      expect(url?.startsWith('data:image/jpeg;base64,')).toBe(true)
    }
  })
})
