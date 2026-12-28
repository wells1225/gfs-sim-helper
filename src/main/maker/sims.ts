// Game facts for Mod Maker and the shared install destination for creations and delivered mods.
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { findUserFolders, locate } from '../locate/index.ts'
import type { AppContext } from '../ports.ts'
import { MAX_PACKS, MAX_PACK_CHARS, MAX_VERSION_CHARS, collectUserNames, sanitizeMetadataLabel, truncateUtf16 } from '../requests/names.ts'

/** True unless the 50/50 file is plainly absent or finished: a file that cannot be read counts as running. */
export async function isFiftyFiftyRunning(stateDir: string): Promise<boolean> {
  let raw: string
  try {
    raw = await readFile(join(stateDir, 'fiftyfifty.json'), 'utf8')
  } catch (err) {
    return (err as NodeJS.ErrnoException | null)?.code !== 'ENOENT'
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return true
    const phase = (parsed as { phase?: unknown }).phase
    return phase !== 'found' && phase !== 'stopped'
  } catch {
    return true
  }
}

async function isSimsFolder(path: string): Promise<boolean> {
  if (!isAbsolute(path)) return false
  try {
    return (await stat(join(path, 'Options.ini'))).isFile()
  } catch {
    return false
  }
}

/** Only a missing preference (including an explicit null) allows first-use detection. */
async function readSavedSimsFolder(stateDir: string): Promise<string | null> {
  let raw: string
  try {
    raw = await readFile(join(stateDir, 'settings.json'), 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null
    throw err
  }
  const settings: unknown = JSON.parse(raw)
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('Invalid settings')
  if ('welcome' in settings && settings.welcome !== 'seen' && settings.welcome !== 'not-seen') {
    throw new Error('Invalid settings')
  }
  if (!('folderPath' in settings) || settings.folderPath === null) return null
  if (typeof settings.folderPath !== 'string') throw new Error('Invalid folder choice')
  return settings.folderPath
}

/** Saving a different folder clears the current scan. Never replace a lost choice with the newest folder. */
export async function resolveSimsFolder(ctx: AppContext): Promise<string | null> {
  const scan = ctx.session.scan
  try {
    if (scan && (await isSimsFolder(scan.folder.path))) {
      return ctx.session.scan === scan ? scan.folder.path : null
    }
    const saved = await readSavedSimsFolder(ctx.paths.stateDir)
    if (saved !== null) return (await isSimsFolder(saved)) ? saved : null
    if (scan) return null
    const folders = await findUserFolders(ctx.host)
    return folders.length === 1 ? folders[0]!.path : null
  } catch {
    // Unreadable settings or discovery errors need a fresh choice too.
    return null
  }
}

export function userNamesOf(ctx: AppContext): string[] {
  return collectUserNames(ctx.host.env)
}

/** The game version and pack names, scrubbed of paths and her user names, for the prompt. */
export async function gatherGameFacts(ctx: AppContext): Promise<{ version: string | null; packs: string[] }> {
  const userNames = userNamesOf(ctx)
  let rawVersion: string | null = ctx.session.scan?.game?.version ?? null
  let rawPacks: string[] = ctx.session.scan?.game?.packs ? [...ctx.session.scan.game.packs] : []
  if (!ctx.session.scan?.game) {
    try {
      const located = await locate(ctx.host)
      if (located.gameInstall) {
        rawVersion = located.gameInstall.version
        rawPacks = [...located.gameInstall.packs]
      }
    } catch {
      // none known
    }
  }
  let version: string | null = null
  if (typeof rawVersion === 'string') {
    const clean = sanitizeMetadataLabel(rawVersion, MAX_VERSION_CHARS, ctx.redact, userNames)
    version = clean === null ? null : truncateUtf16(clean, MAX_VERSION_CHARS)
  }
  const packs = new Set<string>()
  for (const pack of rawPacks) {
    if (packs.size >= MAX_PACKS) break
    const clean = typeof pack === 'string' ? sanitizeMetadataLabel(pack, MAX_PACK_CHARS, ctx.redact, userNames) : null
    if (clean) packs.add(clean)
  }
  return { version, packs: [...packs].sort() }
}
