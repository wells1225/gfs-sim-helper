// Test support for the townie engine's unit tests (not loaded by the app): packages built twice from one description,
// once as found and once as the splice must leave them. The second build is the expected output, laid out by the
// test builder from the patched parts, so a test compares the writer's bytes against bytes it did not make.
import type { ZlibOptions } from 'node:zlib'
import type { TownieFlagTable } from '../engine-api.ts'
import {
  CASP,
  RLE2,
  ZLIB,
  buildCasp,
  buildPackage,
  zlibStored,
  type TestCaspInput,
  type TestEntry,
  type TestPackage,
  type TestPackageOptions
} from './test-package.ts'

/** The test table. The shipped table stays empty. */
export const TEST_TABLE: TownieFlagTable = [
  { version: 0x2f, flagOffsetAfterName: 14, clearMask: 0x04 },
  { version: 0x2e, flagOffsetAfterName: 10, clearMask: 0x40 },
  { version: 0x2d, flagOffsetAfterName: 1000, clearMask: 0x04 }
]

export type Storage = 'none' | 'zlib' | 'zlib-stored' | 'zlib-best' | number

export interface PartSpec {
  kind: 'casp'
  instance: bigint
  casp: Partial<TestCaspInput>
  storage: Storage
  /** Fill the bytes around the flag with a repeating pattern (for a stream that grows when the flag changes). */
  patterned?: boolean
  entry?: Partial<TestEntry>
}

export interface OtherSpec {
  kind: 'other'
  instance: bigint
  length: number
  storage: 'none' | 'zlib'
  entry?: Partial<TestEntry>
}

export interface Scenario {
  name: string
  parts: (PartSpec | OtherSpec)[]
  layout?: Omit<TestPackageOptions, 'entries'>
}

function maskFor(version: number): number {
  return TEST_TABLE.find((rule) => rule.version === version)?.clearMask ?? 0
}

function flagOf(part: PartSpec): number {
  return part.casp.flagByte ?? 0x44
}

export function needsChange(part: PartSpec): boolean {
  return (flagOf(part) & maskFor(part.casp.version ?? 0x2f)) !== 0
}

/** The decompressed part, as found (patched false) or with its flag bits cleared (patched true). */
export function caspPayload(part: PartSpec, patched: boolean): { bytes: Uint8Array; flagAt: number; tableAt: number } {
  const version = part.casp.version ?? 0x2f
  const flag = flagOf(part)
  const flagByte = patched && needsChange(part) ? flag & ~maskFor(version) & 0xff : flag
  const built = buildCasp({ name: 'yfTop_Shirt', ...part.casp, flagByte })
  const bytes = built.bytes
  if (part.patterned) {
    // R before the flag, then R and the original flag value repeated after it: one long match, which the change breaks.
    const nameEnd = built.layout.flagAt - (part.casp.flagOffsetAfterName ?? 14)
    const period = built.layout.flagAt - nameEnd + 1
    let seed = 12345
    const r = new Uint8Array(period - 1).map(() => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      return (seed >> 16) & 0xff
    })
    bytes.set(r, nameEnd)
    for (let at = built.layout.flagAt + 1; at < built.layout.tableAt; at += 1) {
      const k = (at - built.layout.flagAt - 1) % period
      bytes[at] = k < r.byteLength ? r[k]! : flag
    }
  }
  return { bytes, flagAt: built.layout.flagAt, tableAt: built.layout.tableAt }
}

function store(payload: Uint8Array, storage: Storage, patched: boolean): { stored: Uint8Array; compression: number } {
  if (storage === 'none') return { stored: payload, compression: 0 }
  if (typeof storage === 'number') return { stored: payload, compression: storage }
  // The writer always deflates a changed part with the default settings.
  const options: ZlibOptions | undefined = patched ? undefined : storage === 'zlib-stored' ? { level: 0 } : storage === 'zlib-best' ? { level: 9 } : undefined
  return { stored: zlibStored(payload, options), compression: ZLIB }
}

function otherPayload(spec: OtherSpec): Uint8Array {
  return new Uint8Array(spec.length).map((_, i) => (i % 7 === 0 ? i & 0xff : 0x20))
}

/**
 * The package as found (patched false) or as the splice must leave it (patched true). `mutate` may change a CAS
 * part's decompressed bytes before it is stored (for planted faults inside a zlib part).
 */
export function buildScenario(scenario: Scenario, patched: boolean, mutate?: (index: number, payload: Uint8Array) => void): TestPackage {
  const entries: TestEntry[] = scenario.parts.map((part, index) => {
    if (part.kind === 'other') {
      const payload = otherPayload(part)
      const { stored, compression } = store(payload, part.storage, false)
      return { type: RLE2, instance: part.instance, stored, memSize: payload.byteLength, compression, ...part.entry }
    }
    const payload = caspPayload(part, patched).bytes
    mutate?.(index, payload)
    const changed = patched && needsChange(part)
    const { stored, compression } = store(payload, part.storage, changed)
    return { type: CASP, instance: part.instance, stored, memSize: payload.byteLength, compression, ...part.entry }
  })
  return buildPackage({ ...scenario.layout, entries })
}

export const UNCOMPRESSED: Scenario = {
  name: 'uncompressed',
  parts: [
    { kind: 'other', instance: 1n, length: 50, storage: 'none' },
    { kind: 'casp', instance: 2n, casp: {}, storage: 'none' },
    { kind: 'other', instance: 3n, length: 30, storage: 'zlib' }
  ]
}

export const ZLIB_SMALLER: Scenario = {
  name: 'zlib-smaller',
  parts: [
    { kind: 'other', instance: 1n, length: 50, storage: 'none' },
    { kind: 'casp', instance: 2n, casp: { bytesAfterFlag: 300 }, storage: 'zlib-stored' },
    { kind: 'other', instance: 3n, length: 30, storage: 'zlib' }
  ],
  layout: { trailing: 4 }
}

export const ZLIB_LARGER: Scenario = {
  name: 'zlib-larger',
  parts: [
    { kind: 'other', instance: 1n, length: 50, storage: 'zlib' },
    { kind: 'casp', instance: 2n, casp: { version: 0x2d, flagOffsetAfterName: 1000, bytesAfterFlag: 4004 }, storage: 'zlib-best', patterned: true },
    { kind: 'other', instance: 3n, length: 30, storage: 'none' }
  ]
}

export const INDEX_FIRST: Scenario = {
  name: 'index-before-data',
  parts: [
    { kind: 'casp', instance: 1n, casp: { bytesAfterFlag: 200 }, storage: 'zlib-stored', entry: { gapBefore: 3 } },
    { kind: 'other', instance: 2n, length: 64, storage: 'zlib' },
    { kind: 'casp', instance: 3n, casp: { version: 0x2e, flagOffsetAfterName: 10 }, storage: 'none' }
  ],
  layout: { indexFirst: true, gapBeforeIndex: 6, position: 'both', trailing: 5 }
}

export const SEVERAL: Scenario = {
  name: 'several parts',
  parts: [
    { kind: 'other', instance: 0x10n, length: 70, storage: 'none', entry: { gapBefore: 3, committed: 0 } },
    { kind: 'casp', instance: 0x11n, casp: { bytesAfterFlag: 120 }, storage: 'zlib', entry: { topBit: false } },
    { kind: 'casp', instance: 0x12n, casp: { flagByte: 0x40 }, storage: 'zlib' }, // already off
    { kind: 'casp', instance: 0x13n, casp: { version: 0x2e, flagOffsetAfterName: 10, flagByte: 0xc4 }, storage: 'none', entry: { committed: 0x1234 } },
    { kind: 'other', instance: 0x14n, length: 90, storage: 'zlib' },
    { kind: 'casp', instance: 0x15n, casp: { bytesAfterFlag: 400 }, storage: 'zlib-stored', entry: { gapBefore: 5 } },
    { kind: 'casp', instance: 0x16n, casp: { flagByte: 0x00 }, storage: 'none' } // already off
  ],
  layout: { constantFlags: 0x02, gapBeforeIndex: 2, trailing: 9, position: 'short' }
}

export const EMPTY_ENTRIES: Scenario = {
  name: 'empty entries',
  parts: [
    { kind: 'other', instance: 1n, length: 0, storage: 'none' }, // at the start of the first range
    { kind: 'casp', instance: 2n, casp: { bytesAfterFlag: 250 }, storage: 'zlib-stored' },
    { kind: 'other', instance: 3n, length: 0, storage: 'none' }, // where the resized part ended
    { kind: 'other', instance: 4n, length: 0, storage: 'none', entry: { gapBefore: 3 } }, // inside a gap
    { kind: 'other', instance: 5n, length: 20, storage: 'none' },
    { kind: 'other', instance: 6n, length: 0, storage: 'none' } // at the very end of the file
  ],
  layout: { indexFirst: true }
}

export const ALL_SCENARIOS: readonly Scenario[] = [UNCOMPRESSED, ZLIB_SMALLER, ZLIB_LARGER, INDEX_FIRST, SEVERAL, EMPTY_ENTRIES]
