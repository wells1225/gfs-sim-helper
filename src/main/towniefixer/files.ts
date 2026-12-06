// Read-only file inspection and disk-space helpers for the townie fixer (v0.10.0, plan §5.2.5-§5.2.7).
// This is the only file under src/main/towniefixer/ that loads node:fs/promises, and only read-only names.
import { createHash } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { RelPath, Sha256 } from '../../shared/model.ts'
import { openForRead } from '../fs-read.ts'
import { freeBytes } from '../safety/disk.ts'
import { isSafeId } from '../safety/where.ts'

/** ASCII case fold (A-Z only), matching the safety core's own-name checks. */
const foldAscii = (text: string): string => text.replace(/[A-Z]/g, (ch) => ch.toLowerCase())

/** Splits a Mods-relative forward-slash path into plain path segments, or null if malformed. */
export function splitRelPath(relPath: RelPath): string[] | null {
  if (typeof relPath !== 'string' || relPath.length === 0) return null
  if (relPath.includes('\\')) return null
  const parts = relPath.split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return null
  return parts
}

export type ModFileCheck =
  | { status: 'ok'; fullPath: string; bytes: number; mtimeMs: number }
  | { status: 'missing'; fullPath: string }
  | { status: 'link'; fullPath: string }

function errnoCode(err: unknown): string | undefined {
  const code = (err as NodeJS.ErrnoException | null)?.code
  return typeof code === 'string' ? code : undefined
}

/**
 * Walks from `modsDir` down to `relPath` segment by segment using lstat and realpath.
 * Returns 'ok' only when `modsDir` and every intermediate folder are real directories (not links),
 * the target is a plain file (not a link), and realpath matches the exact own-name path below realpath(modsDir).
 * Fails closed to 'link' on any symlink, junction, directory mismatch, or unexpected error; returns 'missing'
 * only when the final file itself is missing (ENOENT) after every parent folder checked clean.
 */
export async function checkModFile(modsDir: string, relPath: RelPath): Promise<ModFileCheck> {
  const parts = splitRelPath(relPath)
  if (!parts) return { status: 'link', fullPath: '' }
  const fullPath = join(modsDir, ...parts)

  try {
    const modsInfo = await lstat(modsDir)
    if (modsInfo.isSymbolicLink() || !modsInfo.isDirectory()) {
      return { status: 'link', fullPath }
    }
    const realMods = await realpath(modsDir)

    let current = modsDir
    for (let i = 0; i < parts.length; i += 1) {
      current = join(current, parts[i]!)
      const isLast = i === parts.length - 1
      let info
      try {
        info = await lstat(current)
      } catch (err) {
        if (isLast && errnoCode(err) === 'ENOENT') {
          return { status: 'missing', fullPath }
        }
        return { status: 'link', fullPath }
      }

      if (info.isSymbolicLink()) return { status: 'link', fullPath }
      if (!isLast) {
        if (!info.isDirectory()) return { status: 'link', fullPath }
      } else {
        if (!info.isFile()) return { status: 'link', fullPath }
        const realTarget = await realpath(current)
        const expectedReal = join(realMods, ...parts)
        if (foldAscii(realTarget) !== foldAscii(expectedReal)) {
          return { status: 'link', fullPath }
        }
        return { status: 'ok', fullPath, bytes: info.size, mtimeMs: info.mtimeMs }
      }
    }
    return { status: 'link', fullPath }
  } catch {
    return { status: 'link', fullPath }
  }
}

/**
 * Reads a whole plain file up to `maxBytes` using a read-only handle. Returns null if the file is not a plain
 * file, exceeds `maxBytes`, changes size while reading, or cannot be read. Never throws.
 */
export async function readBoundedFile(filePath: string, maxBytes: number): Promise<Uint8Array | null> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) return null
  let handle: Awaited<ReturnType<typeof openForRead>> | null = null
  try {
    handle = await openForRead(filePath)
    if (handle.identity && !handle.identity.isFile) return null
    const size = handle.size
    if (!Number.isSafeInteger(size) || size < 0 || size > maxBytes) return null
    const out = new Uint8Array(size)
    if (size > 0) {
      const read = await handle.read(out, 0, size)
      if (read !== size) return null
    }
    // Probe one byte past EOF to ensure the file did not grow during the read.
    const extra = new Uint8Array(1)
    if ((await handle.read(extra, size, 1)) !== 0) return null
    return out
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

export function sha256Bytes(data: Uint8Array): Sha256 {
  return createHash('sha256').update(data).digest('hex')
}

/**
 * False ONLY when lstat says `holding/<entryId>/original` is missing (ENOENT).
 * Any existing entry or any other error (or unsafe id) fails closed to true.
 */
export async function originalExists(holdingDir: string, entryId: string): Promise<boolean> {
  if (!isSafeId(entryId)) return true
  // Check the entry folder itself first: on Windows, lstat(<file>/original) throws ENOENT (not ENOTDIR)
  // when holding/<entryId> is a regular file, so only a real directory may answer "no original".
  const entryDir = join(holdingDir, entryId)
  try {
    const entryInfo = await lstat(entryDir)
    if (!entryInfo.isDirectory()) return true
  } catch (err) {
    return errnoCode(err) !== 'ENOENT'
  }
  try {
    await lstat(join(entryDir, 'original'))
    return true
  } catch (err) {
    return errnoCode(err) !== 'ENOENT'
  }
}

/** False when `holding/<entryId>/patched` is absent (ENOENT); true if present or on error. */
export async function patchedDirExists(holdingDir: string, entryId: string): Promise<boolean> {
  if (!isSafeId(entryId)) return false
  try {
    await lstat(join(holdingDir, entryId, 'patched'))
    return true
  } catch (err) {
    return errnoCode(err) !== 'ENOENT'
  }
}

/** Reads a small UTF-8 state file. Returns missing on ENOENT, unreadable on any other error. */
export async function readUtf8State(filePath: string): Promise<{ status: 'ok'; text: string } | { status: 'missing' | 'unreadable' }> {
  try {
    return { status: 'ok', text: await readFile(filePath, 'utf8') }
  } catch (err) {
    return { status: errnoCode(err) === 'ENOENT' ? 'missing' : 'unreadable' }
  }
}

/** Free bytes on the drive holding `dir`, or null when unavailable. Never throws. */
export async function freeBytesOn(dir: string): Promise<number | null> {
  try {
    const bytes = await freeBytes(dir)
    return typeof bytes === 'number' && Number.isFinite(bytes) && bytes >= 0 ? bytes : null
  } catch {
    return null
  }
}
