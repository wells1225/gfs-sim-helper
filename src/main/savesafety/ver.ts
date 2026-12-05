import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { VerBackups } from '../../shared/corebundle.ts'

const SLOT_SAVE_RE = /^Slot_([0-9a-f]{8})\.save$/i
const SLOT_VER_RE = /^Slot_([0-9a-f]{8})\.save\.ver([0-4])$/i

/**
 * Pillar 3 `.ver` backup awareness (§5.3.3).
 * Single readdir of saves/ plus stat on `.ver0`..`.ver4` files for newestBackupAt.
 * Never modifies anything in saves/.
 */
export async function countVerBackups(folderPath: string): Promise<VerBackups | null> {
  let names: string[]
  try {
    names = await readdir(join(folderPath, 'saves'))
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      return { slots: 0, slotsWithBackups: 0, newestBackupAt: null }
    }
    return null
  }

  const slotIds = new Set<string>()
  const verSlotIds = new Set<string>()
  const verFiles: string[] = []

  for (const name of names) {
    const saveMatch = SLOT_SAVE_RE.exec(name)
    if (saveMatch) {
      slotIds.add(saveMatch[1]!.toLowerCase())
      continue
    }
    const verMatch = SLOT_VER_RE.exec(name)
    if (verMatch) {
      verSlotIds.add(verMatch[1]!.toLowerCase())
      verFiles.push(name)
    }
  }

  let newestMs = -Infinity
  for (const name of verFiles) {
    try {
      const info = await stat(join(folderPath, 'saves', name))
      if (!info.isFile()) continue
      const ms = info.mtime.getTime()
      if (!Number.isNaN(ms) && ms > newestMs) {
        newestMs = ms
      }
    } catch {
      // Skip unreadable individual .ver file
    }
  }

  let slotsWithBackups = 0
  for (const id of slotIds) {
    if (verSlotIds.has(id)) slotsWithBackups += 1
  }

  return {
    slots: slotIds.size,
    slotsWithBackups,
    newestBackupAt: Number.isFinite(newestMs) ? new Date(newestMs) : null
  }
}
