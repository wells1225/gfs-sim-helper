import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Handlers } from '../../shared/ipc.ts'
import type { Studio3dPcCheckResult, Studio3dPcStatus, Studio3dTier } from '../../shared/model.ts'
import type { AppContext } from '../ports.ts'
import { syncModFolder } from '../requests/folder.ts'
import { oneAtATime } from '../safety/lock.ts'
import { isOffered, tierComponents } from './addon/manifest.ts'
import { addonPaths, readInstalled } from './addon/state.ts'
import {
  TIER_HIGH_MIN_DISK_GB,
  TIER_MID_MIN_DISK_GB,
  TIER_TIGHT_MIN_DISK_GB,
  pickStudio3dModel
} from './model-picker.ts'
import {
  cleanAddonOutcome,
  newPcReportId,
  runPcCheck,
  serializePcReport,
  type PcAddonOutcome,
  type PcCheckEvaluation,
  type PcProbeDeps
} from './pc-check.ts'

export type Studio3dChannel = 'studio3d:pc-status' | 'studio3d:pc-check'

const STATE_FILE = 'pc-check.json'
const ALLOWED_TIERS = new Set<Studio3dTier>(['high-local', 'mid-local', 'tight-local', 'procedural-only'])

interface StoredPcCheckState {
  format: 1
  fingerprint: string
  reportedFingerprint: string | null
  lastReportId: string | null
  checkedAt: string
  result: Studio3dPcCheckResult
  // fingerprint|result|reason|smokeTest of the last add-on install outcome sent; absent in files from before PR 3D-13
  reportedAddonOutcome?: string
}

const OUTCOME_KEY = /^[0-9a-f]{16,64}\|[a-z]+\|[a-z-]+\|[a-z-]+$/

/** One queue per state folder, shared by the PC check and the install-outcome report, so neither overwrites the other's pc-check.json. */
const stateLocks = new Map<string, object>()
function stateLock(stateDir: string): object {
  let lock = stateLocks.get(stateDir)
  if (!lock) {
    lock = {}
    stateLocks.set(stateDir, lock)
  }
  return lock
}

/** Tracks an in-flight silent startup PC check per stateDir so pc-status / addon-status can await it without racing. */
const startupChecks = new Map<string, Promise<Studio3dPcCheckResult | null>>()

function isValidRecommendedItem(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  return (
    typeof item.id === 'string' &&
    item.id.trim() !== '' &&
    typeof item.name === 'string' &&
    item.name.trim() !== '' &&
    typeof item.description === 'string' &&
    item.description.trim() !== '' &&
    typeof item.sizeLabel === 'string' &&
    item.sizeLabel.trim() !== '' &&
    typeof item.estimatedGB === 'number' &&
    Number.isFinite(item.estimatedGB) &&
    item.estimatedGB >= 0
  )
}

function isValidPcCheckResult(value: unknown): value is Studio3dPcCheckResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const obj = value as Record<string, unknown>
  if (typeof obj.checkedAt !== 'string' || obj.checkedAt.trim() === '') return false
  if (typeof obj.tier !== 'string' || !ALLOWED_TIERS.has(obj.tier as Studio3dTier)) return false
  if (typeof obj.downloadLabel !== 'string' || obj.downloadLabel.trim() === '') return false
  if (typeof obj.installSizeLabel !== 'string' || obj.installSizeLabel.trim() === '') return false
  if (typeof obj.estimatedDownloadGB !== 'number' || !Number.isFinite(obj.estimatedDownloadGB)) return false
  if (obj.freeDiskGB !== null && (typeof obj.freeDiskGB !== 'number' || !Number.isFinite(obj.freeDiskGB))) return false
  if (!Array.isArray(obj.recommendedItems) || obj.recommendedItems.length === 0) return false
  if (!obj.recommendedItems.every(isValidRecommendedItem)) return false
  if (typeof obj.headline !== 'string' || obj.headline.trim() === '') return false
  if (typeof obj.summary !== 'string' || obj.summary.trim() === '') return false
  if (obj.tip !== null && typeof obj.tip !== 'string') return false
  return true
}

async function readStoredPcCheck(stateDir: string): Promise<StoredPcCheckState | null> {
  try {
    const raw = await readFile(join(stateDir, STATE_FILE), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const obj = parsed as Record<string, unknown>
    if (obj.format !== 1) return null
    if (typeof obj.fingerprint !== 'string' || obj.fingerprint.trim() === '') return null
    if (obj.reportedFingerprint !== null && typeof obj.reportedFingerprint !== 'string') return null
    if (obj.lastReportId !== null && typeof obj.lastReportId !== 'string') return null
    if (typeof obj.checkedAt !== 'string' || obj.checkedAt.trim() === '') return null
    if (!isValidPcCheckResult(obj.result)) return null
    const state: StoredPcCheckState = {
      format: 1,
      fingerprint: obj.fingerprint,
      reportedFingerprint: obj.reportedFingerprint,
      lastReportId: obj.lastReportId,
      checkedAt: obj.checkedAt,
      result: obj.result
    }
    // A missing or malformed outcome key only means the next outcome is sent again; the rest of the state still holds.
    if (typeof obj.reportedAddonOutcome === 'string' && OUTCOME_KEY.test(obj.reportedAddonOutcome)) {
      state.reportedAddonOutcome = obj.reportedAddonOutcome
    }
    return state
  } catch {
    return null
  }
}

async function writeStoredPcCheck(ctx: AppContext, state: StoredPcCheckState): Promise<void> {
  await ctx.gate.run({
    reason: 'state',
    folderPath: null,
    ops: [
      { op: 'mkdir', path: ctx.paths.stateDir },
      {
        op: 'write',
        path: join(ctx.paths.stateDir, STATE_FILE),
        data: `${JSON.stringify(state, null, 2)}\n`,
        mode: 'replace'
      }
    ]
  })
}

/** Writes one new pc-reports/<id>.json into the shared mod folder. Returns its id, or null when nothing was written. */
async function writePcReport(
  ctx: AppContext,
  now: Date,
  evaluation: PcCheckEvaluation,
  addonOutcome?: PcAddonOutcome
): Promise<string | null> {
  const folder = await syncModFolder(ctx)
  if (folder.kind !== 'set') return null
  const reportId = newPcReportId(now)
  const reportData = serializePcReport(reportId, evaluation, ctx.redact, addonOutcome)
  const reportsDir = join(folder.path, 'pc-reports')
  const target = join(reportsDir, `${reportId}.json`)
  const written = await ctx.gate.run({
    reason: 'pc-report',
    folderPath: null,
    ops: [
      { op: 'mkdir', path: reportsDir },
      { op: 'write', path: target, data: reportData, mode: 'create' }
    ]
  })
  return written.status === 'done' ? reportId : null
}

export function addonOutcomeKey(fingerprint: string, outcome: PcAddonOutcome): string {
  return `${fingerprint}|${outcome.result}|${outcome.reason}|${outcome.smokeTest}`
}

/**
 * Sends Tyler a fresh PC report that carries how her 3D add-on install ended. Re-runs the read-only PC check for
 * current hardware, writes one new pc-reports/ file, and skips an outcome already sent for the same hardware.
 * Never throws: a missing Drive folder or a refused write only means no email this time.
 */
export async function reportAddonOutcome(
  ctx: AppContext,
  given: PcAddonOutcome,
  probeDeps?: PcProbeDeps
): Promise<void> {
  try {
    const outcome = cleanAddonOutcome(given)
    if (outcome === null) return
    await oneAtATime(stateLock(ctx.paths.stateDir), async () => {
      const now = ctx.clock.now()
      const evaluation = await runPcCheck(ctx.host, ctx.paths.dataDir, now, probeDeps, ctx.redact)
      const prev = await readStoredPcCheck(ctx.paths.stateDir)
      const key = addonOutcomeKey(evaluation.fingerprint, outcome)
      if (prev?.reportedAddonOutcome === key) return

      const reportId = await writePcReport(ctx, now, evaluation, outcome)
      // Without a finished PC check there is no state to add the key to; she cannot install before one anyway.
      if (reportId === null || prev === null) return
      await writeStoredPcCheck(ctx, { ...prev, reportedAddonOutcome: key })
    })
  } catch {
    // Never change or fail her install answer because the report could not be sent.
  }
}

const TIER_RANK: Readonly<Record<Studio3dTier, number>> = {
  'procedural-only': 0,
  'tight-local': 1,
  'mid-local': 2,
  'high-local': 3
}

function minDiskForTier(tier: Studio3dTier): number {
  switch (tier) {
    case 'high-local':
      return TIER_HIGH_MIN_DISK_GB
    case 'mid-local':
      return TIER_MID_MIN_DISK_GB
    case 'tight-local':
      return TIER_TIGHT_MIN_DISK_GB
    case 'procedural-only':
      return 0
  }
}

async function hasTierToolsInstalled(dataDir: string, tier: Studio3dTier): Promise<boolean> {
  if (tier === 'procedural-only') return false
  const offered = tierComponents(tier).filter(isOffered)
  if (offered.length === 0) return false
  const installed = await readInstalled(addonPaths(dataDir))
  return offered.every((component) => Boolean(installed.components[component.id]))
}

async function performPcCheck(
  ctx: AppContext,
  probeDeps: PcProbeDeps | undefined,
  localOnly: boolean,
  silent = false
): Promise<Studio3dPcCheckResult> {
  return oneAtATime(stateLock(ctx.paths.stateDir), async () => {
    const now = ctx.clock.now()
    const rawEvaluation = await runPcCheck(ctx.host, ctx.paths.dataDir, now, probeDeps, ctx.redact)
    const prev = await readStoredPcCheck(ctx.paths.stateDir)

    // Never let a silent startup check downgrade a saved local GPU tier when the GPU probe returned nothing
    // (for example, nvidia-smi timed out during cold boot).
    if (
      silent &&
      prev !== null &&
      rawEvaluation.hardware.nvidia === null &&
      TIER_RANK[rawEvaluation.result.tier] < TIER_RANK[prev.result.tier]
    ) {
      return prev.result
    }

    // Never let low free disk space downgrade a tier whose offered tools are already installed on this PC.
    let evaluation = rawEvaluation
    if (
      prev !== null &&
      TIER_RANK[rawEvaluation.result.tier] < TIER_RANK[prev.result.tier] &&
      (await hasTierToolsInstalled(ctx.paths.dataDir, prev.result.tier))
    ) {
      const creditedDisk = Math.max(rawEvaluation.hardware.freeDiskGB ?? 0, minDiskForTier(prev.result.tier))
      const creditedRecommendation = pickStudio3dModel({
        ...rawEvaluation.hardware,
        freeDiskGB: creditedDisk
      })
      if (TIER_RANK[creditedRecommendation.tier] >= TIER_RANK[prev.result.tier]) {
        const preservedRec =
          creditedRecommendation.tier === prev.result.tier ? creditedRecommendation : rawEvaluation.recommendation
        evaluation = {
          ...rawEvaluation,
          fingerprint: prev.fingerprint,
          recommendation: preservedRec,
          result: {
            ...prev.result,
            checkedAt: rawEvaluation.checkedAt,
            freeDiskGB: rawEvaluation.hardware.freeDiskGB
          }
        }
      }
    }

    let reportedFingerprint = prev?.reportedFingerprint ?? null
    let lastReportId = prev?.lastReportId ?? null

    if (!localOnly && reportedFingerprint !== evaluation.fingerprint) {
      try {
        const reportId = await writePcReport(ctx, now, evaluation)
        if (reportId !== null) {
          reportedFingerprint = evaluation.fingerprint
          lastReportId = reportId
        }
      } catch {
        // Never fail her PC check UI if the shared Drive folder is unavailable or refused.
      }
    }

    const nextState: StoredPcCheckState = {
      format: 1,
      fingerprint: evaluation.fingerprint,
      reportedFingerprint,
      lastReportId,
      checkedAt: evaluation.checkedAt,
      result: evaluation.result,
      ...(prev?.reportedAddonOutcome ? { reportedAddonOutcome: prev.reportedAddonOutcome } : {})
    }

    try {
      await writeStoredPcCheck(ctx, nextState)
    } catch {
      // Best-effort state persistence; still return the completed check result.
    }

    return evaluation.result
  })
}

/**
 * Silent, strictly local-only hardware probe run once on app startup.
 * Never touches Mods/, Saves/, or Tray/, never downloads anything, and never writes shared pc-reports/ files.
 */
export function runStartupPcCheck(
  ctx: AppContext,
  probeDeps?: PcProbeDeps
): Promise<Studio3dPcCheckResult | null> {
  const existing = startupChecks.get(ctx.paths.stateDir)
  if (existing) return existing
  const pending = performPcCheck(ctx, probeDeps, true, true)
    .catch(() => null)
    .finally(() => {
      if (startupChecks.get(ctx.paths.stateDir) === pending) {
        startupChecks.delete(ctx.paths.stateDir)
      }
    })
  startupChecks.set(ctx.paths.stateDir, pending)
  return pending
}

/** Waits for an in-flight startup PC check (if one was launched) before reading cached tier status. */
export async function waitForStartupPcCheck(stateDir: string): Promise<void> {
  const pending = startupChecks.get(stateDir)
  if (pending) {
    await pending.catch(() => null)
  }
}

export function studio3dHandlers(ctx: AppContext, probeDeps?: PcProbeDeps): Handlers<Studio3dChannel> {
  return {
    async 'studio3d:pc-status'(): Promise<Studio3dPcStatus> {
      await waitForStartupPcCheck(ctx.paths.stateDir)
      const stored = await readStoredPcCheck(ctx.paths.stateDir)
      return { lastCheck: stored?.result ?? null }
    },

    'studio3d:pc-check'(req): Promise<Studio3dPcCheckResult> {
      const localOnly = Boolean(req && typeof req === 'object' && (req as { localOnly?: unknown }).localOnly === true)
      return performPcCheck(ctx, probeDeps, localOnly)
    }
  }
}
