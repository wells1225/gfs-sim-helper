import { SAVE_SAFETY_READY, type SaveSafetyFacts } from '../../shared/corebundle.ts'
import type { Inventory, LogReport, SimsFolder } from '../../shared/model.ts'
import { checkCloudFiles, type CloudStatInfo } from './cloud.ts'
import { findEaErrors, type ReadLogTextFn } from './ea-errors.ts'
import { countVerBackups } from './ver.ts'

export interface ReadSaveSafetyInput {
  folder: SimsFolder
  inventory: Inventory
  logs: LogReport[]
  /** Override SAVE_SAFETY_READY for tests; defaults to SAVE_SAFETY_READY. */
  enabled?: boolean
  /** Override platform for cloud check tests; defaults to process.platform. */
  platform?: NodeJS.Platform
  /** Override stat for cloud check tests. */
  stat?: (filePath: string) => Promise<CloudStatInfo>
  /** Override log reader for EA error tests. */
  readLogText?: ReadLogTextFn
}

/**
 * Pillar 3 read-only scan pass (§5.3).
 * Orchestrates cloud-only file check, `.ver` backup counting, and EA error log sightings.
 * Returns `{ status: 'off', why: 'not-ready' }` while SAVE_SAFETY_READY is false.
 */
export async function readSaveSafety(input: ReadSaveSafetyInput): Promise<SaveSafetyFacts> {
  if (!(input.enabled ?? SAVE_SAFETY_READY)) {
    return { status: 'off', why: 'not-ready' }
  }

  try {
    const [cloud, ver, eaErrors] = await Promise.all([
      checkCloudFiles({
        folder: input.folder,
        inventory: input.inventory,
        platform: input.platform,
        stat: input.stat
      }).catch(() => ({ status: 'not-checked' as const, why: 'error' as const })),
      countVerBackups(input.folder.path).catch(() => null),
      findEaErrors(input.folder.path, input.logs, input.readLogText).catch(() => [])
    ])

    return {
      status: 'done',
      cloud,
      ver,
      eaErrors
    }
  } catch {
    return { status: 'off', why: 'error' }
  }
}
