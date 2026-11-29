import { lstat, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { ResourceCfgRead } from '../../shared/model.ts'
import { openForRead } from '../fs-read.ts'

export const MAX_RESOURCE_CFG_BYTES = 1024 * 1024

function errorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export async function resolveResourceCfgPath(modsDir: string): Promise<string | null> {
  const direct = join(modsDir, 'Resource.cfg')
  try {
    await stat(direct)
    return direct
  } catch (err) {
    const code = errorCode(err)
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      throw err
    }
  }

  let names: string[]
  try {
    names = await readdir(modsDir)
  } catch (err) {
    const code = errorCode(err)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return null
    }
    throw err
  }

  const matched = names.find((name) => name.toLowerCase() === 'resource.cfg')
  return matched ? join(modsDir, matched) : null
}

const PACKAGE_SUFFIX = '.package'

/**
 * Whether a `PackedFile` line's file-name glob (`*`, `?` and plain letters, any case) matches at least one .package
 * file name: walks the glob through the 10 states of "one or more letters, then `.package`" (0 is nothing read yet,
 * 1 is a name started, 1 + k is k letters of `.package` read, 9 is the whole name).
 */
function canMatchAnyPackage(filePattern: string): boolean {
  const lower = filePattern.trim().toLowerCase()
  if (lower === '') return false
  let cur: boolean[] = Array.from({ length: 10 }, (_, s) => s === 0)
  for (const ch of lower) {
    const next: boolean[] = Array.from({ length: 10 }, () => false)
    for (let s = 0; s <= 9; s++) {
      if (!cur[s]) continue
      if (ch === '*') {
        next[s] = true
        for (let t = Math.max(s, 1); t <= 9; t++) next[t] = true
        continue
      }
      if (s <= 1) next[1] = true
      if (s >= 1 && s <= 8 && (ch === '?' || ch === PACKAGE_SUFFIX[s - 1])) next[s + 1] = true
    }
    cur = next
  }
  return cur[9] === true
}

/**
 * Whether a file-name glob (`*`, `?` and plain letters, already lower case) matches `text`. Two pointers with one
 * saved `*` position: at most pattern length times text length steps, with no regular expression built from her file.
 * The texts are the four short names below, so the cost grows only linearly with her line.
 */
function globMatches(pattern: string, text: string): boolean {
  let p = 0
  let t = 0
  let starP = -1
  let starT = 0
  while (t < text.length) {
    if (p < pattern.length && (pattern[p] === '?' || pattern[p] === text[t])) {
      p += 1
      t += 1
    } else if (p < pattern.length && pattern[p] === '*') {
      starP = p
      starT = t
      p += 1
    } else if (starP !== -1) {
      p = starP + 1
      starT += 1
      t = starT
    } else {
      return false
    }
  }
  while (p < pattern.length && pattern[p] === '*') p += 1
  return p === pattern.length
}

/** Longest glob (after runs of `*` become one) checked for loading every package; any longer one counts as custom. */
const MAX_ALL_PACKAGES_GLOB = 128

/** Whether a file-name glob loads every .package file (`*.package`, `*`), not only some (`override_*.package`). */
function matchesAllPackages(filePattern: string): boolean {
  const lower = filePattern.trim().toLowerCase().replace(/\*+/g, '*')
  if (lower.length > MAX_ALL_PACKAGES_GLOB) return false
  return ['a.package', '0.package', 'zzzzzz_mod_99.package', 'x.y.package'].every((name) => globMatches(lower, name))
}

/**
 * What the `PackedFile` lines load (only lines whose file pattern can match a .package): the deepest level of wildcard
 * folders that load every package (one `*` folder is 1; 0 when none does), and whether any line loads from a folder by
 * its own name (`Overrides/*.package`) or loads only some names from a wildcard folder (`override_*.package`), which a custom file does on purpose.
 */
export function parseResourceCfgDetails(text: string): { maxPackageDepth: number; hasNamedSubfolders: boolean } {
  let maxPackageDepth = 0
  let hasNamedSubfolders = false
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#') || line.startsWith(';') || line.startsWith('//')) {
      continue
    }
    const match = /^PackedFile\s+(.+)$/i.exec(line)
    if (!match) continue
    const segments = match[1]!.trim().replaceAll('\\', '/').split('/')
    const filePattern = segments[segments.length - 1]!
    if (!canMatchAnyPackage(filePattern)) continue
    const folders = segments.slice(0, -1).filter((segment) => segment !== '' && segment !== '.')
    // A named folder, or a wildcard folder that loads only some names, is a custom rule made on purpose.
    if (folders.some((segment) => segment !== '*') || (folders.length > 0 && !matchesAllPackages(filePattern))) {
      hasNamedSubfolders = true
      continue
    }
    if (folders.length > maxPackageDepth) {
      maxPackageDepth = folders.length
    }
  }
  return { maxPackageDepth, hasNamedSubfolders }
}

/** The deepest folder level a `PackedFile` line loads packages from (0 when none does). */
export function parseResourceCfgText(text: string): number {
  return parseResourceCfgDetails(text).maxPackageDepth
}

export type ResourceCfgSnapshot =
  | { status: 'ok'; path: string; bytes: Buffer; maxPackageDepth: number; hasNamedSubfolders: boolean }
  | { status: 'missing' }
  | { status: 'unreadable'; detail: string }

/**
 * Opens one Resource.cfg once and reads at most 1 MB from that open handle: the kind and size come from the handle,
 * and the depth is parsed from the very bytes returned, so a caller can hash them knowing they are what it judged.
 * With `noLinks`, a link in place of the file is refused.
 */
export async function readResourceCfgFile(filePath: string, options: { noLinks?: boolean } = {}): Promise<ResourceCfgSnapshot> {
  try {
    if (options.noLinks) {
      const link = await lstat(filePath)
      if (!link.isFile()) {
        return { status: 'unreadable', detail: 'Resource.cfg is not a regular file' }
      }
    }
    const handle = await openForRead(filePath)
    try {
      if (!handle.identity?.isFile) {
        return { status: 'unreadable', detail: 'Resource.cfg is not a regular file' }
      }
      if (handle.size > MAX_RESOURCE_CFG_BYTES) {
        return { status: 'unreadable', detail: `Resource.cfg is ${handle.size} bytes (limit is 1 MB)` }
      }
      // One byte over the limit tells a file that grew after the size check from one that fits.
      const buffer = Buffer.alloc(MAX_RESOURCE_CFG_BYTES + 1)
      const total = await handle.read(buffer, 0)
      if (total > MAX_RESOURCE_CFG_BYTES) {
        return { status: 'unreadable', detail: 'Resource.cfg is over the 1 MB limit' }
      }
      const bytes = Buffer.from(buffer.subarray(0, total))
      return { status: 'ok', path: filePath, bytes, ...parseResourceCfgDetails(bytes.toString('utf8')) }
    } finally {
      await handle.close()
    }
  } catch (err) {
    const code = errorCode(err)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { status: 'missing' }
    }
    return { status: 'unreadable', detail: formatError(err) }
  }
}

/** Finds Mods/Resource.cfg (in any letter case) once, then reads it once, as `readResourceCfgFile` does. */
export async function readResourceCfgSnapshot(modsDir: string, options: { noLinks?: boolean } = {}): Promise<ResourceCfgSnapshot> {
  let filePath: string | null
  try {
    filePath = await resolveResourceCfgPath(modsDir)
  } catch (err) {
    return { status: 'unreadable', detail: formatError(err) }
  }
  if (filePath === null) {
    return { status: 'missing' }
  }
  return readResourceCfgFile(filePath, options)
}

export async function readResourceCfg(modsDir: string): Promise<ResourceCfgRead> {
  const snapshot = await readResourceCfgSnapshot(modsDir)
  if (snapshot.status !== 'ok') return snapshot
  return { status: 'ok', maxPackageDepth: snapshot.maxPackageDepth, ...(snapshot.hasNamedSubfolders ? { hasNamedSubfolders: true } : {}) }
}
