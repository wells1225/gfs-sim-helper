import { describe, expect, it } from 'vitest'
import { TOWNIE_CAPS } from '../../../shared/ccv2.ts'
import { writeCasp, type CaspInput } from '../../../../scripts/fixtures/resources.ts'
import type { EaCheck, TownieFlagTable } from '../engine-api.ts'
import { fileFacts, readRawPackage, rulesByVersion, walkCaspFlag } from './raw.ts'
import { CASP, RLE2, ZLIB, buildCasp, buildPackage, zlibStored, type TestEntry } from './test-package.ts'

const TABLE: TownieFlagTable = [
  { version: 0x2f, flagOffsetAfterName: 14, clearMask: 0x04 },
  { version: 0x2e, flagOffsetAfterName: 10, clearMask: 0x40 }
]
const NO_EA: EaCheck = { state: 'unavailable' }

function casp(input: Partial<CaspInput> = {}): Uint8Array {
  return new Uint8Array(writeCasp({ name: 'yfTop_Shirt', ...input }).bytes)
}

function caspEntry(instance: bigint, input: Partial<CaspInput> = {}, extra: Partial<TestEntry> = {}): TestEntry {
  return { type: CASP, instance, stored: casp(input), ...extra }
}

function other(instance: bigint, length = 40): TestEntry {
  return { type: RLE2, instance, stored: new Uint8Array(length).map((_, i) => (i * 3 + 1) & 0xff) }
}

describe('readRawPackage keeps every field', () => {
  it('keeps keys, offsets, both size fields, the top bit, the field after compression and the index position', () => {
    const pkg = buildPackage({
      entries: [
        { ...other(0x1111_0000_0001n), topBit: false, committed: 0 },
        { ...other(0x1111_0000_0002n, 12), committed: 0xabcd, group: 0x80000001 },
        caspEntry(0x2222_0000_0003n, {}, { compression: 0, gapBefore: 5 })
      ],
      gapBeforeIndex: 3,
      trailing: 7
    })
    const raw = readRawPackage(pkg.bytes)!
    expect(raw).not.toBeNull()
    expect(raw.indexCount).toBe(3)
    expect(raw.indexOffset).toBe(pkg.indexOffset)
    expect(raw.shortIndexOffset).toBe(0)
    expect(raw.longIndexOffset).toBe(pkg.indexOffset)
    expect(raw.constantFlags).toBe(0)
    expect(raw.deletedEntries).toBe(0)
    expect(raw.overlaps).toBe(false)
    expect(raw.entries.map((e) => e.offset)).toEqual(pkg.offsets)
    expect(raw.entries.map((e) => e.offsetAt)).toEqual(pkg.offsetFieldAt)
    expect(raw.entries[0]!.rawStoredSize).toBe(40)
    expect(raw.entries[1]!.rawStoredSize >>> 0).toBe((0x80000000 | 12) >>> 0)
    expect(raw.entries[1]!.storedSize).toBe(12)
    expect(raw.entries.map((e) => e.committed)).toEqual([0, 0xabcd, 1])
    expect(raw.entries[1]!.group).toBe(0x80000001)
    expect(raw.entries[2]!.instance).toBe(0x2222_0000_0003n)
    expect(raw.entries[2]!.type).toBe(CASP)
  })

  it('reads constant index fields and the index before the data', () => {
    const entries = [other(0x7777_0000_0001n), other(0x7777_0000_0002n), other(0x7777_0000_0003n)]
    const pkg = buildPackage({ entries, constantFlags: 0x05, indexFirst: true, position: 'short' })
    const raw = readRawPackage(pkg.bytes)!
    expect(raw.constantFlags).toBe(0x05)
    expect(raw.constType).toBe(RLE2)
    expect(raw.constGroup).toBeNull()
    expect(raw.constInstanceHigh).toBe(0x7777)
    expect(raw.indexOffset).toBe(96)
    expect(raw.shortIndexOffset).toBe(96)
    expect(raw.longIndexOffset).toBe(0)
    expect(raw.entries.map((e) => e.instance)).toEqual(entries.map((e) => e.instance))
    expect(raw.entries.map((e) => e.offset)).toEqual(pkg.offsets)
    expect(raw.overlaps).toBe(false)
  })

  it('accepts both position fields when they agree and refuses them when they differ', () => {
    const pkg = buildPackage({ entries: [other(1n)], position: 'both' })
    expect(readRawPackage(pkg.bytes)?.indexOffset).toBe(pkg.indexOffset)
    const bad = pkg.bytes.slice()
    new DataView(bad.buffer).setUint32(40, pkg.indexOffset - 4, true)
    expect(readRawPackage(bad)).toBeNull()
  })

  it('counts deleted entries', () => {
    const pkg = buildPackage({ entries: [other(1n), { ...other(2n), compression: 0xffe0 }, other(3n)] })
    const raw = readRawPackage(pkg.bytes)!
    expect(raw.deletedEntries).toBe(1)
    expect(raw.entries[1]!.deleted).toBe(true)
    expect(raw.entries).toHaveLength(3)
  })

  it('finds overlapping ranges, ranges over the header or index, and ranges past the end', () => {
    const base = buildPackage({ entries: [other(1n), other(2n), other(3n, 0)], trailing: 8 })
    expect(readRawPackage(base.bytes)!.overlaps).toBe(false)
    const withOffset = (entry: number, offset: number, size?: number): Uint8Array => {
      const bytes = base.bytes.slice()
      const view = new DataView(bytes.buffer)
      view.setUint32(base.offsetFieldAt[entry]!, offset, true)
      if (size !== undefined) view.setUint32(base.offsetFieldAt[entry]! + 4, (size | 0x80000000) >>> 0, true)
      return bytes
    }
    expect(readRawPackage(withOffset(1, base.offsets[0]! + 10))!.overlaps).toBe(true) // two data ranges
    expect(readRawPackage(withOffset(0, 50))!.overlaps).toBe(true) // the header
    expect(readRawPackage(withOffset(1, base.indexOffset - 10))!.overlaps).toBe(true) // the index
    expect(readRawPackage(withOffset(1, base.bytes.byteLength - 10))!.overlaps).toBe(true) // past the end
    expect(readRawPackage(withOffset(2, base.offsets[0]! + 3))!.overlaps).toBe(true) // empty entry inside a range
    expect(readRawPackage(withOffset(2, base.offsets[1]!))!.overlaps).toBe(false) // empty entry at a range start
    expect(readRawPackage(withOffset(2, base.bytes.byteLength))!.overlaps).toBe(false) // empty entry at the end
    expect(readRawPackage(withOffset(2, base.bytes.byteLength + 1))!.overlaps).toBe(true)
  })

  it('answers null for a header or index it cannot trust', () => {
    const pkg = buildPackage({ entries: [other(1n)] })
    const mutate = (fn: (view: DataView, bytes: Uint8Array) => void): Uint8Array => {
      const bytes = pkg.bytes.slice()
      fn(new DataView(bytes.buffer), bytes)
      return bytes
    }
    expect(readRawPackage(pkg.bytes.subarray(0, 95))).toBeNull()
    expect(readRawPackage(mutate((_, b) => (b[0] = 0x45)))).toBeNull()
    expect(readRawPackage(mutate((v) => v.setUint32(8, 0, true)))).toBeNull()
    expect(readRawPackage(mutate((v) => v.setUint32(44, 40, true)))).toBeNull()
    expect(readRawPackage(mutate((v) => v.setUint32(pkg.indexOffset, 0x08, true)))).toBeNull()
    expect(readRawPackage(mutate((v) => v.setBigUint64(64, 10n, true)))).toBeNull()
    expect(readRawPackage(mutate((v) => v.setBigUint64(64, BigInt(pkg.bytes.byteLength), true)))).toBeNull()
    expect(readRawPackage(mutate((v) => v.setBigUint64(64, 1n << 60n, true)))).toBeNull()
    expect(readRawPackage(null as never)).toBeNull()
  })

  it('reads a view into a larger buffer at its own offset', () => {
    const pkg = buildPackage({ entries: [other(1n)] })
    const big = new Uint8Array(pkg.bytes.byteLength + 20)
    big.set(pkg.bytes, 10)
    expect(readRawPackage(big.subarray(10, 10 + pkg.bytes.byteLength))?.entries[0]?.offset).toBe(pkg.offsets[0])
  })
})

describe('the strict flag walk', () => {
  const rules = rulesByVersion(TABLE)

  it('the engine tests\' CAS part builder writes what the fixture builder writes', () => {
    for (const input of [{ name: 'Hat' }, { name: 'yfTop_Shirt', version: 0x2e, flagOffsetAfterName: 10, flagByte: 0xc4, bytesAfterFlag: 3, presetCount: 2 }]) {
      const fixture = writeCasp(input)
      const local = buildCasp(input)
      expect(local.bytes).toEqual(new Uint8Array(fixture.bytes))
      expect(local.layout).toEqual(fixture.layout)
    }
  })

  it('finds the flag byte for each test-table version', () => {
    const a = writeCasp({ name: 'Hat', version: 0x2f, flagByte: 0x44 })
    expect(walkCaspFlag(new Uint8Array(a.bytes), rules)?.flagAt).toBe(a.layout.flagAt)
    const b = writeCasp({ name: 'Hat', version: 0x2e, flagOffsetAfterName: 10, flagByte: 0x40 })
    expect(walkCaspFlag(new Uint8Array(b.bytes), rules)).toEqual({ version: 0x2e, tableAt: b.layout.tableAt, flagAt: b.layout.flagAt })
  })

  it('gives null for an unknown version, presets, a short name field, an offset at or past the key table', () => {
    expect(walkCaspFlag(casp({ version: 0x30 }), rules)).toBeNull()
    expect(walkCaspFlag(casp({ presetCount: 1 }), rules)).toBeNull()
    expect(walkCaspFlag(casp({ presetCount: 0, presetBytes: 4 }), rules)).toBeNull()
    // The name's length runs past the key table.
    const longName = casp({ bytesAfterFlag: 0, flagOffsetAfterName: 14 })
    longName[12] = 120
    expect(walkCaspFlag(longName, rules)).toBeNull()
    // An odd name length.
    const odd = casp()
    odd[12] = odd[12]! - 1
    expect(walkCaspFlag(odd, rules)).toBeNull()
    // The flag byte would be the key table's count byte, or past it.
    expect(walkCaspFlag(casp({ bytesAfterFlag: 0, flagOffsetAfterName: 13 }), rulesByVersion([{ version: 0x2f, flagOffsetAfterName: 14, clearMask: 4 }]))).toBeNull()
    expect(walkCaspFlag(casp({ bytesAfterFlag: 0 }), rulesByVersion([{ version: 0x2f, flagOffsetAfterName: 15, clearMask: 4 }]))).toBeNull()
    expect(walkCaspFlag(casp({ bytesAfterFlag: 0 }), rules)).not.toBeNull()
  })

  it('gives null for a truncated part and one decodeCaspMeta does not read in full', () => {
    const whole = casp()
    expect(walkCaspFlag(whole.subarray(0, whole.byteLength - 1), rules)).toBeNull()
    expect(walkCaspFlag(whole.subarray(0, 11), rules)).toBeNull()
    expect(walkCaspFlag(casp({ keys: [{ type: 0x12345678, group: 0, instance: 1n }] }), rules)).toBeNull()
    expect(walkCaspFlag(whole, null)).toBeNull()
  })

  it('treats a table with a bad rule as no table', () => {
    for (const bad of [
      [{ version: 0x2f, flagOffsetAfterName: 14, clearMask: 0 }],
      [{ version: 0x2f, flagOffsetAfterName: 14, clearMask: 0x100 }],
      [{ version: -1, flagOffsetAfterName: 14, clearMask: 4 }],
      [{ version: 0x2f, flagOffsetAfterName: 1.5, clearMask: 4 }],
      [TABLE[0]!, TABLE[0]!],
      [null],
      'not a table'
    ]) {
      expect(rulesByVersion(bad)).toBeNull()
    }
    expect(rulesByVersion([])?.size).toBe(0)
  })
})

describe('fileFacts', () => {
  it('answers every CAS part with its read, compression, sizes, flag byte and EA answer', () => {
    const zipped = casp({ flagByte: 0x40 })
    const pkg = buildPackage({
      entries: [
        other(1n),
        caspEntry(0x10n, { flagByte: 0x44 }),
        { type: CASP, instance: 0x11n, stored: zlibStored(zipped), memSize: zipped.byteLength, compression: ZLIB },
        caspEntry(0x12n, { version: 0x30 }),
        { type: CASP, instance: 0x13n, stored: casp(), compression: 0xffff },
        caspEntry(0x14n, { keys: [{ type: 0x12345678, group: 0, instance: 1n }] })
      ]
    })
    const ea: EaCheck = { state: 'complete', has: (type, instance) => type === CASP && instance === 0x11n }
    const facts = fileFacts(pkg.bytes, ea, TABLE)
    expect(facts.header).toBe('ok')
    expect(facts.indexEntries).toBe(6)
    expect(facts.eaIndex).toBe('complete')
    expect(facts.casp).toEqual([
      { version: 0x2f, read: 'full', compression: 0, storedBytes: casp().byteLength, memBytes: casp().byteLength, flagByte: 0x44, inEaIndex: false },
      { version: 0x2f, read: 'full', compression: ZLIB, storedBytes: zlibStored(zipped).byteLength, memBytes: zipped.byteLength, flagByte: 0x40, inEaIndex: true },
      { version: 0x30, read: 'full', compression: 0, storedBytes: casp().byteLength, memBytes: casp().byteLength, flagByte: null, inEaIndex: false },
      { version: 0, read: 'partial', compression: 0xffff, storedBytes: casp().byteLength, memBytes: casp().byteLength, flagByte: null, inEaIndex: false },
      expect.objectContaining({ version: 0x2f, read: 'partial', flagByte: null })
    ])
  })

  it('answers partial for a size mismatch, a broken stream and a stream that inflates past the cap', () => {
    const part = casp()
    const bomb = zlibStored(new Uint8Array(TOWNIE_CAPS.maxCaspBytes + 1))
    const pkg = buildPackage({
      entries: [
        { type: CASP, instance: 1n, stored: part, memSize: part.byteLength + 1 },
        { type: CASP, instance: 2n, stored: zlibStored(part), memSize: part.byteLength + 1, compression: ZLIB },
        { type: CASP, instance: 3n, stored: zlibStored(part).subarray(0, 10), memSize: part.byteLength, compression: ZLIB },
        { type: CASP, instance: 4n, stored: bomb, memSize: part.byteLength, compression: ZLIB },
        { type: CASP, instance: 5n, stored: bomb, memSize: TOWNIE_CAPS.maxCaspBytes + 1, compression: ZLIB }
      ]
    })
    const facts = fileFacts(pkg.bytes, NO_EA, TABLE)
    expect(facts.casp.map((c) => [c.read, c.flagByte, c.inEaIndex])).toEqual(Array(5).fill(['partial', null, null]))
  })

  it('answers the EA index as unavailable, and an EA check that throws or answers oddly as unknown', () => {
    const pkg = buildPackage({ entries: [caspEntry(1n), caspEntry(2n)] })
    expect(fileFacts(pkg.bytes, NO_EA, TABLE).eaIndex).toBe('unavailable')
    let calls = 0
    const odd: EaCheck = {
      state: 'complete',
      has: () => {
        calls += 1
        if (calls === 1) throw new Error('boom')
        return 'yes' as never
      }
    }
    const facts = fileFacts(pkg.bytes, odd, TABLE)
    expect(facts.casp.map((c) => c.inEaIndex)).toEqual([null, null])
  })

  it('reports header bad, deleted entries and overlaps without throwing', () => {
    expect(fileFacts(new Uint8Array(64), NO_EA, TABLE)).toEqual({
      header: 'bad', indexEntries: 0, deletedEntries: 0, overlaps: false, casp: [], eaIndex: 'unavailable'
    })
    const pkg = buildPackage({ entries: [caspEntry(1n), { ...other(2n), compression: 0xffe0 }] })
    expect(fileFacts(pkg.bytes, NO_EA, TABLE)).toMatchObject({ header: 'ok', deletedEntries: 1, overlaps: false })
    expect(fileFacts(undefined as never, null as never, null as never).header).toBe('bad')
    const noCas = fileFacts(buildPackage({ entries: [other(1n)] }).bytes, NO_EA, TABLE)
    expect(noCas.casp).toEqual([])
  })

  it('lists parts past the per-file cap without decompressing them', () => {
    const part = casp()
    const count = TOWNIE_CAPS.maxCaspPerPackage + 2
    const entries: TestEntry[] = Array.from({ length: count }, (_, i) => ({ type: CASP, instance: BigInt(i + 1), stored: part }))
    const facts = fileFacts(buildPackage({ entries }).bytes, NO_EA, TABLE)
    expect(facts.casp).toHaveLength(count)
    expect(facts.casp[0]!.read).toBe('full')
    expect(facts.casp[count - 1]!.read).toBe('partial')
  })

  it('reads no entry of an index past the entry cap, and keeps the count honest', () => {
    const count = TOWNIE_CAPS.maxIndexEntries + 1
    const entries: TestEntry[] = Array.from({ length: count }, (_, i) => ({ type: CASP, instance: BigInt(i + 1), stored: new Uint8Array(0) }))
    const bytes = buildPackage({ entries, headerNoise: false }).bytes
    const facts = fileFacts(bytes, NO_EA, TABLE)
    expect(facts).toMatchObject({ header: 'ok', indexEntries: count, casp: [] })
    expect(readRawPackage(bytes)?.entries).toEqual([])
  })

  it('does not change its input', () => {
    const pkg = buildPackage({ entries: [caspEntry(1n)] })
    const before = pkg.bytes.slice()
    fileFacts(pkg.bytes, NO_EA, TABLE)
    expect(pkg.bytes).toEqual(before)
  })
})
