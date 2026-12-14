import { lstat, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  CORE_CAPS,
  SAVE_SAFETY_READY,
  type BeforePlayCopy,
  type SaveSafetySettings
} from '../../shared/corebundle.ts'
import type { GameRunState, SaveCopyFile } from '../../shared/model.ts'
import type { AppContext } from '../ports.ts'
import { oneAtATime } from '../safety/lock.ts'
import { samePath } from '../safety/where.ts'
import { listSaveCopies, makeSaveCopy, type SaveCopyDeps } from '../savecopies/index.ts'
import { isSimsFolder, readCopyFolderPath, SAVE_NAME } from '../savecopies/store.ts'
import { readSaveSafetySettings, SAVESAFETY_FILE, serializeSaveSafetySettings } from './settings.ts'

export interface BeforePlayCopyOptions {
  /** Override SAVE_SAFETY_READY for tests; defaults to SAVE_SAFETY_READY. */
  enabled?: boolean
  /** Override current time for tests; defaults to ctx.clock.now(). */
  now?: Date
  /** Override maxBeforePlayBytes for tests; defaults to CORE_CAPS.maxBeforePlayBytes. */
  maxBytes?: number
  /** Override freeBytes check in makeSaveCopy for tests. */
  freeBytes?: (dir: string) => Promise<number>
}

interface SaveStat {
  name: string
  bytes: number
  savedAt: string
}

async function readSavedFolderPath(stateDir: string): Promise<string | null> {
  try {
    const raw = await readFile(join(stateDir, 'settings.json'), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && 'folderPath' in parsed) {
      const folderPath = (parsed as { folderPath?: unknown }).folderPath
      if (typeof folderPath === 'string' && folderPath.length > 0) {
        return folderPath
      }
    }
    return null
  } catch {
    return null
  }
}

async function askGameState(ctx: AppContext): Promise<GameRunState> {
  try {
    const state = await ctx.gameState()
    return state === 'running' || state === 'not-running' ? state : 'unknown'
  } catch {
    return 'unknown'
  }
}

/** Reads Slot_*.save metadata directly in saves/ using readdir + lstat only (no hashing, skips symlinks). */
async function statSaves(folderPath: string): Promise<SaveStat[]> {
  let names: string[]
  try {
    names = await readdir(join(folderPath, 'saves'))
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') return []
    throw err
  }
  const found: SaveStat[] = []
  for (const name of names.sort()) {
    if (!SAVE_NAME.test(name)) continue
    const info = await lstat(join(folderPath, 'saves', name))
    if (info.isFile()) {
      found.push({ name, bytes: info.size, savedAt: info.mtime.toISOString() })
    }
  }
  return found
}

/** Sums bytes of all regular files in Tray/ recursively (lstat only, skips symlinks). */
async function trayBytes(folderPath: string, below: string[] = []): Promise<number> {
  let names: string[]
  try {
    names = await readdir(join(folderPath, 'Tray', ...below))
  } catch (err) {
    if (below.length === 0 && (err as NodeJS.ErrnoException | null)?.code === 'ENOENT') return 0
    throw err
  }
  let total = 0
  for (const name of names) {
    const parts = [...below, name]
    const info = await lstat(join(folderPath, 'Tray', ...parts))
    if (info.isDirectory()) total += await trayBytes(folderPath, parts)
    else if (info.isFile()) total += info.size
  }
  return total
}

function savesMatchCopy(current: readonly SaveStat[], copied: readonly SaveCopyFile[]): boolean {
  if (current.length !== copied.length) return false
  const sortedCopied = [...copied].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  for (let i = 0; i < current.length; i += 1) {
    const a = current[i]!
    const b = sortedCopied[i]!
    if (a.name !== b.name || a.bytes !== b.bytes || a.savedAt !== b.savedAt) return false
  }
  return true
}

/** Persists SaveSafetySettings to <stateDir>/savesafety.json through the write gate with reason 'state'. */
export async function writeSaveSafetySettings(ctx: AppContext, settings: SaveSafetySettings): Promise<boolean> {
  try {
    const path = join(ctx.paths.stateDir, SAVESAFETY_FILE)
    const data = serializeSaveSafetySettings(settings)
    const result = await ctx.gate.run({
      reason: 'state',
      folderPath: null,
      ops: [{ op: 'write', path, data, mode: 'replace' }]
    })
    return result.status === 'done'
  } catch {
    return false
  }
}

/** Updates beforePlayCopy ('on' | 'off') inside oneAtATime(ctx) and persists through the gate. */
export async function setBeforePlayCopySetting(ctx: AppContext, on: boolean): Promise<SaveSafetySettings> {
  return oneAtATime(ctx, async () => {
    const current = await readSaveSafetySettings(ctx.paths.stateDir)
    const next: SaveSafetySettings = {
      beforePlayCopy: on ? 'on' : 'off',
      last: current.last
    }
    const ok = await writeSaveSafetySettings(ctx, next)
    return ok ? next : current
  })
}

async function recordLast(
  ctx: AppContext,
  fallbackBeforePlay: SaveSafetySettings['beforePlayCopy'],
  at: Date,
  outcome: BeforePlayCopy
): Promise<void> {
  try {
    // Re-read the latest on/off setting right before persisting `last` so even an unlocked caller
    // cannot clobber a concurrent toggle (in production, patchguard:play holds oneAtATime(ctx)).
    let latestBeforePlay = fallbackBeforePlay
    try {
      latestBeforePlay = (await readSaveSafetySettings(ctx.paths.stateDir)).beforePlayCopy
    } catch {
      latestBeforePlay = fallbackBeforePlay
    }
    await writeSaveSafetySettings(ctx, { beforePlayCopy: latestBeforePlay, last: { at, outcome } })
  } catch {
    // Never throw out of beforePlayCopy so Play is never blocked.
  }
}

/**
 * Pillar 3 before-play save copy (§5.3.1).
 * Callers must already hold `oneAtATime(ctx)` (as `patchguard:play` does); do NOT re-enter
 * `oneAtATime(ctx)` here because it is a non-reentrant lock and would deadlock Play.
 * Never refuses or blocks Play: every error is caught and returned as `{ kind: 'not-made', why: 'error' }`.
 */
export async function beforePlayCopy(
  ctx: AppContext,
  options: BeforePlayCopyOptions = {}
): Promise<BeforePlayCopy> {
  const enabled = options.enabled ?? SAVE_SAFETY_READY
  if (!enabled) {
    return { kind: 'not-needed', why: 'not-ready' }
  }

  const now = options.now ?? ctx.clock.now()
  let settings: SaveSafetySettings
  try {
    settings = await readSaveSafetySettings(ctx.paths.stateDir)
  } catch {
    settings = { beforePlayCopy: 'on', last: null }
  }

  const finish = async (outcome: BeforePlayCopy): Promise<BeforePlayCopy> => {
    await recordLast(ctx, settings.beforePlayCopy, now, outcome)
    return outcome
  }

  try {
    // 2. Switched off
    if (settings.beforePlayCopy === 'off') {
      return await finish({ kind: 'not-needed', why: 'switched-off' })
    }

    // 3. Game state check
    const game = await askGameState(ctx)
    if (game === 'running') {
      return await finish({ kind: 'not-made', why: 'game-running' })
    }
    if (game !== 'not-running') {
      return await finish({ kind: 'not-made', why: 'game-state-unknown' })
    }

    // 4. Saved or scanned Sims folder
    const folderPath = ctx.session.scan?.folder.path ?? (await readSavedFolderPath(ctx.paths.stateDir))
    if (folderPath === null || !(await isSimsFolder(folderPath))) {
      return await finish({ kind: 'not-made', why: 'no-folder' })
    }

    const copies = await listSaveCopies(ctx.paths)
    const copyFolders = new Map<string, string | null>()
    for (const copy of copies) {
      copyFolders.set(copy.id, await readCopyFolderPath(ctx.paths, copy.id))
    }
    const copiesForFolder = copies.filter((copy) => {
      const recorded = copyFolders.get(copy.id) ?? null
      return recorded === null || samePath(recorded, folderPath)
    })
    const currentSaves = await statSaves(folderPath)

    // 5. Every Slot_*.save (name, bytes, mtime) matches the newest checked copy for this folder
    const newestChecked = copiesForFolder.find((copy) => copy.status === 'checked')
    if (newestChecked !== undefined && savesMatchCopy(currentSaves, newestChecked.saves)) {
      return await finish({ kind: 'not-needed', why: 'nothing-changed' })
    }

    // 6. A before-play copy for this folder younger than beforePlayEveryMs (and not future-dated) exists
    //    AND no journal entry for this folder is newer than it
    const nowMs = now.getTime()
    const recentBeforePlay = copies.find((copy) => {
      if (copy.reason !== 'before-play' || copy.status !== 'checked') return false
      const recorded = copyFolders.get(copy.id) ?? null
      if (recorded === null || !samePath(recorded, folderPath)) return false
      const ageMs = nowMs - Date.parse(copy.at)
      return ageMs >= 0 && ageMs < CORE_CAPS.beforePlayEveryMs
    })
    if (recentBeforePlay !== undefined) {
      const copyAtMs = Date.parse(recentBeforePlay.at)
      const journal = await ctx.safety.listJournal().catch(() => [])
      const hasNewerJournal = journal.some((entry) => {
        if (!samePath(entry.folderPath, folderPath)) return false
        const atMs = Date.parse(entry.at)
        const undoneMs = entry.undoneAt !== null ? Date.parse(entry.undoneAt) : Number.NaN
        return (!Number.isNaN(atMs) && atMs > copyAtMs) || (!Number.isNaN(undoneMs) && undoneMs > copyAtMs)
      })
      if (!hasNewerJournal) {
        return await finish({ kind: 'not-needed', why: 'made-recently' })
      }
    }

    // 7. Total saves/ + Tray/ bytes exceed maxBeforePlayBytes (4 GB)
    const savesTotal = currentSaves.reduce((sum, s) => sum + s.bytes, 0)
    const trayTotal = await trayBytes(folderPath)
    const maxBytes = options.maxBytes ?? CORE_CAPS.maxBeforePlayBytes
    if (savesTotal + trayTotal > maxBytes) {
      return await finish({ kind: 'not-made', why: 'too-big' })
    }

    // 8. Make the save copy via unchanged makeSaveCopy
    const deps: SaveCopyDeps = options.freeBytes ? { ...ctx, freeBytes: options.freeBytes } : ctx
    const made = await makeSaveCopy(deps, folderPath, 'before-play')
    if (made.kind === 'done') {
      if (made.copy.status !== 'checked') {
        return await finish({ kind: 'not-made', why: 'error' })
      }
      return await finish({ kind: 'made', copyId: made.copy.id })
    }
    return await finish({ kind: 'not-made', why: made.why })
  } catch {
    return await finish({ kind: 'not-made', why: 'error' })
  }
}
