// v0.10.0 CC performance check (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §3.5, §5.1). Contract stub: PR-1 owns
// src/main/ccinspector/perf/** and fills it in. Reads only, under the v0.8.0 read-only check: no write, no gate.
// While CC_PERF_READY is false the service never calls any of this, and every `perf` is null.
import type { CcPerfFacts, CcPerfState } from '../../../shared/ccv2.ts'
import type { ReadOnlyFile } from '../../fs-read.ts'
import type { DecodedPackageItem } from '../package/index.ts'
import type { DbpfRangeEntry } from '../package/reader.ts'

/** What measuring one file found: kept in memory with the snapshot, never shown as it is. */
export interface PackagePerf {
  /** The file's own facts; its weight sets the file's band, which the filter and sort act on. */
  file: CcPerfFacts
  /** Each decoded item's facts, by its index in InspectedPackage.items; null where it was not measured. */
  items: readonly (CcPerfFacts | null)[]
}

/**
 * Measures one open package after its items are decoded: the handle, its index entries and its items. Null when
 * nothing could be measured. inspectPackageFile catches a throw and keeps null.
 */
export type MeasurePackage = (
  fh: ReadOnlyFile,
  entries: readonly DbpfRangeEntry[],
  items: readonly DecodedPackageItem[]
) => Promise<PackagePerf | null>

/** One build's measuring pass: the measure function with the build's caps and time limit, and what it ended as. */
export interface PerfRun {
  measure: MeasurePackage
  state(): CcPerfState
}

/** Stub: measures nothing. */
export const measurePackage: MeasurePackage = async () => null

/** Stub: the run measures nothing and says the check is off. PR-1 adds the CC_PERF_CAPS budget and the signal. */
export function startPerfRun(_signal: AbortSignal): PerfRun {
  return { measure: measurePackage, state: () => ({ state: 'off', why: 'not-ready' }) }
}

/** A file's facts for its CcPackage. Stub: null. */
export function packagePerf(_perf: PackagePerf | null): CcPerfFacts | null {
  return null
}

/** One decoded item's facts for its CcItem. Stub: null. */
export function itemPerf(_perf: PackagePerf | null, _itemIndex: number): CcPerfFacts | null {
  return null
}
