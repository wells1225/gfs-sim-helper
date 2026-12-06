// Pending run note and guarded staging-folder helpers for the townie fixer (v0.10.0, plan §5.2.6-§5.2.7).
// Every write goes through ctx.gate.run with reason 'state'; every holding removal asks mayClearStaged first.
import { dirname, join } from 'node:path'
import type { JournalEntry, RelPath } from '../../shared/model.ts'
import type { AppContext, GateResult } from '../ports.ts'
import { findEntry } from '../safety/journal.ts'
import { isSafeId } from '../safety/where.ts'
import { originalExists, patchedDirExists, readUtf8State, splitRelPath } from './files.ts'
import { mayClearStaged } from './guard.ts'

export const TOWNIE_STATE_FILE = 'towniefix.json'

export function pendingNotePath(stateDir: string): string {
  return join(stateDir, TOWNIE_STATE_FILE)
}

export function patchedRoot(holdingDir: string, entryId: string): string {
  return join(holdingDir, entryId, 'patched')
}

export function originalRoot(holdingDir: string, entryId: string): string {
  return join(holdingDir, entryId, 'original')
}

export function stagedFilePath(holdingDir: string, entryId: string, relPath: RelPath): string | null {
  if (!isSafeId(entryId)) return null
  const parts = splitRelPath(relPath)
  if (!parts) return null
  return join(holdingDir, entryId, 'patched', ...parts)
}

export function originalFilePath(holdingDir: string, entryId: string, relPath: RelPath): string | null {
  if (!isSafeId(entryId)) return null
  const parts = splitRelPath(relPath)
  if (!parts) return null
  return join(holdingDir, entryId, 'original', ...parts)
}

/** Reads `state/towniefix.json` and returns a safe pending entry id, or null when absent/unreadable/cleared. */
export async function readPendingEntryId(stateDir: string): Promise<string | null> {
  const read = await readUtf8State(pendingNotePath(stateDir))
  if (read.status !== 'ok') return null
  try {
    const parsed: unknown = JSON.parse(read.text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const id = (parsed as { pendingEntryId?: unknown }).pendingEntryId
    return typeof id === 'string' && isSafeId(id) ? id : null
  } catch {
    return null
  }
}

/** Writes `state/towniefix.json` (`{ pendingEntryId }`) through the gate with reason 'state'. Never throws. */
export async function writePendingEntryId(
  ctx: Pick<AppContext, 'gate' | 'paths'>,
  pendingEntryId: string | null
): Promise<GateResult> {
  if (pendingEntryId !== null && !isSafeId(pendingEntryId)) {
    return { status: 'failed', opsDone: 0, detail: 'unsafe entry id' }
  }
  const target = pendingNotePath(ctx.paths.stateDir)
  const data = `${JSON.stringify({ pendingEntryId }, null, 2)}\n`
  try {
    return await ctx.gate.run({
      reason: 'state',
      folderPath: null,
      ops: [
        { op: 'mkdir', path: ctx.paths.stateDir },
        { op: 'write', path: target, data, mode: 'replace' }
      ]
    })
  } catch (err) {
    return { status: 'failed', opsDone: -1, detail: (err as Error)?.message ?? 'write failed' }
  }
}

/** Stages one patched package under `holding/<entryId>/patched/<relPath>` through the gate with reason 'state'. */
export async function stagePatchedFile(
  ctx: Pick<AppContext, 'gate' | 'paths'>,
  entryId: string,
  relPath: RelPath,
  data: Uint8Array
): Promise<{ ok: true; path: string } | { ok: false }> {
  const target = stagedFilePath(ctx.paths.holdingDir, entryId, relPath)
  if (!target) return { ok: false }
  try {
    const res = await ctx.gate.run({
      reason: 'state',
      folderPath: null,
      ops: [
        { op: 'mkdir', path: dirname(target) },
        { op: 'write', path: target, data, mode: 'create' }
      ]
    })
    return res.status === 'done' ? { ok: true, path: target } : { ok: false }
  } catch {
    return { ok: false }
  }
}

async function askMayClearStaged(ctx: Pick<AppContext, 'paths'>, entryId: string): Promise<boolean> {
  if (!isSafeId(entryId)) return false
  let journalListed = false
  let entry: Pick<JournalEntry, 'id' | 'action' | 'status'> | null = null
  try {
    const found = await findEntry(ctx.paths.journalDir, entryId)
    if (found === 'missing') {
      journalListed = true
      entry = null
    } else if (found === 'unreadable') {
      journalListed = false
      entry = null
    } else {
      journalListed = true
      entry = found
    }
  } catch {
    journalListed = false
    entry = null
  }
  const hasOriginal = await originalExists(ctx.paths.holdingDir, entryId)
  return mayClearStaged({ entryId, journalListed, entry, originalExists: hasOriginal })
}

/** Removes one staged file under `holding/<entryId>/patched/<relPath>` only when mayClearStaged allows it. */
export async function removeStagedFileIfAllowed(
  ctx: Pick<AppContext, 'gate' | 'paths'>,
  entryId: string,
  relPath: RelPath
): Promise<boolean> {
  const target = stagedFilePath(ctx.paths.holdingDir, entryId, relPath)
  if (!target) return false
  if (!(await askMayClearStaged(ctx, entryId))) return false
  try {
    const res = await ctx.gate.run({
      reason: 'state',
      folderPath: null,
      ops: [{ op: 'remove', path: target }]
    })
    return res.status === 'done'
  } catch {
    return false
  }
}

/**
 * Removes `holding/<entryId>/patched` (NEVER its parent `holding/<entryId>`) through the gate with reason 'state',
 * strictly gated by `findEntry` + `originalExists` + `mayClearStaged`. Never throws.
 */
export async function clearStagedIfAllowed(
  ctx: Pick<AppContext, 'gate' | 'paths'>,
  entryId: string
): Promise<boolean> {
  if (!(await askMayClearStaged(ctx, entryId))) return false
  try {
    const res = await ctx.gate.run({
      reason: 'state',
      folderPath: null,
      ops: [{ op: 'remove', path: patchedRoot(ctx.paths.holdingDir, entryId) }]
    })
    return res.status === 'done'
  } catch {
    return false
  }
}

/**
 * Step 2 cleanup (§5.2.7): clears an abandoned pending run's `patched/` folder and any undone `townie-fix` entry's
 * leftover `patched/` folder, each individually gated through `mayClearStaged`.
 */
export async function clearOldStaging(ctx: Pick<AppContext, 'gate' | 'paths' | 'safety'>): Promise<void> {
  const seen = new Set<string>()
  const pending = await readPendingEntryId(ctx.paths.stateDir)
  if (pending) {
    seen.add(pending)
    if (await patchedDirExists(ctx.paths.holdingDir, pending)) {
      await clearStagedIfAllowed(ctx, pending)
    }
  }
  let entries: JournalEntry[] = []
  try {
    entries = await ctx.safety.listJournal()
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.action !== 'townie-fix' || entry.status !== 'undone') continue
    if (seen.has(entry.id)) continue
    seen.add(entry.id)
    if (await patchedDirExists(ctx.paths.holdingDir, entry.id)) {
      await clearStagedIfAllowed(ctx, entry.id)
    }
  }
}

/** Returns the newest undoable `townie-fix` journal entry id, or null. Never throws. */
export async function newestUndoableTownieEntryId(ctx: Pick<AppContext, 'safety'>): Promise<string | null> {
  try {
    const entries = await ctx.safety.listJournal()
    const found = entries.find(
      (e) => e.action === 'townie-fix' && e.undo === 'can-undo' && (e.status === 'done' || e.status === 'needs-attention')
    )
    return found ? found.id : null
  } catch {
    return null
  }
}
