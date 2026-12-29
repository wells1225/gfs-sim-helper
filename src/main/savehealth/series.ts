import type { GameRunState, IsoTime, SaveCopy } from '../../shared/model.ts'
import {
  SAVE_HEALTH_CAPS,
  SLOT_SAVE_RE,
  type ListedSlotFiles,
  type OddSaveEntry,
  type SaveHealthCaps,
  type SaveHealthTotals,
  type SaveSeriesPoint,
  type SaveSeriesSource,
  type SaveSizeNote,
  type SaveSlotHealth,
  type SaveVerHealthNote,
  type SaveVersionStat,
  type VerIndex
} from './types.ts'

const MS_PER_DAY = 24 * 60 * 60 * 1000

const SOURCE_PRIORITY: Record<SaveSeriesSource, number> = {
  live: 0,
  ver: 1,
  copy: 2
}

function normalizeIso(iso: IsoTime): IsoTime | null {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return null
  return new Date(ms).toISOString()
}

function slotFromFileName(name: string): string | null {
  const match = SLOT_SAVE_RE.exec(name)
  return match !== null ? match[1]!.toLowerCase() : null
}

function comparePointsNewestFirst(a: SaveSeriesPoint, b: SaveSeriesPoint): number {
  const aMs = Date.parse(a.savedAt)
  const bMs = Date.parse(b.savedAt)
  if (aMs !== bMs) return bMs - aMs
  const prio = SOURCE_PRIORITY[a.source] - SOURCE_PRIORITY[b.source]
  if (prio !== 0) return prio
  if (a.verIndex !== null && b.verIndex !== null && a.verIndex !== b.verIndex) {
    return a.verIndex - b.verIndex
  }
  if (a.bytes !== b.bytes) return b.bytes - a.bytes
  return 0
}

/**
 * Combines live save, `.ver0..4` files, and matching checked `SaveCopy` rows for one slot
 * into a newest-first series de-duplicated by `(savedAt, bytes)` (v100-fable-07 §3.2a).
 */
export function buildSlotSeries(listed: ListedSlotFiles, copies: readonly SaveCopy[]): SaveSeriesPoint[] {
  const raw: SaveSeriesPoint[] = []

  if (listed.live !== null) {
    const savedAt = normalizeIso(listed.live.modifiedAt)
    if (savedAt !== null) {
      raw.push({
        source: 'live',
        bytes: listed.live.bytes,
        savedAt,
        verIndex: null,
        copyId: null,
        gameVersion: null
      })
    }
  }

  for (const ver of listed.versions) {
    if (ver === null) continue
    const savedAt = normalizeIso(ver.modifiedAt)
    if (savedAt !== null) {
      raw.push({
        source: 'ver',
        bytes: ver.bytes,
        savedAt,
        verIndex: ver.verIndex,
        copyId: null,
        gameVersion: null
      })
    }
  }

  for (const copy of copies) {
    // Filter before de-duplication so a broken manifest can't label a live point as backed up.
    if (copy.status !== 'checked') continue
    for (const row of copy.saves) {
      if (slotFromFileName(row.name) !== listed.slot) continue
      const savedAt = normalizeIso(row.savedAt)
      if (savedAt === null) continue
      raw.push({
        source: 'copy',
        bytes: row.bytes,
        savedAt,
        verIndex: null,
        copyId: copy.id,
        gameVersion: copy.gameVersion
      })
    }
  }

  // Sort before de-duplication so higher-priority sources ('live' > 'ver' > 'copy') always win ties.
  raw.sort(comparePointsNewestFirst)

  const deduped: SaveSeriesPoint[] = []
  const seen = new Map<string, SaveSeriesPoint>()
  for (const point of raw) {
    const key = `${point.savedAt}|${point.bytes}`
    const existing = seen.get(key)
    if (existing !== undefined) {
      // A live or .ver point can also represent a saved copy without duplicating the size history.
      existing.copyId ??= point.copyId
      existing.gameVersion ??= point.gameVersion
      continue
    }
    const copyPoint: SaveSeriesPoint = { ...point }
    seen.set(key, copyPoint)
    deduped.push(copyPoint)
  }

  return deduped
}

/**
 * Computes calm size notes for a slot (v100-fable-07 §3.2b).
 * Any note involving the live point is suppressed when `gameRunning !== 'not-running'`
 * so a mid-write save never triggers a false drop or empty notice.
 */
export function computeSizeNotes(
  listed: ListedSlotFiles,
  series: readonly SaveSeriesPoint[],
  gameRunning: GameRunState,
  caps: SaveHealthCaps = SAVE_HEALTH_CAPS
): SaveSizeNote[] {
  const notes: SaveSizeNote[] = []
  const liveTrusted = gameRunning === 'not-running'

  if (liveTrusted && listed.live !== null && listed.live.bytes === 0) {
    notes.push({ kind: 'empty', bytes: 0 })
  }

  // Filter out the live point whenever the game is running or state is unknown.
  const eligible = liveTrusted ? series : series.filter((p) => p.source !== 'live')

  let dropNote: Extract<SaveSizeNote, { kind: 'drop' }> | null = null
  let jumpNote: Extract<SaveSizeNote, { kind: 'jump' }> | null = null

  // Neighbouring points (series is newest first: eligible[i] is newer than eligible[i + 1]).
  for (let i = 0; i < eligible.length - 1; i += 1) {
    const newer = eligible[i]!
    const older = eligible[i + 1]!

    if (
      dropNote === null &&
      older.bytes >= caps.dropOlderMinBytes &&
      newer.bytes < older.bytes * caps.dropRatio
    ) {
      dropNote = {
        kind: 'drop',
        fromBytes: older.bytes,
        toBytes: newer.bytes,
        fromAt: older.savedAt,
        toAt: newer.savedAt
      }
    }

    const deltaBytes = newer.bytes - older.bytes
    if (
      jumpNote === null &&
      older.bytes > 0 &&
      newer.bytes >= older.bytes * caps.jumpRatio &&
      deltaBytes >= caps.jumpMinDeltaBytes
    ) {
      jumpNote = {
        kind: 'jump',
        fromBytes: older.bytes,
        toBytes: newer.bytes,
        deltaBytes,
        fromAt: older.savedAt,
        toAt: newer.savedAt
      }
    }
  }

  if (dropNote !== null) notes.push(dropNote)
  if (jumpNote !== null) notes.push(jumpNote)

  // Slow growth: newest >= 2x oldest over >= 30 days.
  if (eligible.length >= 2) {
    const newest = eligible[0]!
    const oldest = eligible[eligible.length - 1]!
    const elapsedMs = Date.parse(newest.savedAt) - Date.parse(oldest.savedAt)
    const minMs = caps.slowGrowthMinDays * MS_PER_DAY
    if (
      Number.isFinite(elapsedMs) &&
      elapsedMs >= minMs &&
      oldest.bytes > 0 &&
      newest.bytes >= oldest.bytes * caps.slowGrowthRatio
    ) {
      notes.push({
        kind: 'slow-growth',
        fromBytes: oldest.bytes,
        toBytes: newest.bytes,
        days: Math.floor(elapsedMs / MS_PER_DAY),
        fromAt: oldest.savedAt,
        toAt: newest.savedAt
      })
    }
  }

  return notes
}

/**
 * Computes stat-only `.ver0..4` health facts for a slot (v100-fable-07 §3.2c).
 */
export function computeVerHealth(listed: ListedSlotFiles): SaveVerHealthNote[] {
  const notes: SaveVerHealthNote[] = []
  const present: SaveVersionStat[] = listed.versions.filter((v): v is SaveVersionStat => v !== null)

  if (present.length === 0) return notes

  if (listed.live === null) {
    notes.push({
      kind: 'older-versions-without-save',
      verIndices: present.map((v) => v.verIndex)
    })
  }

  const emptyIndices: VerIndex[] = present.filter((v) => v.bytes === 0).map((v) => v.verIndex)
  if (emptyIndices.length > 0) {
    notes.push({ kind: 'empty-version', verIndices: emptyIndices })
  }

  // Gap: a missing lower index below the highest present .verN (e.g. ver0 + ver2 without ver1, or ver1 without ver0).
  const maxIndex = present[present.length - 1]!.verIndex
  const gapIndices: VerIndex[] = []
  for (let idx = 0; idx < maxIndex; idx += 1) {
    if (listed.versions[idx] === null) {
      gapIndices.push(idx as VerIndex)
    }
  }
  if (gapIndices.length > 0) {
    notes.push({ kind: 'gap', verIndices: gapIndices })
  }

  // Out-of-order: .ver0 is newest and .ver4 is oldest, so a higher index newer than a lower index is out-of-order.
  const outOfOrderIndices = new Set<VerIndex>()
  for (let i = 0; i < present.length - 1; i += 1) {
    const earlier = present[i]!
    const earlierMs = Date.parse(earlier.modifiedAt)
    for (let j = i + 1; j < present.length; j += 1) {
      const later = present[j]!
      const laterMs = Date.parse(later.modifiedAt)
      if (Number.isFinite(earlierMs) && Number.isFinite(laterMs) && laterMs > earlierMs) {
        outOfOrderIndices.add(later.verIndex)
      }
    }
  }
  if (outOfOrderIndices.size > 0) {
    notes.push({
      kind: 'out-of-order',
      verIndices: [...outOfOrderIndices].sort((a, b) => a - b)
    })
  }

  return notes
}

/**
 * Finds groups of live slots that share the exact same `sha256` in a current `checked` SaveCopy manifest
 * (v100-fable-07 §3.2c). Zero file reads: uses manifest metadata only.
 */
export function findDuplicateSlotsFromCopies(
  listedSlots: readonly ListedSlotFiles[],
  copies: readonly SaveCopy[]
): string[][] {
  const liveBySlot = new Map<string, { bytes: number; savedAt: IsoTime }>()
  for (const entry of listedSlots) {
    if (entry.live === null) continue
    const savedAt = normalizeIso(entry.live.modifiedAt)
    if (savedAt === null) continue
    liveBySlot.set(entry.slot, { bytes: entry.live.bytes, savedAt })
  }

  if (liveBySlot.size < 2) return []

  // For each live slot, find its sha256 from the newest checked copy whose row matches (bytes, savedAt).
  const currentHashBySlot = new Map<string, string>()
  const checkedCopies = [...copies]
    .filter((copy) => copy.status === 'checked')
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))

  for (const copy of checkedCopies) {
    for (const row of copy.saves) {
      const slot = slotFromFileName(row.name)
      if (slot === null || currentHashBySlot.has(slot)) continue
      const live = liveBySlot.get(slot)
      if (live === undefined) continue
      const rowSavedAt = normalizeIso(row.savedAt)
      if (rowSavedAt === live.savedAt && row.bytes === live.bytes) {
        currentHashBySlot.set(slot, row.sha256)
      }
    }
  }

  const slotsByHash = new Map<string, string[]>()
  for (const [slot, sha256] of currentHashBySlot) {
    const group = slotsByHash.get(sha256) ?? []
    group.push(slot)
    slotsByHash.set(sha256, group)
  }

  const groups: string[][] = []
  for (const group of slotsByHash.values()) {
    if (group.length >= 2) {
      groups.push(group.sort())
    }
  }
  return groups.sort((a, b) => (a[0]! < b[0]! ? -1 : a[0]! > b[0]! ? 1 : 0))
}

function newestSlotTimestampMs(slot: SaveSlotHealth): number {
  if (slot.live !== null) return Date.parse(slot.live.modifiedAt)
  let best = -Infinity
  for (const ver of slot.versions) {
    if (ver === null) continue
    const ms = Date.parse(ver.modifiedAt)
    if (Number.isFinite(ms) && ms > best) best = ms
  }
  return best
}

/** Builds full per-slot health records, sorted newest live save first (orphan .ver-only slots last). */
export function buildSaveSlotHealths(
  listedSlots: readonly ListedSlotFiles[],
  copies: readonly SaveCopy[],
  gameRunning: GameRunState,
  caps: SaveHealthCaps = SAVE_HEALTH_CAPS
): SaveSlotHealth[] {
  const results: SaveSlotHealth[] = listedSlots.map((listed) => {
    const series = buildSlotSeries(listed, copies)
    const sizeNotes = computeSizeNotes(listed, series, gameRunning, caps)
    const verHealth = computeVerHealth(listed)
    const presentVersions = listed.versions.filter((v): v is SaveVersionStat => v !== null)
    const hasOnlineOnly =
      (listed.live?.onlineOnly ?? false) || presentVersions.some((v) => v.onlineOnly)

    return {
      slot: listed.slot,
      fileName: listed.live?.fileName ?? `Slot_${listed.slot}.save`,
      live: listed.live,
      versions: listed.versions,
      versionCount: presentVersions.length,
      series,
      sizeNotes,
      verHealth,
      hasOnlineOnly
    }
  })

  return results.sort((a, b) => {
    const aHasLive = a.live !== null ? 0 : 1
    const bHasLive = b.live !== null ? 0 : 1
    if (aHasLive !== bHasLive) return aHasLive - bHasLive
    const aMs = newestSlotTimestampMs(a)
    const bMs = newestSlotTimestampMs(b)
    if (aMs !== bMs) return bMs - aMs
    return a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : 0
  })
}

/** Aggregates folder-level counts and byte totals (v100-fable-07 §3.2f). */
export function computeSaveHealthTotals(
  slots: readonly SaveSlotHealth[],
  oddNames: readonly OddSaveEntry[]
): SaveHealthTotals {
  let liveSlots = 0
  let slotsWithVersions = 0
  let liveBytes = 0
  let versionFiles = 0
  let versionBytes = 0
  let onlineOnlyFiles = 0

  for (const slot of slots) {
    if (slot.live !== null) {
      liveSlots += 1
      liveBytes += slot.live.bytes
      if (slot.live.onlineOnly) onlineOnlyFiles += 1
      if (slot.versionCount > 0) slotsWithVersions += 1
    }
    for (const ver of slot.versions) {
      if (ver === null) continue
      versionFiles += 1
      versionBytes += ver.bytes
      if (ver.onlineOnly) onlineOnlyFiles += 1
    }
  }

  let oddNameBytes = 0
  for (const odd of oddNames) {
    oddNameBytes += odd.bytes
  }

  return {
    slots: liveSlots,
    slotsWithVersions,
    liveBytes,
    versionFiles,
    versionBytes,
    oddNameFiles: oddNames.length,
    oddNameBytes,
    onlineOnlyFiles
  }
}
