// Installs a built Theme Pack into Mods/ as ONE 'install-mod' action (plan §5 E, G5): its .package and optional
// .ts4script go into one folder, 'Sims Helper - <title>', staged in holding/<entryId>/ and checked byte for byte, then
// moved in by runAction, which backs up first and writes one journal entry, so one Undo takes the whole pack out.
// A newer version never overwrites an older one: in the same action every older file of the pack in Mods moves into
// holding/<entryId>/replaced/, so one Undo, or recovery after a crash, brings the older version back.
import { lstat, readdir, realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import type { FixOutcome, JournalEntry } from '../../shared/model.ts'
import { THEMEPACK_ID_PATTERN } from '../../shared/themepack.ts'
import { beginFolderWrite, endFolderWrite, sameFolder } from '../autofix/index.ts'
import { sha256File } from '../fs-read.ts'
import { readHistory, safeMakerFolderName } from '../maker/install.ts'
import { isFiftyFiftyRunning, resolveSimsFolder } from '../maker/sims.ts'
import type { ActionPlan, AppContext } from '../ports.ts'
import { oneAtATime } from '../safety/lock.ts'
import { isSafeId } from '../safety/where.ts'
import { themePackLock, type StoredThemePack, type ThemePackFileSpec, type ThemePackStore } from './store.ts'

export const THEMEPACK_GROUP_PREFIX = 'themepack:'

const NOTHING_TO_DO: FixOutcome = { status: 'refused', refusal: { why: 'out-of-date', detail: 'nothing-to-do' } }
const FILE_CHANGED: FixOutcome = { status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } }
const NOT_STARTED: FixOutcome = { status: 'refused', refusal: { why: 'not-started' } }

export function themePackGroupId(packId: string): string {
  return `${THEMEPACK_GROUP_PREFIX}${packId}`
}

/** 'Sims Helper - <title>', and ' v<N>' from the second version on, as the Mod Maker names its folders. */
export function themePackFolderName(title: string, packId: string, version: number): string {
  return safeMakerFolderName(title, packId, version)
}

const fold = (text: string): string => text.toLowerCase()

function modsPath(simsFolderPath: string, rel: string): string {
  return join(simsFolderPath, 'Mods', ...rel.split('/'))
}

/** '<folder>/<file>' when `path` is a file one folder deep in the Mods folder of `folderPath`, else null. */
function relInMods(folderPath: string, path: string): string | null {
  const parts = relative(join(folderPath, 'Mods'), path).split(sep)
  if (parts.length !== 2 || parts.some((part) => part === '' || part === '.' || part === '..')) return null
  return parts.join('/')
}

/** One file of this pack in Mods now, byte for byte one the app put there. */
export interface ActiveThemePackFile {
  rel: string // '<folder>/<file>'
  bytes: number
  sha256: string
  entryId: string | null
}

export type ThemePackInstallOnDisk =
  | {
      ok: true
      canonicalSims: string
      active: ActiveThemePackFile[]
      /** Places the app put a file of this pack that now hold something else: never moved, never "installed". */
      conflicts: string[]
      /** The folder holding exactly the newest built version's files and nothing else, or null. */
      latestFolder: string | null
      latestEntryId: string | null
    }
  | { ok: false }

interface NamedFile {
  name: string
  bytes: number
  sha256: string
}

const sameFiles = (a: readonly NamedFile[], b: readonly NamedFile[]): boolean => {
  const keys = (files: readonly NamedFile[]): string => JSON.stringify(files.map((f) => [fold(f.name), f.bytes, f.sha256]).sort())
  return a.length === b.length && keys(a) === keys(b)
}

/**
 * Which files of this pack are in Mods now, read from the disk: every file a done install of it put in this very Sims
 * folder (by its real path), and the files the store recorded, each checked by size and SHA-256. Reads only. Undo in
 * History, an install the store could not record, and a file she swapped are all seen here.
 */
export async function reconcileThemePackInstall(
  simsFolderPath: string,
  journal: readonly JournalEntry[],
  stored: StoredThemePack
): Promise<ThemePackInstallOnDisk> {
  let canonicalSims: string
  try {
    canonicalSims = await realpath(simsFolderPath)
  } catch {
    return { ok: false }
  }
  const groupId = themePackGroupId(stored.manifest.packId)
  const expected = new Map<string, { rel: string; specs: { bytes: number; sha256: string; entryId: string | null }[] }>()
  const expect = (rel: string, bytes: number, sha256: string, entryId: string | null): void => {
    const known = expected.get(fold(rel)) ?? { rel, specs: [] }
    known.specs.push({ bytes, sha256, entryId })
    expected.set(fold(rel), known)
  }
  const realOf = new Map<string, string | null>()
  for (const entry of journal) {
    if (entry.action !== 'install-mod' || entry.groupId !== groupId || entry.status !== 'done') continue
    if (!realOf.has(entry.folderPath)) realOf.set(entry.folderPath, await realpath(entry.folderPath).catch(() => null))
    if (realOf.get(entry.folderPath) !== canonicalSims) continue
    for (const step of entry.steps) {
      if (step.kind !== 'move') continue
      const rel = relInMods(entry.folderPath, step.to)
      if (rel !== null) expect(rel, step.bytes, step.sha256, entry.id)
    }
  }
  const recorded = stored.installed
  if (recorded !== null && recorded.simsFolder === canonicalSims) {
    for (const file of recorded.files) expect(`${recorded.folder}/${file.name}`, file.bytes, file.sha256, recorded.entryId)
  }

  const active: ActiveThemePackFile[] = []
  const conflicts: string[] = []
  for (const { rel, specs } of expected.values()) {
    const path = modsPath(simsFolderPath, rel)
    let size: number
    try {
      const dir = await lstat(join(simsFolderPath, 'Mods', rel.split('/')[0]!))
      const info = dir.isSymbolicLink() || !dir.isDirectory() ? null : await lstat(path)
      if (info === null || info.isSymbolicLink() || !info.isFile()) {
        conflicts.push(rel)
        continue
      }
      size = info.size
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') conflicts.push(rel)
      continue
    }
    const sized = specs.filter((spec) => spec.bytes === size)
    const sha256 = sized.length === 0 ? null : await sha256File(path).catch(() => null)
    const match = sha256 === null ? undefined : [...sized].reverse().find((spec) => spec.sha256 === sha256)
    if (sha256 === null || match === undefined) {
      conflicts.push(rel)
      continue
    }
    active.push({ rel, bytes: size, sha256, entryId: match.entryId })
  }

  // The newest version is in a folder only when that folder holds exactly its files, and nothing else at all.
  const newest = stored.version > 0 ? (stored.versionFiles[String(stored.version)] ?? []) : []
  let latestFolder: string | null = null
  let latestEntryId: string | null = null
  if (newest.length > 0) {
    const folders = [...new Set(active.map((file) => file.rel.split('/')[0]!))]
    for (const folder of folders) {
      const here = active.filter((file) => fold(file.rel.split('/')[0]!) === fold(folder))
      const named = here.map((file) => ({ name: file.rel.split('/')[1]!, bytes: file.bytes, sha256: file.sha256 }))
      if (!sameFiles(named, newest)) continue
      const names = await readdir(join(simsFolderPath, 'Mods', folder)).catch(() => null)
      if (names === null || names.length !== named.length || !names.every((name) => named.some((file) => fold(file.name) === fold(name)))) continue
      latestFolder = folder
      latestEntryId = here.find((file) => file.entryId !== null)?.entryId ?? null
    }
  }
  return { ok: true, canonicalSims, active, conflicts, latestFolder, latestEntryId }
}

/** An entry of this pack that stopped part way: its own install, or a set-aside of its group. */
function findUnsettled(journal: readonly JournalEntry[], groupId: string): JournalEntry | null {
  return (
    journal.find(
      (entry) =>
        (entry.action === 'install-mod' || entry.action === 'disable-group') &&
        entry.groupId === groupId &&
        (entry.status === 'needs-attention' || entry.status === 'in-progress')
    ) ?? null
  )
}

async function cleanupHolding(ctx: AppContext, holdingEntryDir: string): Promise<void> {
  try {
    await ctx.gate.run({ reason: 'mod-install', folderPath: null, ops: [{ op: 'remove', path: holdingEntryDir }] })
  } catch {
    // best effort; never hides the answer
  }
}

async function isEmptyOrMissingFolder(path: string): Promise<boolean> {
  try {
    const info = await lstat(path)
    if (info.isSymbolicLink() || !info.isDirectory()) return false
    return (await readdir(path)).length === 0
  } catch (err) {
    return (err as NodeJS.ErrnoException | null)?.code === 'ENOENT'
  }
}

const packIdOf = (req: unknown): string =>
  typeof req === 'object' && req !== null && typeof (req as { packId?: unknown }).packId === 'string' ? (req as { packId: string }).packId : ''

/**
 * Installs the newest built version of a pack. Locks are taken in the Mod Maker's order: the pack first, then one
 * safety action at a time, so an install never races a build save or delete of this pack, and never holds up Undo.
 */
export async function installThemePack(ctx: AppContext, store: ThemePackStore, req: { packId: string }): Promise<FixOutcome> {
  const packId = packIdOf(req)
  if (!THEMEPACK_ID_PATTERN.test(packId)) {
    return await oneAtATime(ctx, async () => {
      await ctx.startupRecovery()
      return NOTHING_TO_DO
    })
  }
  return await oneAtATime(themePackLock(ctx.paths.stateDir, packId), () =>
    oneAtATime(ctx, async () => {
      await ctx.startupRecovery()
      return await installLocked(ctx, store, packId)
    })
  )
}

/**
 * Deletes Sims Helper's own copy of a pack, never anything in Mods. Refused while any of it may still be in her game:
 * a file found on disk, an install History shows stopped part way, or, when her Sims folder can't be found, any
 * install History still shows as done. She takes it out of her game with Undo first. Answers nothing-to-do once
 * deleted, since nothing in her game changed.
 */
export async function deleteThemePack(ctx: AppContext, store: ThemePackStore, packId: string): Promise<FixOutcome> {
  if (typeof packId !== 'string' || !THEMEPACK_ID_PATTERN.test(packId)) return NOT_STARTED
  return await oneAtATime(themePackLock(ctx.paths.stateDir, packId), () =>
    oneAtATime(ctx, async () => {
      await ctx.startupRecovery()
      const got = await store.get(packId)
      if (!got.ok) return NOT_STARTED
      if (got.stored === null) return NOTHING_TO_DO
      const groupId = themePackGroupId(packId)
      const [journal, sims] = await Promise.all([readHistory(ctx), resolveSimsFolder(ctx)])
      if (journal === null || findUnsettled(journal, groupId) !== null) return NOT_STARTED
      if (!sims) {
        const shownInstalled = journal.some((entry) => entry.action === 'install-mod' && entry.groupId === groupId && entry.status === 'done')
        if (got.stored.installed !== null || shownInstalled) return NOT_STARTED
      } else {
        const onDisk = await reconcileThemePackInstall(sims, journal, got.stored)
        if (!onDisk.ok || onDisk.active.length > 0 || onDisk.conflicts.length > 0) return NOT_STARTED
      }
      return (await store.remove(packId)) ? NOTHING_TO_DO : NOT_STARTED
    })
  )
}

async function installLocked(ctx: AppContext, store: ThemePackStore, packId: string): Promise<FixOutcome> {
  const groupId = themePackGroupId(packId)

  if (await isFiftyFiftyRunning(ctx.paths.stateDir)) return { status: 'refused', refusal: { why: 'fifty-fifty-running' } }
  const simsFolderPath = await resolveSimsFolder(ctx)
  if (!simsFolderPath) return { status: 'refused', refusal: { why: 'backup', reason: 'sims-folder-missing' } }
  const game = await ctx.gameState().catch((): 'unknown' => 'unknown')
  if (game === 'running') return { status: 'refused', refusal: { why: 'backup', reason: 'game-running' } }
  if (game !== 'not-running') return { status: 'refused', refusal: { why: 'backup', reason: 'game-state-unknown' } }

  const got = await store.get(packId)
  if (!got.ok) return NOT_STARTED
  const stored = got.stored
  if (stored === null || stored.version === 0) return NOTHING_TO_DO
  const version = stored.version
  const files: ThemePackFileSpec[] = stored.versionFiles[String(version)] ?? []
  if (files.length === 0) return NOT_STARTED
  const { title } = stored.manifest

  // A History that cannot be read could hide an install of this pack: nothing moves without all of it.
  const journal = await readHistory(ctx)
  if (journal === null) return NOT_STARTED
  const unsettled = findUnsettled(journal, groupId)
  if (unsettled) {
    return {
      status: 'stopped-part-way',
      entry: unsettled,
      detail: 'A previous install of this Theme Pack stopped partway through. Open History to undo it before trying again.'
    }
  }

  const onDisk = await reconcileThemePackInstall(simsFolderPath, journal, stored)
  if (!onDisk.ok) return NOT_STARTED
  // A file where this pack was that is now something else is never moved: it may be another mod of hers.
  if (onDisk.conflicts.length > 0) return FILE_CHANGED
  const { canonicalSims, latestFolder } = onDisk
  const older = onDisk.active.filter((file) => latestFolder === null || fold(file.rel.split('/')[0]!) !== fold(latestFolder))

  const record = async (entryId: string, folder: string): Promise<void> => {
    await store.update(packId, (current) => {
      if (current === null || current.version !== version) return null
      current.installed = { simsFolder: canonicalSims, folder, version, files, entryId }
      current.updatedAt = ctx.clock.now().toISOString()
      return current
    })
  }

  // The newest version is already in Mods, with nothing older beside it: nothing to do. The store learns of it if it
  // missed the install.
  if (latestFolder !== null && older.length === 0) {
    const entryId = onDisk.latestEntryId
    const known = stored.installed?.version === version && stored.installed.simsFolder === canonicalSims && stored.installed.folder === latestFolder
    if (!known && entryId !== null) await record(entryId, latestFolder)
    return NOTHING_TO_DO
  }

  const entryId = ctx.newId()
  if (typeof entryId !== 'string' || !isSafeId(entryId)) return NOT_STARTED
  const holdingEntryDir = join(ctx.paths.holdingDir, entryId)
  try {
    await lstat(holdingEntryDir)
    return NOT_STARTED // a holding folder already there belongs to another entry
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code !== 'ENOENT') return NOT_STARTED
  }

  // Every older file of the pack in Mods goes into this entry's holding folder first, in the same action.
  const asideSteps: ActionPlan['steps'] = older.map((file) => ({
    kind: 'move' as const,
    from: modsPath(simsFolderPath, file.rel),
    to: join(holdingEntryDir, 'replaced', ...file.rel.split('/')),
    expect: { bytes: file.bytes, sha256: file.sha256 }
  }))

  let targetFolder: string
  let installSteps: ActionPlan['steps'] = []
  if (latestFolder !== null) {
    targetFolder = latestFolder // the newest version is in Mods beside an older one: only the older one is set aside
  } else {
    // The built files are checked against their recorded SHA-256 before anything in Mods is touched.
    const artifacts = await store.readArtifacts(packId, version, files)
    if (!artifacts.ok) return FILE_CHANGED

    const base = themePackFolderName(title, packId, version)
    let chosen: string | null = null
    for (const candidate of [base, `${base}-${packId}`]) {
      if (await isEmptyOrMissingFolder(join(simsFolderPath, 'Mods', candidate))) {
        chosen = candidate
        break
      }
    }
    if (chosen === null) return FILE_CHANGED
    targetFolder = chosen
    const holdingModDir = join(holdingEntryDir, 'Mods', targetFolder)

    let staged
    try {
      staged = await ctx.gate.run({
        reason: 'mod-install',
        folderPath: null,
        ops: [
          { op: 'mkdir', path: holdingModDir },
          ...artifacts.files.map((file) => ({ op: 'write' as const, path: join(holdingModDir, file.name), data: file.data, mode: 'create' as const }))
        ]
      })
    } catch {
      await cleanupHolding(ctx, holdingEntryDir)
      return NOT_STARTED
    }
    if (staged.status === 'refused') return { status: 'refused', refusal: { why: 'gate', refusal: staged.refusal } }
    if (staged.status === 'failed') {
      await cleanupHolding(ctx, holdingEntryDir)
      return NOT_STARTED
    }

    // Each staged holding file is read back and must be exactly the built file.
    try {
      for (const file of artifacts.files) {
        const path = join(holdingModDir, file.name)
        const info = await lstat(path)
        if (!info.isFile() || info.size !== file.bytes || (await sha256File(path)) !== file.sha256) {
          await cleanupHolding(ctx, holdingEntryDir)
          return FILE_CHANGED
        }
      }
    } catch {
      await cleanupHolding(ctx, holdingEntryDir)
      return FILE_CHANGED
    }
    installSteps = artifacts.files.map((file) => ({
      kind: 'move' as const,
      from: join(holdingModDir, file.name),
      to: join(simsFolderPath, 'Mods', targetFolder, file.name),
      expect: { bytes: file.bytes, sha256: file.sha256 }
    }))
  }

  const plan: ActionPlan = {
    entryId,
    action: 'install-mod',
    summary: `Installed ${title}${version >= 2 ? ` (v${version})` : ''}`,
    origin: { by: 'fix' },
    folderPath: simsFolderPath,
    groupId,
    groupLabel: title,
    hasScript: files.some((file) => file.kind === 'ts4script'),
    steps: [...asideSteps, ...installSteps]
  }

  // The moves into Mods count as a write to her folder, so a check-up waits for every file and never keeps a
  // half-installed pack as its baseline. Anything moved clears the check-up of that folder.
  let outcome: FixOutcome
  let changedDisk = false
  const forgetCheckUp = (): void => {
    if (ctx.session.scan && sameFolder(ctx.session.scan.folder.path, simsFolderPath)) ctx.session.scan = null
  }
  await beginFolderWrite(ctx, simsFolderPath)
  try {
    outcome = await ctx.safety.runAction(plan, (p) => ctx.emit(p))
    if (outcome.status !== 'refused') {
      changedDisk = true
      forgetCheckUp()
    }
  } catch {
    // What ran is unknown: holding/<entryId> may hold her older version now, so it is left for recovery and History.
    changedDisk = true
    forgetCheckUp()
    return NOT_STARTED
  } finally {
    endFolderWrite(ctx, simsFolderPath, changedDisk)
  }
  // A refused action moved nothing: the staged copy goes, and the older version never left Mods.
  if (outcome.status === 'refused') await cleanupHolding(ctx, holdingEntryDir)
  if (outcome.status === 'done') await record(outcome.entry.id, targetFolder)
  return outcome
}
