import type { GameRunState, IsoTime, SaveCopy } from '../../shared/model.ts'

/**
 * Tier 1a stat-only save health thresholds (v100-fable-07-save-health.md §3.2).
 * Placeholder values until tuned against real save histories (L-SH3).
 */
export const SAVE_HEALTH_CAPS = {
  /** Minimum file size in bytes before blocks === 0 counts as OneDrive online-only (64 KiB, matches CORE_CAPS). */
  cloudMinBytes: 64 * 1024,
  /** Newer size must be strictly less than this fraction of older size to trigger a `drop` note. */
  dropRatio: 0.5,
  /** Older size must be at least 4 MiB for a `drop` note. */
  dropOlderMinBytes: 4 * 1024 * 1024,
  /** Newer size must be at least this multiple of older size to trigger a `jump` note. */
  jumpRatio: 1.5,
  /** Absolute growth must be at least 25 MiB to trigger a `jump` note. */
  jumpMinDeltaBytes: 25 * 1024 * 1024,
  /** Newest size must be at least 2x oldest size to trigger a `slow-growth` note. */
  slowGrowthRatio: 2.0,
  /** Minimum elapsed days between oldest and newest point for a `slow-growth` note. */
  slowGrowthMinDays: 30
} as const

export interface SaveHealthCaps {
  cloudMinBytes: number
  dropRatio: number
  dropOlderMinBytes: number
  jumpRatio: number
  jumpMinDeltaBytes: number
  slowGrowthRatio: number
  slowGrowthMinDays: number
}

/** Canonical live save filename: Slot_<8 hex>.save (case-insensitive). */
export const SLOT_SAVE_RE = /^Slot_([0-9a-f]{8})\.save$/i
/** Canonical game backup filename: Slot_<8 hex>.save.ver0..4 (case-insensitive). */
export const SLOT_VER_RE = /^Slot_([0-9a-f]{8})\.save\.ver([0-4])$/i
/** Any entry in saves/ that begins with a Slot_<8 hex> stem (used to spot odd/renamed files). */
export const SLOT_STEM_RE = /^Slot_([0-9a-f]{8})/i

export type VerIndex = 0 | 1 | 2 | 3 | 4

export type SaveCloudState = 'local' | 'online-only' | 'not-checked'

export type OddSaveNameKind = 'copy-suffix' | 'device-conflict' | 'temp-or-backup' | 'other'

/** Minimal lstat shape required by the stat-only reader. Node's fs.Stats satisfies this directly. */
export interface SaveHealthStatInfo {
  isFile(): boolean
  isSymbolicLink(): boolean
  size: number
  blocks: number
  mtime: Date
}

/**
 * Injected filesystem port for Tier 1a save health.
 * ONLY `readdir` and `lstat` are ever permitted under `<Sims folder>/saves`.
 */
export interface SaveHealthFsPort {
  readdir(dirPath: string): Promise<string[]>
  lstat(filePath: string): Promise<SaveHealthStatInfo>
}

export interface SaveFileStat {
  /** 8 lowercase hex digits from Slot_XXXXXXXX. */
  slot: string
  /** Exact filename in saves/ (e.g. Slot_00000002.save). */
  fileName: string
  bytes: number
  modifiedAt: IsoTime
  blocks: number
  cloudState: SaveCloudState
  onlineOnly: boolean
  empty: boolean
}

export interface SaveVersionStat extends SaveFileStat {
  verIndex: VerIndex
}

export interface OddSaveEntry {
  /** 8 lowercase hex digits from the Slot_XXXXXXXX stem. */
  slot: string
  /** Filename from directory listing only (never file content). */
  fileName: string
  kind: OddSaveNameKind
  bytes: number
  modifiedAt: IsoTime
  cloudState: SaveCloudState
  onlineOnly: boolean
}

export interface ListedSlotFiles {
  slot: string
  live: SaveFileStat | null
  /** Fixed length 5; index N is .verN or null when absent or lstat failed. */
  versions: [
    SaveVersionStat | null,
    SaveVersionStat | null,
    SaveVersionStat | null,
    SaveVersionStat | null,
    SaveVersionStat | null
  ]
}

export interface SaveDirListing {
  exists: boolean
  slots: ListedSlotFiles[]
  oddNames: OddSaveEntry[]
}

export type SaveSeriesSource = 'live' | 'ver' | 'copy'

export interface SaveSeriesPoint {
  source: SaveSeriesSource
  bytes: number
  savedAt: IsoTime
  verIndex: VerIndex | null
  /** A matching saved copy, including when a live or .ver file represents this point. */
  copyId: string | null
  gameVersion: string | null
}

export type SaveSizeNote =
  | { kind: 'empty'; bytes: 0 }
  | { kind: 'drop'; fromBytes: number; toBytes: number; fromAt: IsoTime; toAt: IsoTime }
  | { kind: 'jump'; fromBytes: number; toBytes: number; deltaBytes: number; fromAt: IsoTime; toAt: IsoTime }
  | { kind: 'slow-growth'; fromBytes: number; toBytes: number; days: number; fromAt: IsoTime; toAt: IsoTime }

export type SaveVerHealthKind = 'older-versions-without-save' | 'empty-version' | 'gap' | 'out-of-order'

export interface SaveVerHealthNote {
  kind: SaveVerHealthKind
  /** Relevant .verN indices (sorted ascending) when applicable. */
  verIndices: VerIndex[]
}

export interface SaveSlotHealth {
  /** 8 lowercase hex digits from Slot_XXXXXXXX. */
  slot: string
  /** Canonical filename `Slot_<slot>.save` (or the live file's actual casing if present). */
  fileName: string
  live: SaveFileStat | null
  /** Fixed length 5; index N is .verN or null when absent or lstat failed. */
  versions: [
    SaveVersionStat | null,
    SaveVersionStat | null,
    SaveVersionStat | null,
    SaveVersionStat | null,
    SaveVersionStat | null
  ]
  /** Number of non-null `.ver0..4` files present for this slot. */
  versionCount: number
  /** De-duplicated by (savedAt, bytes), ordered newest first. */
  series: SaveSeriesPoint[]
  sizeNotes: SaveSizeNote[]
  verHealth: SaveVerHealthNote[]
  /** True if the live save or any of its `.ver0..4` files reads as OneDrive online-only. */
  hasOnlineOnly: boolean
}

export interface SaveHealthTotals {
  slots: number
  slotsWithVersions: number
  liveBytes: number
  versionFiles: number
  versionBytes: number
  oddNameFiles: number
  oddNameBytes: number
  onlineOnlyFiles: number
}

export type SaveHealthReport =
  | {
      status: 'done'
      inOneDrive: boolean
      gameRunning: GameRunState
      /** Slots ordered newest live save first (orphan .ver-only slots follow, newest .ver first). */
      slots: SaveSlotHealth[]
      oddNames: OddSaveEntry[]
      /** Groups of >= 2 live slots that share the same sha256 in a current checked SaveCopy manifest. */
      duplicateSlotGroups: string[][]
      totals: SaveHealthTotals
    }
  | {
      status: 'off'
      why: 'error'
    }

export interface ReadSaveHealthInput {
  folderPath: string
  inOneDrive: boolean
  gameRunning: GameRunState
  /** Passed-in save copy manifests (e.g. from listSaveCopies); savehealth never reads copy files itself. */
  copies?: readonly SaveCopy[]
  platform?: NodeJS.Platform
  fs?: SaveHealthFsPort
  caps?: Partial<SaveHealthCaps>
}

/** Source-agnostic point shape compatible with renderer SaveFacts.tsx (v100-opus-15 §3.7). */
export interface SaveFactPoint {
  bytes: number
  modifiedAt: IsoTime
}

/** Source-agnostic slot shape compatible with renderer SaveFacts.tsx (v100-opus-15 §3.7). */
export interface SaveFactSlot {
  slot: string
  now: SaveFactPoint | null
  earlier: (SaveFactPoint | null)[]
  copies?: SaveFactPoint[]
}
