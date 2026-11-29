import { createHash, randomBytes } from 'node:crypto'
import { statfs } from 'node:fs/promises'
import { cpus, totalmem } from 'node:os'
import { dirname } from 'node:path'
import type {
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
const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'

export interface PcProbeDeps {
  totalmem(): number
  cpuModel(): string | null
  freeDiskGB(targetDir: string): Promise<number | null>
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
export function serializePcReport(
  id: string,
  evaluation: PcCheckEvaluation,
  redact?: (text: string) => string
): string {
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
    }
  }

  const pretty = `${JSON.stringify(payload, null, 2)}\n`
  if (Buffer.byteLength(pretty, 'utf8') <= MAX_PC_REPORT_WIRE_BYTES) {
    return pretty
  }

  let compact = `${JSON.stringify(payload)}\n`
  if (Buffer.byteLength(compact, 'utf8') <= MAX_PC_REPORT_WIRE_BYTES) {
    return compact
  }

  // Last-resort trim of warnings, reason, and extra component entries while keeping the report valid for relay/pc-report.mjs (<= 1 KB).
  const trimmedWarnings = [...payload.pick.warnings]
  while (trimmedWarnings.length > 0) {
    trimmedWarnings.pop()
    compact = `${JSON.stringify({ ...payload, pick: { ...payload.pick, warnings: trimmedWarnings } })}\n`
    if (Buffer.byteLength(compact, 'utf8') <= MAX_PC_REPORT_WIRE_BYTES) {
      return compact
    }
  }

  let trimmed: PcReportPayload = {
    ...payload,
    pick: { ...payload.pick, reason: payload.pick.reason.slice(0, 120).trimEnd() || payload.pick.tier, warnings: [] }
  }
  compact = `${JSON.stringify(trimmed)}\n`
  if (Buffer.byteLength(compact, 'utf8') <= MAX_PC_REPORT_WIRE_BYTES) {
    return compact
  }

  const trimmedComponents = [...trimmed.pick.components]
  while (trimmedComponents.length > 1) {
    trimmedComponents.pop()
    trimmed = { ...trimmed, pick: { ...trimmed.pick, components: [...trimmedComponents] } }
    compact = `${JSON.stringify(trimmed)}\n`
    if (Buffer.byteLength(compact, 'utf8') <= MAX_PC_REPORT_WIRE_BYTES) {
      return compact
    }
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
  return `${JSON.stringify(trimmed)}\n`
}
