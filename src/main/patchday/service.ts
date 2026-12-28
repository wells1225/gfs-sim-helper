// v0.11.0 Patch Day service (docs/plan/v0.11.0-patch-day.md).
// Derives checklist steps strictly from disk, History, save-copy and game-version facts plus persisted acks.
// Builds the deterministic 'after-update' auto-fix plan for step 2 without ever touching AI or write-core modules.
import { lstat, readdir, stat } from 'node:fs/promises'
import path, { join } from 'node:path'
import type {
  ActionKind,
  AutoFixPlanPreview,
  AutoFixStepPreview,
  GameInstall,
  IsoTime,
  JournalEntry,
  ModGroup,
  ModStatusEntry,
  ModStatusReport,
  SaveCopy,
  Scan,
  WaitingOnMod
} from '../../shared/model.ts'
import {
  PATCH_DAY_CAPS,
  PATCH_DAY_READY,
  PATCH_DAY_STEPS,
  type PatchDayPageKind,
  type PatchDayRowReason,
  type PatchDaySetAsidePreview,
  type PatchDaySetAsideRow,
  type PatchDayState,
  type PatchDayStep
} from '../../shared/patchday.ts'
import type { PlannedAutoFixStep, StoredAutoFixPlan } from '../autofix/index.ts'
import { sha256File } from '../fs-read.ts'
import { findUserFolders } from '../locate/index.ts'
import { readGameVersionFromTxt } from '../locate/game-install.ts'
import { checkModStatus } from '../modstatus/index.ts'
import { curseForgePageFor, resolveStatusPage } from '../modstatus/links.ts'
import { listWaitingOnMods } from '../patchguard/waiting.ts'
import { locateCurrentInstall, readGameVersionState } from '../patchguard/watch.ts'
import { CACHE_NAMES, type AppContext } from '../ports.ts'
import { sortPath } from '../safety/gate.ts'
import { isInside, manifestKey, samePath } from '../safety/where.ts'
import { listSaveCopies, readCopyFolderPath } from '../savecopies/store.ts'
import {
  readPatchDayState,
  readSavedFolderPath,
  resolveEpisode,
  type PatchDayAcksRecord
} from './store.ts'

const STEP_SAVE_COPY = PATCH_DAY_STEPS[0]
const STEP_SET_ASIDE = PATCH_DAY_STEPS[1]
const STEP_CACHES = PATCH_DAY_STEPS[2]
const STEP_PLAYED = PATCH_DAY_STEPS[3]
const STEP_PUT_BACK = PATCH_DAY_STEPS[4]

const REASON_RANK: Readonly<Record<PatchDayRowReason, number>> = {
  'broken-for-this-version': 0,
  'usually-needs-update': 1,
  'no-note': 2
}

const MOD_MOVING_ACTIONS: ReadonlySet<ActionKind> = new Set<ActionKind>([
  'disable-group',
  'set-aside-files',
  'move-script-up',
  'move-package-up',
  'install-mod',
  'townie-fix'
])

/** Optional link-resolution seam for unit tests or catalog v2 extensions; every returned URL is still allow-listed. */
export interface PatchDayLinkLookup {
  updateNoteUrl?: (ctx: AppContext) => Promise<string | null> | string | null
  catalogUrl?: (scan: Scan, group: ModGroup) => Promise<string | null> | string | null
  removalSourceUrl?: (scan: Scan, group: ModGroup) => Promise<string | null> | string | null
}

function normalizeVersion(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim() ?? ''
  return trimmed.length > 0 ? trimmed : null
}

export { curseForgeProjectUrl } from '../modstatus/links.ts'

function isBrokenForExactVersion(entry: ModStatusEntry, gameVersion: string | null): boolean {
  return (
    gameVersion !== null &&
    entry.source === 'catalog' &&
    entry.status === 'broken' &&
    entry.patch !== null &&
    entry.patch.checkedFor === gameVersion
  )
}

function isUsuallyNeedsUpdate(entry: ModStatusEntry): boolean {
  if (entry.status === 'broken' || entry.status === 'update-needed') return true
  if (
    (entry.category === 'ui' || entry.category === 'core-library') &&
    entry.status !== 'cleared' &&
    entry.status !== 'updated'
  ) {
    return true
  }
  return false
}

function reasonForGroup(entries: readonly ModStatusEntry[], gameVersion: string | null): PatchDayRowReason {
  if (entries.some((entry) => isBrokenForExactVersion(entry, gameVersion))) {
    return 'broken-for-this-version'
  }
  if (entries.some((entry) => isUsuallyNeedsUpdate(entry))) {
    return 'usually-needs-update'
  }
  return 'no-note'
}

function removalRiskForGroup(entries: readonly ModStatusEntry[]): { note: string; hasSource: boolean } | null {
  for (const entry of entries) {
    if (entry.patch?.removalRisk) {
      return {
        note: entry.patch.removalRisk.note,
        hasSource: entry.patch.removalRisk.hasSource
      }
    }
  }
  return null
}

function canOpenForGroup(
  group: ModGroup,
  entries: readonly ModStatusEntry[],
  removalRisk: { note: string; hasSource: boolean } | null
): PatchDayPageKind[] {
  const kinds: PatchDayPageKind[] = []
  if (entries.some((entry) => entry.patch?.canOpen.includes('catalog'))) kinds.push('catalog')
  if (curseForgePageFor(group, null) !== null) kinds.push('curseforge')
  if (removalRisk?.hasSource) kinds.push('removal-source')
  return kinds
}

function detailForReason(reason: PatchDayRowReason): string {
  switch (reason) {
    case 'broken-for-this-version':
      return 'Catalog marks this mod broken for this Sims 4 update.'
    case 'usually-needs-update':
      return 'UI, core library, or flagged mod that often needs an update after a patch.'
    case 'no-note':
      return 'Script or tracked mod with no broken note for this update.'
  }
}

interface CandidateRow {
  group: ModGroup
  reason: PatchDayRowReason
  preTicked: boolean
  removalRisk: { note: string; hasSource: boolean } | null
  canOpen: PatchDayPageKind[]
}

function collectCandidates(scan: Scan, report: ModStatusReport): CandidateRow[] {
  const gameVersion = normalizeVersion(report.gameVersion ?? scan.game?.version ?? null)
  const entriesByGroup = new Map<string, ModStatusEntry[]>()
  for (const entry of report.entries) {
    const list = entriesByGroup.get(entry.groupId)
    if (list) list.push(entry)
    else entriesByGroup.set(entry.groupId, [entry])
  }

  const candidates: CandidateRow[] = []
  for (const group of scan.inventory.groups) {
    if (group.files.length === 0) continue
    const entries = entriesByGroup.get(group.id) ?? []
    if (entries.length === 0 && !group.hasScript) continue
    const reason = reasonForGroup(entries, gameVersion)
    const removalRisk = removalRiskForGroup(entries)
    candidates.push({
      group,
      reason,
      preTicked: reason === 'broken-for-this-version',
      removalRisk,
      canOpen: canOpenForGroup(group, entries, removalRisk)
    })
  }

  candidates.sort((a, b) => {
    const byReason = REASON_RANK[a.reason] - REASON_RANK[b.reason]
    if (byReason !== 0) return byReason
    const byLabel = a.group.label.localeCompare(b.group.label, 'en', { sensitivity: 'base' })
    if (byLabel !== 0) return byLabel
    return a.group.id < b.group.id ? -1 : a.group.id > b.group.id ? 1 : 0
  })

  return candidates.slice(0, PATCH_DAY_CAPS.maxRows)
}

/**
 * Builds both the server-held 'after-update' StoredAutoFixPlan and the renderer-facing PatchDaySetAsidePreview.
 * Rows and steps share exact ids and ordering; only mods marked broken for this exact game version are preTicked.
 */
export function buildSetAsidePreview(
  scan: Scan,
  report: ModStatusReport,
  planId: string
): { stored: StoredAutoFixPlan; preview: PatchDaySetAsidePreview } {
  const candidates = collectCandidates(scan, report)
  const steps: PlannedAutoFixStep[] = []
  const rows: PatchDaySetAsideRow[] = []

  for (let i = 0; i < candidates.length; i += 1) {
    const item = candidates[i]!
    const stepId = `step-${i + 1}`
    const stepPreview: AutoFixStepPreview = {
      id: stepId,
      fix: 'disable-group',
      label: `Set aside ${item.group.label}`,
      detail: detailForReason(item.reason),
      undoable: true,
      source: 'deterministic',
      findingId: null,
      groupId: item.group.id
    }
    steps.push({
      preview: stepPreview,
      request: { fix: 'disable-group', groupId: item.group.id },
      findingId: null,
      approvedFiles: null,
      approvedGroupFiles: [...item.group.files],
      rule: null
    })
    rows.push({
      stepId,
      groupId: item.group.id,
      label: item.group.label,
      reason: item.reason,
      preTicked: item.preTicked,
      removalRisk: item.removalRisk,
      canOpen: item.canOpen
    })
  }

  const planPreview: AutoFixPlanPreview = {
    planId,
    issue: 'after-update',
    headline: steps.length > 0 ? 'Ready to set aside the mods you picked' : 'Nothing picked to set aside',
    summary:
      steps.length > 0
        ? 'Each mod you tick is moved safely to holding in one run, with one Undo.'
        : 'No script or tracked mods were found to set aside.',
    steps: steps.map((step) => step.preview),
    advisories: [],
    canOfferAi: false,
    aiPreviewText: null,
    aiUsed: false,
    aiVerdict: null,
    aiExplanation: null,
    recommendSmartFiftyFifty: false,
    prioritizedFiftyGroupIds: []
  }

  const stored: StoredAutoFixPlan = {
    planId,
    scanId: scan.id,
    folderPath: scan.folder.path,
    issue: 'after-update',
    preview: planPreview,
    steps,
    aiConsent: null
  }

  return {
    stored,
    preview: {
      planId,
      scanId: scan.id,
      plan: planPreview,
      rows
    }
  }
}

/**
 * The deterministic step-2 plan: one 'disable-group' step per listed group, issue 'after-update', aiConsent null,
 * and approvedGroupFiles set to the group's files at preview time (never null), so the run's group check bites.
 * It is run through runHeldAutoFixPlan (autofix/handlers.ts) after narrowAutoFixPlan cuts it to her ticks.
 */
export function buildAfterUpdatePlan(scan: Scan, report: ModStatusReport, planId: string): StoredAutoFixPlan {
  return buildSetAsidePreview(scan, report, planId).stored
}

// ── Fact readers for checklist derivation (strictly read-only) ────────────────

export async function readExeMtimeIso(install: GameInstall | null): Promise<IsoTime | null> {
  if (install === null) return null
  try {
    const info = await stat(join(install.path, 'Game', 'Bin', 'TS4_x64.exe'))
    return info.isFile() ? info.mtime.toISOString() : null
  } catch {
    return null
  }
}

interface GameVersionTxtFact {
  version: string
  mtimeMs: number
  mtimeIso: IsoTime
}

async function readGameVersionTxtFact(folderPath: string | null): Promise<GameVersionTxtFact | null> {
  if (folderPath === null) return null
  const [version, info] = await Promise.all([
    readGameVersionFromTxt(folderPath).catch(() => undefined),
    stat(join(folderPath, 'GameVersion.txt')).catch(() => null)
  ])
  if (!version || !info || !info.isFile()) return null
  return { version, mtimeMs: info.mtime.getTime(), mtimeIso: info.mtime.toISOString() }
}

interface CacheDiskFact {
  anyExists: boolean
  thumbMtimeMs: number | null
  oldestMtimeMs: number | null
}

async function readCacheDiskFact(folderPath: string | null): Promise<CacheDiskFact> {
  if (folderPath === null) {
    return { anyExists: false, thumbMtimeMs: null, oldestMtimeMs: null }
  }
  let anyExists = false
  let thumbMtimeMs: number | null = null
  let oldestMtimeMs: number | null = null

  for (const rawName of CACHE_NAMES) {
    const name = rawName.replace(/\/$/, '')
    const info = await stat(join(folderPath, name)).catch(() => null)
    if (!info) continue
    anyExists = true
    const mtimeMs = info.mtime.getTime()
    if (name === 'localthumbcache.package' && info.isFile()) {
      thumbMtimeMs = mtimeMs
    }
    if (oldestMtimeMs === null || mtimeMs < oldestMtimeMs) {
      oldestMtimeMs = mtimeMs
    }
  }

  return { anyExists, thumbMtimeMs, oldestMtimeMs }
}

function newestModChangeMs(
  journal: readonly JournalEntry[],
  folderPath: string | null,
  scan: Scan | null
): number | null {
  let newest: number | null = null
  const consider = (iso: string | null | undefined): void => {
    if (!iso) return
    const ms = Date.parse(iso)
    if (!Number.isFinite(ms)) return
    if (newest === null || ms > newest) newest = ms
  }

  for (const entry of journal) {
    if (!MOD_MOVING_ACTIONS.has(entry.action)) continue
    if (folderPath !== null && !samePath(entry.folderPath, folderPath)) continue
    if (entry.status === 'done' || entry.status === 'undone') {
      consider(entry.at)
      if (entry.status === 'undone') consider(entry.undoneAt)
    }
  }

  if (scan !== null && (folderPath === null || samePath(scan.folder.path, folderPath))) {
    for (const file of scan.inventory.files) {
      if (file.kind === 'package' || file.kind === 'script') {
        consider(file.modifiedAt)
      }
    }
  }

  return newest
}

function newestIsoOf(values: readonly (IsoTime | null | undefined)[]): IsoTime | null {
  let best: IsoTime | null = null
  let bestMs = -Infinity
  for (const value of values) {
    if (!value) continue
    const ms = Date.parse(value)
    if (Number.isFinite(ms) && ms > bestMs) {
      best = value
      bestMs = ms
    }
  }
  return best
}

function fiveNotYetSteps(): PatchDayStep[] {
  return PATCH_DAY_STEPS.map((id) => ({ id, state: 'not-yet', at: null, runId: null, blockedBy: null }))
}

// The copy's gameVersion comes from GameVersion.txt, which can still name the PREVIOUS
// patch (or be missing) until the first play. Use the dated, checked folder record for
// backup progress. Only the game's own subsequent version file can establish play.
async function checkedEpisodeCopies(
  ctx: AppContext,
  folderPath: string | null,
  sinceMs: number,
  nowMs: number
): Promise<SaveCopy[]> {
  if (folderPath === null) return []
  const copies = await listSaveCopies(ctx.paths)
  const checked: SaveCopy[] = []
  for (const copy of copies) {
    const at = Date.parse(copy.at)
    if (copy.status !== 'checked' || !(at >= sinceMs && at <= nowMs)) continue
    const origin = await readCopyFolderPath(ctx.paths, copy.id)
    if (origin !== null && samePath(origin, folderPath)) checked.push(copy)
  }
  return checked
}

// A check-up can predate a manual reinstall. Match journal names against current
// directory entries, never using a journal path as a filesystem argument. Only
// visit the affected folders and compare bytes for same-size files already back.
async function findUndoRun(
  ctx: AppContext,
  scan: Scan | null,
  selectedFolder: string | null,
  entries: readonly JournalEntry[],
  waiting: readonly WaitingOnMod[]
): Promise<string | null> {
  if (!selectedFolder) return null
  // History is newest first. Select the group before excluding interrupted moves,
  // or a crash on its first move would silently retarget Undo to an earlier group.
  const active = entries.filter((entry) =>
    entry.status === 'in-progress' ||
    (entry.undo === 'can-undo' && (entry.status === 'done' || entry.status === 'needs-attention'))
  )
  const origin = active[0]?.origin
  if (origin?.by !== 'auto-fix') return null
  const run = active.filter((entry) => entry.origin.by === 'auto-fix' && entry.origin.runId === origin.runId)
  // Grouped Undo skips in-progress entries. Individual History Undo can settle them.
  if (run.some((entry) => entry.status === 'in-progress')) return null
  const back = new Set(waiting.filter((row) => row.state === 'back-in-mods').map((row) => row.entryId))

  try {
    // After a restart, use the locator's folder, never a path supplied by settings alone.
    const folder = scan?.folder ?? (await findUserFolders(ctx.host)).find((item) => samePath(item.path, selectedFolder))
    if (!folder) return null
    const folderPath = folder.path
    const roots = { folderPath, dataDir: ctx.paths.dataDir, desktopDir: ctx.paths.desktopDir }
    if (!sortPath(path, roots, folderPath).wellFormed || !(await lstat(folderPath)).isDirectory()) return null
    const mods = join(folderPath, 'Mods')
    const directories = new Map<string, Map<string, string>>()

    for (const entry of run) {
      for (const step of entry.steps) {
        if (step.kind !== 'move' || step.state !== 'applied') continue
        const source = sortPath(path, roots, step.from)
        if (!source.wellFormed || source.zone !== 'mods' || source.atRoot || !isInside(step.from, mods)) return null

        let current = folderPath
        const parts = path.relative(folderPath, step.from).split(path.sep)
        for (const [index, part] of parts.entries()) {
          let names = directories.get(current)
          if (!names) {
            names = new Map((await readdir(current)).map((name) => [manifestKey(name), name]))
            directories.set(current, names)
          }
          const name = names.get(manifestKey(part))
          if (!name) {
            if (back.has(entry.id)) return null // CurseForge put the replacement under a different name.
            break
          }
          current = join(current, name)
          const info = await lstat(current)
          if (index < parts.length - 1) {
            if (!info.isDirectory()) return null
          } else {
            if (!info.isFile() || info.nlink !== 1 || info.size !== step.bytes) return null
            // Identical copies can be left by an interrupted move. Undo handles those.
            if ((await sha256File(current)) !== step.sha256) return null
          }
        }
      }
    }
    return origin.runId
  } catch {
    // An unreadable or changing destination cannot establish a usable grouped Undo.
    return null
  }
}

async function deriveSteps(input: {
  ctx: AppContext
  toVersion: string
  sinceMs: number
  acks: PatchDayAcksRecord
  folderPath: string | null
  scan: Scan | null
  report: ModStatusReport | null
  copies: readonly SaveCopy[]
  journal: readonly JournalEntry[]
  waiting: readonly WaitingOnMod[]
  cacheDisk: CacheDiskFact
  nowMs: number
  gameVersionTxt: GameVersionTxtFact | null
}): Promise<PatchDayStep[]> {
  const {
    toVersion,
    sinceMs,
    acks,
    folderPath,
    scan,
    report,
    copies,
    journal,
    waiting,
    cacheDisk,
    nowMs,
    gameVersionTxt
  } = input

  const inFolder = (entry: JournalEntry): boolean => folderPath !== null && samePath(entry.folderPath, folderPath)

  // Step 1: save copy made and checked since the episode was noticed.
  const checkedCopy = copies[0]
  const nothingToCopy = checkedCopy && checkedCopy.saves.length === 0 && checkedCopy.trayFiles === 0
  const step1: PatchDayStep = {
    id: STEP_SAVE_COPY,
    state: !checkedCopy ? 'not-yet' : nothingToCopy ? 'not-needed' : 'done',
    at: nothingToCopy ? null : checkedCopy?.at ?? null,
    runId: null,
    blockedBy: null
  }

  // Step 2: Undo leaves the original can-undo flag. Clearing an obsolete holding copy
  // instead settles the entry as undone/cannot-undo, with the replacement still in Mods.
  const afterUpdateEntries = journal.filter(
    (entry) =>
      entry.origin.by === 'auto-fix' &&
      entry.origin.issue === 'after-update' &&
      entry.action === 'disable-group' &&
      inFolder(entry) &&
      Date.parse(entry.at) >= sinceMs
  )
  const interrupted = afterUpdateEntries.some((entry) => entry.status === 'in-progress')
  const completed = afterUpdateEntries.find(
    (entry) => entry.status === 'done' || (entry.status === 'undone' && entry.undo === 'cannot-undo')
  )
  const runId = await findUndoRun(input.ctx, scan, folderPath, afterUpdateEntries, waiting)
  const latestAfterUpdateMs = afterUpdateEntries.reduce((max, entry) => {
    const ms = Date.parse(entry.at)
    return Number.isFinite(ms) && ms > max ? ms : max
  }, -Infinity)
  let step2: PatchDayStep
  if (completed && !interrupted) {
    step2 = {
      id: STEP_SET_ASIDE,
      state: 'done',
      at: completed.at,
      runId,
      blockedBy: null
    }
  } else if (acks.skipSetAsideAt && Date.parse(acks.skipSetAsideAt) >= latestAfterUpdateMs) {
    step2 = { id: STEP_SET_ASIDE, state: 'skipped', at: acks.skipSetAsideAt, runId, blockedBy: null }
  } else if (interrupted || runId !== null) {
    step2 = { id: STEP_SET_ASIDE, state: 'not-yet', at: null, runId, blockedBy: null }
  } else if (scan !== null && report !== null && collectCandidates(scan, report).length === 0) {
    step2 = { id: STEP_SET_ASIDE, state: 'not-needed', at: null, runId: null, blockedBy: null }
  } else {
    step2 = { id: STEP_SET_ASIDE, state: 'not-yet', at: null, runId: null, blockedBy: null }
  }

  // Step 3: caches cleared since episode noticed, or no stale cache on disk, or skipped.
  const clearEntry = journal.find(
    (entry) =>
      entry.action === 'clear-caches' &&
      entry.status === 'done' &&
      inFolder(entry) &&
      Date.parse(entry.at) >= sinceMs
  )
  const modChangeMs = newestModChangeMs(journal, folderPath, scan)
  const refCacheMs = cacheDisk.thumbMtimeMs ?? cacheDisk.oldestMtimeMs
  const staleVsMods = cacheDisk.anyExists && modChangeMs !== null && refCacheMs !== null && modChangeMs > refCacheMs
  const olderThanUpdate = cacheDisk.anyExists && refCacheMs !== null && refCacheMs < sinceMs

  let step3: PatchDayStep
  if (clearEntry) {
    const clearMs = Date.parse(clearEntry.at)
    const staleAfterClear = staleVsMods && modChangeMs !== null && modChangeMs > clearMs
    if (!staleAfterClear) {
      step3 = { id: STEP_CACHES, state: 'done', at: clearEntry.at, runId: null, blockedBy: null }
    } else if (acks.skipCachesAt && Date.parse(acks.skipCachesAt) >= modChangeMs!) {
      step3 = { id: STEP_CACHES, state: 'skipped', at: acks.skipCachesAt, runId: null, blockedBy: null }
    } else {
      step3 = { id: STEP_CACHES, state: 'not-yet', at: null, runId: null, blockedBy: null }
    }
  } else if (acks.skipCachesAt) {
    step3 = { id: STEP_CACHES, state: 'skipped', at: acks.skipCachesAt, runId: null, blockedBy: null }
  } else if (folderPath === null) {
    step3 = { id: STEP_CACHES, state: 'not-yet', at: null, runId: null, blockedBy: null }
  } else if (!cacheDisk.anyExists || (!olderThanUpdate && !staleVsMods)) {
    step3 = { id: STEP_CACHES, state: 'not-needed', at: null, runId: null, blockedBy: null }
  } else {
    step3 = { id: STEP_CACHES, state: 'not-yet', at: null, runId: null, blockedBy: null }
  }

  // Step 4: played (blocked until step 1 is done or not-needed).
  let step4: PatchDayStep
  if (step1.state !== 'done' && step1.state !== 'not-needed') {
    step4 = { id: STEP_PLAYED, state: 'blocked', at: null, runId: null, blockedBy: STEP_SAVE_COPY }
  } else {
    // A later backup must not erase an earlier play. Watch initialization, banner
    // dismissal and even a before-play copy can all occur without the game opening.
    const playedAt =
      gameVersionTxt !== null &&
      gameVersionTxt.version === toVersion &&
      gameVersionTxt.mtimeMs > sinceMs &&
      gameVersionTxt.mtimeMs <= nowMs &&
      copies.some((copy) => Date.parse(copy.at) < gameVersionTxt.mtimeMs)
        ? gameVersionTxt.mtimeIso
        : null
    step4 = playedAt
      ? { id: STEP_PLAYED, state: 'done', at: playedAt, runId: null, blockedBy: null }
      : { id: STEP_PLAYED, state: 'not-yet', at: null, runId: null, blockedBy: null }
  }

  // Step 5: put back what was set aside.
  const episodeDisables = journal.filter(
    (entry) =>
      entry.action === 'disable-group' &&
      (entry.origin.by === 'fix' || entry.origin.by === 'auto-fix') &&
      inFolder(entry) &&
      Date.parse(entry.at) >= sinceMs
  )
  const hasActiveDisable = episodeDisables.some((entry) => entry.status === 'done')

  let step5: PatchDayStep
  // Waiting lists only finished changes. A move or Undo can stop with the
  // original still in holding, even when no mods appear on the waiting list.
  if (interrupted || episodeDisables.some((entry) => entry.status === 'needs-attention')) {
    step5 = { id: STEP_PUT_BACK, state: 'blocked', at: null, runId: null, blockedBy: STEP_SET_ASIDE }
  } else if (waiting.some((row) => row.state !== 'back-in-mods')) {
    step5 = { id: STEP_PUT_BACK, state: 'not-yet', at: null, runId: null, blockedBy: null }
  } else if (waiting.length > 0) {
    const backAt = newestIsoOf(waiting.map((row) => row.updatedAt ?? row.setAsideAt))
    step5 = { id: STEP_PUT_BACK, state: 'done', at: backAt, runId: null, blockedBy: null }
  } else if (hasActiveDisable) {
    step5 = { id: STEP_PUT_BACK, state: 'not-yet', at: null, runId: null, blockedBy: null }
  } else if (episodeDisables.length > 0 && step4.state === 'done') {
    const putBackAt = newestIsoOf(episodeDisables.map((entry) => entry.undoneAt ?? entry.at))
    step5 = { id: STEP_PUT_BACK, state: 'done', at: putBackAt, runId: null, blockedBy: null }
  } else {
    step5 = { id: STEP_PUT_BACK, state: 'not-needed', at: null, runId: null, blockedBy: null }
  }

  return [step1, step2, step3, step4, step5]
}

/**
 * Computes the live PatchDayState purely from read-only disk/History/state facts. Never writes any file.
 */
export async function derivePatchDayState(
  ctx: AppContext,
  opts: {
    ready?: boolean
    checkStatus?: (scan: Scan, options: { checkedAt: IsoTime }) => Promise<ModStatusReport>
  } = {}
): Promise<PatchDayState> {
  const ready = opts.ready ?? PATCH_DAY_READY
  const checkStatus = opts.checkStatus ?? checkModStatus
  await ctx.startupRecovery()

  const nowIso = ctx.clock.now().toISOString()
  const scan = ctx.session.scan
  const [install, storedGameVersion, storedPatchDay, savedFolder] = await Promise.all([
    locateCurrentInstall(ctx),
    readGameVersionState(ctx.paths.stateDir),
    readPatchDayState(ctx.paths.stateDir),
    scan?.folder.path ? Promise.resolve(scan.folder.path) : readSavedFolderPath(ctx.paths.stateDir)
  ])

  const folderPath = scan?.folder.path ?? savedFolder
  const currentVersion = normalizeVersion(install?.version ?? scan?.game?.version ?? null)
  const [exeMtimeIso, report] = await Promise.all([
    readExeMtimeIso(install),
    scan ? checkStatus(scan, { checkedAt: nowIso }).catch(() => null) : Promise.resolve(null)
  ])

  const resolved = resolveEpisode({
    ctx,
    currentVersion,
    stored: storedPatchDay,
    lastSeenGameVersion: storedGameVersion?.version ?? null,
    exeMtimeIso,
    scanGameUpdatedAt: scan?.facts.gameUpdatedAt ?? null,
    nowIso
  })

  if (resolved.episode === null) {
    return {
      ready,
      gameVersion: currentVersion,
      catalogCheckedFor: report?.catalogCheckedFor ?? null,
      episode: null,
      steps: fiveNotYetSteps(),
      note: report?.updateNote ?? null
    }
  }

  const sinceMs = Date.parse(resolved.episode.noticedAt)
  const nowMs = Date.parse(nowIso)
  const [copies, journal, waiting, cacheDisk, gameVersionTxt] = await Promise.all([
    checkedEpisodeCopies(ctx, folderPath, sinceMs, nowMs),
    ctx.safety.listJournal().catch(() => []),
    listWaitingOnMods(ctx).catch(() => []),
    readCacheDiskFact(folderPath),
    readGameVersionTxtFact(folderPath)
  ])

  const steps = await deriveSteps({
    ctx,
    toVersion: resolved.episode.toVersion,
    sinceMs,
    acks: resolved.acks,
    folderPath,
    scan,
    report,
    copies,
    journal,
    waiting,
    cacheDisk,
    nowMs,
    gameVersionTxt
  })

  return {
    ready,
    gameVersion: currentVersion,
    catalogCheckedFor: report?.catalogCheckedFor ?? null,
    episode: resolved.episode,
    steps,
    note: report?.updateNote ?? null
  }
}

// ── Link resolution by id (never accepts a URL from the window) ───────────────

export async function resolveUpdateNoteUrl(
  ctx: AppContext,
  links?: PatchDayLinkLookup
): Promise<string | null> {
  if (links?.updateNoteUrl) {
    return (await links.updateNoteUrl(ctx)) ?? null
  }
  return resolveStatusPage(ctx.session.scan, null, 'update-note')
}

// A folder may contain several known mods. Match the same report entry used for
// the displayed creator link or warning, then have the catalog recheck its id.
export async function resolveRowUrl(
  ctx: AppContext,
  scan: Scan,
  group: ModGroup,
  which: PatchDayPageKind,
  links?: PatchDayLinkLookup
): Promise<string | null> {
  if (which === 'curseforge') return resolveStatusPage(scan, group.id, which)
  const lookup = which === 'catalog' ? links?.catalogUrl : links?.removalSourceUrl
  if (lookup) return await lookup(scan, group)
  const report = await checkModStatus(scan, { checkedAt: ctx.clock.now().toISOString() }).catch(() => null)
  const entry = report?.entries.find((item) => {
    if (item.groupId !== group.id) return false
    return which === 'catalog' ? item.patch?.canOpen.includes(which) : !!item.patch?.removalRisk
  })
  if (!entry?.knownModId || !entry.patch?.canOpen.includes(which)) return null
  return resolveStatusPage(scan, group.id, which, entry.knownModId)
}
