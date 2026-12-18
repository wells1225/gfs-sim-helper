import { lstat } from 'node:fs/promises'
import type { Sha256 } from '../../shared/model.ts'
import { sha256File } from '../fs-read.ts'
import type { AppPaths } from '../ports.ts'

export const RACY_WINDOW_MS = 2000

type StoredHashes = Map<string, { stamp: string; hash: Sha256 }>
const active = new WeakMap<AppPaths, StoredHashes>()

/**
 * Called inside the existing locks for a play-set switch or a single action/undo. The gate checks the
 * same app paths during each move. Nested moves use the switch's reads, and the outer call drops them.
 */
export async function withStoredCopyHashes<T>(paths: AppPaths, task: () => Promise<T>): Promise<T> {
  if (active.has(paths)) return await task()
  active.set(paths, new Map())
  try {
    return await task()
  } finally {
    active.delete(paths)
  }
}

export function storedCopyInfo(path: string) {
  return lstat(path, { bigint: true })
}

type StoredInfo = Awaited<ReturnType<typeof storedCopyInfo>>

function stamp(file: StoredInfo): string {
  return `${file.dev}:${file.ino}:${file.birthtimeNs}:${file.size}:${file.mtimeNs}:${file.ctimeNs}:${file.nlink}`
}

/** Only for stored backup bytes. Never cache a verdict, a live file, or the checks made when creating a backup. */
export async function storedCopyHash(paths: AppPaths, path: string, file: StoredInfo): Promise<Sha256> {
  const hashes = active.get(paths)
  if (!hashes) return await sha256File(path)

  // Use the filesystem clock, not the backup's recorded time. Recent files can change within one clock tick.
  const cutoff = BigInt(Date.now() - RACY_WINDOW_MS)
  if (file.ino === 0n || file.nlink !== 1n || file.ctimeNs <= 0n || file.ctimeMs >= cutoff || file.mtimeMs >= cutoff) {
    hashes.delete(path)
    return await sha256File(path)
  }
  const before = stamp(file)
  const prior = hashes.get(path)
  if (prior?.stamp === before) return prior.hash

  hashes.delete(path)
  const hash = await sha256File(path)
  const after = await storedCopyInfo(path)
  if (!after.isFile() || stamp(after) !== before) throw new Error('Stored file changed while being checked')
  hashes.set(path, { stamp: before, hash })
  return hash
}
