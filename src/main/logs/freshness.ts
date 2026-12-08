import type { IsoTime, LogReport } from '../../shared/model.ts'

/** Diagnostic bounds shared by log folding and freshness helpers (Fable #8 §2.1–§2.2). */
export const DIAG_CAPS = {
  sameIncidentSeconds: 120,
  freshLogDays: 14
} as const

const MS_PER_DAY = 24 * 60 * 60 * 1000

export type StaleReason = 'older-game-version' | 'before-game-update' | 'too-old' | 'invalid-time'

export type FreshnessResult =
  | { fresh: true; reason: null }
  | { fresh: false; reason: StaleReason }

export interface FreshnessContext {
  /** Installed game version (e.g. `scan.game?.version`), or null/undefined if unknown. */
  gameVersion?: string | null
  /** Last game update timestamp (e.g. `scan.facts.gameUpdatedAt`), or null/undefined if unknown. */
  gameUpdatedAt?: IsoTime | null
  /** Reference scan timestamp (`scan.at`). */
  scanAt: IsoTime
  /** Override for maximum report age in days (defaults to `DIAG_CAPS.freshLogDays`, 14). */
  freshLogDays?: number
}

export type FreshnessReportInput = Pick<LogReport, 'gameVersion' | 'fileModifiedAt'>

/**
 * Classifies whether a log report is fresh evidence for the current scan (Fable #8 §2.2).
 *
 * A report is fresh only when all three hold:
 * 1. `report.gameVersion` is null/empty, `ctx.gameVersion` is unset, or both match.
 * 2. `ctx.gameUpdatedAt` is unset, or `report.fileModifiedAt >= ctx.gameUpdatedAt`.
 * 3. `report.fileModifiedAt` is at most `freshLogDays` (default 14) older than `ctx.scanAt`.
 */
export function classifyFreshness(report: FreshnessReportInput, ctx: FreshnessContext): FreshnessResult {
  const reportVersion = report.gameVersion?.trim() || null
  const currentVersion = ctx.gameVersion?.trim() || null
  if (reportVersion !== null && currentVersion !== null && reportVersion !== currentVersion) {
    return { fresh: false, reason: 'older-game-version' }
  }

  const reportMs = Date.parse(report.fileModifiedAt)
  const scanMs = Date.parse(ctx.scanAt)
  if (!Number.isFinite(reportMs) || !Number.isFinite(scanMs)) {
    return { fresh: false, reason: 'invalid-time' }
  }

  const gameUpdatedAt = ctx.gameUpdatedAt?.trim() || null
  if (gameUpdatedAt !== null) {
    const updatedMs = Date.parse(gameUpdatedAt)
    if (!Number.isFinite(updatedMs)) {
      return { fresh: false, reason: 'invalid-time' }
    }
    if (reportMs < updatedMs) {
      return { fresh: false, reason: 'before-game-update' }
    }
  }

  const maxDays = ctx.freshLogDays ?? DIAG_CAPS.freshLogDays
  if (!Number.isFinite(maxDays) || maxDays < 0) {
    return { fresh: false, reason: 'invalid-time' }
  }

  const maxAgeMs = maxDays * MS_PER_DAY
  if (scanMs - reportMs > maxAgeMs) {
    return { fresh: false, reason: 'too-old' }
  }

  return { fresh: true, reason: null }
}

/** Pure predicate returning true only when a log report is fresh evidence for the current scan. */
export function isFreshReport(report: FreshnessReportInput, ctx: FreshnessContext): boolean {
  return classifyFreshness(report, ctx).fresh
}
