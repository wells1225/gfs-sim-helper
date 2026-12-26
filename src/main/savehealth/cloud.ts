import { SAVE_HEALTH_CAPS, type SaveCloudState } from './types.ts'

export interface CloudCheckOptions {
  inOneDrive: boolean
  platform?: NodeJS.Platform
  minBytes?: number
}

/**
 * Pure OneDrive online-only predicate matching `savesafety/cloud.ts` (v100-fable-07 §3.2e).
 * True when size >= 64 KiB and allocated blocks === 0.
 */
export function isOnlineOnlyBlocks(
  size: number,
  blocks: number,
  minBytes: number = SAVE_HEALTH_CAPS.cloudMinBytes
): boolean {
  return Number.isFinite(size) && size >= minBytes && blocks === 0
}

/**
 * Evaluates a single file's OneDrive cloud state strictly from lstat facts.
 * Runs only on Windows when the Sims folder is inside OneDrive; otherwise returns 'not-checked'.
 */
export function classifySaveCloudState(
  size: number,
  blocks: number,
  options: CloudCheckOptions
): SaveCloudState {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32' || !options.inOneDrive) {
    return 'not-checked'
  }
  const minBytes = options.minBytes ?? SAVE_HEALTH_CAPS.cloudMinBytes
  return isOnlineOnlyBlocks(size, blocks, minBytes) ? 'online-only' : 'local'
}
