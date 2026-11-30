// Installs one of her 3D creations into Mods/ as one 'install-mod' action, the way the Mod Maker does: the
// compiled .package is staged in holding/<entryId>/, checked byte for byte, and moved in by runAction, which backs
// up first and keeps Undo in History. A remade version never overwrites the old one: in the same action the old
// file is moved into holding/<entryId>/replaced/, so one Undo brings it back.
import { lstat, readdir, realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import type { FixOutcome, JournalEntry, Studio3dProject } from '../../../shared/model.ts'
import { beginFolderWrite, endFolderWrite, sameFolder } from '../../autofix/index.ts'
import { sha256File } from '../../fs-read.ts'
import { readHistory, safeMakerFolderName, MAKER_FOLDER_PREFIX } from '../../maker/install.ts'
import { isFiftyFiftyRunning, resolveSimsFolder } from '../../maker/sims.ts'
import type { ActionPlan, AppContext } from '../../ports.ts'
import { oneAtATime } from '../../safety/lock.ts'
import { isSafeId } from '../../safety/where.ts'
import type { CompileObjectResult } from '../package/compile.ts'
import { compileSwatchPackage, withSwatches } from '../package/swatch.ts'
import { STUDIO3D_PROJECT_ID, type InstalledCopy, type StoredStudio3dProject, type Studio3dStore } from '../projects/store.ts'
import { isInstallable, pictureCompileInput, type DonorFor } from '../projects/templates.ts'

export const STUDIO3D_GROUP_PREFIX = 'studio3d:'
export const STUDIO3D_FOLDER_PREFIX = 'Sims Helper 3D - '

const NOTHING_TO_DO: FixOutcome = {
  status: 'refused',
  refusal: { why: 'out-of-date', detail: 'nothing-to-do' }
}
const FILE_CHANGED: FixOutcome = {
  status: 'refused',
  refusal: { why: 'out-of-date', detail: 'file-changed' }
}
const NOT_STARTED: FixOutcome = {
  status: 'refused',
  refusal: { why: 'not-started' }
}

export function studio3dGroupId(projectId: string): string {
  return `${STUDIO3D_GROUP_PREFIX}${projectId}`
}

/** 'Sims Helper 3D - <title>', and ' v<N>' from the second version on. One folder deep in Mods. */
export function studio3dFolderName(title: string, projectId: string, version: number): string {
  return STUDIO3D_FOLDER_PREFIX + safeMakerFolderName(title, projectId, version).slice(MAKER_FOLDER_PREFIX.length)
}

export function packageFileName(projectId: string): string {
  return `${projectId}.package`
}

const fold = (text: string): string => text.toLowerCase()

/** '<folder>/<file>' when `path` is a file one folder deep in the Mods folder of `folderPath`, else null. */
function relInMods(folderPath: string, path: string): string | null {
  const parts = relative(join(folderPath, 'Mods'), path).split(sep)
  if (parts.length !== 2 || parts.some((part) => part === '' || part === '.' || part === '..')) return null
  return parts.join('/')
}

function modsPath(simsFolderPath: string, rel: string): string {
  return join(simsFolderPath, 'Mods', ...rel.split('/'))
}

/** One file of this creation in Mods now, byte for byte one the app put there. */
export interface ActiveCopy {
  rel: string
  bytes: number
  sha256: string
  entryId: string | null
}

export type InstallOnDisk =
  | {
      ok: true
      canonicalSims: string
      active: ActiveCopy[]
      conflicts: string[]
    }
  | { ok: false }

/**
 * Which copies of this creation are in Mods now, read from the disk: every file a done install of it put in this
 * very Sims folder, and the copy the store recorded, each checked by size and SHA-256. Reads only. An Undo in
 * History, an install the store could not record, and a file she swapped are all seen here.
 */
export async function reconcileInstall(simsFolderPath: string, journal: readonly JournalEntry[], stored: InstallableCreation): Promise<InstallOnDisk> {
  let canonicalSims: string
  try {
    canonicalSims = await realpath(simsFolderPath)
  } catch {
    return { ok: false }
  }
  const groupId = studio3dGroupId(stored.project.id)
  const expected = new Map<
    string,
    {
      rel: string
      specs: { bytes: number; sha256: string; entryId: string | null }[]
    }
  >()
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
  if (recorded !== null && recorded.simsFolder === canonicalSims) expect(recorded.rel, recorded.bytes, recorded.sha256, stored.project.lastEntryId)

  const active: ActiveCopy[] = []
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
  return { ok: true, canonicalSims, active, conflicts }
}

/** An entry of this creation that stopped part way: its own install, or a set-aside of its group. */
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
    await ctx.gate.run({
      reason: 'mod-install',
      folderPath: null,
      ops: [{ op: 'remove', path: holdingEntryDir }]
    })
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

export interface InstallDeps {
  store: Studio3dStore
  donorFor: DonorFor
}

/** What every kind of creation shares for install, Undo and delete (PR 3D-13: Picture, Photo and Modular). */
export interface InstallableCreation {
  project: Studio3dProject
  version: number
  installed: InstalledCopy | null
}

export interface InstallStore<T extends InstallableCreation> {
  get(projectId: string): Promise<{ ok: true; stored: T | null } | { ok: false }>
  update(projectId: string, change: (current: T) => T | null): Promise<T | null>
  remove(projectId: string): Promise<boolean>
}

/** One kind of creation's way into Mods: its store, and how this build of it compiles. */
export interface InstallSource<T extends InstallableCreation> {
  store: InstallStore<T>
  /** False while its donor is unmeasured: answered before anything else, and cheap. */
  installable(stored: T): boolean
  /**
   * The package for this build: 'not-installable' while its donor is unmeasured (nothing reaches Mods),
   * 'file-changed' when Sims Helper's own copy no longer matches what was saved.
   */
  compile(stored: T): Promise<CompileObjectResult | 'not-installable' | 'file-changed'>
}

/** Picture mode's source: its texture, its donor, and her colors. */
export function pictureInstallSource(deps: InstallDeps): InstallSource<StoredStudio3dProject> {
  return {
    store: deps.store,
    installable: (stored) => isInstallable(deps.donorFor(stored.archetype)),
    async compile(stored) {
      const donor = deps.donorFor(stored.archetype)
      if (!isInstallable(donor)) return 'not-installable'
      const texture = await deps.store.readTexture(stored)
      if (texture === null) return 'file-changed'
      const { id: projectId, title } = stored.project
      return compileSwatchPackage(
        withSwatches(
          pictureCompileInput({
            projectId,
            title,
            archetype: stored.archetype,
            aspect: stored.aspect,
            texture,
            donor
          }),
          stored.project.swatches
        )
      )
    }
  }
}

const projectLocks = new Map<string, object>()
/** One lock per creation, shared by create, install and delete. */
export function projectLock(projectId: string): object {
  let lock = projectLocks.get(projectId)
  if (lock === undefined) {
    lock = {}
    projectLocks.set(projectId, lock)
  }
  return lock
}

/** Locks in the order the Mod Maker takes them: the project first, then one safety action at a time. */
export async function installStudio3dProject(ctx: AppContext, deps: InstallDeps, req: { projectId: string }): Promise<FixOutcome> {
  return await installCreation(ctx, pictureInstallSource(deps), req)
}

/** installStudio3dProject for any kind of creation. */
export async function installCreation<T extends InstallableCreation>(
  ctx: AppContext,
  source: InstallSource<T>,
  req: { projectId: string }
): Promise<FixOutcome> {
  const projectId = req && typeof req === 'object' && typeof req.projectId === 'string' ? req.projectId : ''
  if (!STUDIO3D_PROJECT_ID.test(projectId)) {
    return await oneAtATime(ctx, async () => {
      await ctx.startupRecovery()
      return NOTHING_TO_DO
    })
  }
  return await oneAtATime(projectLock(projectId), () =>
    oneAtATime(ctx, async () => {
      await ctx.startupRecovery()
      return await installLocked(ctx, source, projectId)
    })
  )
}

/**
 * Deletes Sims Helper's own copy of a creation, never anything in Mods. Refused while any of it may still be in her
 * game: a copy found on disk, an install History shows stopped part way, or, when her Sims folder can't be found,
 * any install History still shows as done. Answers nothing-to-do once deleted, since nothing in her game changed.
 */
export async function deleteStudio3dProject<T extends InstallableCreation>(ctx: AppContext, store: InstallStore<T>, projectId: string): Promise<FixOutcome> {
  if (!STUDIO3D_PROJECT_ID.test(projectId)) return NOT_STARTED
  return await oneAtATime(projectLock(projectId), () =>
    oneAtATime(ctx, async () => {
      await ctx.startupRecovery()
      const got = await store.get(projectId)
      if (!got.ok) return NOT_STARTED
      if (got.stored === null) return NOTHING_TO_DO
      const groupId = studio3dGroupId(projectId)
      const [journal, sims] = await Promise.all([readHistory(ctx), resolveSimsFolder(ctx)])
      if (journal === null || findUnsettled(journal, groupId) !== null) return NOT_STARTED
      if (sims === null) {
        const shownInstalled = journal.some((entry) => entry.action === 'install-mod' && entry.groupId === groupId && entry.status === 'done')
        if (got.stored.installed !== null || shownInstalled) return NOT_STARTED
      } else {
        const onDisk = await reconcileInstall(sims, journal, got.stored)
        if (!onDisk.ok || onDisk.active.length > 0 || onDisk.conflicts.length > 0) return NOT_STARTED
      }
      return (await store.remove(projectId)) ? NOTHING_TO_DO : NOT_STARTED
    })
  )
}

async function installLocked<T extends InstallableCreation>(ctx: AppContext, deps: InstallSource<T>, projectId: string): Promise<FixOutcome> {
  const groupId = studio3dGroupId(projectId)
  const got = await deps.store.get(projectId)
  if (!got.ok) return NOT_STARTED
  const stored = got.stored
  if (stored === null) return NOTHING_TO_DO
  // A kind whose donor is not measured never reaches Mods: the project says so in plain words.
  if (!deps.installable(stored)) return NOT_STARTED

  if (await isFiftyFiftyRunning(ctx.paths.stateDir)) return { status: 'refused', refusal: { why: 'fifty-fifty-running' } }
  const simsFolderPath = await resolveSimsFolder(ctx)
  if (!simsFolderPath)
    return {
      status: 'refused',
      refusal: { why: 'backup', reason: 'sims-folder-missing' }
    }
  const game = await ctx.gameState().catch((): 'unknown' => 'unknown')
  if (game === 'running')
    return {
      status: 'refused',
      refusal: { why: 'backup', reason: 'game-running' }
    }
  if (game !== 'not-running')
    return {
      status: 'refused',
      refusal: { why: 'backup', reason: 'game-state-unknown' }
    }

  // A History that cannot be read could hide an install of this creation: nothing moves without all of it.
  const journal = await readHistory(ctx)
  if (journal === null) return NOT_STARTED
  const unsettled = findUnsettled(journal, groupId)
  if (unsettled) {
    return {
      status: 'stopped-part-way',
      entry: unsettled,
      detail: 'A previous install of this creation stopped partway through. Open History to undo it before trying again.'
    }
  }

  // Built only once nothing above refuses, so a refusal never reads her files or builds a package.
  const compiled = await deps.compile(stored)
  if (compiled === 'not-installable') return NOT_STARTED
  if (compiled === 'file-changed') return FILE_CHANGED
  if (!compiled.ok) return NOT_STARTED

  const onDisk = await reconcileInstall(simsFolderPath, journal, stored)
  if (!onDisk.ok) return NOT_STARTED
  // A file where this creation was that is now something else is never moved: it may be another mod of hers.
  if (onDisk.conflicts.length > 0) return FILE_CHANGED
  const { canonicalSims } = onDisk
  const fileName = packageFileName(projectId)

  const record = async (entryId: string, rel: string): Promise<void> => {
    const copy: InstalledCopy = {
      simsFolder: canonicalSims,
      rel,
      bytes: compiled.bytes.length,
      sha256: compiled.sha256,
      version: stored.version
    }
    await deps.store.update(projectId, (current) => {
      if (current.version !== stored.version) return null
      current.installed = copy
      current.project.status = 'installed'
      current.project.installedFolder = rel.split('/')[0]!
      current.project.installedGroupId = groupId
      current.project.lastEntryId = entryId
      current.project.lastError = null
      current.project.updatedAt = ctx.clock.now().toISOString()
      return current
    })
  }

  // This very build is already in Mods, and nothing older beside it: nothing to do. The store learns of it if it
  // missed the install.
  const same = onDisk.active.find((file) => file.sha256 === compiled.sha256 && file.bytes === compiled.bytes.length)
  if (same !== undefined && onDisk.active.length === 1) {
    if (stored.installed?.sha256 !== same.sha256 && same.entryId !== null) await record(same.entryId, same.rel)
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

  const older = onDisk.active.filter((file) => file !== same)
  const asideSteps: ActionPlan['steps'] = older.map((file) => ({
    kind: 'move' as const,
    from: modsPath(simsFolderPath, file.rel),
    to: join(holdingEntryDir, 'replaced', ...file.rel.split('/')),
    expect: { bytes: file.bytes, sha256: file.sha256 }
  }))

  let targetRel: string
  let installSteps: ActionPlan['steps'] = []
  if (same !== undefined) {
    targetRel = same.rel // this build is in Mods beside an older one: only the older one is set aside
  } else {
    const base = studio3dFolderName(stored.project.title, projectId, stored.version)
    const candidates = [base, `${base}-${projectId.slice(-4)}`, `${base}-${projectId.slice(3)}`]
    let chosen: string | null = null
    for (const candidate of candidates) {
      if (await isEmptyOrMissingFolder(join(simsFolderPath, 'Mods', candidate))) {
        chosen = candidate
        break
      }
    }
    if (chosen === null) return FILE_CHANGED
    targetRel = `${chosen}/${fileName}`
    const holdingModDir = join(holdingEntryDir, 'Mods', chosen)
    const holdingFile = join(holdingModDir, fileName)

    let staged
    try {
      staged = await ctx.gate.run({
        reason: 'mod-install',
        folderPath: null,
        ops: [
          { op: 'mkdir', path: holdingModDir },
          {
            op: 'write',
            path: holdingFile,
            data: compiled.bytes,
            mode: 'create'
          }
        ]
      })
    } catch {
      await cleanupHolding(ctx, holdingEntryDir)
      return NOT_STARTED
    }
    if (staged.status === 'refused')
      return {
        status: 'refused',
        refusal: { why: 'gate', refusal: staged.refusal }
      }
    if (staged.status === 'failed') {
      await cleanupHolding(ctx, holdingEntryDir)
      return NOT_STARTED
    }
    try {
      const info = await lstat(holdingFile)
      if (!info.isFile() || info.size !== compiled.bytes.length || (await sha256File(holdingFile)) !== compiled.sha256) {
        await cleanupHolding(ctx, holdingEntryDir)
        return FILE_CHANGED
      }
    } catch {
      await cleanupHolding(ctx, holdingEntryDir)
      return FILE_CHANGED
    }
    installSteps = [
      {
        kind: 'move' as const,
        from: holdingFile,
        to: modsPath(simsFolderPath, targetRel),
        expect: { bytes: compiled.bytes.length, sha256: compiled.sha256 }
      }
    ]
  }

  const plan: ActionPlan = {
    entryId,
    action: 'install-mod',
    summary: `Installed ${stored.project.title}${stored.version >= 2 ? ` (v${stored.version})` : ''}`,
    origin: { by: 'fix' },
    folderPath: simsFolderPath,
    groupId,
    groupLabel: stored.project.title,
    hasScript: false,
    steps: [...asideSteps, ...installSteps]
  }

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
    // What ran is unknown: holding/<entryId> is left for recovery and History.
    changedDisk = true
    forgetCheckUp()
    return NOT_STARTED
  } finally {
    endFolderWrite(ctx, simsFolderPath, changedDisk)
  }
  if (outcome.status === 'refused') await cleanupHolding(ctx, holdingEntryDir)
  if (outcome.status === 'done') await record(outcome.entry.id, targetRel)
  return outcome
}
