import type {
  BeforePlayCopy,
  CulpritReport,
  RiskyScript,
  SaveSafetyFacts,
  ScriptSafetyReport
} from './corebundle.ts'
export { CULPRIT_READY, PLAY_SETS_READY, SAVE_SAFETY_READY, SCRIPT_SAFETY_READY } from './corebundle.ts'
export { CC_PERF_READY, TOWNIE_FIXER_READY } from './ccv2.ts'
export { HUBS_READY, PATCH_DAY_READY } from './patchday.ts'
import type { ModStatusPatchFacts, PatchDayUpdateNote } from './patchday.ts'

// ── PR 3, unchanged
export type PackCode = `${'EP' | 'GP' | 'SP' | 'FP'}${string}`

export interface SimsFolder {
  path: string
  inOneDrive: boolean
  /**
   * Newest date among files the game itself writes (settings, logs, saves). Mods, Tray and caches
   * are left out: other programs write those. The epoch when the folder has none of these files.
   */
  newestFileAt: Date
}

export interface GameInstall {
  path: string
  version: string
  packs: PackCode[]
}

// ── Basics
/** The same union as in src/main/locate/process.ts. Every writer treats 'unknown' like 'running'. */
export type GameRunState = 'running' | 'not-running' | 'unknown'
export type IsoTime = string // Date.toISOString(), UTC
export type RelPath = string // relative to Mods/, forward slashes, no leading slash, no '..'
export type Sha256 = string // 64 lowercase hex digits

// ── Mods inventory (PR 4)
export interface ResourceKey {
  type: string
  group: string
  instance: string
} // '0x' + 8, 8, 16 uppercase hex digits

export type DbpfIndex =
  | { status: 'ok'; keys: ResourceKey[] } // version 2.1
  | { status: 'wrong-game'; major: number; minor: number; game: 'sims2' | 'sims3' | 'simcity' | 'unknown' }
  | { status: 'broken'; problem: 'too-short' | 'bad-magic' | 'bad-index'; detail: string }
  | { status: 'unreadable'; detail: string } // the file could not be opened or read

/** What a scan keeps: the count, not the keys. No v1 rule uses the keys. */
export type DbpfSummary = { status: 'ok'; keyCount: number } | Exclude<DbpfIndex, { status: 'ok' }>

export type ScriptRead = // entries: paths inside the .ts4script, forward slashes
  | { status: 'ok'; entries: string[] }
  | { status: 'broken'; detail: string }
  | { status: 'unreadable'; detail: string }

/** A file is hashed only when another file in Mods has the same byte count. */
export type FileHash =
  | { status: 'hashed'; sha256: Sha256 }
  | { status: 'not-needed' }
  | { status: 'unreadable'; detail: string }

/** kind goes by extension, any letter case: .package, .ts4script, then .zip .rar .7z, then everything else. */
export type ModFile = {
  relPath: RelPath
  bytes: number
  modifiedAt: IsoTime
  hash: FileHash
  groupId: string
  depth: number // folders between Mods and the file: Mods/a.package is 0
} & (
  | { kind: 'package'; dbpf: DbpfSummary }
  | { kind: 'script'; script: ScriptRead }
  | { kind: 'archive' }
  | { kind: 'other' }
)

export interface ModGroup {
  id: string // 'cf:<addonId>' | 'dir:<top folder, lowercased>' | 'file:<relPath, lowercased>'
  label: string // CurseForge name, folder name, or file name without its extension
  source: 'curseforge' | 'folder' | 'loose'
  files: RelPath[]
  bytes: number
  hasScript: boolean
  curseForge: { addonId: number; fileId: number; fileDate: IsoTime } | null
}

export type ResourceCfgRead =
  | { status: 'ok'; maxPackageDepth: number; /** A PackedFile line loads a named folder; only set when true. */ hasNamedSubfolders?: boolean }
  | { status: 'missing' }
  | { status: 'unreadable'; detail: string }

export interface CurseForgeAddon {
  addonId: number
  fileId: number
  name: string
  fileNameOnDisk: string
  fileDate: IsoTime
  moduleNames: string[]
}

export type CurseForgeRead =
  | { status: 'found'; file: string; addons: CurseForgeAddon[] }
  | { status: 'not-found' }
  | { status: 'unreadable'; detail: string }

export interface Inventory {
  modsDir: string
  modsDirState: 'present' | 'missing'
  files: ModFile[] // sorted by relPath; Mods/Resource.cfg is left out
  groups: ModGroup[] // every file is in exactly one group
  resourceCfg: ResourceCfgRead
  curseForge: CurseForgeRead
  skipped: { relPath: RelPath; detail: string }[] // what the walk could not read
}

// ── Logs (PR 5)
export type LogKind = 'exception' | 'uiException' | 'crash' | 'betterExceptions' | 'mccc'

export interface LogFrame {
  path: string
  line: number | null
  origin: 'game' | 'mod'
}

export interface LogReport {
  file: string
  kind: LogKind // file: relative to the Sims folder, forward slashes
  fileModifiedAt: IsoTime // the log file's own date; logs are ordered by this
  createdLocal: string | null // <createtime> as the game wrote it
  gameVersion: string | null
  categoryId: string | null // version: d.d.d.d from <buildsignature>
  message: string | null // first line of the error text, 300 characters at most
  count: number // reports in this file with this categoryId
  frames: LogFrame[] // innermost last, 60 at most; always empty for 'crash'
  modHints: string[] // one per distinct mod frame: path lowercased, '\' to '/', extension dropped
  completeness: 'complete' | 'cut-off'
}

// ── Folder facts and findings (PR 6)
export type ModSwitch = 'on' | 'off' | 'missing'

export type OptionsRead =
  | { status: 'ok'; mods: ModSwitch; scriptMods: ModSwitch }
  | { status: 'missing' }
  | { status: 'unreadable'; detail: string }

export interface FolderFacts {
  options: OptionsRead
  gameUpdatedAt: IsoTime | null // date of <install>/Game/Bin/TS4_x64.exe (G1 confirms it tracks patches)
  thumbCacheAt: IsoTime | null // date of localthumbcache.package
}

export type RuleId =
  | 'mods-off'
  | 'broken-resource-cfg'
  | 'folder-in-onedrive'
  | 'two-sims-folders'
  | 'log-names-mod'
  | 'known-ui-mod'
  | 'missing-dependency'
  | 'script-too-deep'
  | 'package-too-deep'
  | 'archive-in-mods'
  | 'broken-package'
  | 'wrong-game-package'
  | 'duplicate-files'
  | 'script-older-than-update'
  | 'stale-thumbnail-cache'
  | 'crash-without-cause'
  | 'culprit-package'
  | 'risky-script'
  | 'stray-program'
  | 'cloud-only-files'
  | 'ea-launch-error'

export type Severity = 'stop' | 'warn' | 'info'
export type Certainty = 'file-problem' | 'likely' | 'worth-testing' // badge: "File problem found", "Likely cause", "Worth testing"

export type FixRequest =
  | { fix: 'turn-mods-on' }
  | { fix: 'repair-resource-cfg' }
  | { fix: 'clear-caches' }
  | { fix: 'move-script-up'; files: RelPath[] }
  | { fix: 'move-package-up'; files: RelPath[] }
  | { fix: 'set-aside-files'; files: RelPath[] }
  | { fix: 'disable-group'; groupId: string }
  | { fix: 'enable-group'; groupId: string }

export type FixId = FixRequest['fix']

export interface Finding {
  id: string // the RuleId, or '<RuleId>:<groupId>' for per-group rules
  rule: RuleId
  severity: Severity
  certainty: Certainty
  title: string
  detail: string // the words she reads
  evidence: string[] // lines for the closed "Technical details" box
  files: RelPath[]
  groupIds: string[] // what the finding is about
  fixes: FixRequest[] // ready to run; empty when there is no one-click fix
  next: 'none' | 'fifty-fifty' | 'pick-folder'
}

// ── Scan (PR 7, extended v0.5.0)
export type Symptom =
  | 'closes'
  | 'freezes'
  | 'wont-load'
  | 'broken-ui'
  | 'mods-not-showing'
  | 'world-select-loop'
  | 'one-save-or-lot'
  | 'not-sure'

export type ExceptionVerdictKind =
  | 'safe-to-ignore'
  | 'update-mod'
  | 'set-aside'
  | 'likely-game-bug'
  | 'run-fifty-fifty'

export interface ExceptionVerdict {
  kind: ExceptionVerdictKind
  headline: string
  summary: string
  suspectGroupIds: string[]
  suspectLabels: string[]
  logFiles: string[]
}

export interface ChangedModItem {
  groupId: string
  label: string
  hasScript: boolean
}

export interface ScanChanges {
  sinceAt: IsoTime
  gameVersion: { from: string; to: string } | null
  added: ChangedModItem[]
  updated: ChangedModItem[]
  removed: ChangedModItem[]
}

export interface Scan {
  id: string
  at: IsoTime
  tookMs: number
  symptom: Symptom
  folder: SimsFolder
  otherFolders: SimsFolder[]
  game: GameInstall | null
  gameRunning: GameRunState
  facts: FolderFacts
  inventory: Inventory
  logs: LogReport[]
  findings: Finding[]
  modsFreeBytes?: number
  changes?: ScanChanges | null
  exceptionVerdict?: ExceptionVerdict | null
  culprit?: CulpritReport
  scriptSafety?: ScriptSafetyReport
  saveSafety?: SaveSafetyFacts
}

export type ScanResult =
  | { status: 'done'; scan: Scan }
  | { status: 'failed'; why: 'folder-not-found' | 'folder-unreadable' | 'unexpected'; detail: string }

export interface Progress {
  task: 'scan' | 'backup' | 'fix' | 'share' | 'studio3d-addon' | 'studio3d-job' | 'cc-inspector' | 'townie-fix' // v0.6.0 adds studio3d; v0.8.0 adds cc-inspector; v0.10.0 adds townie-fix
  stage:
    | 'counting'
    | 'mods'
    | 'logs'
    | 'safety-checks'
    | 'rules'
    | 'copying' // also townie-fix: staging the checked copies
    | 'checking' // also townie-fix: reading each file again
    | 'moving'
    | 'sending'
    | 'getting'
    | 'downloading' // studio3d-addon: done/total in bytes
    | 'unpacking' // studio3d-addon: done/total in files
    | 'building' // studio3d-job: done/total in steps
    | 'packing' // studio3d-job
    | 'measuring' // cc-inspector (v0.10.0): the performance check
    | 'verifying' // townie-fix (v0.10.0): checking each staged copy
  done: number
  total: number | null // null while still counting
}

export interface Settings {
  welcome: 'not-seen' | 'seen'
  folderPath: string | null
}

export interface LocateView {
  folders: SimsFolder[]
  game: GameInstall | null
  gameRunning: GameRunState
}

export type ReportResult =
  | { status: 'saved'; fileName: string; entries: string[] }
  | { status: 'failed'; why: 'no-scan' | 'write-refused' | 'unexpected'; detail: string }

// ── Safety (PRs 8 and 9)
export type GateRefusal =
  | { reason: 'saves-or-tray'; path: string }
  | { reason: 'outside-allowed-area'; path: string }
  | { reason: 'link-escape'; path: string }
  | { reason: 'not-a-sims-folder'; path: string }
  | { reason: 'game-running' }
  | { reason: 'game-state-unknown' }
  | { reason: 'no-verified-backup'; backup: 'none' | 'stale' | 'unknown' }
  | { reason: 'check-failed'; path: string } // a check itself errored; fail closed

export type BackupStatus =
  | { state: 'verified'; backupId: string; at: IsoTime }
  | { state: 'stale'; backupId: string; at: IsoTime }
  | { state: 'none' }
  | { state: 'unknown'; detail: string }

export interface BackupRecord {
  id: string
  at: IsoTime
  folderPath: string
  files: number
  bytes: number
  state: 'copying' | 'verified' | 'failed'
}

export type BackupRefusal =
  | 'game-running'
  | 'game-state-unknown'
  | 'backup-folder-in-onedrive'
  | 'not-enough-space'
  | 'sims-folder-missing'
  | 'backup-already-running'
  | 'backup-folder-in-sims-folder'

export type BackupResult =
  | { status: 'verified'; record: BackupRecord }
  | { status: 'refused'; reason: BackupRefusal }
  | { status: 'failed'; detail: string }

export interface BackupSummary {
  status: BackupStatus
  verifiedCount: number
  totalBytes: number
  reclaimableBytes: number
  reclaimableBackups: number
  canPrune: boolean
}

export type BackupPruneResult =
  | { status: 'done'; freedBytes: number; removedBackups: number; summary: BackupSummary }
  | { status: 'refused'; why: 'busy' | 'fifty-fifty-running' | 'unsafe-state' | 'nothing-to-prune' }
  | { status: 'failed'; detail: string }

export type StepState = 'pending' | 'applied' | 'reverted'

export type JournalStep =
  | {
      kind: 'move'
      from: string
      to: string
      bytes: number
      sha256: Sha256
      state: StepState
      /** v0.10.0, townie-fix only: which half of a same-path pair this is, and the other half's hash. */
      swap?: { role: 'out' | 'in'; otherSha256: Sha256 }
    }
  | { kind: 'edit'; path: string; savedCopy: string; beforeSha256: Sha256; afterSha256: Sha256; state: StepState }
  | { kind: 'remove-cache'; path: string; state: StepState } // never undone: the game rebuilds caches

/**
 * Enabling a group is the undo of its disable entry. The two share kinds are a save swap (PR 14). install-mod puts
 * a mod Tyler made into Mods (PR 17).
 */
export type ActionKind =
  | Exclude<FixId, 'enable-group'>
  | 'turn-mods-off'
  | 'share-receive'
  | 'share-restore'
  | 'install-mod'
  | 'townie-fix' // v0.10.0: a checked copy swapped in for each file, pair by pair

export type JournalOrigin =
  | { by: 'fix' }
  | { by: 'auto-fix'; runId: string; issue: AutoFixIssue }
  | { by: 'fifty-fifty'; sessionId: string; round: number }
  | { by: 'share'; shareId: string; seq: number | null } // seq null: an old copy put back
  | { by: 'play-set'; setId: string | null; switchId: string } // setId null = "Play without mods" or "Restore all"

export interface JournalEntry {
  id: string
  at: IsoTime
  action: ActionKind
  summary: string
  origin: JournalOrigin
  folderPath: string
  groupId: string | null
  groupLabel: string | null // the group's label when the entry is about one group, copied from ActionPlan
  hasScript: boolean // the group has a .ts4script; false when groupId is null
  backupId: string | null // null: the entry made no backup, which is every save swap (share-receive, share-restore)
  steps: JournalStep[]
  status: 'in-progress' | 'done' | 'undone' | 'needs-attention'
  undo: 'can-undo' | 'cannot-undo'
  undoneAt: IsoTime | null
}

/** What the start-up recovery did (journal:recovery): the entries it settled, or that it could not run at all. */
export type StartupRecovery = { status: 'finished'; touched: JournalEntry[] } | { status: 'failed' }

// ── Fixes (PR 10)
/** What the renderer sends. Main looks the request up in its own last scan. */
export type FixCall =
  | { via: 'finding'; findingId: string; fix: FixId }
  | { via: 'group'; fix: 'disable-group' | 'enable-group'; groupId: string }
  | { via: 'cc-inspector'; fix: 'set-aside-files'; snapshotId: string; packageIds: string[] }

export type FixRefusal =
  | { why: 'gate'; refusal: GateRefusal }
  | { why: 'backup'; reason: BackupRefusal | 'backup-failed' }
  | { why: 'out-of-date'; detail: 'no-scan' | 'unknown-finding' | 'unknown-group' | 'file-changed' | 'nothing-to-do' }
  | { why: 'fifty-fifty-running' }
  | { why: 'not-started' } // the action failed before anything changed (for example the journal could not be written)

export type FixOutcome =
  | { status: 'done'; entry: JournalEntry }
  | { status: 'refused'; refusal: FixRefusal } // refused: nothing changed
  | { status: 'stopped-part-way'; entry: JournalEntry; detail: string } // History shows it and can undo it

export interface DisabledGroup {
  groupId: string
  label: string
  entryId: string
  at: IsoTime
  origin: JournalOrigin['by'] // 'fix' or 'fifty-fifty': who set the group aside
}

// ── 50/50 (PR 11)
export type FiftyPhase = 'close-curseforge' | 'ready-to-test' | 'awaiting-answer' | 'found' | 'stopped'
export type FiftyAnswer = 'crashed' | 'worked' | 'not-sure'

export interface FiftyFifty {
  id: string
  startedAt: IsoTime
  folderPath: string
  phase: FiftyPhase
  round: number // 0 is the control round: every group set aside. The halving rounds follow from 1
  roundsAtMost: number // ceil(log2(groups at the start)) + 1, the control round included
  groups: ModGroup[] // as scanned when the test started
  suspects: string[] // group ids that may still be the cause; script groups first, then by label
  parked: string[]
  inMods: string[] // the half of the suspects set aside this round, and the half still in Mods
  cleared: string[]
  culprit: string | null // cleared: ruled out and back in Mods
  history: { round: number; parked: string[]; answer: FiftyAnswer }[]
}

/** fiftyfifty.json is there but cannot be read as a session. Her way out is `fifty:stop`, which puts every group back. */
export interface FiftyDamaged {
  status: 'damaged'
}

/** What `fifty:get` answers: the session, null when there is none, or FiftyDamaged. FiftyFifty has no `status`. */
export type FiftyGet = FiftyFifty | null | FiftyDamaged

export type FiftyResult =
  | { status: 'ok'; state: FiftyFifty | null }
  | { status: 'refused'; refusal: FixRefusal }
  | { status: 'stopped-part-way'; state: FiftyFifty; detail: string }

/**
 * A stop on a damaged progress file that ended part way: there is no session to hand back, so `state` is null.
 * notBack: the labels of the groups the 50/50 test set aside that are still out of Mods, in every folder it ran
 * on. Groups she set aside herself (origin 'fix') are never listed. Stop can be tried again.
 */
export interface FiftyStopPartWay {
  status: 'stopped-part-way'
  state: null
  notBack: string[]
  detail: string
}

/** What `fifty:stop` answers: a FiftyResult, or FiftyStopPartWay when the damaged-file put-back ends part way. */
export type FiftyStopResult = FiftyResult | FiftyStopPartWay

// ── AI help (PR 12)
export type KeyStatus = 'set' | 'not-set' | 'encryption-unavailable'
/** What setKey answers: a KeyStatus, or 'not-saved' when the new key was refused and the old one is still stored. */
export type KeySetResult = KeyStatus | 'not-saved'

export type PlanAction = 'connect' | 'enable' | 'cancel' | 'disconnect' | 'usage'
export type PlanState = 'unavailable' | 'disconnected' | 'connecting' | 'reauth_required' | 'permission' | 'ready'
  | 'failed' | 'local-only' | 'ineligible'

export interface AssistStatus {
  plan?: PlanState
  key: KeyStatus
  offer: 'offer' | 'hide'
}

export type AssistProvider = 'claude' | 'chatgpt'

export interface AssistPreview {
  provider?: AssistProvider
  model?: string
  planProblem?: 'limit-reached' | 'plan-access' | 'error'
  claudeAvailable?: boolean
  plan?: PlanState
  id: string
  text: string
} // text: exactly what will be sent

export type AssistAnswer =
  | { status: 'answered'; text: string }
  | { status: 'no-answer'; why: 'plan-access' | 'no-key' | 'key-rejected' | 'declined' | 'offline' | 'limit-reached' | 'preview-expired' | 'error' } // key-rejected: HTTP 401

// ── Updates (PR 13)
export type UpdateState =
  | { state: 'off'; current: string; why: 'not-installed-app' | 'switched-off' | 'unsafe-install-folder' } // current: About shows it
  | { state: 'idle'; current: string; checkedAt: IsoTime | null; justUpdated: boolean }
  | { state: 'checking'; current: string }
  | { state: 'available'; current: string; next: string }
  | { state: 'downloading'; current: string; next: string; percent: number }
  | { state: 'ready'; current: string; next: string } // downloaded, checksum passed, waits for her click
  | { state: 'failed'; current: string; step: 'check' | 'download'; why: 'offline' | 'bad-file' | 'error' }

export type UpdateInstall = { status: 'restarting' } | { status: 'refused'; why: 'busy' | 'not-ready' }

// ── Share saves (PR 14)
export type PcRole = 'lila' | 'tyler'

export type ShareLinkState =
  | { state: 'no-role' }
  | { state: 'no-folder' }
  | { state: 'folder-missing' } // chosen before, not there now
  | { state: 'waiting'; since: IsoTime }
  | { state: 'same-role' } // the other PC says it is this PC
  | { state: 'connected'; otherSeenAt: IsoTime; otherHeardUs: boolean }
  | { state: 'damaged' } // share.json cannot be read

export interface ShareSettings {
  role: PcRole | null
  folderLabel: string | null
  keepOld: number
  keepInDrive: number
}

export interface LocalSave {
  slotId: string // 'Slot_0000000a', never a path
  savedAt: IsoTime
  bytes: number
  shareId: string | null
}

export type ModNeed = { key: string; name: string; hasScript: boolean; state: 'missing' | 'other-version' } & (
  | { source: 'curseforge'; linkId: string }
  | { source: 'other'; files: string[]; linkId: string | null; shownLink: string | null } // shownLink: the full address
)

export interface ShareNeeds {
  game: 'same' | 'theirs-newer' | 'theirs-older' | 'unknown'
  theirVersion: string | null
  packs: { code: PackCode; name: string | null }[]
  mods: ModNeed[]
  modsOff: boolean // mods are off on this PC
}

export interface IncomingSave {
  seq: number
  from: PcRole
  sentAt: IsoTime
  state: 'arriving' | 'ready' | 'damaged' | 'needs-newer-app'
  will: 'replace' | 'add' | 'ask' | null
  needs: ShareNeeds | null // null until the manifest can be read
}

export interface SharedSave {
  shareId: string
  name: string
  here: { slotId: string; savedAt: IsoTime; changed: boolean } | null // changed: played here since the last handoff
  lastSent: { seq: number; at: IsoTime; gotAt: IsoTime | null } | null
  incoming: IncomingSave | null
  ask: 'which-to-keep' | null
  canSend: 'yes' | 'nothing-new' | 'get-first' | 'answer-first' | 'save-missing'
}

export interface ShareView {
  link: ShareLinkState
  settings: ShareSettings
  saves: SharedSave[]
  aiFind: 'offer' | 'hide'
}

export type ShareRefusal =
  | { why: 'gate'; refusal: GateRefusal }
  | { why: 'backup'; reason: BackupRefusal | 'backup-failed' }
  | { why: 'game-running' }
  | { why: 'game-state-unknown' }
  | { why: 'fifty-fifty-running' }
  | { why: 'not-connected' }
  | { why: 'state-damaged' }
  | { why: 'not-ready'; state: 'arriving' | 'damaged' | 'needs-newer-app' }
  | { why: 'game-older'; theirs: string; ours: string }
  | { why: 'nothing-new' }
  | { why: 'get-first' }
  | { why: 'answer-first' }
  | { why: 'out-of-date'; detail: 'unknown-save' | 'unknown-share' | 'file-changed' | 'no-free-slot' }

export type ShareSendResult =
  | { status: 'sent'; view: ShareView }
  | { status: 'refused'; refusal: ShareRefusal }
  | { status: 'failed'; detail: string }

export type ShareReceiveResult =
  | { status: 'replaced' | 'added' | 'kept-both' | 'restored'; entry: JournalEntry; view: ShareView }
  | { status: 'already-here'; view: ShareView }
  | { status: 'refused'; refusal: ShareRefusal }
  | { status: 'stopped-part-way'; entry: JournalEntry; detail: string }

export interface OldSave {
  oldId: string
  shareId: string
  name: string
  savedAt: IsoTime
  replacedAt: IsoTime
  bytes: number
}

export interface FindPreview {
  id: string
  text: string // exactly what will be sent
}

export type FindAnswer =
  | { status: 'found'; linkId: string; shownLink: string; host: string; place: 'usual' | 'creator-site' | 'not-usual'; why: string }
  | { status: 'not-found' }
  | { status: 'no-answer'; why: Extract<AssistAnswer, { status: 'no-answer' }>['why'] }

// ── Save copies (PR 15, briefs/pr-15.md)
export type SaveCopyReason = 'by-hand' | 'game-updated' | 'before-change' | 'before-play'

export interface SaveCopyFile {
  name: string // Slot_<8 hex>.save
  bytes: number
  sha256: string
  savedAt: IsoTime
}

export interface SaveCopy {
  id: string
  at: IsoTime
  reason: SaveCopyReason
  gameVersion: string | null
  saves: SaveCopyFile[]
  trayFiles: number
  bytes: number
  status: 'checked' | 'broken'
}

export type SaveCopyMade =
  | { kind: 'done'; copy: SaveCopy }
  | { kind: 'refused'; why: 'game-running' | 'game-state-unknown' | 'no-folder' | 'disk-full' | 'error' }

export type SavePutBack =
  | { kind: 'done'; newSlot: string } // e.g. "Slot_0000000b.save"
  | {
      kind: 'refused'
      why: 'game-running' | 'game-state-unknown' | 'copy-broken' | 'not-found' | 'no-free-slot' | 'error'
    }

// ── Patch day guard and the Play button (PR 16, briefs/pr-16.md)
export interface GameVersionWatch {
  current: string | null
  lastSeen: string | null
  changed: boolean // both known and different
  seenAt: IsoTime | null
}

export interface WaitingOnMod {
  groupId: string
  label: string
  entryId: string
  setAsideAt: IsoTime
  state: 'waiting' | 'updated' | 'back-in-mods' | 'not-curseforge'
  updatedAt: IsoTime | null
}

/** "Clear the old copy" on a back-in-mods entry: removes that entry's holding folder in app data. */
export type ClearHoldingResult = { kind: 'done' } | { kind: 'refused'; why: 'not-found' | 'not-back-in-mods' | 'error' }

export type PlayAnswer =
  | { kind: 'started'; saveCopy?: BeforePlayCopy }
  | { kind: 'stopped'; why: 'game-updated'; watch: GameVersionWatch }
  | { kind: 'stopped'; why: 'risky-script'; risky: RiskyScript[] }
  | { kind: 'refused'; why: 'already-running' | 'no-install' | 'error' | 'gpu-job-running' } // gpu-job-running: v0.6.0, a 3D GPU job holds the GPU

// ── Asking Tyler for a mod (PR 17, briefs/pr-17.md)
export interface ModDelivery {
  title: string
  note: string
  files: { name: string; bytes: number }[]
  hasScript: boolean
}

export interface ModRequest {
  id: string
  at: IsoTime
  text: string
  status: 'sent' | 'ready' | 'installed' | 'broken'
  delivery: ModDelivery | null
}

export type ModFolderState =
  | { kind: 'set'; path: string }
  | { kind: 'not-set' }
  | { kind: 'missing' | 'wrong-name' | 'in-sims-folder'; path: string }

export type ModRequestSent =
  | { kind: 'sent'; request: ModRequest }
  | { kind: 'refused'; why: 'no-folder' | 'too-long' | 'empty' | 'error' }

// ── In-App AI Mod Maker (v0.4.0, docs/plan/v0.4.0-mod-maker.md)
export type MakerModKind = 'script' | 'tuning' | 'mixed'

export type MakerFileKind = 'ts4script' | 'package'

export type MakerProjectStatus = 'draft' | 'ready' | 'installed' | 'needs-fix' | 'failed'

export interface MakerBudgetSummary {
  monthKey: string // UTC YYYY-MM
  monthlyCapCents: number // 10_000 ($100.00)
  monthlySpentCents: number // conservative integer cents, rounded up
  monthlyRemainingCents: number
  perModCapCents: number // 400 ($4.00)
  monthlyCapReached: boolean
  damaged: boolean // fail-closed: unreadable/corrupt budget file blocks spend
}

export interface MakerModFileSpec {
  name: string // filename inside Mods/<single-folder>/
  kind: MakerFileKind
  bytes: number
  sha256: Sha256
}

export interface MakerProject {
  id: string // m-yyyymmdd-hhmmss-xxxx
  createdAt: IsoTime
  updatedAt: IsoTime
  title: string
  prompt: string // redacted plain-English description
  summary: string // plain-English explanation of what the mod does
  kind: MakerModKind
  version: number // 1 for initial build, incremented per Fix this mod patch
  status: MakerProjectStatus
  hasScript: boolean
  spentCents: number
  perModCapReached: boolean
  installedFolder: string | null // single folder name inside Mods/ (depth 1)
  installedGroupId: string | null // maker:<projectId>
  lastEntryId: string | null // journal entry id for History / Undo
  files: MakerModFileSpec[]
  lastError: string | null
}

export type MakerAskTylerReason =
  | 'needs-3d-or-cas'
  | 'use-3d-creator' // v0.6.0 (PR 3D-8): furniture or decor, which the 3D Creator makes instead
  | 'monthly-cap-reached'
  | 'per-mod-cap-reached'
  | 'no-key'
  | 'encryption-unavailable'

export type MakerEligibility =
  | { kind: 'ok' }
  | { kind: 'ask-tyler'; why: MakerAskTylerReason; message: string }

export interface MakerStatus {
  keyStatus: KeyStatus
  planStatus?: PlanState
  defaultProvider?: AssistProvider
  budget: MakerBudgetSummary
  canBuild: boolean
}

export interface MakerBuildPreview {
  id: string
  projectId: string // stable draft id so retrying a failed initial build stays under the same per-mod cap
  text: string // redacted preview of what will be sent
  provider?: AssistProvider
  isSubscription?: boolean
  eligibility: MakerEligibility
  estimatedMaxCents: number
}

export type MakerBuildFailure =
  | 'safety-blocked'
  | 'invalid-output'
  | 'cut-off'
  | 'key-rejected'
  | 'declined'
  | 'offline'
  | 'limit-reached'
  | 'budget-damaged'
  | 'error'

export type MakerBuildResult =
  | { status: 'ready'; project: MakerProject; budget: MakerBudgetSummary }
  | { status: 'ask-tyler'; projectId: string | null; why: MakerAskTylerReason; message: string; budget: MakerBudgetSummary }
  | { status: 'failed'; projectId: string | null; why: MakerBuildFailure; detail: string; budget: MakerBudgetSummary }

export interface MakerFixPreview {
  id: string
  projectId: string
  logFile: string
  text: string // redacted traceback + mod context that will be sent
  provider?: AssistProvider
  isSubscription?: boolean
  eligibility: MakerEligibility
  estimatedMaxCents: number
}

// ── v0.5.0 One-Click Auto-Fixer & Post-Patch Mod Status (docs/plan/v0.5.0-auto-fix.md)
export type AutoFixIssue =
  | 'crashing'
  | 'broken-ui'
  | 'mods-not-showing'
  | 'world-select-loop'
  | 'other'
  // v0.11.0 Patch Day step 2. Deterministic only: never in autofix/handlers.ts VALID_ISSUES, so never reachable by
  // autofix:preview or AI.
  | 'after-update'

export interface AutoFixStepPreview {
  id: string
  fix: Exclude<FixId, 'enable-group'>
  label: string
  detail: string
  undoable: boolean
  source: 'deterministic' | 'ai'
  findingId: string | null
  groupId: string | null
}

export interface AutoFixPlanPreview {
  planId: string
  issue: AutoFixIssue
  headline: string
  summary: string
  steps: AutoFixStepPreview[]
  advisories: string[]
  canOfferAi: boolean
  aiPreviewText?: string | null
  aiUsed: boolean
  aiVerdict: ExceptionVerdictKind | null
  aiExplanation: string | null
  recommendSmartFiftyFifty: boolean
  prioritizedFiftyGroupIds: string[]
}

export type AutoFixRunOutcome =
  | {
      status: 'done'
      runId: string
      issue: AutoFixIssue
      entries: JournalEntry[]
      skippedNotes: string[]
      scan: Scan
    }
  | { status: 'refused'; refusal: FixRefusal }
  | {
      status: 'stopped-part-way'
      runId: string
      issue: AutoFixIssue
      entries: JournalEntry[]
      skippedNotes?: string[]
      detail: string
      scan: Scan | null
    }

export type AutoFixUndoOutcome =
  | { status: 'done'; entries: JournalEntry[] }
  | { status: 'refused'; refusal: FixRefusal }
  | { status: 'stopped-part-way'; entries: JournalEntry[]; detail: string }

// 'not-checked' (v0.11.0): her game is newer than the catalog entry's checkedFor, so the old verdict is not shown.
export type ModPatchStatus = 'broken' | 'update-needed' | 'updated' | 'cleared' | 'unknown' | 'not-checked'

export interface ModStatusEntry {
  groupId: string
  label: string
  knownModId: string | null
  category: 'ui' | 'script' | 'core-library' | 'other'
  status: ModPatchStatus
  source: 'local-rules' | 'catalog' | 'scarlets-realm'
  note: string
  checkUrl: string | null
  patch: ModStatusPatchFacts | null // v0.11.0; null: v1 local rules only (no catalog entry)
}

export interface ModStatusReport {
  checkedAt: IsoTime
  gameVersion: string | null
  source: 'local-only' | 'scarlets-realm'
  onlineStatus: 'idle' | 'ok' | 'offline' | 'unavailable'
  entries: ModStatusEntry[]
  unknownCount: number
  updateNote: PatchDayUpdateNote | null // v0.11.0: the catalog's whole-update note for her game version
  catalogCheckedFor: string | null // v0.11.0: newest game version the shipped catalog was checked against
}

// 3D Creator PC Checker (Phase 1)
export type Studio3dTier = 'high-local' | 'mid-local' | 'tight-local' | 'procedural-only'

export type Studio3dModelId =
  | 'trellis2-gguf-q8'
  | 'trellis2-gguf-q4'
  | 'triposr-mvadapter'
  | 'procedural-blender'

export interface Studio3dGpuInfo {
  name: string
  vramMB: number
  vramGB: number
  driverVersion: string
  computeCap: string | null
  isBlackwell: boolean
  driverOk: boolean
}

export interface Studio3dHardware {
  nvidia: Studio3dGpuInfo | null
  systemRamGB: number
  cpuModel: string | null
  freeDiskGB: number | null
}

export type Studio3dWarningCode =
  | 'blackwell-driver-old'
  | 'disk-below-high'
  | 'disk-below-mid'
  | 'disk-below-tight'
  | 'disk-unknown'
  | 'ram-below-mid'

/** Phase 1's recommended item IDs, pinned by the v0.6.0 contract (PR 3D-2). */
export type Studio3dItemId =
  | 'portable-blender'
  | 'portable-blender-core'
  | 'auto-remesher'
  | 'mv-adapter'
  | 'trellis2-q8'
  | 'trellis2-q4'
  | 'triposr'
  | 'modular-studio'

export interface Studio3dRecommendedItem {
  id: Studio3dItemId
  name: string
  description: string
  sizeLabel: string
  estimatedGB: number
}

export interface Studio3dRecommendation {
  tier: Studio3dTier
  modelId: Studio3dModelId
  modelLabel: string
  estimatedDownloadGB: number
  downloadLabel: string
  installSizeLabel: string
  recommendedItems: Studio3dRecommendedItem[]
  components: string[]
  headline: string
  summary: string
  tip: string | null
  reason: string
  warnings: string[]
  warningCodes: Studio3dWarningCode[]
}

export interface Studio3dPcCheckResult {
  checkedAt: IsoTime
  tier: Studio3dTier
  downloadLabel: string
  installSizeLabel: string
  estimatedDownloadGB: number
  freeDiskGB: number | null
  recommendedItems: Studio3dRecommendedItem[]
  headline: string
  summary: string
  tip: string | null
}

export interface Studio3dPcStatus {
  lastCheck: Studio3dPcCheckResult | null
}

// ── v0.6.0 3D Furniture & Decor Creator contract (PR 3D-2). Plan: docs/plan/v0.6.0-3d-creator.md

/**
 * Off until PR 3D-4 turns Picture mode on. While false, every studio3d:* channel after Phase 1 answers a clean
 * not-ready shape and changes nothing. Shared so main's stubs and the renderer read the same flag.
 */
export const STUDIO3D_READY: boolean = true

/** One downloadable unit of the add-on. A Studio3dItemId (what she sees) maps to one or more of these. */
export type Studio3dComponentId =
  | 'blender'
  | 'blender-skills'
  | 'autoremesher'
  | 'python'
  | 'sd-turbo'
  | 'trellis-cpp'
  | 'trellis2-q8'
  | 'trellis2-q4'
  | 'triposr'
  | 'mv-adapter'
  | 'cc0-library'

/** One file of a component, as compiled into src/main/studio3d/addon/manifest.ts (PR 3D-5). Values come from docs/research/studio3d-pins.md. */
export interface Studio3dManifestFile {
  url: string // https only, allowlisted host; redirects followed by hand to allowlisted hosts
  mirrorUrl: string | null // a copy on our own GitHub Release, only for MIT, Apache-2.0 or CC0 files; same bytes and hash
  bytes: number
  sha256: Sha256
  archive: 'zip' | 'none'
  unpackTo: string // relative folder under addons\studio3d\tools\ (or library\ for 'cc0-library')
  entries: number | null // zip: exact entry count (zip-bomb bound); null for 'none'
  unpackedBytes: number | null // zip: exact unpacked bytes; null for 'none'
  treeSha256: Sha256 | null // zip: SHA-256 of the sorted "path\tsize\tsha256\n" list of every unpacked file
}

export interface Studio3dManifestComponent {
  id: Studio3dComponentId
  version: string
  license: string // SPDX identifier
  files: Studio3dManifestFile[]
  peakInstallBytes: number // download + unpacked, the most it holds at once
  launcher: string | null // relative path of the exe run/launch.ts starts, null when nothing is started directly
}

export interface Studio3dManifest {
  format: 1
  components: Studio3dManifestComponent[]
  items: Record<Studio3dItemId, Studio3dComponentId[]>
}

export type Studio3dComponentState =
  | 'not-installed'
  | 'downloading'
  | 'unpacking'
  | 'checking'
  | 'installed'
  | 'needs-update' // an app update changed its pin; the modes that need it stay off until she updates
  | 'interrupted' // a cut-off install: "Setup didn't finish: Continue / Remove"
  | 'failed'

export interface Studio3dComponentStatus {
  id: Studio3dComponentId
  name: string // plain-English
  version: string // the pinned version
  installedVersion: string | null
  state: Studio3dComponentState
  downloadBytes: number
  detail: string | null // plain-English reason for 'failed'
}

export interface Studio3dAddonStatus {
  ready: boolean // STUDIO3D_READY and a finished PC check
  tier: Studio3dTier | null
  components: Studio3dComponentStatus[]
  totalDownloadBytes: number // "Install all (X.X GB)", from the compiled manifest
  freeDiskBytes: number | null
  enoughDisk: boolean // free >= peak install bytes + 15 GB (2 GB for 'procedural-only')
  interrupted: boolean
  busy: boolean // an install or a job is running
}

export type Studio3dAddonRefusal =
  | 'not-ready'
  | 'busy'
  | 'low-disk'
  | 'game-running'
  | 'offline'
  | 'download-failed'
  | 'check-failed' // size, SHA-256, entry or tree hash did not match the manifest
  | 'gate'

export type Studio3dAddonInstallBy = 'sd-turbo' | 'install-all' | 'continue' | 'update'

export type Studio3dAddonResult =
  | { status: 'done'; addon: Studio3dAddonStatus }
  | { status: 'cancelled'; addon: Studio3dAddonStatus } // that component's partial files were removed
  | { status: 'nothing-running'; addon: Studio3dAddonStatus }
  | { status: 'refused'; why: Studio3dAddonRefusal; message: string; addon: Studio3dAddonStatus }

// Projects and creation modes
export type Studio3dMode = 'picture' | 'describe' | 'photo' | 'modular'

/** In delivery order: 3D-4, then 3D-8, then 3D-10. */
export type Studio3dArchetype =
  | 'wall-painting'
  | 'rug'
  | 'tabletop-decor'
  | 'table-plant'
  | 'floor-plant'
  | 'side-table'
  | 'lamp'
  | 'dining-chair'
  | 'armchair'

export type Studio3dProjectStatus = 'draft' | 'building' | 'ready' | 'installed' | 'failed'

export interface Studio3dProject {
  id: string // s3-yyyymmdd-hhmmss-xxxx
  createdAt: IsoTime
  updatedAt: IsoTime
  title: string
  mode: Studio3dMode
  archetype: Studio3dArchetype
  status: Studio3dProjectStatus
  swatchCount: number
  swatches: Studio3dSwatch[] // index 0 is the original; PR 3D-9 adds color variants
  triangles: number | null // LOD0, null until built
  spentCents: number // Claude cost for this creation, under the $4 per-creation cap
  installedFolder: string | null // single folder name inside Mods/ (depth 1)
  installedGroupId: string | null // studio3d:<projectId>
  lastEntryId: string | null // journal entry id for History / Undo
  lastError: string | null
}

export type Vec3 = [number, number, number]

/** One color variant of a creation (PR 3D-9). */
export interface Studio3dSwatch {
  index: number
  name: string
  colorHex: string // '#rrggbb', the swatch chip in the catalog
}

/** A recolor request: tint her creation's texture toward this color. */
export interface Studio3dSwatchSpec {
  name: string
  colorHex: string
}

/** One part placed by the Modular builder (PR 3D-13), from a CC0 kit in addons\studio3d\library\. */
export interface Studio3dModularPart {
  partId: string
  position: Vec3 // metres
  rotationDeg: number // around the up axis
  scale: number
  materialId: string | null
}

/**
 * Typed arrays for the Three.js viewer. Main parses the GLB and decodes the pixels; the renderer only builds a
 * BufferGeometry and a DataTexture. No blob: URLs, no WASM, so RENDERER_CSP does not change.
 */
export interface Studio3dPreviewMesh {
  projectId: string
  lod: 0 | 1 | 2
  positions: Float32Array // xyz per vertex
  normals: Float32Array // xyz per vertex
  uvs: Float32Array // uv per vertex
  indices: Uint32Array // three per triangle
  texture: { width: number; height: number; rgba: Uint8Array } | null // width * height * 4 bytes
  bounds: { min: Vec3; max: Vec3 } // metres
}

/** studio3d:pick-image: main's own dialog. Main never returns the path; the renderer re-encodes to PNG (drops EXIF). */
export type Studio3dPickedImage =
  | { status: 'picked'; name: string; bytes: Uint8Array }
  | { status: 'cancelled' }
  | { status: 'refused'; why: 'not-ready' | 'too-big' | 'not-an-image' }

export interface Studio3dCreateRequest {
  mode: Studio3dMode
  archetype: Studio3dArchetype
  title?: string
  prompt?: string // 'describe'
  provider?: AssistProvider // 'describe': ChatGPT subscription or Claude API key
  imagePng?: Uint8Array // 'picture' and 'photo': re-encoded by the renderer
  projectId?: string // remaking an existing project keeps it under the same per-creation cap
  swatches?: Studio3dSwatchSpec[] // PR 3D-9: add color variants to an existing project (projectId set)
  modular?: { kitId: string; parts: Studio3dModularPart[] } // 'modular' (PR 3D-13)
}

export type Studio3dEligibility =
  | MakerEligibility
  | { kind: 'not-ready' }
  | { kind: 'needs-addon'; components: Studio3dComponentId[] }
  | { kind: 'sandbox-off' } // Mode B stays off (fail closed) when sandbox-run.exe cannot start (Tyler, 2026-11-28)
  | { kind: 'game-running' }

export interface Studio3dCreatePreview {
  id: string // also the job id for studio3d:job-cancel and studio3d:qa-sheet
  projectId: string
  text: string // redacted: what will be sent to Claude, or that nothing leaves the PC
  sendsToClaude: boolean // false for 'picture', 'photo' and 'modular' by default
  provider?: AssistProvider
  isSubscription?: boolean
  eligibility: Studio3dEligibility
  estimatedMaxCents: number
}

export type Studio3dCreateFailure =
  | 'safety-blocked'
  | 'invalid-output'
  | 'does-not-fit' // "this doesn't fit as a dining chair, try Armchair or Decor"
  | 'sandbox-unavailable'
  | 'game-running'
  | 'low-vram'
  | 'cancelled'
  | 'cut-off'
  | 'key-rejected'
  | 'declined'
  | 'offline'
  | 'limit-reached'
  | 'budget-damaged'
  | 'error'

export type Studio3dCreateResult =
  | { status: 'ready'; project: Studio3dProject }
  // The renderer renders a fixed-size contact sheet from studio3d:preview-mesh and answers with studio3d:qa-sheet.
  | { status: 'needs-qa'; jobId: string; projectId: string; round: 1 | 2 }
  | { status: 'ask-tyler'; projectId: string | null; why: MakerAskTylerReason; message: string }
  | { status: 'failed'; projectId: string | null; why: Studio3dCreateFailure; message: string }
  | { status: 'not-ready' }

export type Studio3dJobCancel = { status: 'cancelled' } | { status: 'nothing-running' }

// ── v0.7.0 Theme Packs (TP-6). Plan: docs/plan/v0.7.0-theme-pack.md

/**
 * Live since v0.7.0 after Gate 3 and live Sims 4 1.130.60.1030 checks passed (plan §1). When false, every
 * themepack:* channel answers a clean not-ready shape and changes nothing, and the nav hides Theme Packs.
 * Shared so main and the renderer read one flag.
 */
export const THEMEPACK_READY: boolean = true

export interface ThemePackStatus {
  ready: boolean // THEMEPACK_READY
  hasKey: boolean // the mod-making key is set on this PC
  budget: MakerBudgetSummary | null // null while not ready or when the budget cannot be read
}

/** 'draft': planned, its objects not made yet. 'ready': built, not in her game. 'installed': in her game now. */
export type ThemePackViewStatus = 'draft' | 'ready' | 'installed'

/** One thing in a pack. Raw ids only: the renderer turns them into plain words. */
export type ThemePackItem =
  | { kind: 'object'; template: string; isLamp: boolean }
  | { kind: 'gameplay'; tuningType: string }

export interface ThemePackView {
  packId: string
  title: string
  status: ThemePackViewStatus
  objectCount: number
  tuningCount: number
  hasScript: boolean
  installedFolder: string | null // one folder inside Mods/, set while any of it is in her game
  lastEntryId: string | null // the History entry that put it there
  updatedAt: IsoTime
  items: ThemePackItem[]
}

export type ThemePackPreviewEligibility =
  | { kind: 'ok' }
  | { kind: 'refused'; message: string } // nothing is sent; the idea does not fit a Theme Pack
  | { kind: 'ask-tyler'; message: string } // the budget is used up; send the idea to Tyler
  | { kind: 'not-ready' }

export interface ThemePackPreview {
  id: string // '' unless eligibility is ok; themepack:plan takes it once
  packId: string
  text: string // her idea as it will be sent: redacted and shortened
  eligibility: ThemePackPreviewEligibility
  firstStepMaxCents: number // the most the first (outline) call can cost
  packCapCents: number // the most the whole pack may cost
  packSpentCents: number
  monthlyRemainingCents: number
}

export type ThemePackPlanOutcome =
  | { status: 'ready'; pack: ThemePackView; spentCents: number; leftOut: number } // built, ready to add to her game
  | { status: 'draft'; pack: ThemePackView; spentCents: number; leftOut: number } // plan saved; its objects are not made yet
  | { status: 'refused'; message: string }
  | { status: 'ask-tyler'; message: string; spentCents: number }
  | { status: 'failed'; message: string; spentCents: number }
  | { status: 'cancelled'; spentCents: number }
  | { status: 'busy' } // this pack is already being planned
  | { status: 'not-ready' } // the flag is off, or the preview is unknown or too old

export type ThemePackCancel = { status: 'cancelled' } | { status: 'nothing-running' }

/** Finish building: a saved draft's objects made and the pack built from its saved plan, with no paid call. */
export type ThemePackBuildOutcome =
  | { status: 'ready'; pack: ThemePackView; leftOut: number } // built, ready to add to her game
  | { status: 'failed'; message: string } // plain English; the saved plan is kept when it can be tried again
  | { status: 'not-ready' } // the flag is off, the pack id is bad, or the pack is being planned

// ── v0.8.0 Custom Content Browser and Library Inspector. Plan: docs/plan/v0.8.0-cc-inspector.md

/**
 * Live since v0.8.0 after the live-PC checklist in docs/plan/v0.8.0-cc-inspector.md §9 passed on Sims 4 1.130.60.1030.
 * When false, every ccinspector:* channel answers { status: 'not-ready' } and reads nothing, and
 * the nav hides the CC Inspector screen.
 */
export const CC_INSPECTOR_READY: boolean = true
