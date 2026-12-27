// v0.11.0 Patch Day service (docs/plan/v0.11.0-patch-day.md).
// Derives checklist steps strictly from disk, History, save-copy and game-version facts plus persisted acks.
// Builds the deterministic 'after-update' auto-fix plan for step 2 without ever touching AI or write-core modules.
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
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
import { readGameVersionFromTxt } from '../locate/game-install.ts'
import { isAllowedStatusUrl, matchKnownMod } from '../modstatus/catalog.ts'
import { checkModStatus } from '../modstatus/index.ts'
import { listWaitingOnMods } from '../patchguard/waiting.ts'
import { locateCurrentInstall, readGameVersionState } from '../patchguard/watch.ts'
import { CACHE_NAMES, type AppContext } from '../ports.ts'
import { samePath } from '../safety/where.ts'
import { listSaveCopies } from '../savecopies/store.ts'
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

/** Builds a CurseForge project page URL from a validated positive integer id, or null. */
export function curseForgeProjectUrl(projectId: unknown): string | null {
  if (typeof projectId !== 'number' || !Number.isSafeInteger(projectId) || projectId <= 0) return null
  return `https://www.curseforge.com/projects/${projectId}`
}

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
  const hasCatalog = entries.some(
    (entry) =>
      entry.patch?.canOpen.includes('catalog') === true ||
      (entry.knownModId !== null && isAllowedStatusUrl(entry.checkUrl) !== null)
  )
  if (hasCatalog) kinds.push('catalog')

  const cfUrl = curseForgeProjectUrl(group.curseForge?.addonId)
  if (cfUrl !== null && isAllowedStatusUrl(cfUrl) !== null) {
    kinds.push('curseforge')
  }

  const hasRemovalSource =
    removalRisk?.hasSource === true || entries.some((entry) => entry.patch?.canOpen.includes('removal-source') === true)
  if (hasRemovalSource && removalRisk?.hasSource === true) {
    kinds.push('removal-source')
  }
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

function deriveSteps(input: {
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
  storedGameVersion: { version: string; seenAt: IsoTime } | null
  gameVersionTxt: GameVersionTxtFact | null
}): PatchDayStep[] {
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
    storedGameVersion,
    gameVersionTxt
  } = input

  const inFolder = (entry: JournalEntry): boolean => folderPath === null || samePath(entry.folderPath, folderPath)

  // Step 1: save copy made and checked since the episode was noticed.
  const checkedCopy = copies.find((copy) => copy.status === 'checked' && Date.parse(copy.at) >= sinceMs)
  const step1: PatchDayStep = checkedCopy
    ? { id: STEP_SAVE_COPY, state: 'done', at: checkedCopy.at, runId: null, blockedBy: null }
    : { id: STEP_SAVE_COPY, state: 'not-yet', at: null, runId: null, blockedBy: null }

  // Step 2: 'after-update' auto-fix run journal state (reverts to not-yet if undone via autofix:undo-run).
  const afterUpdateEntries = journal.filter(
    (entry) =>
      entry.origin.by === 'auto-fix' &&
      entry.origin.issue === 'after-update' &&
      entry.action === 'disable-group' &&
      inFolder(entry) &&
      Date.parse(entry.at) >= sinceMs
  )
  const activeAfterUpdate = afterUpdateEntries.find((entry) => entry.status === 'done')
  const latestAfterUpdateMs = afterUpdateEntries.reduce((max, entry) => {
    const ms = Date.parse(entry.at)
    return Number.isFinite(ms) && ms > max ? ms : max
  }, -Infinity)
  let step2: PatchDayStep
  if (activeAfterUpdate && activeAfterUpdate.origin.by === 'auto-fix') {
    step2 = {
      id: STEP_SET_ASIDE,
      state: 'done',
      at: activeAfterUpdate.at,
      runId: activeAfterUpdate.origin.runId,
      blockedBy: null
    }
  } else if (acks.skipSetAsideAt && Date.parse(acks.skipSetAsideAt) >= latestAfterUpdateMs) {
    step2 = { id: STEP_SET_ASIDE, state: 'skipped', at: acks.skipSetAsideAt, runId: null, blockedBy: null }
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
    const seenAt =
      storedGameVersion !== null &&
      storedGameVersion.version === toVersion &&
      Date.parse(storedGameVersion.seenAt) >= sinceMs
        ? storedGameVersion.seenAt
        : null
    const txtAt =
      gameVersionTxt !== null && gameVersionTxt.version === toVersion && gameVersionTxt.mtimeMs > sinceMs
        ? gameVersionTxt.mtimeIso
        : null
    const beforePlayAt =
      copies.find((copy) => copy.reason === 'before-play' && Date.parse(copy.at) >= sinceMs)?.at ?? null
    const playedAt = newestIsoOf([seenAt, txtAt, beforePlayAt])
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
  if (waiting.some((row) => row.state !== 'back-in-mods')) {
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

  const [copies, journal, waiting, cacheDisk, gameVersionTxt] = await Promise.all([
    listSaveCopies(ctx.paths).catch(() => []),
    ctx.safety.listJournal().catch(() => []),
    listWaitingOnMods(ctx).catch(() => []),
    readCacheDiskFact(folderPath),
    readGameVersionTxtFact(folderPath)
  ])

  const steps = deriveSteps({
    toVersion: resolved.episode.toVersion,
    sinceMs: Date.parse(resolved.episode.noticedAt),
    acks: resolved.acks,
    folderPath,
    scan,
    report,
    copies,
    journal,
    waiting,
    cacheDisk,
    storedGameVersion,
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
  return null
}

export async function resolveCatalogUrl(
  ctx: AppContext,
  scan: Scan,
  group: ModGroup,
  links?: PatchDayLinkLookup
): Promise<string | null> {
  if (links?.catalogUrl) {
    return (await links.catalogUrl(scan, group)) ?? null
  }
  const report = await checkModStatus(scan, { checkedAt: ctx.clock.now().toISOString() }).catch(() => null)
  const fromReport = report?.entries.find(
    (entry) => entry.groupId === group.id && entry.knownModId !== null && entry.checkUrl !== null
  )?.checkUrl
  if (fromReport) return fromReport
  const groupFiles = scan.inventory.files.filter((file) => file.groupId === group.id)
  return matchKnownMod(group, groupFiles)?.checkUrl ?? null
}

export async function resolveRemovalSourceUrl(
  _ctx: AppContext,
  scan: Scan,
  group: ModGroup,
  links?: PatchDayLinkLookup
): Promise<string | null> {
  if (links?.removalSourceUrl) {
    return (await links.removalSourceUrl(scan, group)) ?? null
  }
  return null
}
