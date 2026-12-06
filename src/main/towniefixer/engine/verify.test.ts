import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { StagedReport } from '../engine-api.ts'
import { acceptStaged } from '../guard.ts'
import { patchPackage } from './patch.ts'
import { verifyStaged } from './verify.ts'
import {
  ALL_SCENARIOS,
  EMPTY_ENTRIES,
  INDEX_FIRST,
  SEVERAL,
  TEST_TABLE,
  UNCOMPRESSED,
  ZLIB_LARGER,
  buildScenario,
  caspPayload,
  needsChange,
  type PartSpec,
  type Scenario
} from './test-scenarios.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
type Check = 'headerSame' | 'sameEntries' | 'untouchedIdentical' | 'indexSame' | 'patchedOnlyTheBit' | 'sizeAddsUp'
const CHECKS: Check[] = ['headerSame', 'sameEntries', 'untouchedIdentical', 'indexSame', 'patchedOnlyTheBit', 'sizeAddsUp']

function expectedCount(scenario: Scenario): number {
  return scenario.parts.filter((p): p is PartSpec => p.kind === 'casp' && needsChange(p)).length
}

function report(scenario: Scenario, staged: Uint8Array): StagedReport {
  return verifyStaged(buildScenario(scenario, false).bytes, staged, TEST_TABLE)
}

/** The good staged copy, from the test builder (not from the patcher). */
function good(scenario: Scenario): Uint8Array {
  return buildScenario(scenario, true).bytes.slice()
}

function flip(bytes: Uint8Array, at: number, mask: number): void {
  bytes[at] = (bytes[at] ?? 0) ^ mask
}

function withView(bytes: Uint8Array, fn: (view: DataView) => void): Uint8Array {
  fn(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength))
  return bytes
}

/** One planted fault: the named checks go false, the guard refuses, and every other check still passes. */
function expectCaught(scenario: Scenario, staged: Uint8Array, failing: Check[]): void {
  const r = report(scenario, staged)
  for (const check of CHECKS) expect(r[check], `${check} in ${JSON.stringify(r)}`).toBe(!failing.includes(check))
  expect(acceptStaged(r)).toBe(false)
}

describe('verifyStaged passes a correct staged copy', () => {
  it.each(ALL_SCENARIOS.map((s) => [s.name, s] as const))('%s: every check true, counts match, the guard accepts', (_, scenario) => {
    const fromBuilder = report(scenario, good(scenario))
    expect(fromBuilder).toEqual({
      headerSame: true, sameEntries: true, untouchedIdentical: true, indexSame: true, patchedOnlyTheBit: true, sizeAddsUp: true,
      patched: expectedCount(scenario), expected: expectedCount(scenario)
    })
    expect(acceptStaged(fromBuilder)).toBe(true)
    const result = patchPackage(buildScenario(scenario, false).bytes, TEST_TABLE)
    expect(result.ok).toBe(true)
    if (result.ok) expect(report(scenario, result.data)).toEqual(fromBuilder)
  })
})

describe('verifyStaged fails on each planted fault', () => {
  const uncompressedFlagAt = (): number => buildScenario(UNCOMPRESSED, true).offsets[1]! + caspPayload(UNCOMPRESSED.parts[1] as PartSpec, true).flagAt

  it('the staged copy is the original: nothing was patched', () => {
    const r = report(SEVERAL, buildScenario(SEVERAL, false).bytes)
    expect(r.patchedOnlyTheBit).toBe(false)
    expect(r.patched).toBe(0)
    expect(r.expected).toBe(3)
    expect(acceptStaged(r)).toBe(false)
  })

  it('a changed neighbour byte in an uncompressed part', () => {
    const staged = good(UNCOMPRESSED)
    flip(staged, uncompressedFlagAt() + 1, 0x01)
    expectCaught(UNCOMPRESSED, staged, ['patchedOnlyTheBit'])
    const before = good(UNCOMPRESSED)
    flip(before, uncompressedFlagAt() - 1, 0x80)
    expectCaught(UNCOMPRESSED, before, ['patchedOnlyTheBit'])
  })

  it('a changed neighbour byte inside a zlib part (inflated, changed, deflated, sizes fixed)', () => {
    const flagAt = caspPayload(SEVERAL.parts[1] as PartSpec, true).flagAt
    const staged = buildScenario(SEVERAL, true, (i, p) => {
      if (i === 1) flip(p, flagAt + 2, 0x10)
    }).bytes
    expectCaught(SEVERAL, staged, ['patchedOnlyTheBit'])
    expect(report(SEVERAL, staged).patched).toBe(2)
  })

  it('an extra bit cleared, and the wrong bit cleared', () => {
    const extra = good(UNCOMPRESSED)
    extra[uncompressedFlagAt()] = 0x00 // 0x44 with 0x40 cleared too
    expectCaught(UNCOMPRESSED, extra, ['patchedOnlyTheBit'])
    const wrong = good(UNCOMPRESSED)
    wrong[uncompressedFlagAt()] = 0x04 // 0x40 cleared instead of 0x04
    expectCaught(UNCOMPRESSED, wrong, ['patchedOnlyTheBit'])
    const flagAt = caspPayload(ZLIB_LARGER.parts[1] as PartSpec, true).flagAt
    const zipped = buildScenario(ZLIB_LARGER, true, (i, p) => {
      if (i === 1) p[flagAt] = 0x00
    }).bytes
    expectCaught(ZLIB_LARGER, zipped, ['patchedOnlyTheBit'])
  })

  it('a changed key table', () => {
    const tableAt = caspPayload(SEVERAL.parts[1] as PartSpec, true).tableAt
    const staged = buildScenario(SEVERAL, true, (i, p) => {
      if (i === 1) flip(p, tableAt + 5, 0x01) // inside the first key's instance
    }).bytes
    expectCaught(SEVERAL, staged, ['patchedOnlyTheBit'])
  })

  it('a part that was already off and got changed anyway', () => {
    const flagAt = caspPayload(SEVERAL.parts[2] as PartSpec, true).flagAt
    const staged = buildScenario(SEVERAL, true, (i, p) => {
      if (i === 2) p[flagAt] = 0x00
    }).bytes
    // Re-deflated, its stored size may change too, which the index and size checks also catch.
    const r = report(SEVERAL, staged)
    expect(r.untouchedIdentical).toBe(false)
    expect(r.patchedOnlyTheBit).toBe(true)
    expect(acceptStaged(r)).toBe(false)
  })

  it('an untouched entry byte flipped', () => {
    const pkg = buildScenario(SEVERAL, true)
    const staged = pkg.bytes.slice()
    flip(staged, pkg.offsets[0]! + 7, 0x01)
    expectCaught(SEVERAL, staged, ['untouchedIdentical'])
    const other = pkg.bytes.slice()
    flip(other, pkg.offsets[6]! + 1, 0x01) // inside an uncompressed part that was already off
    expectCaught(SEVERAL, other, ['untouchedIdentical'])
  })

  it('a wrong offset on an empty entry', () => {
    const pkg = buildScenario(EMPTY_ENTRIES, true)
    expect(pkg.offsets[5]).toBe(pkg.bytes.byteLength)
    for (const [entry, by] of [[2, 1], [3, -1], [5, -1], [0, 1]] as const) {
      const staged = withView(pkg.bytes.slice(), (v) => v.setUint32(pkg.offsetFieldAt[entry]!, pkg.offsets[entry]! + by, true))
      const r = report(EMPTY_ENTRIES, staged)
      expect(r.indexSame, `entry ${entry}`).toBe(false)
      expect(acceptStaged(r)).toBe(false)
    }
  })

  it('a wrong offset', () => {
    const pkg = buildScenario(SEVERAL, true)
    const staged = withView(pkg.bytes.slice(), (v) => v.setUint32(pkg.offsetFieldAt[4]!, pkg.offsets[4]! + 1, true))
    const r = report(SEVERAL, staged)
    expect(r.indexSame).toBe(false)
    expect(acceptStaged(r)).toBe(false)
    const first = buildScenario(INDEX_FIRST, true)
    const moved = withView(first.bytes.slice(), (v) => v.setUint32(first.offsetFieldAt[2]!, first.offsets[2]! - 1, true))
    expect(report(INDEX_FIRST, moved).indexSame).toBe(false)
  })

  it('a dropped top bit of the stored size, on a patched part and on an untouched one', () => {
    const pkg = buildScenario(SEVERAL, true)
    const drop = (entry: number): Uint8Array =>
      withView(pkg.bytes.slice(), (v) => v.setUint32(pkg.offsetFieldAt[entry]! + 4, v.getUint32(pkg.offsetFieldAt[entry]! + 4, true) & 0x7fffffff, true))
    expectCaught(SEVERAL, drop(5), ['sameEntries', 'indexSame'])
    expectCaught(SEVERAL, drop(4), ['sameEntries', 'indexSame', 'untouchedIdentical'])
  })

  it('a header byte changed outside the index position fields', () => {
    for (const at of [12, 20, 36 + 0, 48, 60, 64, 95]) {
      // SEVERAL uses only the short field, so 64..71 must stay equal too.
      const staged = good(SEVERAL)
      if (at === 36) continue // the entry count makes the index unreadable; covered below
      flip(staged, at, 0x01)
      const r = report(SEVERAL, staged)
      expect(r.headerSame, `byte ${at}`).toBe(false)
      expect(acceptStaged(r)).toBe(false)
    }
  })

  it('a header index position that does not point at the staged index', () => {
    const pkg = buildScenario(INDEX_FIRST, true)
    // Both fields moved together by one entry: the reader still finds an index-shaped table there, or gives up.
    const staged = withView(pkg.bytes.slice(), (v) => {
      v.setUint32(40, pkg.indexOffset + 1, true)
      v.setBigUint64(64, BigInt(pkg.indexOffset + 1), true)
    })
    const r = report(INDEX_FIRST, staged)
    expect(r.headerSame).toBe(false)
    expect(acceptStaged(r)).toBe(false)
  })

  it('swapped entries', () => {
    const pkg = buildScenario(SEVERAL, true)
    const size = pkg.offsetFieldAt[2]! - pkg.offsetFieldAt[1]!
    // SEVERAL keeps the group constant, so each entry is type, instance high, instance low, then the fixed fields.
    const start1 = pkg.offsetFieldAt[1]! - 12
    const start2 = pkg.offsetFieldAt[2]! - 12
    const staged = pkg.bytes.slice()
    staged.set(pkg.bytes.subarray(start2, start2 + size), start1)
    staged.set(pkg.bytes.subarray(start1, start1 + size), start2)
    const r = report(SEVERAL, staged)
    expect(r.sameEntries).toBe(false)
    expect(acceptStaged(r)).toBe(false)
  })

  it('a wrong file size, changed gap bytes (between parts, before the index, at the end)', () => {
    const longer = new Uint8Array(good(SEVERAL).byteLength + 1)
    longer.set(good(SEVERAL))
    expectCaught(SEVERAL, longer, ['sizeAddsUp'])
    const pkg = buildScenario(SEVERAL, true)
    const gap = pkg.bytes.slice()
    flip(gap, pkg.offsets[5]! - 2, 0x01)
    expectCaught(SEVERAL, gap, ['sizeAddsUp'])
    const beforeIndex = pkg.bytes.slice()
    flip(beforeIndex, pkg.indexOffset - 1, 0x01)
    expectCaught(SEVERAL, beforeIndex, ['sizeAddsUp'])
    const tail = pkg.bytes.slice()
    flip(tail, tail.byteLength - 1, 0x01)
    expectCaught(SEVERAL, tail, ['sizeAddsUp'])
    expect(report(SEVERAL, pkg.bytes.slice(0, -1)).sizeAddsUp).toBe(false)
  })

  it('an altered field after the compression code, an altered decompressed size, an altered key', () => {
    const pkg = buildScenario(SEVERAL, true)
    const committed = withView(pkg.bytes.slice(), (v) => v.setUint16(pkg.offsetFieldAt[3]! + 14, 0x1235, true))
    expectCaught(SEVERAL, committed, ['sameEntries', 'indexSame'])
    const mem = withView(pkg.bytes.slice(), (v) => v.setUint32(pkg.offsetFieldAt[0]! + 8, 71, true))
    const r = report(SEVERAL, mem)
    expect(r.sameEntries).toBe(false)
    expect(acceptStaged(r)).toBe(false)
    const key = withView(pkg.bytes.slice(), (v) => v.setUint32(pkg.offsetFieldAt[6]! - 4, 0x99, true))
    expectCaught(SEVERAL, key, ['sameEntries', 'indexSame'])
  })

  it('a changed index constant field or compression code', () => {
    const pkg = buildScenario(SEVERAL, true)
    const constant = withView(pkg.bytes.slice(), (v) => v.setUint32(pkg.indexOffset + 4, 7, true))
    expect(acceptStaged(report(SEVERAL, constant))).toBe(false)
    expect(report(SEVERAL, constant).sameEntries).toBe(false)
    const code = withView(pkg.bytes.slice(), (v) => v.setUint16(pkg.offsetFieldAt[0]! + 12, 0x5a42, true))
    expect(report(SEVERAL, code).sameEntries).toBe(false)
  })
})

describe('verifyStaged reads nothing it cannot trust', () => {
  const NOTHING = { headerSame: false, sameEntries: false, untouchedIdentical: false, indexSame: false, patchedOnlyTheBit: false, sizeAddsUp: false, patched: 0, expected: 0 }

  it('answers all false with no counts for garbage, a bad table, or an original the patcher would refuse', () => {
    const original = buildScenario(UNCOMPRESSED, false).bytes
    const staged = good(UNCOMPRESSED)
    expect(verifyStaged(new Uint8Array(10), staged, TEST_TABLE)).toEqual(NOTHING)
    expect(verifyStaged(original, new Uint8Array(10), TEST_TABLE)).toEqual(NOTHING)
    expect(verifyStaged(original, staged, [])).toEqual(NOTHING)
    expect(verifyStaged(original, staged, [TEST_TABLE[0]!, TEST_TABLE[0]!])).toEqual(NOTHING)
    expect(verifyStaged(null as never, undefined as never, null as never)).toEqual(NOTHING)
    const refpack: Scenario = { name: 'refpack', parts: [{ kind: 'casp', instance: 1n, casp: {}, storage: 0xffff }] }
    expect(verifyStaged(buildScenario(refpack, false).bytes, buildScenario(refpack, false).bytes, TEST_TABLE)).toEqual(NOTHING)
  })
})

describe('§2.1 rule 9: the check does not share the patcher', () => {
  it('verify.ts and raw.ts never import patch.ts', () => {
    for (const file of ['verify.ts', 'raw.ts']) {
      const source = readFileSync(join(HERE, file), 'utf8')
      const specs = [...source.matchAll(/\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]|\bimport\s+['"]([^'"]+)['"]/g)].map((m) => m[1] ?? m[2] ?? m[3])
      expect(specs.length, file).toBeGreaterThan(0)
      expect(specs.filter((s) => /(?:^|\/)patch(?:\.ts)?$/.test(s!)), file).toEqual([])
    }
  })
})
