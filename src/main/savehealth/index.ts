import { listSavesDir } from './list.ts'
import {
  buildSaveSlotHealths,
  computeSaveHealthTotals,
  findDuplicateSlotsFromCopies
} from './series.ts'
import {
  SAVE_HEALTH_CAPS,
  type ReadSaveHealthInput,
  type SaveFactPoint,
  type SaveFactSlot,
  type SaveHealthCaps,
  type SaveHealthReport
} from './types.ts'

export { classifySaveCloudState, isOnlineOnlyBlocks } from './cloud.ts'
export { classifyOddSaveName, listSavesDir } from './list.ts'
export {
  buildSaveSlotHealths,
  buildSlotSeries,
  computeSaveHealthTotals,
  computeSizeNotes,
  computeVerHealth,
  findDuplicateSlotsFromCopies
} from './series.ts'
export {
  SAVE_HEALTH_CAPS,
  SLOT_SAVE_RE,
  SLOT_STEM_RE,
  SLOT_VER_RE,
  type ListedSlotFiles,
  type OddSaveEntry,
  type OddSaveNameKind,
  type ReadSaveHealthInput,
  type SaveCloudState,
  type SaveDirListing,
  type SaveFactPoint,
  type SaveFactSlot,
  type SaveFileStat,
  type SaveHealthCaps,
  type SaveHealthFsPort,
  type SaveHealthReport,
  type SaveHealthStatInfo,
  type SaveHealthTotals,
  type SaveSeriesPoint,
  type SaveSeriesSource,
  type SaveSizeNote,
  type SaveSlotHealth,
  type SaveVerHealthKind,
  type SaveVerHealthNote,
  type SaveVersionStat,
  type VerIndex
} from './types.ts'

/**
 * Tier 1a stat-only save health reader (v100-fable-07 §3).
 * Uses ONLY `readdir` and `lstat` under `<Sims folder>/saves`. Never opens or reads any save file,
 * never writes anything, and never throws.
 */
export async function readSaveHealth(input: ReadSaveHealthInput): Promise<SaveHealthReport> {
  try {
    const caps: SaveHealthCaps = { ...SAVE_HEALTH_CAPS, ...input.caps }
    const copies = input.copies ?? []

    const listing = await listSavesDir(input.folderPath, {
      inOneDrive: input.inOneDrive,
      platform: input.platform,
      minCloudBytes: caps.cloudMinBytes,
      fs: input.fs
    })

    const slots = buildSaveSlotHealths(listing.slots, copies, input.gameRunning, caps)
    const duplicateSlotGroups = findDuplicateSlotsFromCopies(listing.slots, copies)
    const totals = computeSaveHealthTotals(slots, listing.oddNames)

    return {
      status: 'done',
      inOneDrive: input.inOneDrive,
      gameRunning: input.gameRunning,
      slots,
      oddNames: listing.oddNames,
      duplicateSlotGroups,
      totals
    }
  } catch {
    return { status: 'off', why: 'error' }
  }
}

/**
 * Pure adapter mapping a completed `SaveHealthReport` into verdict-free `SaveFactSlot[]`
 * for `src/renderer/savesafety/SaveFacts.tsx` (v100-opus-15 §3.7).
 */
export function toSaveFactSlots(report: SaveHealthReport): SaveFactSlot[] {
  if (report.status !== 'done') return []
  return report.slots.map((slot) => {
    const now: SaveFactPoint | null =
      slot.live !== null ? { bytes: slot.live.bytes, modifiedAt: slot.live.modifiedAt } : null
    const earlier: (SaveFactPoint | null)[] = slot.versions.map((ver) =>
      ver !== null ? { bytes: ver.bytes, modifiedAt: ver.modifiedAt } : null
    )
    const copies: SaveFactPoint[] = slot.series
      .filter((point) => point.source === 'copy')
      .map((point) => ({ bytes: point.bytes, modifiedAt: point.savedAt }))

    return copies.length > 0
      ? { slot: slot.slot, now, earlier, copies }
      : { slot: slot.slot, now, earlier }
  })
}
