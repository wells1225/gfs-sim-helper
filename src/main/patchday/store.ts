// Persisted Patch Day episode and ack state under <stateDir>/patch-day.json.
// All writes go through ctx.gate.run with reason 'state' and folderPath null.
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { IsoTime } from '../../shared/model.ts'
import type { PatchDayEpisode } from '../../shared/patchday.ts'
import type { AppContext } from '../ports.ts'
import { isStrictIsoTime, normalizeIsoTime } from '../safety/manifest.ts'

export const PATCH_DAY_FILE = 'patch-day.json'
const MAX_PATCH_DAY_FILE_BYTES = 64 * 1024

export interface PatchDayAcksRecord {
  skipSetAsideAt?: IsoTime
  skipCachesAt?: IsoTime
}

export interface StoredPatchDayEpisode {
  fromVersion: string | null
  toVersion: string
  noticedAt: IsoTime
  closedAt: IsoTime | null
  acks: PatchDayAcksRecord
}

export interface StoredPatchDayState {
  format: 1
  /** Patch Day's own last dealt-with game version, set only by the 'all-done' ack. */
  lastDealtWithVersion: string | null
  episode: StoredPatchDayEpisode | null
}

export interface ResolvedEpisode {
  episode: PatchDayEpisode | null
  acks: PatchDayAcksRecord
  isOpen: boolean
}

const sessionNoticed = new WeakMap<AppContext, Map<string, IsoTime>>()

function memoizedNoticedAt(ctx: AppContext, version: string, nowIso: IsoTime): IsoTime {
  let byVersion = sessionNoticed.get(ctx)
  if (!byVersion) {
    byVersion = new Map()
    sessionNoticed.set(ctx, byVersion)
  }
  const existing = byVersion.get(version)
  if (existing !== undefined) return existing
  byVersion.set(version, nowIso)
  return nowIso
}

export function patchDayFilePath(stateDir: string): string {
  return join(stateDir, PATCH_DAY_FILE)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseNonEmptyVersion(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function parseAcks(raw: unknown): PatchDayAcksRecord | null {
  if (!isPlainObject(raw)) return null
  const acks: PatchDayAcksRecord = {}
  if (raw.skipSetAsideAt !== undefined) {
    if (!isStrictIsoTime(raw.skipSetAsideAt)) return null
    acks.skipSetAsideAt = normalizeIsoTime(raw.skipSetAsideAt)
  }
  if (raw.skipCachesAt !== undefined) {
    if (!isStrictIsoTime(raw.skipCachesAt)) return null
    acks.skipCachesAt = normalizeIsoTime(raw.skipCachesAt)
  }
  return acks
}

function parseEpisode(raw: unknown): StoredPatchDayEpisode | null {
  if (!isPlainObject(raw)) return null
  const toVersion = parseNonEmptyVersion(raw.toVersion)
  if (toVersion === null) return null
  const fromVersion = raw.fromVersion === null ? null : parseNonEmptyVersion(raw.fromVersion)
  if (raw.fromVersion !== null && fromVersion === null) return null
  if (!isStrictIsoTime(raw.noticedAt)) return null
  if (raw.closedAt !== null && !isStrictIsoTime(raw.closedAt)) return null
  const acks = parseAcks(raw.acks)
  if (acks === null) return null
  return {
    fromVersion,
    toVersion,
    noticedAt: normalizeIsoTime(raw.noticedAt),
    closedAt: raw.closedAt === null ? null : normalizeIsoTime(raw.closedAt),
    acks
  }
}

export async function readPatchDayState(stateDir: string): Promise<StoredPatchDayState | null> {
  const filePath = patchDayFilePath(stateDir)
  try {
    const info = await lstat(filePath)
    if (!info.isFile() || info.size > MAX_PATCH_DAY_FILE_BYTES) return null
    const raw = await readFile(filePath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!isPlainObject(parsed)) return null
    if (parsed.format !== 1) return null
    const lastDealtWithVersion =
      parsed.lastDealtWithVersion === null ? null : parseNonEmptyVersion(parsed.lastDealtWithVersion)
    if (parsed.lastDealtWithVersion !== null && lastDealtWithVersion === null) return null
    const episode = parsed.episode === null ? null : parseEpisode(parsed.episode)
    if (parsed.episode !== null && episode === null) return null
    return {
      format: 1,
      lastDealtWithVersion,
      episode
    }
  } catch {
    return null
  }
}

export async function writePatchDayState(ctx: AppContext, state: StoredPatchDayState): Promise<boolean> {
  const data = `${JSON.stringify(state, null, 2)}\n`
  try {
    const result = await ctx.gate.run({
      reason: 'state',
      folderPath: null,
      ops: [
        { op: 'mkdir', path: ctx.paths.stateDir },
        { op: 'write', path: patchDayFilePath(ctx.paths.stateDir), data, mode: 'replace' }
      ]
    })
    return result.status === 'done'
  } catch {
    return false
  }
}

export async function readSavedFolderPath(stateDir: string): Promise<string | null> {
  const filePath = join(stateDir, 'settings.json')
  try {
    const info = await lstat(filePath)
    if (!info.isFile() || info.size > MAX_PATCH_DAY_FILE_BYTES) return null
    const raw = await readFile(filePath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!isPlainObject(parsed)) return null
    const folderPath = parsed.folderPath
    return typeof folderPath === 'string' && folderPath.length > 0 ? folderPath : null
  } catch {
    return null
  }
}

function newerIso(a: IsoTime, b: IsoTime | null): IsoTime {
  if (b === null) return a
  const aMs = Date.parse(a)
  const bMs = Date.parse(b)
  if (!Number.isFinite(bMs)) return a
  if (!Number.isFinite(aMs)) return b
  return bMs > aMs ? b : a
}

function validPastOrNowIso(iso: IsoTime | null, nowMs: number): IsoTime | null {
  if (iso === null || !isStrictIsoTime(iso)) return null
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms) || ms > nowMs) return null
  return normalizeIsoTime(iso)
}

/**
 * Resolves the current episode view without writing to disk.
 * Episodes key strictly on the installed game version vs Patch Day's own lastDealtWithVersion (set only by
 * 'all-done'). A change to game-version.json (patchguard:seen) never closes or hides an episode.
 */
export function resolveEpisode(input: {
  ctx: AppContext
  currentVersion: string | null
  stored: StoredPatchDayState | null
  lastSeenGameVersion: string | null
  exeMtimeIso: IsoTime | null
  scanGameUpdatedAt: IsoTime | null
  nowIso: IsoTime
}): ResolvedEpisode {
  const { ctx, currentVersion, stored, lastSeenGameVersion, exeMtimeIso, scanGameUpdatedAt, nowIso } = input
  if (currentVersion === null) {
    return { episode: null, acks: {}, isOpen: false }
  }

  if (stored !== null && stored.lastDealtWithVersion === currentVersion) {
    if (stored.episode !== null && stored.episode.toVersion === currentVersion) {
      return {
        episode: {
          fromVersion: stored.episode.fromVersion,
          toVersion: currentVersion,
          noticedAt: stored.episode.noticedAt,
          closedAt: stored.episode.closedAt ?? stored.episode.noticedAt
        },
        acks: stored.episode.acks,
        isOpen: false
      }
    }
    return { episode: null, acks: {}, isOpen: false }
  }

  if (stored?.episode && stored.episode.toVersion === currentVersion && stored.episode.closedAt === null) {
    return {
      episode: {
        fromVersion: stored.episode.fromVersion,
        toVersion: currentVersion,
        noticedAt: stored.episode.noticedAt,
        closedAt: null
      },
      acks: stored.episode.acks,
      isOpen: true
    }
  }

  const fromVersion =
    stored?.lastDealtWithVersion && stored.lastDealtWithVersion !== currentVersion
      ? stored.lastDealtWithVersion
      : stored?.episode && stored.episode.toVersion !== currentVersion
        ? stored.episode.toVersion
        : lastSeenGameVersion !== null && lastSeenGameVersion !== currentVersion
          ? lastSeenGameVersion
          : null

  const nowMs = Date.parse(nowIso)
  const diskNoticed =
    validPastOrNowIso(exeMtimeIso, nowMs) ?? validPastOrNowIso(scanGameUpdatedAt, nowMs)
  const baseNoticed = diskNoticed ?? memoizedNoticedAt(ctx, currentVersion, nowIso)
  const prevClosedAt =
    stored?.episode && stored.episode.toVersion !== currentVersion ? stored.episode.closedAt : null
  const noticedAt = newerIso(baseNoticed, prevClosedAt)

  return {
    episode: {
      fromVersion,
      toVersion: currentVersion,
      noticedAt,
      closedAt: null
    },
    acks: {},
    isOpen: true
  }
}
