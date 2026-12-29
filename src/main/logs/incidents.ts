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

interface Witness {
  ui: boolean
  category: string | null
  frame: string | null
  version: string | null
  local: number | null
  modified: number
}

function witness(report: LogReport): Witness {
  const ui = report.kind === 'uiException'
  const inner = report.frames.at(-1)
  const path = inner && normalizeFramePath(inner.path)
  // UI traces can omit the line. A Python path on its own isn't enough to identify a failure.
  const frame =
    inner && path && (ui || inner.line !== null) && !Number.isNaN(inner.line)
      ? `${inner.line}:${path}`
      : null
  return {
    ui,
    category: normalizeCategoryId(report.categoryId),
    frame,
    version: report.gameVersion?.trim() || null,
    local: parseLocalTimeMs(report.createdLocal),
    modified: Date.parse(report.fileModifiedAt)
  }
}

type TimeRange = { min: number; max: number }

function extend(range: TimeRange | null, value: number): TimeRange {
  if (!range) return { min: value, max: value }
  range.min = Math.min(range.min, value)
  range.max = Math.max(range.max, value)
  return range
}

function fits(range: TimeRange | null, value: number, seconds: number): boolean {
  // An invalid file time rules out only comparisons that actually need that clock.
  return range === null || Math.max(value - range.min, range.max - value) / 1000 <= seconds
}

/** Sufficient evidence to check every existing member without repeatedly walking the whole incident. */
interface Cluster {
  order: number
  members: LogReport[]
  category: string | null
  needsFrame: boolean
  commonFrame: string | null
  version: string | null
  local: TimeRange | null
  modified: TimeRange | null
  modifiedWithoutLocal: TimeRange | null
}

function accepts(cluster: Cluster, w: Witness, seconds: number): boolean {
  if (cluster.version && w.version && cluster.version !== w.version) return false
  if (cluster.category && w.category && cluster.category !== w.category) return false
  if ((cluster.needsFrame || !w.category) && (!w.frame || w.frame !== cluster.commonFrame)) return false

  // Each pair uses local time only if both witnesses have it. Otherwise compare file times.
  if (w.local === null) return fits(cluster.modified, w.modified, seconds)
  return fits(cluster.local, w.local, seconds) && fits(cluster.modifiedWithoutLocal, w.modified, seconds)
}

function append(cluster: Cluster, report: LogReport, w: Witness): void {
  cluster.members.push(report)
  cluster.version ??= w.version
  cluster.category ??= w.category
  cluster.needsFrame ||= w.category === null
  if (cluster.commonFrame !== w.frame) cluster.commonFrame = null
  cluster.modified = extend(cluster.modified, w.modified)
  if (w.local === null) {
    cluster.modifiedWithoutLocal = extend(cluster.modifiedWithoutLocal, w.modified)
  } else {
    cluster.local = extend(cluster.local, w.local)
  }
}

/**
 * Index the first witness only. A new report must match it, even if later witnesses add constraints.
 * Use separate fallback buckets for missing categories and missing local clocks so a shared frame
 * or file time doesn't make all distinct categories or local times candidates for each other.
 */
function bucketKeys(w: Witness, width: number, mode: 'index' | 'find'): string[] {
  const find = mode === 'find'
  const identities: string[] = []
  if (w.category) identities.push('category:' + w.category)
  if (w.frame && mode === 'index') {
    identities.push((w.category ? 'frame:' : 'uncategorized:') + w.frame)
  } else if (w.frame) {
    identities.push('uncategorized:' + w.frame)
    if (!w.category) identities.push('frame:' + w.frame)
  }

  const keys: string[] = []
  function add(clock: string, time: number): void {
    if (!Number.isFinite(time)) return
    const bucket = Math.floor(time / width)
    // A compatible timestamp can be across either boundary of a window-sized bucket.
    const radius = find ? 1 : 0
    for (let delta = -radius; delta <= radius; delta++) {
      for (const id of identities) keys.push(`${w.ui}:${clock}:${bucket + delta}:${id}`)
    }
  }
  if (w.local !== null) add('local', w.local)
  if (mode === 'index') {
    add(w.local === null ? 'undated' : 'modified', w.modified)
  } else {
    add('undated', w.modified)
    if (w.local === null) add('modified', w.modified)
  }
  return keys
}

type ClusterIndex = Map<string, Cluster[]>

function register(index: ClusterIndex, key: string, cluster: Cluster): void {
  const list = index.get(key)
  if (list) list.push(cluster)
  else index.set(key, [cluster])
}

function firstCompatible(
  indexes: (ClusterIndex | undefined)[],
  keys: string[],
  w: Witness,
  seconds: number
): Cluster | undefined {
  let match: Cluster | undefined
  for (const index of indexes) {
    if (!index) continue
    for (const key of keys) {
      // Each bucket is in creation order. Preserve the original first-match rule across buckets.
      for (const cluster of index.get(key) ?? []) {
        if (match && cluster.order >= match.order) break
        if (accepts(cluster, w, seconds)) {
          match = cluster
          break
        }
      }
    }
  }
  return match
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
  const width = Math.max(1, Math.ceil(rawWindow * 1000))

  // Process in primary-preference order so each cluster forms around its strongest witness first.
  const clusters: LogReport[][] = []
  const byVersion = new Map<string | null, ClusterIndex>()
  // Avoid scanning every distinct game version for reports without a version.
  const allVersions: ClusterIndex | null = logs.some((log) => !log.gameVersion?.trim()) ? new Map() : null
  for (const report of [...logs].sort(comparePrimaryPreference)) {
    if (!canFold || report.kind === 'crash') {
      clusters.push([report])
      continue
    }

    const w = witness(report)
    // Missing versions can agree with any version. A cluster that gains a version later
    // remains in the unknown index and accepts() checks its newly learned constraint.
    const indexes = w.version ? [byVersion.get(w.version), byVersion.get(null)] : [allVersions!]
    let match = firstCompatible(indexes, bucketKeys(w, width, 'find'), w, rawWindow)
    if (!match) {
      match = {
        order: clusters.length,
        members: [],
        category: null,
        needsFrame: false,
        commonFrame: w.frame,
        version: null,
        local: null,
        modified: null,
        modifiedWithoutLocal: null
      }
      clusters.push(match.members)
      let buckets = byVersion.get(w.version)
      if (!buckets) {
        buckets = new Map()
        byVersion.set(w.version, buckets)
      }
      for (const key of bucketKeys(w, width, 'index')) {
        register(buckets, key, match)
        if (allVersions) register(allVersions, key, match)
      }
    }
    append(match, report, w)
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
