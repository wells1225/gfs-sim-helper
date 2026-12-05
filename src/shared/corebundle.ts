import type { FixRefusal, LogKind } from './model.ts'

// Readiness flags: live since v0.9.0 after the live-PC checklist in docs/plan/v0.9.0-core-bundle.md §9 passed on
// Sims 4 1.130.60.1030. When one is false, that pillar's channels, rules and screens stay off.
// Defined here (and re-exported from src/shared/model.ts) so guard.ts avoids circular runtime imports.
export const CULPRIT_READY: boolean = true
export const SCRIPT_SAFETY_READY: boolean = true
export const SAVE_SAFETY_READY: boolean = true
export const PLAY_SETS_READY: boolean = true

export const CORE_CAPS = {
  // Pillar 1
  maxClueLogs: 12, // newest logs read for clues
  maxClueTextChars: 262_144, // per log, after decoding
  maxClues: 200, // distinct clues per scan; more -> off 'too-many-clues'
  maxLookupPackages: 20_000, // more -> name clues only
  maxIndexEntries: 200_000, // per package; larger -> that package is skipped
  maxLookupMs: 5_000, // over -> every 'holds-resource' hit is dropped
  maxHits: 5,
  // Pillar 2
  maxScriptBytes: 64 * 1024 * 1024,
  maxScriptEntries: 5_000,
  maxEntryBytes: 4 * 1024 * 1024, // inflated; larger entries are not scanned
  maxInflatedPerFile: 64 * 1024 * 1024,
  maxInflatedPerScan: 512 * 1024 * 1024,
  maxScriptPassMs: 6_000,
  maxRiskyShown: 20,
  // Pillar 3
  beforePlayEveryMs: 6 * 60 * 60 * 1000,
  maxBeforePlayBytes: 4 * 1024 * 1024 * 1024,
  keepBeforePlay: 5,
  cloudSampleFiles: 200,
  cloudMinBytes: 64 * 1024,
  // Pillar 4
  maxPlaySets: 20,
  maxSetNameChars: 40,
  maxSetMembers: 5_000
} as const

// ── Pillar 1 ────────────────────────────────────────────────────────────────
export type ClueKind = 'file-name' | 'tuning-name' | 'instance-id' | 'resource-key'
export type CulpritClue = {
  kind: ClueKind
  text: string /* <=120 chars, as the log shows it */
  logFile: string
  logKind: LogKind
}
export type CulpritHit = {
  relPath: string // one .package or .ts4script in the inventory
  groupId: string
  match: 'named-in-log' | 'holds-resource'
  clues: CulpritClue[] // <=5
  logFileModifiedAt: Date
}
export type CulpritOff = 'not-ready' | 'no-logs' | 'no-clues' | 'too-many-clues' | 'error'
export type CulpritReport =
  | {
      status: 'done'
      hits: CulpritHit[]
      ambiguous: number
      cluesSeen: number
      lookup: 'not-needed' | 'done' | 'too-many-packages' | 'out-of-time'
      packagesRead: number
      packagesSkipped: number
      tookMs: number
    }
  | { status: 'off'; why: CulpritOff }

// ── Pillar 2 ────────────────────────────────────────────────────────────────
export const STRAY_PROGRAM_EXTENSIONS = [
  '.exe',
  '.dll',
  '.bat',
  '.cmd',
  '.ps1',
  '.vbs',
  '.scr',
  '.msi',
  '.com'
] as const
export type ScriptIndicatorId =
  | 'known-bad'
  | 'download-and-run'
  | 'shell-launch'
  | 'startup-entry'
  | 'reads-logins'
  | 'program-inside'
  | 'hidden-program'
export type RiskyScript = {
  relPath: string
  groupId: string
  indicators: ScriptIndicatorId[]
  entry: string /* first zip entry that matched, <=120 chars */
}
export type ScriptWatchNote = {
  relPath: string
  tokens: string[] /* <=10, from the fixed token list */
}
export type ScriptSafetyReport =
  | {
      status: 'done' | 'partial'
      risky: RiskyScript[]
      watch: ScriptWatchNote[]
      scriptsChecked: number
      scriptsSkipped: number
      tookMs: number
    }
  | { status: 'off'; why: 'not-ready' | 'error' }

// ── Pillar 3 ────────────────────────────────────────────────────────────────
export type BeforePlayCopy =
  | { kind: 'made'; copyId: string }
  | { kind: 'not-needed'; why: 'nothing-changed' | 'made-recently' | 'switched-off' | 'not-ready' }
  | { kind: 'not-made'; why: 'game-running' | 'game-state-unknown' | 'no-folder' | 'disk-full' | 'too-big' | 'error' }
export type CloudFiles =
  | {
      status: 'checked'
      sampled: number
      onlineOnly: number
      examples: string[] /* <=3 paths relative to the Sims folder */
    }
  | { status: 'not-checked'; why: 'not-windows' | 'not-in-onedrive' | 'not-ready' | 'error' }
export type VerBackups = { slots: number; slotsWithBackups: number; newestBackupAt: Date | null }
export const KNOWN_EA_ERRORS = [
  { code: '85262c58', id: 'corrupt-marketplace-data', modsToBlame: false }
] as const
export type EaErrorId = (typeof KNOWN_EA_ERRORS)[number]['id']
export type EaErrorSighting = { id: EaErrorId; code: string; logFile: string }
export type SaveSafetyFacts =
  | { status: 'done'; cloud: CloudFiles; ver: VerBackups | null; eaErrors: EaErrorSighting[] }
  | { status: 'off'; why: 'not-ready' | 'error' }
export type SaveSafetySettings = {
  beforePlayCopy: 'on' | 'off'
  last: { at: Date; outcome: BeforePlayCopy } | null
}

// ── Pillar 4 ────────────────────────────────────────────────────────────────
export type PlaySetMember = { groupId: string; label: string }
export type PlaySet = {
  id: string
  name: string
  createdAt: Date
  updatedAt: Date
  on: PlaySetMember[]
  off: PlaySetMember[]
}
export type PlaySetsState = {
  ready: boolean // PLAY_SETS_READY
  folderPath: string | null
  sets: PlaySet[]
  activeSetId: string | null // a hint; the journal is the truth
  matchesActive: boolean // false once she changes mods by hand
  modsOff: { at: Date; entryId: string } | null
  interrupted: { switchId: string; setId: string | null } | null
  heldByPlaySets: number // groups a play set is holding now
}
export type PlaySetPlan = {
  setId: string
  toSetAside: PlaySetMember[] // in Mods now, off in the set
  toPutBack: PlaySetMember[] // held by a play set, not off in the set
  leftAlone: PlaySetMember[] // she set these aside herself; never moved
  missing: PlaySetMember[] // in the set, not on disk (removed or renamed)
  newSince: PlaySetMember[] // in Mods, not in the set; they stay on
  reinstalled: PlaySetMember[] // in Mods and in holding; the Mods copy wins
}
export type PlaySetRefusal =
  | { why: 'not-ready' | 'bad-request' | 'stale' | 'recovering' | 'fifty-fifty-running' }
  | { why: 'unknown-set' | 'too-many-sets' | 'name-taken' | 'nothing-to-do' }
  | { why: 'fix'; refusal: FixRefusal }
export type PlaySetMove = {
  groupId: string
  label: string
  did: 'set-aside' | 'put-back'
  entryId: string | null
  ok: boolean
  refusal: FixRefusal | null
}
export type PlaySetOutcome =
  | { ok: true; switchId: string; moves: PlaySetMove[]; plan: PlaySetPlan; state: PlaySetsState }
  | { ok: false; refusal: PlaySetRefusal }
export type PlaySetsAnswer<T> = { ok: true; value: T } | { ok: false; refusal: PlaySetRefusal }
