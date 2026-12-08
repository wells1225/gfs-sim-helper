import type { IsoTime, LogKind, LogReport } from '../../shared/model.ts'
import { DIAG_CAPS, type FreshnessContext, isFreshReport } from './freshness.ts'

export { DIAG_CAPS } from './freshness.ts'

export interface IncidentSource {
  file: string
  kind: LogKind
  fileModifiedAt: IsoTime
  createdLocal: string | null
  count: number
}

export interface Incident {
  /** Least-processed report representing this incident (`exception` > `betterExceptions` > `mccc`). */
  primary: LogReport
  /** Every log report that witnessed this incident, ordered by primary preference. */
  sources: IncidentSource[]
  /** Maximum count across sources (never the sum, so duplicate observers do not inflate counts). */
  count: number
  /** Canonical UTC timestamp from the primary report. */
  at: IsoTime
  /** Game version from the primary report, or the first source that carries one. */
  gameVersion: string | null
  /** Present when `opts.freshness` is supplied; omitted otherwise. */
  fresh?: boolean
}

export interface FoldIncidentsOptions {
  /** Maximum time gap in seconds to fold matching reports (defaults to `DIAG_CAPS.sameIncidentSeconds`, 120). */
  sameIncidentSeconds?: number
  /** Optional freshness context; when supplied, populates `Incident.fresh` via `isFreshReport`. */
  freshness?: FreshnessContext
}

const MAX_LOCAL_TIME_CHARS = 32
const LOCAL_TIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?$/

const KIND_PRIORITY: Readonly<Record<LogKind, number>> = {
  exception: 3,
  uiException: 3,
  betterExceptions: 2,
  mccc: 1,
  crash: 0
}

function normalizeCategoryId(categoryId: string | null): string | null {
  if (categoryId === null) return null
  const normalized = categoryId.trim().replaceAll('\\', '/').toLowerCase()
  return normalized.length > 0 ? normalized : null
}

function normalizeFramePath(path: string): string | null {
  const normalized = path.trim().replaceAll('\\', '/').toLowerCase()
  return normalized.length > 0 ? normalized : null
}

/**
 * Parses a local timestamp (`YYYY-MM-DD HH:MM:SS`) as an abstract UTC epoch in ms so two timestamps
 * from the same player's local clock can be subtracted accurately without host-timezone drift.
 */
function parseLocalTimeMs(raw: string | null): number | null {
  if (raw === null) return null
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_LOCAL_TIME_CHARS) return null
  const match = LOCAL_TIME_PATTERN.exec(trimmed)
  if (!match) return null

  const year = Number.parseInt(match[1]!, 10)
  const month = Number.parseInt(match[2]!, 10)
  const day = Number.parseInt(match[3]!, 10)
  const hour = Number.parseInt(match[4]!, 10)
  const minute = Number.parseInt(match[5]!, 10)
  const second = Number.parseInt(match[6]!, 10)

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null
  }

  const ms = Date.UTC(year, month - 1, day, hour, minute, second)
  const check = new Date(ms)
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null
  }
  return ms
}

function secondsApart(a: LogReport, b: LogReport): number | null {
  const aLocal = parseLocalTimeMs(a.createdLocal)
  const bLocal = parseLocalTimeMs(b.createdLocal)
  if (aLocal !== null && bLocal !== null) {
    return Math.abs(aLocal - bLocal) / 1000
  }

  const aMod = Date.parse(a.fileModifiedAt)
  const bMod = Date.parse(b.fileModifiedAt)
  if (!Number.isFinite(aMod) || !Number.isFinite(bMod)) return null
  return Math.abs(aMod - bMod) / 1000
}

function sameInnermostFrame(a: LogReport, b: LogReport): boolean {
  if (a.frames.length === 0 || b.frames.length === 0) return false
  const frameA = a.frames[a.frames.length - 1]!
  const frameB = b.frames[b.frames.length - 1]!

  const pathA = normalizeFramePath(frameA.path)
  const pathB = normalizeFramePath(frameB.path)
  if (pathA === null || pathB === null || pathA !== pathB) return false

  if (a.kind === 'uiException' && b.kind === 'uiException') {
    return frameA.line === frameB.line
  }

  // For Python tracebacks, both frames need a matching non-null line number; otherwise stay unfolded.
  if (frameA.line === null || frameB.line === null) return false
  return frameA.line === frameB.line
}

function areSameIncident(a: LogReport, b: LogReport, windowSeconds: number): boolean {
  if (a.kind === 'crash' || b.kind === 'crash') return false
  if ((a.kind === 'uiException') !== (b.kind === 'uiException')) return false

  const verA = a.gameVersion?.trim() || null
  const verB = b.gameVersion?.trim() || null
  if (verA !== null && verB !== null && verA !== verB) return false

  const catA = normalizeCategoryId(a.categoryId)
  const catB = normalizeCategoryId(b.categoryId)
  if (catA !== null && catB !== null) {
    if (catA !== catB) return false
  } else if (!sameInnermostFrame(a, b)) {
    return false
  }

  const gapSeconds = secondsApart(a, b)
  return gapSeconds !== null && gapSeconds <= windowSeconds
}

function comparePrimaryPreference(a: LogReport, b: LogReport): number {
  const kindDiff = KIND_PRIORITY[b.kind] - KIND_PRIORITY[a.kind]
  if (kindDiff !== 0) return kindDiff

  const completeDiff = (b.completeness === 'complete' ? 1 : 0) - (a.completeness === 'complete' ? 1 : 0)
  if (completeDiff !== 0) return completeDiff

  const catDiff = (b.categoryId !== null ? 1 : 0) - (a.categoryId !== null ? 1 : 0)
  if (catDiff !== 0) return catDiff

  const framesDiff = b.frames.length - a.frames.length
  if (framesDiff !== 0) return framesDiff

  const aMs = Date.parse(a.fileModifiedAt)
  const bMs = Date.parse(b.fileModifiedAt)
  if (Number.isFinite(aMs) && Number.isFinite(bMs) && bMs !== aMs) {
    return bMs - aMs
  }

  if (a.file < b.file) return -1
  if (a.file > b.file) return 1
  return 0
}

function toIncidentSource(report: LogReport): IncidentSource {
  return {
    file: report.file,
    kind: report.kind,
    fileModifiedAt: report.fileModifiedAt,
    createdLocal: report.createdLocal,
    count: report.count
  }
}

function buildIncident(members: readonly LogReport[], freshness?: FreshnessContext): Incident {
  const ordered = [...members].sort(comparePrimaryPreference)
  const primary = ordered[0]!
  let count = Math.max(1, primary.count)
  let gameVersion = primary.gameVersion?.trim() || null

  for (let i = 1; i < ordered.length; i += 1) {
    const member = ordered[i]!
    if (member.count > count) count = member.count
    if (gameVersion === null) {
      const candidate = member.gameVersion?.trim() || null
      if (candidate !== null) gameVersion = candidate
    }
  }

  const at = primary.fileModifiedAt
  const incident: Incident = {
    primary,
    sources: ordered.map(toIncidentSource),
    count,
    at,
    gameVersion
  }

  if (freshness !== undefined) {
    incident.fresh = isFreshReport({ gameVersion, fileModifiedAt: at }, freshness)
  }

  return incident
}

/**
 * Folds duplicate reports of the same error event across `lastException`, Better Exceptions, and MCCC
 * into one `Incident` (Fable #8 §2.1).
 *
 * Crash reports never fold, and uncertain reports stay unfolded rather than risk merging distinct errors.
 */
export function foldIncidents(logs: readonly LogReport[], opts?: FoldIncidentsOptions): Incident[] {
  if (logs.length === 0) return []

  const rawWindow = opts?.sameIncidentSeconds ?? DIAG_CAPS.sameIncidentSeconds
  const canFold = Number.isFinite(rawWindow) && rawWindow >= 0
  const windowSeconds = canFold ? rawWindow : -1

  // Process in primary-preference order so each cluster forms around its strongest witness first.
  const orderedInput = [...logs].sort(comparePrimaryPreference)
  const clusters: LogReport[][] = []

  for (const report of orderedInput) {
    if (!canFold || report.kind === 'crash') {
      clusters.push([report])
      continue
    }

    let placed = false
    for (const cluster of clusters) {
      // Every pair inside a cluster must satisfy the same-incident check (prevents transitive drift).
      if (cluster.every((existing) => areSameIncident(existing, report, windowSeconds))) {
        cluster.push(report)
        placed = true
        break
      }
    }

    if (!placed) {
      clusters.push([report])
    }
  }

  const incidents = clusters.map((members) => buildIncident(members, opts?.freshness))
  incidents.sort((a, b) => {
    const aMs = Date.parse(a.at)
    const bMs = Date.parse(b.at)
    const aFinite = Number.isFinite(aMs)
    const bFinite = Number.isFinite(bMs)
    if (aFinite && bFinite && bMs !== aMs) return bMs - aMs
    if (aFinite !== bFinite) return bFinite ? 1 : -1
    if (a.primary.file < b.primary.file) return -1
    if (a.primary.file > b.primary.file) return 1
    return 0
  })

  return incidents
}
