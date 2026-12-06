import { inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { TOWNIE_CAPS } from '../../../shared/ccv2.ts'
import { patchPackage } from './patch.ts'
import { CASP, RLE2, ZLIB, buildPackage, zlibStored } from './test-package.ts'
import {
  ALL_SCENARIOS,
  INDEX_FIRST,
  SEVERAL,
  TEST_TABLE,
  UNCOMPRESSED,
  ZLIB_LARGER,
  ZLIB_SMALLER,
  buildScenario,
  caspPayload,
  needsChange,
  type PartSpec,
  type Scenario
} from './test-scenarios.ts'

function patched(scenario: Scenario): { data: Uint8Array; items: number } {
  const result = patchPackage(buildScenario(scenario, false).bytes, TEST_TABLE)
  if (!result.ok) throw new Error(`${scenario.name}: refused`)
  return result
}

function diffPositions(a: Uint8Array, b: Uint8Array): number[] {
  const out: number[] = []
  for (let i = 0; i < Math.max(a.byteLength, b.byteLength); i += 1) if (a[i] !== b[i]) out.push(i)
  return out
}

function storedSizeAt(bytes: Uint8Array, at: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset).getUint32(at + 4, true) & 0x7fffffff
}

describe('patchPackage splices', () => {
  it.each(ALL_SCENARIOS.map((s) => [s.name, s] as const))('%s: output is exactly the expected package, byte for byte', (_, scenario) => {
    const original = buildScenario(scenario, false)
    const before = original.bytes.slice()
    const result = patchPackage(original.bytes, TEST_TABLE)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const expected = buildScenario(scenario, true).bytes
    expect(result.data.byteLength).toBe(expected.byteLength)
    expect(diffPositions(result.data, expected)).toEqual([])
    const parts = scenario.parts.filter((p): p is PartSpec => p.kind === 'casp')
    expect(result.items).toBe(parts.filter(needsChange).length)
    expect(original.bytes).toEqual(before) // the input is never changed
  })

  it('uncompressed: exactly one byte changes, by exactly the mask', () => {
    const original = buildScenario(UNCOMPRESSED, false)
    const { data, items } = patched(UNCOMPRESSED)
    const flagAt = original.offsets[1]! + caspPayload(UNCOMPRESSED.parts[1] as PartSpec, false).flagAt
    expect(items).toBe(1)
    expect(diffPositions(original.bytes, data)).toEqual([flagAt])
    expect(original.bytes[flagAt]).toBe(0x44)
    expect(data[flagAt]).toBe(0x40)
  })

  it('zlib-smaller and zlib-larger change the stored size in the intended direction', () => {
    for (const [scenario, sign] of [[ZLIB_SMALLER, -1], [ZLIB_LARGER, 1]] as const) {
      const original = buildScenario(scenario, false)
      const { data } = patched(scenario)
      const delta = data.byteLength - original.bytes.byteLength
      expect(Math.sign(delta), scenario.name).toBe(sign)
      // Breaking the one long match costs about 3 bytes; the zlib-stored original is hundreds of bytes larger.
      expect(Math.abs(delta), `${scenario.name} moved by ${delta}`).toBeGreaterThanOrEqual(2)
      const at = original.offsetFieldAt[1]!
      const movedAt = buildScenario(scenario, true).offsetFieldAt[1]!
      expect(movedAt - at).toBe(delta)
      expect(storedSizeAt(data, movedAt) - storedSizeAt(original.bytes, at)).toBe(delta)
      // The header's index position moved by the same amount (index after the data).
      const view = (b: Uint8Array): bigint => new DataView(b.buffer, b.byteOffset).getBigUint64(64, true)
      expect(Number(view(data) - view(original.bytes))).toBe(delta)
      // Only the long position field changed in the header, and the data before the patched part did not move.
      expect(diffPositions(original.bytes.subarray(0, 96), data.subarray(0, 96)).every((i) => i >= 64 && i < 72)).toBe(true)
      expect(diffPositions(original.bytes.subarray(96, original.offsets[1]!), data.subarray(96, original.offsets[1]!))).toEqual([])
      // The stored part inflates to the original with only the flag bits cleared.
      const part = scenario.parts[1] as PartSpec
      const stored = data.subarray(original.offsets[1]!, original.offsets[1]! + storedSizeAt(data, movedAt))
      expect(new Uint8Array(inflateSync(stored))).toEqual(caspPayload(part, true).bytes)
    }
  })

  it('index before data: the index position fields stay, entries after a resized part move', () => {
    const original = buildScenario(INDEX_FIRST, false)
    const { data } = patched(INDEX_FIRST)
    expect(diffPositions(original.bytes.subarray(0, 96), data.subarray(0, 96))).toEqual([])
    const view = new DataView(data.buffer, data.byteOffset)
    const delta = data.byteLength - original.bytes.byteLength
    expect(delta).toBeLessThan(0)
    expect(view.getUint32(original.offsetFieldAt[0]!, true)).toBe(original.offsets[0])
    expect(view.getUint32(original.offsetFieldAt[1]!, true)).toBe(original.offsets[1]! + delta)
    expect(view.getUint32(original.offsetFieldAt[2]!, true)).toBe(original.offsets[2]! + delta)
  })

  it('several parts: untouched parts and other resources keep their stored bytes', () => {
    const original = buildScenario(SEVERAL, false)
    const expected = buildScenario(SEVERAL, true)
    const { data, items } = patched(SEVERAL)
    expect(items).toBe(3)
    for (const i of [0, 2, 4, 6]) {
      const size = storedSizeAt(original.bytes, original.offsetFieldAt[i]!)
      const at = expected.offsets[i]!
      expect(data.subarray(at, at + size)).toEqual(original.bytes.subarray(original.offsets[i]!, original.offsets[i]! + size))
    }
    // The cleared top bit of part 1 and the field after compression of part 3 are kept.
    const view = new DataView(data.buffer, data.byteOffset)
    expect(view.getUint32(expected.offsetFieldAt[1]! + 4, true) & 0x80000000).toBe(0)
    expect(view.getUint32(expected.offsetFieldAt[5]! + 4, true) & 0x80000000).not.toBe(0)
    expect(view.getUint16(expected.offsetFieldAt[3]! + 14, true)).toBe(0x1234)
  })
})

describe('patchPackage refuses', () => {
  const part = (over: Partial<PartSpec> = {}): PartSpec => ({ kind: 'casp', instance: 9n, casp: {}, storage: 'none', ...over })
  const refuses = (scenario: Scenario): void => {
    expect(patchPackage(buildScenario(scenario, false).bytes, TEST_TABLE), scenario.name).toEqual({ ok: false })
  }

  it('a part stored with RefPack or any other code', () => {
    refuses({ name: 'refpack', parts: [part(), part({ instance: 10n, storage: 0xffff })] })
    refuses({ name: 'streamable', parts: [part({ storage: 0xfffe })] })
  })

  it('a file with nothing to change, or no CAS part at all', () => {
    refuses({ name: 'all off', parts: [part({ casp: { flagByte: 0x40 } }), part({ instance: 10n, casp: { flagByte: 0 }, storage: 'zlib' })] })
    refuses({ name: 'no cas', parts: [{ kind: 'other', instance: 1n, length: 10, storage: 'none' }] })
  })

  it('any part with doubt: unknown version, presets, partial read, past-cap size', () => {
    refuses({ name: 'unknown version', parts: [part(), part({ instance: 10n, casp: { version: 0x31 } })] })
    refuses({ name: 'presets', parts: [part(), part({ instance: 10n, casp: { presetCount: 2 } })] })
    refuses({ name: 'partial', parts: [part(), part({ instance: 10n, casp: { keys: [{ type: 0x1234, group: 0, instance: 1n }] } })] })
    refuses({ name: 'size mismatch', parts: [part(), part({ instance: 10n, entry: { memSize: 3 } })] })
    refuses({ name: 'past the cap', parts: [part(), part({ instance: 10n, storage: 'zlib', entry: { memSize: TOWNIE_CAPS.maxCaspBytes + 1 } })] })
  })

  it('deleted entries and overlapping ranges', () => {
    refuses({ name: 'deleted', parts: [part(), { kind: 'other', instance: 1n, length: 10, storage: 'none', entry: { compression: 0xffe0 } }] })
    const pkg = buildScenario({ name: 'overlap', parts: [part(), part({ instance: 10n })] }, false)
    const bytes = pkg.bytes.slice()
    new DataView(bytes.buffer).setUint32(pkg.offsetFieldAt[1]!, pkg.offsets[0]! + 2, true)
    expect(patchPackage(bytes, TEST_TABLE)).toEqual({ ok: false })
  })

  it('an empty or broken table, a bad header, and garbage', () => {
    const bytes = buildScenario(UNCOMPRESSED, false).bytes
    expect(patchPackage(bytes, [])).toEqual({ ok: false })
    expect(patchPackage(bytes, [TEST_TABLE[0]!, TEST_TABLE[0]!])).toEqual({ ok: false })
    expect(patchPackage(bytes, [{ version: 0x2f, flagOffsetAfterName: 14, clearMask: 0 }])).toEqual({ ok: false })
    expect(patchPackage(bytes.subarray(0, 90), TEST_TABLE)).toEqual({ ok: false })
    expect(patchPackage(null as never, TEST_TABLE)).toEqual({ ok: false })
    expect(patchPackage(bytes, null as never)).toEqual({ ok: false })
  })

  it('an index past the entry cap', () => {
    const count = TOWNIE_CAPS.maxIndexEntries + 1
    const payload = caspPayload(part(), false).bytes
    const entries = Array.from({ length: count }, (_, i) => ({ type: i === 0 ? CASP : RLE2, instance: BigInt(i + 1), stored: i === 0 ? payload : new Uint8Array(0) }))
    expect(patchPackage(buildPackage({ entries }).bytes, TEST_TABLE)).toEqual({ ok: false })
  })

  it('keeps a long-only header long-only and a short-only header short-only', () => {
    const short = patched(SEVERAL).data
    expect(new DataView(short.buffer, short.byteOffset).getBigUint64(64, true)).toBe(0n)
    const long = patched(ZLIB_SMALLER).data
    expect(new DataView(long.buffer, long.byteOffset).getUint32(40, true)).toBe(0)
  })

  it('patches a CAS part whose data sits before an empty entry and keeps that entry at its place', () => {
    const payload = caspPayload(part(), false).bytes
    const original = buildPackage({
      entries: [
        { type: CASP, instance: 1n, stored: zlibStored(payload, { level: 0 }), memSize: payload.byteLength, compression: ZLIB },
        { type: RLE2, instance: 2n, stored: new Uint8Array(0) }
      ]
    })
    const result = patchPackage(original.bytes, TEST_TABLE)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const delta = result.data.byteLength - original.bytes.byteLength
    expect(new DataView(result.data.buffer).getUint32(original.offsetFieldAt[1]! + delta, true)).toBe(original.offsets[1]! + delta)
  })
})
