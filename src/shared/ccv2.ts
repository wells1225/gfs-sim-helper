import type { FixRefusal, JournalEntry, RelPath } from './model.ts'

// Readiness flags. CC_PERF_READY is live since v0.10.0 (bands set from the L-P4 measurements in
// docs/research/v0100-live.md). TOWNIE_FIXER_READY stays false, with SHIPPED_TOWNIE_FLAGS empty, until L-T2 and L-T9
// in docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §9 are done.
export const CC_PERF_READY: boolean = true
export const TOWNIE_FIXER_READY: boolean = false

// ── Pillar 1
export const CC_PERF_TYPES = {
  GEOM: 0x015a1849, MODL: 0x01661233, MLOD: 0x01d10f34,
  DST: 0x00b2d882, RLE2: 0x3453cf95, RLES: 0xba856c78, LRLE: 0x2bc04edf
} as const

export const CC_PERF_CAPS = {
  maxPrefixStoredBytes: 64 * 1024, // stored bytes read from one resource
  maxPrefixBytes: 256 * 1024, // decompressed bytes kept from one resource
  maxMeasuredPerPackage: 2_000, // resources; past it the file is not measured
  maxMeasured: 200_000, // resources in one build; past it the rest is not measured
  maxMillis: 120_000 // the whole measuring pass; past it the rest is not measured
} as const

export type CcWeight = 'normal' | 'heavy' | 'very-heavy'
export type CcWeightReason = 'mesh' | 'picture'
/** null in a field: not measured. A null never counts toward a band and is never shown as a problem. */
export interface CcPerfFacts {
  weight: CcWeight | null // null: nothing in it could be measured
  why: CcWeightReason[] // what put it in its band; empty for 'normal' and null
  meshPoints: number | null // CAS: points in its largest mesh
  triangles: number | null // objects: triangles in its most detailed model
  pictureSide: number | null // longest side of its largest picture, in pixels (files only; null on items)
  pictureBytes: number | null // stored bytes of all pictures (files only; null on items)
}
export type CcPerfState =
  | { state: 'on'; partial: boolean } // partial: a cap or the time limit left some files unmeasured
  | { state: 'off'; why: 'not-ready' | 'cancelled' | 'error' }
export type CcItemSort = 'default' | 'heaviest'

// ── Pillar 2
export const TOWNIE_CAPS = {
  maxPackagesPerRun: 200,
  maxPackageBytes: 128 * 1024 * 1024, // the whole file is held in memory once, and its patched copy once
  maxRunBytes: 2 * 1024 * 1024 * 1024, // originals in one run
  maxIndexEntries: 200_000,
  maxCaspPerPackage: 2_000,
  maxCaspBytes: 8 * 1024 * 1024, // stored and decompressed, one CAS part
  spaceFactor: 2, // free bytes needed on the app-data drive: spaceFactor × run bytes
  previewTtlMillis: 15 * 60_000
} as const

export type TownieSkip =
  | 'not-cas' | 'already-off' | 'helper-folder' | 'link' | 'too-big' | 'unreadable' | 'damaged'
  | 'unknown-layout' | 'packed-differently' | 'replaces-game-item' | 'game-files-unknown'
  | 'changed' // differs from what the preview saw, or failed the check of its patched copy
export interface TownieFile { packageId: string; relPath: RelPath; bytes: number; items: number } // items: CAS parts to change
export interface TownieLeftAlone { packageId: string; relPath: RelPath; why: TownieSkip }
export interface TowniePreview {
  previewId: string
  snapshotId: string
  files: TownieFile[] // at most maxPackagesPerRun, in snapshot order
  leftAlone: TownieLeftAlone[] // never includes 'not-cas'
  more: boolean // the caps filled before every file was looked at
  bytes: number
}
export interface TownieState {
  ready: boolean // TOWNIE_FIXER_READY and a non-empty flag table
  busy: boolean
  lastEntryId: string | null // the newest townie-fix entry that can still be undone
}
export type TownieRefusal =
  | { why: 'not-ready' | 'recovering' | 'bad-request' | 'fifty-fifty-running' | 'stale' | 'busy' }
  | { why: 'game-running' | 'game-state-unknown' | 'no-space' | 'nothing-to-do' | 'cancelled' }
  | { why: 'stopped-put-back' } // the swap stopped part way and everything was put back
  | { why: 'fix'; refusal: FixRefusal } // what runAction answered: gate, backup, out-of-date, not-started
export type TownieAnswer<T> = { ok: true; value: T } | { ok: false; refusal: TownieRefusal }
export type TownieOutcome =
  | { ok: false; refusal: TownieRefusal }
  | { ok: true; status: 'done' | 'needs-attention'; entry: JournalEntry; files: number; items: number; leftAlone: TownieLeftAlone[] }
//   'needs-attention': the swap stopped part way and the undo that followed did not finish
