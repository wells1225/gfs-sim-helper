// What the Mod Maker reads about her game and Sims folder. The same answers requests/handlers.ts gives, kept
// here because that file's helpers are its own.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { locate } from '../locate/index.ts'
import type { AppContext } from '../ports.ts'
import { exists } from '../safety/where.ts'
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

async function readSavedSimsFolder(stateDir: string): Promise<string | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(stateDir, 'settings.json'), 'utf8'))
    if (parsed && typeof parsed === 'object' && 'folderPath' in parsed) {
      const value = (parsed as { folderPath?: unknown }).folderPath
      if (typeof value === 'string' && value.trim() !== '') return value
    }
    return null
  } catch {
    return null
  }
}

/** The last scan's Sims folder, else the saved one, else the first one locate finds. */
export async function resolveSimsFolder(ctx: AppContext): Promise<string | null> {
  if (ctx.session.scan?.folder.path) return ctx.session.scan.folder.path
  const saved = await readSavedSimsFolder(ctx.paths.stateDir)
  if (saved && (await exists(join(saved, 'Options.ini')))) return saved
  try {
    const located = await locate(ctx.host)
    if (located.userFolders.length > 0) return located.userFolders[0]!.path
  } catch {
    // no folder
  }
  return null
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
