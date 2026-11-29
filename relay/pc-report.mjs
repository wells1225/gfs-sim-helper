// Validates one PC check report from `pc-reports/pc-<id>.json` and builds Tyler's technical email.

import { PC_REPORT_ID, hasControl } from './lib.mjs'
import { quotedPrintable } from './request.mjs'

export const MAX_PC_REPORT_BYTES = 4 * 1024

const MAX_AT_CHARS = 40
const MAX_GPU_NAME_CHARS = 120
const MAX_CPU_NAME_CHARS = 120
const MAX_MODEL_LABEL_CHARS = 80
const MAX_COMPONENTS = 8
const MAX_COMPONENT_CHARS = 120
const MAX_REASON_CHARS = 240
const MAX_WARNINGS = 10
const MAX_WARNING_CHARS = 200
const MAX_SUBJECT_CHARS = 200

const FINGERPRINT_HEX = /^[0-9a-f]{16,64}$/
const DRIVER_VERSION = /^\d+(?:\.\d+){1,3}$/
const COMPUTE_CAP = /^\d{1,2}(?:\.\d{1,2})?$/

export const ALLOWED_TIERS = new Set(['high-local', 'mid-local', 'tight-local', 'procedural-only'])
export const ALLOWED_MODELS = new Set([
  'trellis2-gguf-q8',
  'trellis2-gguf-q4',
  'triposr-mvadapter',
  'procedural-blender',
])

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isShortCleanString(value, maxLen) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLen && !hasControl(value)
}

/**
 * Returns { ok: true, report } with only validated known fields, or { ok: false, reason }.
 * `reason` never quotes untrusted input from the file so it is safe to log.
 */
export function validatePcReport(raw, expectedId) {
  if (typeof raw !== 'string') return { ok: false, reason: 'not valid text' }
  if (Buffer.byteLength(raw, 'utf8') > MAX_PC_REPORT_BYTES) {
    return { ok: false, reason: `it is larger than ${MAX_PC_REPORT_BYTES} bytes` }
  }

  let data
  try {
    data = JSON.parse(raw)
  } catch {
    return { ok: false, reason: 'not valid JSON' }
  }
  if (!isPlainObject(data)) return { ok: false, reason: 'not an object' }
  if (data.format !== 1) return { ok: false, reason: 'format is not 1' }
  if (typeof data.id !== 'string' || !PC_REPORT_ID.test(data.id)) {
    return { ok: false, reason: 'id is missing or malformed' }
  }
  if (data.id !== expectedId) return { ok: false, reason: 'id does not match the file name' }

  if (
    typeof data.at !== 'string' ||
    data.at.length > MAX_AT_CHARS ||
    hasControl(data.at) ||
    Number.isNaN(Date.parse(data.at))
  ) {
    return { ok: false, reason: 'at is missing or not a time' }
  }

  if (typeof data.fingerprint !== 'string' || !FINGERPRINT_HEX.test(data.fingerprint)) {
    return { ok: false, reason: 'fingerprint is missing or malformed' }
  }

  const hw = data.hardware
  if (!isPlainObject(hw)) return { ok: false, reason: 'hardware is missing' }

  let nvidia = null
  if (hw.nvidia !== null) {
    if (!isPlainObject(hw.nvidia)) return { ok: false, reason: 'hardware.nvidia is invalid' }
    const g = hw.nvidia
    if (!isShortCleanString(g.name, MAX_GPU_NAME_CHARS)) {
      return { ok: false, reason: 'hardware.nvidia.name is invalid' }
    }
    if (!Number.isInteger(g.vramMB) || g.vramMB <= 0 || g.vramMB > 1_048_576) {
      return { ok: false, reason: 'hardware.nvidia.vramMB is out of bounds' }
    }
    if (typeof g.vramGB !== 'number' || !Number.isFinite(g.vramGB) || g.vramGB <= 0 || g.vramGB > 1024) {
      return { ok: false, reason: 'hardware.nvidia.vramGB is out of bounds' }
    }
    if (typeof g.driverVersion !== 'string' || g.driverVersion.length > 32 || !DRIVER_VERSION.test(g.driverVersion)) {
      return { ok: false, reason: 'hardware.nvidia.driverVersion is invalid' }
    }
    if (g.computeCap !== null && (typeof g.computeCap !== 'string' || !COMPUTE_CAP.test(g.computeCap))) {
      return { ok: false, reason: 'hardware.nvidia.computeCap is invalid' }
    }
    if (typeof g.isBlackwell !== 'boolean' || typeof g.driverOk !== 'boolean') {
      return { ok: false, reason: 'hardware.nvidia flags are invalid' }
    }
    nvidia = {
      name: g.name.trim(),
      vramMB: g.vramMB,
      vramGB: g.vramGB,
      driverVersion: g.driverVersion,
      computeCap: g.computeCap,
      isBlackwell: g.isBlackwell,
      driverOk: g.driverOk,
    }
  }

  if (typeof hw.systemRamGB !== 'number' || !Number.isFinite(hw.systemRamGB) || hw.systemRamGB <= 0 || hw.systemRamGB > 16_384) {
    return { ok: false, reason: 'hardware.systemRamGB is out of bounds' }
  }
  if (hw.cpuModel !== null && !isShortCleanString(hw.cpuModel, MAX_CPU_NAME_CHARS)) {
    return { ok: false, reason: 'hardware.cpuModel is invalid' }
  }
  if (
    hw.freeDiskGB !== null &&
    (typeof hw.freeDiskGB !== 'number' || !Number.isFinite(hw.freeDiskGB) || hw.freeDiskGB < 0 || hw.freeDiskGB > 1_000_000)
  ) {
    return { ok: false, reason: 'hardware.freeDiskGB is out of bounds' }
  }

  const pick = data.pick
  if (!isPlainObject(pick)) return { ok: false, reason: 'pick is missing' }
  if (typeof pick.tier !== 'string' || !ALLOWED_TIERS.has(pick.tier)) {
    return { ok: false, reason: 'pick.tier is not an allowed tier' }
  }
  if (typeof pick.modelId !== 'string' || !ALLOWED_MODELS.has(pick.modelId)) {
    return { ok: false, reason: 'pick.modelId is not an allowed model' }
  }
  if (!isShortCleanString(pick.modelLabel, MAX_MODEL_LABEL_CHARS)) {
    return { ok: false, reason: 'pick.modelLabel is invalid' }
  }
  if (
    typeof pick.estimatedDownloadGB !== 'number' ||
    !Number.isFinite(pick.estimatedDownloadGB) ||
    pick.estimatedDownloadGB < 0 ||
    pick.estimatedDownloadGB > 500
  ) {
    return { ok: false, reason: 'pick.estimatedDownloadGB is out of bounds' }
  }
  if (!Array.isArray(pick.components) || pick.components.length === 0 || pick.components.length > MAX_COMPONENTS) {
    return { ok: false, reason: 'pick.components is not a valid list' }
  }
  const components = []
  for (const c of pick.components) {
    if (!isShortCleanString(c, MAX_COMPONENT_CHARS)) {
      return { ok: false, reason: 'pick.components has a bad entry' }
    }
    components.push(c.trim())
  }
  if (!isShortCleanString(pick.reason, MAX_REASON_CHARS)) {
    return { ok: false, reason: 'pick.reason is invalid' }
  }
  if (!Array.isArray(pick.warnings) || pick.warnings.length > MAX_WARNINGS) {
    return { ok: false, reason: 'pick.warnings is not a short list' }
  }
  const warnings = []
  for (const w of pick.warnings) {
    if (!isShortCleanString(w, MAX_WARNING_CHARS)) {
      return { ok: false, reason: 'pick.warnings has a bad entry' }
    }
    warnings.push(w.trim())
  }

  return {
    ok: true,
    report: {
      format: 1,
      id: data.id,
      at: data.at,
      fingerprint: data.fingerprint,
      hardware: {
        nvidia,
        systemRamGB: hw.systemRamGB,
        cpuModel: hw.cpuModel === null ? null : hw.cpuModel.trim(),
        freeDiskGB: hw.freeDiskGB,
      },
      pick: {
        tier: pick.tier,
        modelId: pick.modelId,
        modelLabel: pick.modelLabel.trim(),
        estimatedDownloadGB: pick.estimatedDownloadGB,
        components,
        reason: pick.reason.trim(),
        warnings,
      },
    },
  }
}

/** Keeps an email header value strictly single-line printable ASCII so header injection is impossible. */
function safeHeaderPart(text, maxLen) {
  const ascii = String(text)
    .replace(/[\r\n]/g, ' ')
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return ascii.length > maxLen ? ascii.slice(0, maxLen).trimEnd() : ascii
}

export function buildPcReportSubject(report) {
  const gpuPart = report.hardware.nvidia
    ? `${safeHeaderPart(report.hardware.nvidia.name, 60)} (${report.hardware.nvidia.vramGB} GB)`
    : 'No NVIDIA GPU'
  const raw = `[Sims Helper] PC check: ${gpuPart} / ${report.hardware.systemRamGB} GB RAM -> ${report.pick.tier} (${safeHeaderPart(report.pick.modelLabel, 50)})`
  return safeHeaderPart(raw, MAX_SUBJECT_CHARS)
}

/** Builds one RFC 5322 email for `msmtp -t`. */
export function buildPcReportEmail(to, report) {
  if (typeof to !== 'string' || /[\r\n]/.test(to) || hasControl(to)) {
    throw new Error('The To address has a line break.')
  }

  const { hardware, pick } = report
  const gpu = hardware.nvidia
  const driverLine = gpu
    ? `${gpu.driverVersion} (compute cap: ${gpu.computeCap ?? 'unknown'}, Blackwell: ${gpu.isBlackwell ? 'yes' : 'no'}, driver check: ${gpu.driverOk ? 'OK' : 'UPDATE NEEDED (< 576.57)'})`
    : 'N/A'

  const componentLines = pick.components.map((c) => `  - ${c}`)
  const warningLines = pick.warnings.length > 0 ? pick.warnings.map((w) => `  - ${w}`) : ['  none']

  const body = [
    'Lila ran the 3D Creator PC Checker in Sims Helper.',
    '',
    'Hardware:',
    `  GPU: ${gpu ? gpu.name : 'None detected (non-NVIDIA or no nvidia-smi)'}`,
    `  VRAM: ${gpu ? `${gpu.vramGB} GB (${gpu.vramMB} MB)` : 'N/A'}`,
    `  Driver: ${driverLine}`,
    `  CPU: ${hardware.cpuModel ?? 'unknown'}`,
    `  RAM: ${hardware.systemRamGB} GB`,
    `  Free disk: ${hardware.freeDiskGB !== null ? `${hardware.freeDiskGB} GB` : 'unknown'}`,
    '',
    'Picked 3D setup:',
    `  Tier: ${pick.tier}`,
    `  Model: ${pick.modelLabel} (${pick.modelId})`,
    `  Estimated download: ~${pick.estimatedDownloadGB} GB`,
    '  Components:',
    ...componentLines,
    `  Rationale: ${pick.reason}`,
    '  Warnings:',
    ...warningLines,
    '',
    `Report: ${report.id} (checked ${report.at})`,
    `Fingerprint: ${report.fingerprint}`,
    '',
  ].join('\n')

  const headers = [
    `To: ${to}`,
    `Subject: ${buildPcReportSubject(report)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: quoted-printable',
    'Auto-Submitted: auto-generated',
  ].join('\n')

  return `${headers}\n\n${quotedPrintable(body)}`
}
