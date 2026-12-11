import { lstat as nodeLstat, readdir as nodeReaddir } from 'node:fs/promises'
import { join } from 'node:path'
import { classifySaveCloudState } from './cloud.ts'
import {
  SAVE_HEALTH_CAPS,
  SLOT_SAVE_RE,
  SLOT_STEM_RE,
  SLOT_VER_RE,
  type ListedSlotFiles,
  type OddSaveEntry,
  type OddSaveNameKind,
  type SaveDirListing,
  type SaveFileStat,
  type SaveHealthFsPort,
  type SaveHealthStatInfo,
  type SaveVersionStat,
  type VerIndex
} from './types.ts'

const DEFAULT_FS_PORT: SaveHealthFsPort = {
  readdir: (dirPath) => nodeReaddir(dirPath),
  lstat: (filePath) => nodeLstat(filePath)
}

export interface ListSavesOptions {
  inOneDrive: boolean
  platform?: NodeJS.Platform
  minCloudBytes?: number
  fs?: SaveHealthFsPort
}

/** Classifies an odd filename starting with `Slot_<8 hex>` into a safe enum (v100-fable-07 §3.2d). */
export function classifyOddSaveName(fileName: string): OddSaveNameKind {
  if (/\.(?:bak|tmp)$/i.test(fileName)) {
    return 'temp-or-backup'
  }
  if (/(?:\s*-\s*copy\b|\s*\(\d+\))/i.test(fileName)) {
    return 'copy-suffix'
  }
  if (/^Slot_[0-9a-f]{8}-[A-Za-z0-9_.-]+\.save(?:\.ver[0-4])?$/i.test(fileName)) {
    return 'device-conflict'
  }
  return 'other'
}

function toIsoMtime(info: SaveHealthStatInfo): string | null {
  if (!(info.mtime instanceof Date)) return null
  const ms = info.mtime.getTime()
  if (!Number.isFinite(ms)) return null
  return info.mtime.toISOString()
}

function emptyVersions(): ListedSlotFiles['versions'] {
  return [null, null, null, null, null]
}

function getOrCreateSlot(bySlot: Map<string, ListedSlotFiles>, slot: string): ListedSlotFiles {
  let existing = bySlot.get(slot)
  if (existing === undefined) {
    existing = { slot, live: null, versions: emptyVersions() }
    bySlot.set(slot, existing)
  }
  return existing
}

/**
 * Lists `<folderPath>/saves` using ONLY `readdir` and `lstat`.
 * Never opens or reads any file, never follows symbolic links, and skips individual entries whose `lstat` fails.
 */
export async function listSavesDir(folderPath: string, options: ListSavesOptions): Promise<SaveDirListing> {
  const port = options.fs ?? DEFAULT_FS_PORT
  const savesDir = join(folderPath, 'saves')

  let rawNames: string[]
  try {
    rawNames = await port.readdir(savesDir)
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      return { exists: false, slots: [], oddNames: [] }
    }
    throw err
  }

  const sortedNames = [...rawNames].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const bySlot = new Map<string, ListedSlotFiles>()
  const oddNames: OddSaveEntry[] = []
  const cloudOpts = {
    inOneDrive: options.inOneDrive,
    platform: options.platform,
    minBytes: options.minCloudBytes ?? SAVE_HEALTH_CAPS.cloudMinBytes
  }

  for (const fileName of sortedNames) {
    const saveMatch = SLOT_SAVE_RE.exec(fileName)
    const verMatch = saveMatch === null ? SLOT_VER_RE.exec(fileName) : null
    const stemMatch = saveMatch === null && verMatch === null ? SLOT_STEM_RE.exec(fileName) : null

    if (saveMatch === null && verMatch === null && stemMatch === null) {
      continue
    }

    let info: SaveHealthStatInfo
    try {
      info = await port.lstat(join(savesDir, fileName))
    } catch {
      // A single unreadable or mid-rotation entry must not fail the whole listing.
      continue
    }

    // Never follow symbolic links and skip directories (such as saves/scratch).
    if (info.isSymbolicLink() || !info.isFile()) {
      continue
    }

    const modifiedAt = toIsoMtime(info)
    if (modifiedAt === null) {
      continue
    }

    const bytes = info.size
    const blocks = info.blocks
    const cloudState = classifySaveCloudState(bytes, blocks, cloudOpts)
    const onlineOnly = cloudState === 'online-only'

    if (saveMatch !== null) {
      const slot = saveMatch[1]!.toLowerCase()
      const fileStat: SaveFileStat = {
        slot,
        fileName,
        bytes,
        modifiedAt,
        blocks,
        cloudState,
        onlineOnly,
        empty: bytes === 0
      }
      const entry = getOrCreateSlot(bySlot, slot)
      // Deterministic choice if case-sensitive filesystem has two casings: keep newest mtime.
      if (entry.live === null || modifiedAt > entry.live.modifiedAt) {
        entry.live = fileStat
      }
      continue
    }

    if (verMatch !== null) {
      const slot = verMatch[1]!.toLowerCase()
      const verIndex = Number(verMatch[2]!) as VerIndex
      const verStat: SaveVersionStat = {
        slot,
        fileName,
        verIndex,
        bytes,
        modifiedAt,
        blocks,
        cloudState,
        onlineOnly,
        empty: bytes === 0
      }
      const entry = getOrCreateSlot(bySlot, slot)
      const prev = entry.versions[verIndex]
      if (prev === null || modifiedAt > prev.modifiedAt) {
        entry.versions[verIndex] = verStat
      }
      continue
    }

    if (stemMatch !== null) {
      oddNames.push({
        slot: stemMatch[1]!.toLowerCase(),
        fileName,
        kind: classifyOddSaveName(fileName),
        bytes,
        modifiedAt,
        cloudState,
        onlineOnly
      })
    }
  }

  return {
    exists: true,
    slots: [...bySlot.values()],
    oddNames
  }
}
