import type {
  ActionKind,
  BackupPruneResult,
  BackupResult,
  BackupStatus,
  BackupSummary,
  DisabledGroup,
  FixOutcome,
  FixRefusal,
  FixRequest,
  GameRunState,
  GateRefusal,
  JournalEntry,
  JournalOrigin,
  KeySetResult,
  KeyStatus,
  LocalSave,
  ModGroup,
  OldSave,
  PcRole,
  Progress,
  RelPath,
  Scan,
  Sha256,
  ShareReceiveResult,
  ShareSendResult,
  ShareView,
  StartupRecovery,
  UpdateInstall,
  UpdateState
} from '../shared/model.ts'
import type { Host } from './locate/host.ts' // PR 3's Host is used as it is, never widened
import type { EaCheck } from './towniefixer/engine-api.ts' // v0.10.0: the read-only EA answer the townie fixer asks for

export interface Clock {
  now(): Date
}

export interface AppPaths {
  dataDir: string // %LOCALAPPDATA%\SimsHelper, never Electron's userData
  backupsDir: string // <dataDir>\backups\<backupId>\
  holdingDir: string // <dataDir>\holding\<entryId>\Mods\<relPath>
  journalDir: string // <dataDir>\journal\<entryId>.json
  stateDir: string // <dataDir>\state\{settings,fiftyfifty,update}.json
  keyFile: string // <dataDir>\assist\key.bin
  oldSavesDir: string // <dataDir>\old-saves
  shareDir: string // <dataDir>\share\{incoming,outgoing}
  saveCopiesDir: string // <dataDir>\save-copies\<copyId>\{saves,Tray} (PR 15)
  desktopDir: string // where the report zip is saved
  oneDriveRoots: string[] // from the OneDrive environment variables. A path part starting 'OneDrive' also counts
  curseForgeInstanceFile: string | null // %APPDATA%\CurseForge\agent\GameInstances\AddonGameInstance.json
}

/** The seven caches "Clear caches" removes, at the top of the Sims folder. A trailing '/' marks a folder. */
export const CACHE_NAMES = [
  'localthumbcache.package',
  'localsimtexturecache.package',
  'avatarcache.package',
  'houseDescription-client.package',
  'clientDB.package',
  'cachestr/',
  'onlinethumbnailcache/'
] as const

export const BACKUP_ALSO_SKIPS = ['cache/', 'cachewebkit/', 'lotcachedata/'] as const // a backup skips these and CACHE_NAMES

export type WriteOp =
  | { op: 'mkdir'; path: string }
  | { op: 'copy'; from: string; to: string } // never overwrites; keeps the file date; streams
  | { op: 'move'; from: string; to: string } // never overwrites; across drives: copy, check the hash, remove
  | { op: 'write'; path: string; data: string | Uint8Array; mode: 'create' | 'replace' } // temp file, then rename
  | { op: 'remove'; path: string } // a file, or a folder and everything in it
  // v0.6.0: adds data to the end of one download part file. Only addons\studio3d\downloads\*.part, only for reason
  // 'addon', and only when `at` equals the file's size, so a download never holds a multi-GB model in memory.
  | { op: 'append'; path: string; data: Uint8Array; at: number }

export interface WriteRequest {
  reason:
    | 'backup'
    | 'journal'
    | 'state'
    | 'report'
    | 'key'
    | 'fix'
    | 'undo'
    | 'share'
    | 'share-save'
    | 'save-copy' // PR 15: a copy of her saves and Tray into saveCopiesDir
    | 'save-put-back' // PR 15: the one write into saves/, a new slot file (gate zone save-new-slot)
    | 'mod-request' // PR 17: her request file in the Sims Helper Mods folder (gate zone mod-folder)
    | 'mod-install' // PR 17: a delivered mod copied from the Sims Helper Mods folder into holding
    | 'pc-report' // 3D PC checker: one sanitized report file in Sims Helper Mods/pc-reports/
    | 'addon' // v0.6.0: the only reason that may write below <dataDir>\addons\studio3d\ (gate sub-zone addon)
  folderPath: string | null // the Sims folder the ops touch or read; null for app data and the report only
  ops: WriteOp[]
}

export type GateResult =
  | { status: 'done' }
  | { status: 'refused'; refusal: GateRefusal } // refused: no op ran
  // failed: ops[0 .. opsDone-1] ran. Op opsDone may have run in part (a move: its file at the source, at both, or at
  // the target). The ops after it did not run. A caller that undoes must check op opsDone on the disk.
  | { status: 'failed'; opsDone: number; detail: string }

export interface Gate {
  run(request: WriteRequest): Promise<GateResult>
}

export interface GateDeps {
  paths: AppPaths
  gameState(): Promise<GameRunState> // asked fresh on every call, never cached
  backupStatus(folderPath: string): Promise<BackupStatus>
  shareRoot(): Promise<string | null> // PR 14: asked fresh for each request; null or a throw refuses a share op
  // PR 17: the Sims Helper Mods folder from state/mod-folder.json, asked once per check. Null, a throw, or a folder
  // that fails the gate's checks means the mod-folder zone does not exist.
  modFolderRoot(): string | null
}

export type PlannedStep =
  | { kind: 'move'; from: string; to: string; expect?: { bytes: number; sha256: Sha256 } } // expect: runAction refuses 'file-changed' if the source differs
  | { kind: 'edit'; path: string; newText: string; newBytes?: Uint8Array; beforeSha256: Sha256 } // newBytes preserves exact encoding (e.g. UTF-16LE Options.ini)
  | { kind: 'remove-cache'; path: string }

export interface ActionPlan {
  entryId: string // chosen by the planner; runAction uses it for the journal entry and holding/<entryId>/ paths
  action: ActionKind
  summary: string
  origin: JournalOrigin
  folderPath: string
  groupId: string | null
  groupLabel: string | null // ModGroup.label for a disable or set-aside of one group, else null
  hasScript: boolean // ModGroup.hasScript for that group, else false
  steps: PlannedStep[]
}

/** planFix's third argument: where to plan, plus what applyFix read from the disk first. */
export interface PlanFixAt {
  holdingDir: string
  entryId: string
  origin?: JournalOrigin // defaults to { by: 'fix' }
  optionsText?: string // Options.ini as read, for 'turn-mods-on'
  optionsEncoding?: 'utf8' | 'utf16le-bom' // preserves UTF-16LE Options.ini encoding on edit
  optionsBeforeSha256?: Sha256 // exact raw byte hash for UTF-16LE Options.ini
  resourceCfgExists?: boolean // for 'repair-resource-cfg': true = edit existing, false = move staged copy from holding
  resourceCfgBeforeSha256?: Sha256 // raw byte hash of existing Resource.cfg when resourceCfgExists is true
  existingCaches?: readonly string[] // the CACHE_NAMES present now, for 'clear-caches'
  existingModPaths?: readonly RelPath[] // destinations already taken, for 'move-script-up'
  skipClashes?: boolean // when true, move-script-up skips clashing destinations instead of refusing all
}

export interface ApplyFixOptions {
  origin?: JournalOrigin
  skipClashes?: boolean
  onSkippedClashes?: (clashes: RelPath[]) => void
}

export type OnProgress = (progress: Progress) => void

export interface Safety {
  // PR 9
  backupStatus(folderPath: string): Promise<BackupStatus>
  backupSummary(folderPath: string | null): Promise<BackupSummary>
  pruneBackups(folderPath: string | null): Promise<BackupPruneResult>
  createBackup(folderPath: string, onProgress?: OnProgress): Promise<BackupResult>
  // runAction and undo make a backup first when the last one is not 'verified', so every way into Mods is covered
  runAction(plan: ActionPlan, onProgress?: OnProgress): Promise<FixOutcome>
  undo(entryId: string, onProgress?: OnProgress): Promise<FixOutcome>
  listJournal(): Promise<JournalEntry[]> // newest first
  recover(onProgress?: OnProgress): Promise<JournalEntry[]> // finishes or undoes interrupted entries; returns the ones it touched
  closeUndo(entryId: string): Promise<void> // PR 14: a done entry becomes 'cannot-undo'; an unknown id or a second call does nothing
}

export interface SafetyDeps {
  gate: Gate
  paths: AppPaths
  clock: Clock
  newId(): string
  gameState(): Promise<GameRunState>
}

export type GroupsOutcome =
  | { status: 'done'; entries: JournalEntry[] }
  | { status: 'refused'; refusal: FixRefusal }
  | { status: 'stopped-part-way'; entries: JournalEntry[]; detail: string }

export interface Fixes {
  // PR 10, extended v0.5.0
  apply(scan: Scan, request: FixRequest, onProgress?: OnProgress, options?: ApplyFixOptions): Promise<FixOutcome>
  setAside(folderPath: string, groups: ModGroup[], origin: JournalOrigin, onProgress?: OnProgress): Promise<GroupsOutcome>
  putBack(folderPath: string, groupIds: string[], onProgress?: OnProgress): Promise<GroupsOutcome>
  clearCaches(folderPath: string, origin?: JournalOrigin): Promise<FixOutcome>
  disabledGroups(folderPath: string): Promise<DisabledGroup[]>
}

export interface FixDeps {
  safety: Safety
  paths: AppPaths
  newId(): string
  gate?: Gate // v0.5.0: stages a fresh Resource.cfg in holding for 'repair-resource-cfg'
}

export interface DisableMechanism {
  // section 6
  method: 'move-to-holding' | 'rename-in-mods'
  plan(group: ModGroup, at: { modsDir: string; holdingDir: string; entryId: string }): PlannedStep[]
}

export interface AssistMessage {
  model: string
  system: string
  user: string
  maxTokens: number
}

export type AssistReply =
  | { status: 'text'; text: string }
  | { status: 'failed'; why: 'no-key' | 'key-rejected' | 'declined' | 'offline' | 'limit-reached' | 'error' } // key-rejected: HTTP 401, the stored key no longer works

export interface AssistFind {
  model: string
  system: string
  user: string
  maxTokens: number
  searches: number
}

export type AssistFound = { status: 'text'; text: string; pages: string[] } | Extract<AssistReply, { status: 'failed' }>

export interface MakerTurn {
  role: 'user' | 'assistant'
  content: string
}

export interface MakerMessage {
  model: string
  system: string
  messages: MakerTurn[]
  maxTokens: number
  effort?: 'low' | 'medium' | 'high'
}

export interface MakerUsage {
  inputTokens: number
  outputTokens: number
  cacheCreationInputTokens: number
  cacheReadInputTokens: number
}

export type MakerFailReason =
  | 'no-key'
  | 'key-rejected'
  | 'declined'
  | 'offline'
  | 'limit-reached'
  | 'cut-off'
  | 'error'

/** v0.6.0: a PNG the app rendered and downscaled itself (a contact sheet), never her original file. */
export interface MakerImageBlock {
  type: 'image'
  mediaType: 'image/png'
  data: Uint8Array
  width: number
  height: number
}

export interface MakerVisionTurn {
  role: 'user' | 'assistant'
  content: (string | MakerImageBlock)[]
}

export interface MakerVisionMessage extends Omit<MakerMessage, 'messages'> {
  messages: MakerVisionTurn[]
}

export type MakerReply =
  | { status: 'text'; text: string; usage: MakerUsage }
  | { status: 'failed'; why: MakerFailReason; usage?: MakerUsage }

export interface KeyStore {
  // PR 12, section 8
  status(): Promise<KeyStatus>
  set(key: string): Promise<KeySetResult>
  clear(): Promise<KeyStatus>
  send(message: AssistMessage): Promise<AssistReply>
  find(message: AssistFind): Promise<AssistFound> // PR 14: one request with the web search tool; pages: the addresses the search returned
  generate(message: MakerMessage): Promise<MakerReply> // v0.4.0: Mod Maker code generation with token usage and cut-off detection
  generateVision(message: MakerVisionMessage): Promise<MakerReply> // v0.6.0 (PR 3D-8): one contact-sheet check per round
}

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean
  encryptString(text: string): Uint8Array
  decryptString(data: Uint8Array): string
}

export interface KeyStoreDeps {
  gate: Gate
  paths: AppPaths
  safeStorage: SafeStorageLike
  transport?: (apiKey: string, message: AssistMessage) => Promise<AssistReply> // tests only; the default is in key-store.ts
  findTransport?: (apiKey: string, message: AssistFind) => Promise<AssistFound> // tests only, the same way
  makerTransport?: (apiKey: string, message: MakerMessage) => Promise<MakerReply> // tests only, the same way
  visionTransport?: (apiKey: string, message: MakerVisionMessage) => Promise<MakerReply> // tests only, the same way (PR 3D-8)
}

export interface ScanDeps {
  // the real functions of PRs 4, 5 and 6 (plus v0.9.0 safety passes), or fakes
  buildInventory: typeof import('./inventory/index.ts').buildInventory
  readLogs: typeof import('./logs/index.ts').readLogs
  readFolderFacts: typeof import('./rules/index.ts').readFolderFacts
  findCulprits: typeof import('./culprit/index.ts').findCulprits
  checkScripts: typeof import('./scriptsafety/index.ts').checkScripts
  readSaveSafety: typeof import('./savesafety/index.ts').readSaveSafety
  runRules: typeof import('./rules/index.ts').runRules
  clock: Clock
  newId(): string
  paths: AppPaths
}

export interface UpdaterInput {
  // PR 13, src/main/update/updater.ts (Fable): createUpdater(input, seams?) gives the Updater; seams.busy is ctx.busy
  isPackaged: boolean // app.isPackaged; updates are off when false
  version: string // app.getVersion()
  installDir: string // the folder of the running .exe
  argv: readonly string[] // '--updated' means the installer just restarted the app after an update
  env: Readonly<Record<string, string | undefined>> // SIMS_HELPER_UPDATES=off switches updates off; nothing here can point the feed elsewhere
  // updaterKeepOutOf(): Documents, the OneDrive roots and paths.dataDir. Updates are off when installDir is inside or
  // contains one, when any entry cannot be read, and when installDir is on a share or has an odd part (a trailing dot
  // or space, a ~digit short name, a colon after the drive)
  keepOutOf: readonly string[]
  platform: NodeJS.Platform // updates are off except on 'win32'
}

export interface Updater {
  // PR 13. The feed is only the installed app's app-update.yml
  state(): UpdateState
  check(): Promise<UpdateState> // during checking, downloading or ready: the state unchanged
  download(): Promise<UpdateState> // only from 'available'
  install(): UpdateInstall // only from 'ready': quitAndInstall(true, true), once
}

export interface Share {
  // PR 14: createShare(deps) in src/main/share/index.ts; one method per share:* channel
  view(): Promise<ShareView>
  setRole(role: PcRole): Promise<ShareView>
  findFolder(by: 'look' | 'pick' | 'make'): Promise<ShareView>
  check(): Promise<ShareView>
  send(what: { shareId: string } | { slotId: string; name: string }, onProgress?: OnProgress): Promise<ShareSendResult>
  receive(what: { shareId: string; seq: number; olderGame: 'stop' | 'go' }, onProgress?: OnProgress): Promise<ShareReceiveResult>
  restore(oldId: string): Promise<ShareReceiveResult>
  keep(shareId: string, keep: 'mine' | 'theirs'): Promise<ShareView>
  stop(shareId: string): Promise<ShareView>
  oldSaves(): Promise<OldSave[]>
  localSaves(): Promise<LocalSave[]>
  shareRoot(): Promise<string | null> // what GateDeps.shareRoot is wired to
}

/** Built once in services.ts and handed to every handlers file. */
export interface AppContext {
  host: Host
  clock: Clock
  paths: AppPaths
  newId(): string // newId: 'yyyymmdd-hhmmss-xxxx', sorts by time
  redact(text: string): string // src/main/redact.ts: her Windows user name becomes <user>
  gameState(): Promise<GameRunState>
  scan: ScanDeps
  gate: Gate
  safety: Safety
  fixes: Fixes
  keyStore: KeyStore
  updater: Updater
  share: Share
  pickFolder(): Promise<string | null> // Electron's folder dialog on the app window; null when she cancels
  pickImage(): Promise<string | null> // v0.6.0: Electron's file dialog for one PNG, JPEG or WebP; null when she cancels
  openWeb(url: string): Promise<'opened' | 'refused'> // only what safeWebLink passes reaches the browser, as its url
  // PR 16: starts the game from <install>\Game\Bin\TS4_x64.exe (Electron shell.openPath). Rejects when it could not,
  // and for any other path: makeOpenGame in services.ts passes only that exe name in that place.
  openGame(exePath: string): Promise<void>
  // The start-up recovery: index.ts calls it once before the window opens. Lazy, run once, never rejects; every later
  // call gives the same promise. The journal channels, every changing fix call, and every share:* handler except
  // share:open-link and the two share:find-* wait for it. A 'failed' recovery does not stop a share call: the checks
  // in receive.ts and the gate still decide.
  startupRecovery(): Promise<StartupRecovery>
  busy(): boolean // true while a gate write, a safety or fixes call, or a changing IPC call runs; update:install refuses 'busy' then
  gpuJobRunning(): boolean // v0.6.0: true while a 3D GPU job or smoke test runs; patchguard:play refuses 'gpu-job-running'
  holdGpuJob(): () => void // PR 3D-6's job manager holds it for each GPU job; the returned function lets go
  holdBusy?(): () => void // keeps busy() true until the returned function is called; registerIpc holds it for each CHANGING_CHANNELS call
  // The last finished scan, and a count per folder (normalizeFolderPath) of started and finished writes to her files
  // there: a check-up that saw the count move while it ran looked before the change, so it is never published. A
  // folder with a write still running is in activeFolderWrites; a check-up waits for it to end before it looks.
  session: {
    scan: Scan | null
    folderWriteEpochs?: Map<string, number>
    activeFolderWrites?: Map<string, { count: number; waiters: Array<() => void> }>
    // A check-up saving its accepted look of a folder (normalizeFolderPath); a change to that folder waits for it.
    activeSnapshotCommits?: Map<string, { count: number; waiters: Array<() => void> }>
  }
  emit(progress: Progress): void // sends the 'progress' event to the window
  reveal(file: string): void // shows a file in Explorer
  // v0.8.0 CC Inspector (plan §7): filled in PR 4 so fix:apply resolves opaque package ids from main's snapshot.
  ccInspector?: {
    resolveSetAside(snapshotId: string, packageIds: string[]): RelPath[] | null
    markSetAside(snapshotId: string, packageIds: string[]): void
    // v0.10.0 townie fixer (plan §3.5), read-only: the files holding a CAS item, and the EA index, of that snapshot.
    casPackages(snapshotId: string, packageIds?: string[]): { packageId: string; relPath: RelPath; bytes: number }[] | null
    eaIndex(snapshotId: string): EaCheck
  }
}
