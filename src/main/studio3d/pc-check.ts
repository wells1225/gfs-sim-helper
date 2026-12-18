import { createHash, randomBytes } from 'node:crypto'
import { statfs } from 'node:fs/promises'
import { cpus, totalmem } from 'node:os'
import { dirname } from 'node:path'
import type {
  Studio3dAddonInstallBy,
  Studio3dAddonRefusal,
  Studio3dAddonResult,
  Studio3dComponentId,
  Studio3dComponentState,
  Studio3dHardware,
  Studio3dModelId,
  Studio3dPcCheckResult,
  Studio3dRecommendation,
  Studio3dTier
} from '../../shared/model.ts'
import type { Host, NvidiaGpuProbe } from '../locate/host.ts'
import { evaluateNvidiaGpu, pickStudio3dModel } from './model-picker.ts'

export const PC_REPORT_ID = /^pc-\d{8}-\d{6}-[a-z0-9]{4}$/
export const PC_REPORT_FILE = /^pc-\d{8}-\d{6}-[a-z0-9]{4}\.json$/
export const MAX_PC_REPORT_WIRE_BYTES = 1024

const CONTROL_ANY = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g
const HAS_CONTROL = new RegExp(CONTROL_ANY.source)
const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'

export interface PcProbeDeps {
  totalmem(): number
  cpuModel(): string | null
  freeDiskGB(targetDir: string): Promise<number | null>
}

export type PcAddonOutcomeResult = 'installed' | 'failed' | 'cancelled'
export type PcAddonOutcomeReason = 'none' | Studio3dAddonRefusal | 'nothing-running'
export type PcAddonSmokeTest = 'passed' | 'failed' | 'not-run'

/** How her last 3D add-on install ended. Enum codes only: never a path, a name or a component's detail text. */
export interface PcAddonOutcome {
  at: string // ISO time the install answered
  by: Studio3dAddonInstallBy
  result: PcAddonOutcomeResult
  reason: PcAddonOutcomeReason
  smokeTest: PcAddonSmokeTest
  components: { id: Studio3dComponentId; state: Studio3dComponentState }[] // at most MAX_ADDON_OUTCOME_COMPONENTS
}

export const MAX_ADDON_OUTCOME_COMPONENTS = 10

// Records (not arrays) so the compiler fails here when model.ts gains a value; relay/pc-report.mjs keeps the same lists.
// Local pictures are never part of a PC report.
const COMPONENT_IDS: Record<Exclude<Studio3dComponentId, 'sd-turbo'>, true> = {
  blender: true,
  'blender-skills': true,
  autoremesher: true,
  python: true,
  'trellis-cpp': true,
  'trellis2-q8': true,
  'trellis2-q4': true,
  triposr: true,
  'mv-adapter': true,
  'cc0-library': true
}
const COMPONENT_STATES: Record<Studio3dComponentState, true> = {
  'not-installed': true,
  downloading: true,
  unpacking: true,
  checking: true,
  installed: true,
  'needs-update': true,
  interrupted: true,
  failed: true
}
const REFUSALS: Record<Studio3dAddonRefusal, true> = {
  'not-ready': true,
  busy: true,
  'low-disk': true,
  'game-running': true,
  offline: true,
  'download-failed': true,
  'check-failed': true,
  gate: true
}
const INSTALL_BY: Record<Exclude<Studio3dAddonInstallBy, 'sd-turbo'>, true> = { 'install-all': true, continue: true, update: true }
const OUTCOME_RESULTS: Record<PcAddonOutcomeResult, true> = { installed: true, failed: true, cancelled: true }
const SMOKE_TESTS: Record<PcAddonSmokeTest, true> = { passed: true, failed: true, 'not-run': true }

export const ADDON_OUTCOME_COMPONENT_IDS: readonly Studio3dComponentId[] = Object.keys(COMPONENT_IDS) as Studio3dComponentId[]
export const ADDON_OUTCOME_COMPONENT_STATES: readonly Studio3dComponentState[] = Object.keys(COMPONENT_STATES) as Studio3dComponentState[]

function has<K extends string>(table: Record<K, true>, value: unknown): value is K {
  return typeof value === 'string' && Object.hasOwn(table, value)
}

function isReason(value: unknown): value is PcAddonOutcomeReason {
  return value === 'none' || value === 'nothing-running' || has(REFUSALS, value)
}

function isoTime(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 40 || HAS_CONTROL.test(value)) return null
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? null : new Date(ms).toISOString()
}

/** Copies only known enum codes out of an outcome, or null when a required one is not known. */
export function cleanAddonOutcome(outcome: unknown): PcAddonOutcome | null {
  if (!outcome || typeof outcome !== 'object' || Array.isArray(outcome)) return null
  const o = outcome as Record<string, unknown>
  const at = isoTime(o.at)
  if (at === null || !has(INSTALL_BY, o.by) || !has(OUTCOME_RESULTS, o.result) || !isReason(o.reason)) return null
  if (!has(SMOKE_TESTS, o.smokeTest) || !Array.isArray(o.components)) return null
  const components: PcAddonOutcome['components'] = []
  for (const item of o.components) {
    if (components.length >= MAX_ADDON_OUTCOME_COMPONENTS) break
    if (!item || typeof item !== 'object') continue
    const { id, state } = item as Record<string, unknown>
    if (has(COMPONENT_IDS, id) && has(COMPONENT_STATES, state)) components.push({ id, state })
  }
  return { at, by: o.by, result: o.result, reason: o.reason, smokeTest: o.smokeTest, components }
}

/**
 * The install outcome for the PC report, from what studio3d:addon-install answered and what the post-install smoke
 * test found (addon/smoke-test.ts). Only a finished install carries a smoke test result; any other answer says
 * 'not-run' whatever was passed, so a pass is never invented. Returns null when `by` or `smokeTest` is not known.
 */
export function addonOutcomeFrom(
  by: Studio3dAddonInstallBy,
  result: Studio3dAddonResult,
  at: Date | string,
  smokeTest: PcAddonSmokeTest = 'not-run'
): PcAddonOutcome | null {
  let outcome: PcAddonOutcomeResult
  let reason: PcAddonOutcomeReason
  switch (result.status) {
    case 'done':
      outcome = 'installed'
      reason = 'none'
      break
    case 'cancelled':
      outcome = 'cancelled'
      reason = 'none'
      break
    case 'nothing-running':
      outcome = 'failed'
      reason = 'nothing-running'
      break
    case 'refused':
      if (result.why === 'busy') return null // her second click while one runs; that install reports when it ends
      outcome = 'failed'
      reason = result.why
      break
  }
  return cleanAddonOutcome({
    at: at instanceof Date ? at.toISOString() : at,
    by,
    result: outcome,
    reason,
    smokeTest: result.status === 'done' ? smokeTest : 'not-run',
    components: (result.addon?.components ?? []).filter((c) => c.id !== 'sd-turbo').map((c) => ({ id: c.id, state: c.state }))
  })
}

export interface PcReportPayload {
  format: 1
  id: string
  at: string
  fingerprint: string
  hardware: Studio3dHardware
  pick: {
    tier: Studio3dTier
    modelId: Studio3dModelId
    modelLabel: string
    estimatedDownloadGB: number
    components: string[]
    reason: string
    warnings: string[]
  }
  addonOutcome?: PcAddonOutcome
}

export interface PcCheckEvaluation {
  checkedAt: string
  fingerprint: string
  hardware: Studio3dHardware
  recommendation: Studio3dRecommendation
  result: Studio3dPcCheckResult
}

function sanitizeShortText(value: string, maxLength: number, redact?: (text: string) => string): string {
  const cleaned = (redact ? redact(value) : value).replace(CONTROL_ANY, ' ').replace(/\s+/g, ' ').trim()
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength).trimEnd() : cleaned
}

async function defaultFreeDiskGB(targetDir: string): Promise<number | null> {
  let current = targetDir
  for (let depth = 0; depth < 12; depth += 1) {
    try {
      const stats = await statfs(current)
      const bytes = Number(stats.bavail) * Number(stats.bsize)
      if (!Number.isFinite(bytes) || bytes < 0) return null
      return Math.floor((bytes / (1024 ** 3)) * 10) / 10
    } catch {
      const parent = dirname(current)
      if (parent === current) break
      current = parent
    }
  }
  return null
}

const DEFAULT_PROBE_DEPS: PcProbeDeps = {
  totalmem: () => totalmem(),
  cpuModel: () => cpus()[0]?.model ?? null,
  freeDiskGB: defaultFreeDiskGB
}

export function systemRamBytesToGB(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0
  return Math.max(1, Math.round(bytes / (1024 ** 3)))
}

/**
 * Read-only hardware probe for the 3D Creator PC Checker.
 * Queries NVIDIA GPU via Host.probeNvidiaGpu (no extra child_process imports),
 * system RAM, CPU model, and free disk space on the app data drive.
 */
export async function probePcHardware(
  host: Pick<Host, 'probeNvidiaGpu'>,
  diskProbeDir: string,
  deps: PcProbeDeps = DEFAULT_PROBE_DEPS,
  redact?: (text: string) => string
): Promise<Studio3dHardware> {
  let rawNvidia: NvidiaGpuProbe | null = null
  try {
    rawNvidia = (await host.probeNvidiaGpu?.()) ?? null
  } catch {
    rawNvidia = null
  }

  const nvidia =
    rawNvidia !== null
      ? evaluateNvidiaGpu({
          name: sanitizeShortText(rawNvidia.name, 120, redact) || 'NVIDIA GPU',
          vramMB: rawNvidia.vramMB,
          driverVersion: sanitizeShortText(rawNvidia.driverVersion, 32) || '0.0',
          computeCap: rawNvidia.computeCap ? sanitizeShortText(rawNvidia.computeCap, 16) : null
        })
      : null

  const rawCpu = deps.cpuModel()
  const cleanCpu = rawCpu ? sanitizeShortText(rawCpu, 120, redact) : ''
  const cpuModel = cleanCpu.length > 0 ? cleanCpu : null

  let freeDiskGB: number | null = null
  try {
    const gb = await deps.freeDiskGB(diskProbeDir)
    freeDiskGB = gb !== null && Number.isFinite(gb) && gb >= 0 ? Math.floor(gb * 10) / 10 : null
  } catch {
    freeDiskGB = null
  }

  return {
    nvidia,
    systemRamGB: systemRamBytesToGB(deps.totalmem()),
    cpuModel,
    freeDiskGB
  }
}

/**
 * Stable fingerprint for deduplicating M8 relay reports.
 * Deliberately excludes raw freeDiskGB and warning prose containing live GB numbers so minor disk drift
 * does not trigger duplicate emails, while hashing warningCodes + tier + modelId so crossing a threshold
 * or updating a driver produces a new fingerprint.
 */
export function hardwareFingerprint(hardware: Studio3dHardware, recommendation: Studio3dRecommendation): string {
  const canonical = JSON.stringify({
    nvidia: hardware.nvidia
      ? {
          name: hardware.nvidia.name,
          vramMB: hardware.nvidia.vramMB,
          driverVersion: hardware.nvidia.driverVersion,
          computeCap: hardware.nvidia.computeCap
        }
      : null,
    systemRamGB: hardware.systemRamGB,
    cpuModel: hardware.cpuModel,
    tier: recommendation.tier,
    modelId: recommendation.modelId,
    warningCodes: recommendation.warningCodes
  })
  return createHash('sha256').update(canonical).digest('hex').slice(0, 32)
}

export async function runPcCheck(
  host: Pick<Host, 'probeNvidiaGpu'>,
  diskProbeDir: string,
  now: Date,
  deps: PcProbeDeps = DEFAULT_PROBE_DEPS,
  redact?: (text: string) => string
): Promise<PcCheckEvaluation> {
  const hardware = await probePcHardware(host, diskProbeDir, deps, redact)
  const recommendation = pickStudio3dModel(hardware)
  const checkedAt = now.toISOString()
  const fingerprint = hardwareFingerprint(hardware, recommendation)

  const result: Studio3dPcCheckResult = {
    checkedAt,
    tier: recommendation.tier,
    downloadLabel: recommendation.downloadLabel,
    installSizeLabel: recommendation.installSizeLabel,
    estimatedDownloadGB: recommendation.estimatedDownloadGB,
    freeDiskGB: hardware.freeDiskGB,
    recommendedItems: recommendation.recommendedItems,
    headline: recommendation.headline,
    summary: recommendation.summary,
    tip: recommendation.tip
  }

  return {
    checkedAt,
    fingerprint,
    hardware,
    recommendation,
    result
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function randomBase36(length: number): string {
  let out = ''
  while (out.length < length) {
    const buf = randomBytes(length * 2)
    for (const byte of buf) {
      if (byte < 252) {
        out += ID_ALPHABET[byte % 36]!
        if (out.length === length) break
      }
    }
  }
  return out
}

/** Generates pc-<yyyymmdd>-<hhmmss>-<4 random a-z0-9>, matching gate.ts and relay/lib.mjs. */
export function newPcReportId(now: Date): string {
  const y = now.getUTCFullYear()
  const mo = pad2(now.getUTCMonth() + 1)
  const d = pad2(now.getUTCDate())
  const h = pad2(now.getUTCHours())
  const mi = pad2(now.getUTCMinutes())
  const s = pad2(now.getUTCSeconds())
  return `pc-${y}${mo}${d}-${h}${mi}${s}-${randomBase36(4)}`
}

/**
 * Builds and serializes a sanitized technical PC report JSON guaranteed to be under 1 KB
 * with zero usernames, file paths, or personal data.
 */
function fits(text: string): boolean {
  return Buffer.byteLength(text, 'utf8') <= MAX_PC_REPORT_WIRE_BYTES
}

function compactJson(payload: PcReportPayload): string {
  return `${JSON.stringify(payload)}\n`
}

/**
 * Builds and serializes a sanitized technical PC report JSON guaranteed to be under 1 KB
 * with zero usernames, file paths, or personal data. An add-on install outcome, when given, survives every trim:
 * only its component list shrinks, and only after the pick prose has been cut.
 */
export function serializePcReport(
  id: string,
  evaluation: PcCheckEvaluation,
  redact?: (text: string) => string,
  addonOutcome?: PcAddonOutcome | null
): string {
  const outcome = addonOutcome ? cleanAddonOutcome(addonOutcome) : null
  const payload: PcReportPayload = {
    format: 1,
    id,
    at: evaluation.checkedAt,
    fingerprint: evaluation.fingerprint,
    hardware: {
      nvidia: evaluation.hardware.nvidia
        ? {
            name: sanitizeShortText(evaluation.hardware.nvidia.name, 120, redact) || 'NVIDIA GPU',
            vramMB: evaluation.hardware.nvidia.vramMB,
            vramGB: evaluation.hardware.nvidia.vramGB,
            driverVersion: sanitizeShortText(evaluation.hardware.nvidia.driverVersion, 32) || '0.0',
            computeCap: evaluation.hardware.nvidia.computeCap,
            isBlackwell: evaluation.hardware.nvidia.isBlackwell,
            driverOk: evaluation.hardware.nvidia.driverOk
          }
        : null,
      systemRamGB: evaluation.hardware.systemRamGB,
      cpuModel: evaluation.hardware.cpuModel ? sanitizeShortText(evaluation.hardware.cpuModel, 120, redact) : null,
      freeDiskGB: evaluation.hardware.freeDiskGB
    },
    pick: {
      tier: evaluation.recommendation.tier,
      modelId: evaluation.recommendation.modelId,
      modelLabel: sanitizeShortText(evaluation.recommendation.modelLabel, 80),
      estimatedDownloadGB: evaluation.recommendation.estimatedDownloadGB,
      components: evaluation.recommendation.components
        .slice(0, 8)
        .map((c) => sanitizeShortText(c, 120))
        .filter((c) => c.length > 0),
      reason: sanitizeShortText(evaluation.recommendation.reason, 240, redact),
      warnings: evaluation.recommendation.warnings
        .slice(0, 10)
        .map((w) => sanitizeShortText(w, 200, redact))
        .filter((w) => w.length > 0)
    },
    ...(outcome ? { addonOutcome: outcome } : {})
  }

  const pretty = `${JSON.stringify(payload, null, 2)}\n`
  if (fits(pretty)) return pretty

  let compact = compactJson(payload)
  if (fits(compact)) return compact

  // Last-resort trim of warnings, reason, and extra component entries while keeping the report valid for relay/pc-report.mjs (<= 1 KB).
  const trimmedWarnings = [...payload.pick.warnings]
  while (trimmedWarnings.length > 0) {
    trimmedWarnings.pop()
    compact = compactJson({ ...payload, pick: { ...payload.pick, warnings: trimmedWarnings } })
    if (fits(compact)) return compact
  }

  let trimmed: PcReportPayload = {
    ...payload,
    pick: { ...payload.pick, reason: payload.pick.reason.slice(0, 120).trimEnd() || payload.pick.tier, warnings: [] }
  }
  compact = compactJson(trimmed)
  if (fits(compact)) return compact

  const trimmedComponents = [...trimmed.pick.components]
  while (trimmedComponents.length > 1) {
    trimmedComponents.pop()
    trimmed = { ...trimmed, pick: { ...trimmed.pick, components: [...trimmedComponents] } }
    compact = compactJson(trimmed)
    if (fits(compact)) return compact
  }

  trimmed = {
    ...trimmed,
    hardware: {
      ...trimmed.hardware,
      nvidia: trimmed.hardware.nvidia
        ? { ...trimmed.hardware.nvidia, name: trimmed.hardware.nvidia.name.slice(0, 60).trimEnd() || 'NVIDIA GPU' }
        : null,
      cpuModel: trimmed.hardware.cpuModel ? trimmed.hardware.cpuModel.slice(0, 60).trimEnd() || null : null
    },
    pick: {
      ...trimmed.pick,
      components: [trimmedComponents[0]?.slice(0, 60).trimEnd() || trimmed.pick.modelLabel],
      reason: trimmed.pick.reason.slice(0, 80).trimEnd() || trimmed.pick.tier
    }
  }
  compact = compactJson(trimmed)
  if (fits(compact)) return compact

  // An install-outcome report repeats a pick Tyler already got with the PC check, so its prose goes before any
  // component state does. Only then does the outcome give up its component list, one entry at a time; its codes
  // always stay.
  const keptOutcome = trimmed.addonOutcome
  if (keptOutcome) {
    trimmed = { ...trimmed, pick: { ...trimmed.pick, components: [trimmed.pick.modelId], reason: trimmed.pick.tier } }
    compact = compactJson(trimmed)
    if (fits(compact)) return compact
    const outcomeComponents = [...keptOutcome.components]
    while (outcomeComponents.length > 0) {
      outcomeComponents.pop()
      trimmed = { ...trimmed, addonOutcome: { ...keptOutcome, components: [...outcomeComponents] } }
      compact = compactJson(trimmed)
      if (fits(compact)) return compact
    }
  }

  // Cannot be reached with today's field caps; kept so the 1 KB promise holds even if a cap grows.
  trimmed = {
    ...trimmed,
    hardware: {
      ...trimmed.hardware,
      nvidia: trimmed.hardware.nvidia
        ? { ...trimmed.hardware.nvidia, name: trimmed.hardware.nvidia.name.slice(0, 24).trimEnd() || 'NVIDIA GPU' }
        : null,
      cpuModel: trimmed.hardware.cpuModel ? trimmed.hardware.cpuModel.slice(0, 24).trimEnd() || null : null
    },
    pick: {
      ...trimmed.pick,
      modelLabel: trimmed.pick.modelLabel.slice(0, 24).trimEnd() || trimmed.pick.modelId,
      components: [trimmed.pick.components[0]?.slice(0, 24).trimEnd() || trimmed.pick.modelId],
      reason: trimmed.pick.tier
    }
  }
  return compactJson(trimmed)
}
