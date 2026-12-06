// v0.8.0 Custom Content Browser and Library Inspector contract.
// Frozen with docs/plan/v0.8.0-cc-inspector.md; change only by a new contract PR.
// Instances are '0x' + 16 uppercase hex digits, matching ResourceKey in src/shared/model.ts.
// v0.10.0 (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §3.2) adds the performance fields, types only.

import type { CcPerfFacts, CcPerfState } from './ccv2.ts'

export const CC_TYPES = {
  CASP: 0x034aeecb,
  COBJ: 0x319e4f1d,
  OBJD: 0xc0db5ae7,
  STBL: 0x220557da,
  GEOM: 0x015a1849,
  MODL: 0x01661233,
  MLOD: 0x01d10f34,
  THUM_CAS: 0x3c1af1f2,
  THUM_BB: 0x3c2a8647,
  THUM_GENERIC: 0x5b282d45
} as const

export const CC_COMPRESSION = {
  NONE: 0x0000,
  ZLIB: 0x5a42,
  STREAMABLE: 0xfffe,
  REFPACK: 0xffff,
  DELETED: 0xffe0
} as const

/** The types the inspector ever reads bytes for. Every other resource is index-only. */
export const CC_READ_TYPES: readonly number[] = [
  CC_TYPES.CASP,
  CC_TYPES.COBJ,
  CC_TYPES.OBJD,
  CC_TYPES.STBL,
  CC_TYPES.THUM_CAS,
  CC_TYPES.THUM_BB,
  CC_TYPES.THUM_GENERIC
]

export const CC_TRAY_EXTENSIONS = [
  'trayitem',
  'householdbinary',
  'blueprint',
  'room',
  'hhi',
  'sgi',
  'bpi',
  'rmi'
] as const

export const CC_TRAY_FILE_PATTERN = /^0x([0-9a-f]{8})!0x([0-9a-f]{16})\.([a-z]+)$/i
export const CC_ID_PATTERN = /^[pit][0-9]{1,7}$/ // 'p12' package, 'i340' item, 't7' Library item
export const CC_SNAPSHOT_ID_PATTERN = /^[0-9a-z-]{1,40}$/ // ctx.newId()

export const CC_CAPS = {
  maxConcurrentReaders: 2, // open files at once, across Mods, Tray, the thumbnail cache and the EA index
  maxResourceBytes: 8 * 1024 * 1024, // stored AND decompressed size of one resource; larger is skipped, never read
  maxIndexEntriesPerPackage: 200_000, // a Mods package with more is 'too-big': listed, not decoded
  maxPackages: 20_000,
  maxItemsPerPackage: 2_000,
  maxItems: 100_000,
  maxNameChars: 120,
  maxPageSize: 100,
  maxFilterTextChars: 80,
  maxTrayFiles: 20_000,
  maxTrayItems: 2_000,
  maxTrayFileBytes: 16 * 1024 * 1024,
  maxWireDepth: 16, // nested protobuf messages
  maxWireValuesPerFile: 200_000, // 64-bit candidates collected from one Library file
  maxItemsPerTrayItem: 500, // CC shown for one Library item; more sets truncated
  maxEaPackages: 400,
  maxEaIndexEntriesPerPackage: 2_000_000,
  maxEaKeys: 2_000_000, // kept keys, all six types together
  minEaGeomKeys: 1_000, // fewer means the EA index is not trusted
  maxThumbBytes: 512 * 1024, // image bytes before base64
  maxThumbSide: 1024, // pixels, each side
  thumbCacheEntries: 256,
  thumbCacheBytes: 32 * 1024 * 1024,
  maxSetAsidePackages: 50, // one fix:apply call
  maxMissingMeshShare: 0.25, // plan §6.2 rule 6
  minMeshCheckedItems: 20
} as const

export type CcItemKind = 'cas' | 'object'
export type CcHealthKind = 'broken-package' | 'missing-mesh' | 'shared-key'
export type CcTrayUse = 'used' | 'not-used' | 'unknown'
export type CcPackageRead = 'ok' | 'broken' | 'unreadable' | 'too-big' | 'skipped' // skipped: past a cap

/** Why a check gave no answer. Shown to her in plain words; never shown as a problem with her CC. */
export type CcCheckState =
  | { state: 'on' }
  | { state: 'off'; why: 'no-game-files' | 'game-files-unreadable' | 'library-unreadable' | 'too-many' | 'decoder-unsure' }

export interface CcPackage {
  id: string // 'p<n>', stable inside one snapshot
  relPath: string // RelPath under Mods/, for display only
  groupId: string
  groupLabel: string
  groupFileCount: number // so the screen can say "this folder has 212 files"
  bytes: number
  read: CcPackageRead
  itemCount: number
  health: CcHealthKind[]
  trayUse: CcTrayUse // 'used' when any item is used; 'unknown' per plan §6.4
  setAside: boolean // true once a fix:apply from this snapshot moved it
  perf: CcPerfFacts | null // v0.10.0: null while the performance check is off
}

export interface CcItem {
  id: string // 'i<n>'
  kind: CcItemKind
  name: string | null // null: the screen shows the file name
  instance: string
  packageId: string
  health: CcHealthKind[]
  trayUse: CcTrayUse
  hasThumb: boolean // an embedded thumbnail was seen in the index; the cache fallback is tried on demand
  perf: CcPerfFacts | null // v0.10.0: null while the performance check is off
}

export type CcTrayKind = 'household' | 'lot' | 'room'

export interface CcTrayItem {
  id: string // 't<n>'
  kind: CcTrayKind // from which data file exists, never from the protobuf
  title: string | null // null: the screen shows "A household", "A lot", "A room" and the date
  creator: string | null
  modifiedAt: string // IsoTime of the newest file in the set
  thumbCount: number // .hhi/.bpi/.rmi first, then each .sgi in file-name order
  ccItemCount: number
  read: 'ok' | 'partial' | 'unreadable'
}

export interface CcSnapshotSummary {
  snapshotId: string
  scanId: string
  builtAt: string
  packages: number
  items: number
  trayItems: number
  skipped: number // packages, links and Library files left out by a cap or a link
  truncated: boolean // a count cap was hit
  health: Record<CcHealthKind, number> // packages with each flag
  meshCheck: CcCheckState
  notInTray: CcCheckState // 'on' is the only state in which the "not in Library" filter is offered
  notInTrayPackages: number // 0 unless notInTray is 'on'
  perf: CcPerfState // v0.10.0
  heavyPackages: number // v0.10.0: heavy or very heavy files, set-aside ones left out; 0 unless perf is 'on'
  veryHeavyPackages: number // v0.10.0: very heavy files only, set-aside ones left out
}

export interface CcItemFilter {
  text?: string // matches name, file name and group label, case-insensitive
  kind?: CcItemKind
  health?: CcHealthKind
  tray?: 'not-in-tray' // refused as 'bad-request' unless summary.notInTray.state === 'on'
  weight?: 'heavy' | 'very-heavy' // v0.10.0: judged on the item's file ('heavy' matches both bands); 'bad-request' unless summary.perf.state === 'on'
}

export type CcThumbOf = { of: 'item'; itemId: string } | { of: 'tray'; trayId: string; index: number }

type CcNotReady = { status: 'not-ready' }
type CcStale = { status: 'stale' } | { status: 'bad-request' }

export type CcStatus = CcNotReady | { status: 'ok'; building: boolean; snapshot: CcSnapshotSummary | null }

export type CcBuildResult =
  | CcNotReady
  | { status: 'done'; snapshot: CcSnapshotSummary }
  | { status: 'no-scan' } // no check-up this session: the screen offers "Run a check-up"
  | { status: 'busy' } // a build is already running
  | { status: 'cancelled' }
  | { status: 'failed' } // nothing about the cause reaches the window

export type CcItemsPage =
  | CcNotReady
  | CcStale
  | { status: 'ok'; total: number; page: number; items: CcItem[]; packages: CcPackage[] } // packages: those of this page's items

export type CcTrayResult =
  | CcNotReady
  | CcStale
  | { status: 'ok'; trayItems: CcTrayItem[] } // no trayId: the whole list
  | { status: 'ok'; trayItem: CcTrayItem; items: CcItem[]; packages: CcPackage[]; truncated: boolean } // with trayId

export type CcThumbResult = CcNotReady | CcStale | { status: 'none' } | { status: 'ok'; dataUrl: string }
